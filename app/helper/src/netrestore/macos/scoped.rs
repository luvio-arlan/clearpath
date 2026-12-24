// macOS may scope DNS traffic to the physical interface. An IPv6 loopback
// destination stays local even on those sockets. The outbound leg must never
// use the default route, including while a TUN is being replaced.
use std::ffi::CString;
use std::io;
use std::net::{IpAddr, Ipv6Addr, SocketAddr};
use std::os::fd::AsRawFd;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpSocket, TcpStream, UdpSocket};
use tokio::task::JoinSet;
use tokio::time::timeout;

const MAX_PENDING: usize = 128;
const UDP_LIMIT: usize = 4096;

#[derive(Clone, Copy, PartialEq, Eq)]
struct Target {
    addr: SocketAddr,
    index: u32,
}

fn interface_index(name: &str) -> Option<u32> {
    let name = CString::new(name).ok()?;
    // SAFETY: name is a live, NUL-terminated interface name.
    let index = unsafe { libc::if_nametoindex(name.as_ptr()) };
    (index != 0).then_some(index)
}

fn tun_index(name: &str) -> Option<u32> {
    let n = name.strip_prefix("utun")?;
    if n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    interface_index(name)
}

fn pin(socket: &impl AsRawFd, index: u32) -> io::Result<()> {
    if index == 0 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    // SAFETY: the socket and index outlive this synchronous syscall. Darwin
    // takes an unsigned interface index for IP_BOUND_IF.
    let result = unsafe {
        libc::setsockopt(
            socket.as_raw_fd(),
            libc::IPPROTO_IP,
            libc::IP_BOUND_IF,
            std::ptr::from_ref(&index).cast(),
            std::mem::size_of_val(&index) as libc::socklen_t,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

fn local_peer(peer: SocketAddr) -> bool {
    peer.ip() == IpAddr::V6(Ipv6Addr::LOCALHOST)
}

async fn exchange(target: Target, query: &[u8]) -> io::Result<Vec<u8>> {
    let upstream = UdpSocket::bind("0.0.0.0:0").await?;
    pin(&upstream, target.index)?;
    upstream.connect(target.addr).await?;
    upstream.send(query).await?;
    let mut answer = [0u8; UDP_LIMIT];
    let n = upstream.recv(&mut answer).await?;
    if n < 12 || answer[2] & 128 == 0 || answer.get(..2) != query.get(..2) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    if n == UDP_LIMIT {
        // The datagram filled the buffer and may have been cut short. TC makes the resolver retry over TCP.
        answer[2] |= 2;
    }
    Ok(answer[..n].to_vec())
}

async fn tcp(mut client: TcpStream, target: Target) -> io::Result<()> {
    let socket = TcpSocket::new_v4()?;
    pin(&socket, target.index)?;
    let mut upstream = socket.connect(target.addr).await?;
    tokio::io::copy_bidirectional(&mut client, &mut upstream).await?;
    Ok(())
}

async fn serve(udp: UdpSocket, listener: TcpListener, target: Target) {
    let udp = Arc::new(udp);
    let mut requests = JoinSet::new();
    let mut buf = [0; UDP_LIMIT + 1];
    loop {
        tokio::select! {
            _ = requests.join_next(), if !requests.is_empty() => {}
            result = udp.recv_from(&mut buf) => {
                let Ok((n, peer)) = result else { break };
                if !local_peer(peer) || !(12..=UDP_LIMIT).contains(&n) || buf[2] & 128 != 0 || requests.len() >= MAX_PENDING {
                    continue;
                }
                let reply = udp.clone();
                let query = buf[..n].to_vec();
                requests.spawn(async move {
                    if let Ok(Ok(answer)) = timeout(Duration::from_secs(5), exchange(target, &query)).await {
                        let _ = reply.send_to(&answer, peer).await;
                    }
                });
            }
            result = listener.accept() => {
                let Ok((client, peer)) = result else { break };
                if local_peer(peer) && requests.len() < MAX_PENDING {
                    requests.spawn(async move {
                        let _ = timeout(Duration::from_secs(30), tcp(client, target)).await;
                    });
                }
            }
        }
    }
}

pub(crate) struct Relay {
    target: Target,
    tasks: JoinSet<()>,
    listen: SocketAddr,
}

impl Relay {
    async fn bind(port: u16, target: Target) -> io::Result<Self> {
        let udp = UdpSocket::bind((Ipv6Addr::LOCALHOST, port)).await?;
        let listen = udp.local_addr()?;
        let listener = TcpListener::bind(listen).await?;
        let mut tasks = JoinSet::new();
        tasks.spawn(serve(udp, listener, target));
        Ok(Self { target, tasks, listen })
    }

    // Probe through the actual listeners before pointing the OS at them. The
    // reserved localhost name never depends on reachability of a public site.
    async fn check(&self) -> io::Result<()> {
        let q = b"\x54\x01\x01\x00\x00\x01\0\0\0\0\0\0\x09localhost\0\0\x01\0\x01";
        let good = |reply: &[u8]| {
            reply.len() >= 12 && reply[..2] == q[..2] && reply[2] & 128 != 0 && matches!(reply[3] & 15, 0 | 3)
        };
        let mut answer = [0; 4096];
        let udp = UdpSocket::bind((Ipv6Addr::LOCALHOST, 0)).await?;
        udp.connect(self.listen).await?;
        udp.send(q).await?;
        let n = udp.recv(&mut answer).await?;
        if !good(&answer[..n]) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut conn = TcpStream::connect(self.listen).await?;
        conn.write_u16(q.len() as u16).await?;
        conn.write_all(q).await?;
        let n = conn.read_u16().await? as usize;
        if n > answer.len() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        conn.read_exact(&mut answer[..n]).await?;
        if !good(&answer[..n]) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(())
    }

    async fn healthy(&self) -> bool {
        matches!(timeout(Duration::from_secs(2), self.check()).await, Ok(Ok(())))
    }

    pub(crate) async fn stop(&mut self) {
        self.tasks.shutdown().await;
    }

    pub(super) async fn ensure(slot: &mut Option<Self>, iface: &str) -> bool {
        let Some(index) = tun_index(iface) else {
            return false;
        };
        let Ok(addr) = format!("{}:53", super::TUN_DNS).parse() else {
            return false;
        };
        let target = Target { addr, index };
        if let Some(current) = slot {
            if current.target == target && current.tasks.try_join_next().is_none() && !current.tasks.is_empty() {
                return current.healthy().await;
            }
            current.stop().await;
        }
        *slot = Self::bind(53, target).await.ok();
        let Some(relay) = slot else { return false };
        relay.healthy().await
    }
}

#[cfg(test)]
#[path = "scoped_tests.rs"]
mod tests;
