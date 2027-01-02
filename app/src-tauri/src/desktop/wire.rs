use super::{ToService, ToUi};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::value::RawValue;
use std::io::{self, Read, Write};
use std::os::unix::net::UnixStream;
use std::sync::Arc;
use tokio::sync::{
    mpsc::{self, channel as bounded},
    OwnedSemaphorePermit, Semaphore,
};

// Above the largest supported core response. Never reserve a peer-provided
// length before validating it. Bound queued work independently in each direction.
const MAX_FRAME: usize = 64 * 1024 * 1024;

// The top bit distinguishes a successful response from ordinary messages.
// Only the service may send one. Validate JSON before handing it to Tauri.
const RESPONSE: u32 = 1 << 31;
const ID_LEN: usize = size_of::<u64>();

pub(super) trait Incoming: DeserializeOwned {
    const ACCEPTS_RESPONSES: bool = false;

    fn response(_id: u64, _body: Vec<u8>) -> io::Result<Self> {
        Err(io::Error::other("unexpected UI response"))
    }
}

impl Incoming for ToService {}
impl Incoming for ToUi {
    const ACCEPTS_RESPONSES: bool = true;

    fn response(id: u64, body: Vec<u8>) -> io::Result<Self> {
        let json = String::from_utf8(body).map_err(io::Error::other)?;
        Ok(Self::Reply(id, Ok(RawValue::from_string(json)?)))
    }
}

fn read<T: Incoming>(reader: &mut impl Read) -> io::Result<T> {
    let mut len = [0; 4];
    reader.read_exact(&mut len)?;
    let header = u32::from_be_bytes(len);
    let n = (header & !RESPONSE) as usize;
    if n == 0 || n > MAX_FRAME {
        return Err(io::Error::other("invalid UI frame length"));
    }
    if header & RESPONSE != 0 {
        if !T::ACCEPTS_RESPONSES || n <= ID_LEN {
            return Err(io::Error::other("invalid UI response header"));
        }
        let mut id = [0; ID_LEN];
        reader.read_exact(&mut id)?;
        let mut body = vec![0; n - ID_LEN];
        reader.read_exact(&mut body)?;
        return T::response(u64::from_be_bytes(id), body);
    }
    let mut frame = vec![0; n];
    reader.read_exact(&mut frame)?;
    Ok(serde_json::from_slice(&frame)?)
}

struct Frame(Vec<u8>, Option<u64>);

impl Frame {
    fn len(&self) -> usize {
        self.0.len() + if self.1.is_some() { ID_LEN } else { 0 }
    }

    // Move the serialized result straight into the queue. In particular, a
    // multi-MiB connection list no longer needs another full JSON envelope.
    fn reply(id: u64, result: super::router::Reply) -> io::Result<Self> {
        match result {
            Ok(v) if v.get().len() <= MAX_FRAME - ID_LEN => {
                Ok(Self(Box::<str>::from(v).into_string().into_bytes(), Some(id)))
            }
            Ok(_) => Err(io::Error::other("UI response too large")),
            Err(e) => encode(&ToUi::Reply(id, Err(e))),
        }
    }
}

impl Write for Frame {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > MAX_FRAME - self.0.len() {
            return Err(io::Error::other("UI frame too large"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn encode(msg: &impl Serialize) -> io::Result<Frame> {
    let mut frame = Frame(Vec::new(), None);
    serde_json::to_writer(&mut frame, msg)?;
    Ok(frame)
}

fn write(writer: &mut impl Write, frame: Frame) -> io::Result<()> {
    let mut header = frame.len() as u32;
    if let Some(id) = frame.1 {
        header |= RESPONSE;
        let mut prefix = [0; 4 + ID_LEN];
        prefix[..4].copy_from_slice(&header.to_be_bytes());
        prefix[4..].copy_from_slice(&id.to_be_bytes());
        writer.write_all(&prefix)?;
    } else {
        writer.write_all(&header.to_be_bytes())?;
    }
    writer.write_all(&frame.0)
}

// Keep FIFO order while reserving eight slots for small window commands.
// They carry at most 1 KiB each and never compete with data for byte permits.
const WINDOW_SLOTS: usize = 8;
const QUEUE_SIZE: usize = 128;
type Packet = (Frame, Option<(OwnedSemaphorePermit, OwnedSemaphorePermit)>);
pub(super) struct Sender<T> {
    tx: mpsc::Sender<Packet>,
    budget: Arc<Semaphore>,
    slots: Arc<Semaphore>,
    marker: std::marker::PhantomData<fn(T)>,
}

impl<T> Clone for Sender<T> {
    fn clone(&self) -> Self {
        Self {
            tx: self.tx.clone(),
            budget: self.budget.clone(),
            slots: self.slots.clone(),
            marker: std::marker::PhantomData,
        }
    }
}

fn queue<T>() -> (Sender<T>, mpsc::Receiver<Packet>) {
    let (tx, rx) = bounded(QUEUE_SIZE);
    let budget = Arc::new(Semaphore::new(MAX_FRAME + 1024 * 1024));
    (
        Sender {
            tx,
            budget,
            slots: Arc::new(Semaphore::new(QUEUE_SIZE - WINDOW_SLOTS)),
            marker: std::marker::PhantomData,
        },
        rx,
    )
}

impl<T: Serialize> Sender<T> {
    pub fn is_closed(&self) -> bool {
        self.tx.is_closed()
    }
    pub fn try_send(&self, msg: T) -> Result<(), ()> {
        self.enqueue(encode(&msg).map_err(|_| ())?, false)
    }

    fn enqueue(&self, frame: Frame, event: bool) -> Result<(), ()> {
        // Reserve atomically, including headroom for up to 64 replies. A
        // capacity check before encoding would race other event producers.
        let reserve = |pool: &Arc<Semaphore>, cost: usize, extra: usize| {
            let total = if event { cost + extra } else { cost };
            let mut permit = pool.clone().try_acquire_many_owned(total as u32).map_err(|_| ())?;
            if event {
                drop(permit.split(extra));
            }
            Ok::<_, ()>(permit)
        };
        let slot = reserve(&self.slots, 1, 64)?;
        let bytes = reserve(&self.budget, frame.len(), 1024 * 1024)?;
        self.tx.try_send((frame, Some((slot, bytes)))).map_err(|_| ())
    }

    pub fn window(&self, msg: T) -> Result<(), ()> {
        let frame = encode(&msg).map_err(|_| ())?;
        if frame.len() > 1024 {
            return self.enqueue(frame, false);
        }
        self.tx.try_send((frame, None)).map_err(|_| ())
    }
}

impl Sender<super::ToUi> {
    pub fn event(&self, msg: super::ToUi) {
        if self.slots.available_permits() > 64 && self.budget.available_permits() > 1024 * 1024 {
            if let Ok(frame) = encode(&msg) {
                let _ = self.enqueue(frame, true);
            }
        }
    }

    pub async fn reply(&self, id: u64, result: super::router::Reply) {
        // Queued events cannot take the last slots. Allow the 64 in-flight
        // commands to wait with at most 1 MiB of small replies between them.
        let frame = match Frame::reply(id, result) {
            Ok(frame) if frame.len() <= 16 * 1024 => frame,
            Ok(frame) => {
                if self.enqueue(frame, false).is_ok() {
                    return;
                }
                let Ok(error) = Frame::reply(id, Err("响应队列已满，请确认操作结果".into())) else { return };
                error
            }
            Err(_) => {
                let Ok(error) = Frame::reply(id, Err("响应超出界面容量，请确认操作结果".into())) else { return };
                error
            }
        };
        let Ok(slot) = self.slots.clone().acquire_owned().await else { return };
        if let Ok(bytes) = self.budget.clone().acquire_many_owned(frame.len() as u32).await {
            let _ = self.tx.send((frame, Some((slot, bytes)))).await;
        }
    }
}

pub(super) fn connect<T, R>(
    mut socket: UnixStream,
    mut receive: impl FnMut(R) -> bool + Send + 'static,
    disconnected: impl FnOnce() + Send + 'static,
) -> io::Result<Sender<T>>
where
    T: Serialize + Send + 'static,
    R: Incoming + Send + 'static,
{
    let mut writer = socket.try_clone()?;
    let (tx, mut rx) = queue();
    std::thread::spawn(move || {
        while let Some((frame, _permit)) = rx.blocking_recv() {
            if write(&mut writer, frame).is_err() {
                break;
            }
        }
        let _ = writer.shutdown(std::net::Shutdown::Both);
    });
    std::thread::spawn(move || {
        while let Ok(msg) = read(&mut socket) {
            if !receive(msg) {
                break;
            }
        }
        let _ = socket.shutdown(std::net::Shutdown::Both);
        disconnected();
    });
    Ok(tx)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn queued_bytes_are_released_on_drop() {
        let (tx, mut rx) = queue::<String>();
        tx.try_send("test".into()).unwrap();
        assert_eq!(tx.budget.available_permits(), MAX_FRAME + 1024 * 1024 - 6);
        drop(rx.try_recv().unwrap());
        assert_eq!(tx.budget.available_permits(), MAX_FRAME + 1024 * 1024);
    }

    #[test]
    fn telemetry_restore_can_bypass_saturated_request_queue() {
        let (tx, _rx) = queue::<ToService>();
        for _ in 0..QUEUE_SIZE - WINDOW_SLOTS {
            tx.try_send(ToService::Visible(1)).unwrap();
        }
        assert!(tx.try_send(ToService::ResumeTelemetry).is_err());
        let _hold = tx.budget.clone().try_acquire_many_owned(tx.budget.available_permits() as u32).unwrap();
        tx.window(ToService::ResumeTelemetry).unwrap();
    }
    #[test]
    fn reject_invalid_or_partial_frames() {
        for n in [0, 100, MAX_FRAME as u32 + 1] {
            assert!(read::<ToService>(&mut n.to_be_bytes().as_slice()).is_err());
        }
    }
    #[test]
    fn raw_replies_are_directional_bounded_and_validated() {
        for n in [0, ID_LEN, MAX_FRAME + 1] {
            let header = (RESPONSE | n as u32).to_be_bytes();
            assert!(read::<ToUi>(&mut header.as_slice()).is_err());
        }
        for invalid in [b"{}".to_vec(), vec![0xff], b"true false".to_vec()] {
            let mut buf = vec![];
            let valid = invalid == b"{}";
            write(&mut buf, Frame(invalid, Some(7))).unwrap();
            assert!(read::<ToService>(&mut buf.as_slice()).is_err());
            assert_eq!(read::<ToUi>(&mut buf.as_slice()).is_ok(), valid);
            buf.pop();
            assert!(read::<ToUi>(&mut buf.as_slice()).is_err());
        }
    }

    #[tokio::test]
    async fn saturated_queue_reports_large_results_as_unknown() {
        let (tx, mut rx) = queue::<ToUi>();
        let hold = tx.budget.clone().acquire_many_owned(tx.budget.available_permits() as u32).await.unwrap();
        let reply = tx.reply(12, Ok(serde_json::value::to_raw_value(&"x".repeat(20_000)).unwrap()));
        tokio::pin!(reply);
        assert!(futures_util::poll!(&mut reply).is_pending());
        drop(hold);
        reply.await;
        let (frame, _) = rx.try_recv().unwrap();
        let mut buf = vec![];
        write(&mut buf, frame).unwrap();
        assert!(matches!(read::<ToUi>(&mut buf.as_slice()), Ok(ToUi::Reply(12, Err(_)))));
    }

    #[tokio::test]
    async fn saturated_queue_preserves_small_acknowledgements() {
        let (tx, mut rx) = queue::<ToUi>();
        for _ in 0..QUEUE_SIZE {
            tx.window(ToUi::Retired).unwrap();
        }
        let reply = tx.reply(13, Ok(serde_json::value::to_raw_value(&true).unwrap()));
        tokio::pin!(reply);
        assert!(futures_util::poll!(&mut reply).is_pending());
        for _ in 0..QUEUE_SIZE {
            drop(rx.try_recv().unwrap());
        }
        reply.await;
        let (frame, _) = rx.try_recv().unwrap();
        assert_eq!(frame.1, Some(13));
        assert_eq!(frame.0, b"true");
    }

    #[tokio::test]
    async fn events_and_replies_cannot_starve_window_commands() {
        let (tx, mut rx) = queue::<ToUi>();
        for _ in 0..QUEUE_SIZE {
            tx.event(ToUi::Event(None, "sample".into(), "null".into()));
        }
        assert_eq!(tx.slots.available_permits(), 64);
        for id in 0..64 {
            tx.reply(id, Ok(serde_json::value::to_raw_value(&true).unwrap())).await;
        }
        assert_eq!(tx.slots.available_permits(), 0);
        let _hold = tx.budget.clone().try_acquire_many_owned(tx.budget.available_permits() as u32).unwrap();
        for _ in 0..WINDOW_SLOTS {
            tx.window(ToUi::Retired).unwrap();
        }
        assert!(tx.window(ToUi::Retired).is_err());
        for _ in 0..QUEUE_SIZE {
            drop(rx.try_recv().unwrap());
        }
        assert_eq!(tx.slots.available_permits(), QUEUE_SIZE - WINDOW_SLOTS);
    }

    #[test]
    fn adjacent_replies_keep_raw_json_and_ids() {
        let mut buf = vec![];
        for id in 1..3 {
            let v = serde_json::value::to_raw_value(&vec!["中文", "line\n"]).unwrap();
            let ptr = v.get().as_ptr();
            let frame = Frame::reply(id, Ok(v)).unwrap();
            assert_eq!(frame.0.as_ptr(), ptr);
            write(&mut buf, frame).unwrap();
        }
        let mut data = buf.as_slice();
        for id in 1..3 {
            let super::super::ToUi::Reply(got, Ok(v)) = read(&mut data).unwrap() else {
                panic!()
            };
            assert_eq!(got, id);
            assert_eq!(v.get(), "[\"中文\",\"line\\n\"]");
        }
    }
}
