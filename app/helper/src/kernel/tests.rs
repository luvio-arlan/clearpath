use super::*;

fn controller() -> Controller {
    Controller { addr: "127.0.0.1:42000".into(), secret: "test-new".into() }
}

#[test]
fn autostart_rebinds_to_this_daemon_and_keeps_tun_mode_and_fake_ip() {
    let path = std::env::temp_dir().join(format!("clearpath-boot-{}.yaml", sys::random_hex(6).unwrap()));
    let old = "external-controller: '127.0.0.1:41000'\nsecret: test-old\nmode: Global\ntun: {enable: true, stack: mixed}\ndns: {enable: true, enhanced-mode: fake-ip}\n";
    sys::write_private(&path, old.as_bytes()).unwrap();
    let clean = load_autostart(&path, &controller()).unwrap();
    assert!(clean.tun_enabled && clean.mode == "global" && clean.fake_ip_enabled());
    assert!(clean.yaml.contains(&controller().addr) && clean.yaml.contains(&controller().secret));
    assert!(!clean.yaml.contains("test-old") && !clean.yaml.contains("41000"));
    assert_eq!(sanitize(&clean.yaml, &controller()).unwrap(), clean);
    sys::write_private(&path, b"bad: [").unwrap();
    assert!(load_autostart(&path, &controller()).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), b"bad: [");
    std::fs::remove_file(&path).unwrap();
    assert!(load_autostart(&path, &controller()).is_err());
}

#[tokio::test]
async fn failed_spawn_without_a_child_retries_and_eventually_settles() {
    let (mut actor, _rx, handle) = supervisor(controller());
    for n in 1..=MAX_RESTARTS {
        actor.set(|s| s.phase = CorePhase::Starting);
        let now = tokio::time::Instant::now();
        actor.recover("spawn failed".into()).await;
        let status = handle.status();
        assert_eq!((status.phase, status.restarts), (CorePhase::Recovering, n));
        assert!(actor.restart_at.unwrap() >= now + backoff(n));
        actor.on_exit(0, None).await;
        assert_eq!(handle.status(), status);
    }
    actor.recover("final error".into()).await;
    assert!(actor.restart_at.is_none());
    let status = handle.status();
    assert_eq!((status.phase, status.restarts), (CorePhase::Failed, MAX_RESTARTS));
    assert!(status.last_error.unwrap().contains("final error"));
}

#[tokio::test]
async fn early_exit_signal_consumed_by_ready_check_can_still_be_stopped() {
    let (tx, mut done) = oneshot::channel();
    tx.send(()).unwrap();
    done.try_recv().unwrap();
    let dir = std::env::temp_dir().join(format!("clearpath-exit-{}", sys::random_hex(8).unwrap()));
    sys::ensure_private_dir(&dir).unwrap();
    let log = output::Output::open(&dir.join("core.log")).unwrap();
    let child = Running { gen: 1, pid: None, kill: None, done, since: Instant::now(), log };
    child.stop().await;
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn backoff_doubles_from_one_second_and_caps() {
    let secs: Vec<u64> = (1..=7).map(|n| backoff(n).as_secs()).collect();
    assert_eq!(secs, [1, 2, 4, 8, 16, 32, 32]);
    assert_eq!(backoff(0).as_secs(), 1);
    assert_eq!(
        clean_core_error(
            "time=\"2026-12-09T18:00:00+08:00\" level=info msg=\"Start\"\ntime=\"2026-12-09T18:00:00+08:00\" level=fatal msg=\"Parse config error: invalid proxy\"\n",
            200
        ),
        "Parse config error: invalid proxy"
    );
}

#[tokio::test]
async fn speaks_http_to_controller_with_bearer_secret() {
    let (client, mut server) = tokio::io::duplex(4096);
    let peer = tokio::spawn(async move {
        let mut buf = vec![0u8; 1024];
        let n = server.read(&mut buf).await.unwrap();
        server.write_all(b"HTTP/1.1 204 No Content\r\n\r\n").await.unwrap();
        drop(server);
        String::from_utf8_lossy(&buf[..n]).into_owned()
    });
    let res = http_over(client, "abc", "PUT", "/configs?force=true", r#"{"path":"/var/db/clearpath/config.yaml"}"#).await;
    assert_eq!(res, Ok((204, String::new())));
    let req = peer.await.unwrap();
    assert!(req.starts_with("PUT /configs?force=true HTTP/1.1\r\n"));
    assert!(req.contains("Authorization: Bearer abc\r\n") && req.ends_with("config.yaml\"}"));
}

#[test]
fn read_file_tail_bounds_memory_on_large_logs() {
    let tmp = std::env::temp_dir().join(format!("clearpath-tail-{}.log", std::process::id()));
    std::fs::write(&tmp, format!("{}TAIL-END", "x".repeat(2048))).unwrap();
    let tail = read_file_tail(&tmp, 32);
    let _ = std::fs::remove_file(&tmp);
    assert_eq!(tail.len(), 32);
    assert!(tail.ends_with("TAIL-END"));
}

#[tokio::test]
async fn daemon_exit_is_distinct_from_an_explicit_disconnect_or_repair() {
    let (_actor, mut rx, handle) = supervisor(controller());
    let caller = tokio::spawn(async move {
        handle.exit().await.unwrap();
        handle.stop().await.unwrap();
        handle.restore().await.unwrap();
    });
    for expected in [StopMode::ServiceExit, StopMode::Disable, StopMode::Repair] {
        let Msg::Stop(mode, done) = rx.recv().await.unwrap() else { panic!("expected a stop request") };
        assert!(mode == expected);
        done.send(Vec::new()).unwrap();
    }
    caller.await.unwrap();
}
