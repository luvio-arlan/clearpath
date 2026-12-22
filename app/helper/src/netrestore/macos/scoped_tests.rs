use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn target(addr: SocketAddr) -> Target {
    Target {
        addr,
        index: interface_index("lo0").unwrap(),
    }
}

#[test]
fn never_forward_via_physical_or_unscoped_network() {
    assert!(tun_index("en0").is_none());
    assert!(tun_index("lo0").is_none());
    assert!(tun_index("utun").is_none());
    assert!(tun_index("utun1\0en0").is_none());
    assert!(interface_index("lo0").is_some_and(|i| i > 0));
    assert!(!local_peer("[::ffff:127.0.0.1]:5000".parse().unwrap()));
    assert!(!local_peer("[2001:db8::1]:53".parse().unwrap()));
}

#[tokio::test]
async fn relay_only_owns_loopback_and_forwards_both_transports() {
    let udp = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let upstream = udp.local_addr().unwrap();
    let tcp = TcpListener::bind(upstream).await.unwrap();
    let mut relay = Relay::bind(0, target(upstream)).await.unwrap();
    let addr = relay.listen;
    assert_eq!(addr.ip(), std::net::Ipv6Addr::LOCALHOST);
    assert!(Relay::bind(addr.port(), target(upstream)).await.is_err());
    let q = b"\x00\x05\x01\x00\x00\x01\0\0\0\0\0\0\0\0\x01\0\x01";
    let mut r = *q;
    r[2] |= 128;
    let echo = tokio::spawn(async move {
        let mut buf = [0; 64];
        let (n, from) = udp.recv_from(&mut buf).await.unwrap();
        assert_eq!(&buf[..n], q);
        udp.send_to(&r, from).await.unwrap();
        let mut stream = tcp.accept().await.unwrap().0;
        for _ in 0..2 {
            let len = stream.read_u16().await.unwrap();
            stream.read_exact(&mut buf[..len as usize]).await.unwrap();
            assert_eq!(&buf[..len as usize], q);
            stream.write_u16(len).await.unwrap();
            stream.write_all(&r).await.unwrap();
        }
    });
    timeout(Duration::from_secs(3), async {
        let client = UdpSocket::bind("[::1]:0").await.unwrap();
        client.send_to(q, addr).await.unwrap();
        let mut buf = [0; 64];
        let (n, from) = client.recv_from(&mut buf).await.unwrap();
        assert_eq!(from, addr);
        assert_eq!(&buf[..n], &r);
        let mut stream = TcpStream::connect(addr).await.unwrap();
        for _ in 0..2 {
            stream.write_u16(q.len() as u16).await.unwrap();
            stream.write_all(q).await.unwrap();
            let len = stream.read_u16().await.unwrap();
            stream.read_exact(&mut buf[..len as usize]).await.unwrap();
            assert_eq!(&buf[..len as usize], &r);
        }
        echo.await.unwrap();
    })
    .await
    .unwrap();
    relay.stop().await;
    assert!(UdpSocket::bind(addr).await.is_ok());
    assert!(TcpListener::bind(addr).await.is_ok());
}

#[tokio::test]
async fn tcp_conflict_releases_udp() {
    let held = TcpListener::bind("[::1]:0").await.unwrap();
    let addr = held.local_addr().unwrap();
    assert!(Relay::bind(addr.port(), target("127.0.0.1:1053".parse().unwrap()))
        .await
        .is_err());
    assert!(UdpSocket::bind(addr).await.is_ok());
}

#[tokio::test]
async fn rejects_invalid_or_unreachable_upstream() {
    let udp = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let upstream = udp.local_addr().unwrap();
    let relay = Relay::bind(0, target(upstream)).await.unwrap();
    let responder = tokio::spawn(async move {
        let mut buf = [0; 512];
        let (len, peer) = udp.recv_from(&mut buf).await.unwrap();
        buf[2] |= 128;
        buf[3] = 2;
        udp.send_to(&buf[..len], peer).await.unwrap();
    });
    assert!(timeout(Duration::from_secs(2), relay.check()).await.unwrap().is_err());
    responder.await.unwrap();
}

#[tokio::test]
async fn scoped_client_reaches_loopback() {
    let udp = UdpSocket::bind("[::1]:0").await.unwrap();
    let sock = UdpSocket::bind("[::]:0").await.unwrap();
    let idx = interface_index("en0").or_else(|| interface_index("lo0")).unwrap();
    // SAFETY: the interface index and socket are live for this call.
    let rc = unsafe {
        libc::setsockopt(
            sock.as_raw_fd(),
            libc::IPPROTO_IPV6,
            libc::IPV6_BOUND_IF,
            std::ptr::from_ref(&idx).cast(),
            std::mem::size_of_val(&idx) as libc::socklen_t,
        )
    };
    assert_eq!(rc, 0);
    sock.send_to(b"scoped", udp.local_addr().unwrap()).await.unwrap();
    let mut buf = [0; 16];
    let (n, peer) = timeout(Duration::from_secs(2), udp.recv_from(&mut buf))
        .await
        .unwrap()
        .unwrap();
    assert!(local_peer(peer));
    assert_eq!(&buf[..n], b"scoped");
}

// A developer may also exercise the actual active tunnel without binding port 53.
#[tokio::test]
async fn verifies_dns_before_takeover() {
    let udp = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let addr = udp.local_addr().unwrap();
    let tcp = TcpListener::bind(addr).await.unwrap();
    let responder = tokio::spawn(async move {
        let mut buf = [0; 512];
        let (len, peer) = udp.recv_from(&mut buf).await.unwrap();
        buf[2] |= 128;
        udp.send_to(&buf[..len], peer).await.unwrap();
        let mut client = tcp.accept().await.unwrap().0;
        let len = client.read_u16().await.unwrap();
        client.read_exact(&mut buf[..len as usize]).await.unwrap();
        buf[2] |= 128;
        client.write_u16(len).await.unwrap();
        client.write_all(&buf[..len as usize]).await.unwrap();
    });
    let relay = Relay::bind(0, target(addr)).await.unwrap();
    assert!(relay.healthy().await);
    responder.await.unwrap();
    if let Ok(iface) = std::env::var("CLEARPATH_TEST_UTUN") {
        let target = Target {
            addr: format!("{}:53", super::super::TUN_DNS).parse().unwrap(),
            index: tun_index(&iface).unwrap(),
        };
        let relay = Relay::bind(0, target).await.unwrap();
        assert!(relay.healthy().await);
    }
}
