use serde::{de::DeserializeOwned, Serialize};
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

fn read<T: DeserializeOwned>(reader: &mut impl Read) -> io::Result<T> {
    let mut len = [0; 4];
    reader.read_exact(&mut len)?;
    let n = u32::from_be_bytes(len) as usize;
    if n == 0 || n > MAX_FRAME {
        return Err(io::Error::other("invalid UI frame length"));
    }
    let mut frame = vec![0; n];
    reader.read_exact(&mut frame)?;
    Ok(serde_json::from_slice(&frame)?)
}

struct Frame(Vec<u8>);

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
    let mut frame = Frame(Vec::new());
    serde_json::to_writer(&mut frame, msg)?;
    Ok(frame)
}

fn write(writer: &mut impl Write, frame: Frame) -> io::Result<()> {
    writer.write_all(&(frame.0.len() as u32).to_be_bytes())?;
    writer.write_all(&frame.0)
}

type Packet = (Frame, OwnedSemaphorePermit);
pub(super) struct Sender<T> {
    tx: mpsc::Sender<Packet>,
    budget: Arc<Semaphore>,
    marker: std::marker::PhantomData<fn(T)>,
}

impl<T> Clone for Sender<T> {
    fn clone(&self) -> Self {
        Self {
            tx: self.tx.clone(),
            budget: self.budget.clone(),
            marker: std::marker::PhantomData,
        }
    }
}

fn queue<T>() -> (Sender<T>, mpsc::Receiver<Packet>) {
    let (tx, rx) = bounded(128);
    let budget = Arc::new(Semaphore::new(MAX_FRAME + 1024 * 1024));
    (
        Sender {
            tx,
            budget,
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
        let frame = encode(&msg).map_err(|_| ())?;
        let cost = frame.0.len() as u32;
        let permit = self.budget.clone().try_acquire_many_owned(cost).map_err(|_| ())?;
        self.tx.try_send((frame, permit)).map_err(|_| ())
    }
}

impl Sender<super::ToUi> {
    pub fn event(&self, msg: super::ToUi) {
        // Reserve queue slots for command replies and window lifecycle messages.
        if self.tx.capacity() > 72 && self.budget.available_permits() > 1024 * 1024 {
            let _ = self.try_send(msg);
        }
    }
    pub fn reply(&self, id: u64, result: super::router::Reply) {
        if self.try_send(super::ToUi::Reply(id, result)).is_err() {
            let _ = self.try_send(super::ToUi::Reply(id, Err("响应超出界面容量，请稍后重试".into())));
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
    R: DeserializeOwned + Send + 'static,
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
    fn reject_invalid_or_partial_frames() {
        for n in [0, 100, MAX_FRAME as u32 + 1] {
            assert!(read::<String>(&mut n.to_be_bytes().as_slice()).is_err());
        }
    }
    #[test]
    fn adjacent_replies_keep_raw_json_and_ids() {
        let mut buf = vec![];
        for id in 1..3 {
            let v = serde_json::value::to_raw_value(&vec!["中文", "line\n"]).unwrap();
            write(&mut buf, encode(&super::super::ToUi::Reply(id, Ok(v))).unwrap()).unwrap();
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
