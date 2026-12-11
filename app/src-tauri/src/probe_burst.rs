use std::time::{Duration, Instant};
use tokio::net::TcpStream;

const RTT_BURST: usize = 3;
const STAGGER_MS: u64 = 80;

/// 错峰发起一组握手、取最先成功者：既避开单次 SYN 丢失被 1s RTO 放大，
/// 也避免同毫秒并发的 3 个 SYN 共同命中 Wi-Fi/蜂窝单次射频调度卡顿。
pub(crate) async fn first_ok<F>(make: impl Fn() -> F) -> Option<f64>
where
    F: std::future::Future<Output = Option<f64>> + Send + 'static,
{
    first_ok_staggered(Duration::from_millis(STAGGER_MS), make).await
}

async fn first_ok_staggered<F>(stagger: Duration, make: impl Fn() -> F) -> Option<f64>
where
    F: std::future::Future<Output = Option<f64>> + Send + 'static,
{
    let mut set = tokio::task::JoinSet::new();
    for i in 0..RTT_BURST {
        let fut = make();
        let delay = stagger.saturating_mul(i as u32);
        set.spawn(async move {
            if !delay.is_zero() {
                tokio::time::sleep(delay).await;
            }
            fut.await
        });
    }
    while let Some(res) = set.join_next().await {
        if let Ok(Some(ms)) = res {
            return Some(ms);
        }
    }
    None
}

async fn tcping_once(host: String, port: u16) -> Option<f64> {
    let start = Instant::now();
    match tokio::time::timeout(Duration::from_secs(3), TcpStream::connect((host.as_str(), port))).await {
        Ok(Ok(_stream)) => Some((start.elapsed().as_secs_f64() * 1000.0 * 10.0).round() / 10.0),
        _ => None,
    }
}

pub async fn tcping(host: &str, port: u16) -> Option<f64> {
    first_ok(|| tcping_once(host.to_string(), port)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn burst_returns_fastest_success_and_only_fails_when_all_fail() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let n = std::sync::Arc::new(AtomicUsize::new(0));
        let got = first_ok(|| {
            let i = n.fetch_add(1, Ordering::SeqCst);
            async move {
                let (delay, out) = match i {
                    0 => (400, Some(1200.0)),
                    1 => (10, None),
                    _ => (60, Some(210.0)),
                };
                tokio::time::sleep(Duration::from_millis(delay)).await;
                out
            }
        })
        .await;
        assert_eq!(got, Some(210.0), "SYN 重传的慢样本不应胜出");
        assert_eq!(first_ok(|| async { None }).await, None);

        let started = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let t0 = Instant::now();
        let s2 = std::sync::Arc::clone(&started);
        let winner = first_ok_staggered(Duration::from_millis(40), || {
            let s = std::sync::Arc::clone(&s2);
            async move {
                let idx = {
                    let mut g = s.lock().unwrap();
                    g.push(t0.elapsed());
                    g.len() - 1
                };
                if idx == 0 {
                    tokio::time::sleep(Duration::from_millis(260)).await;
                    Some(260.0)
                } else {
                    tokio::time::sleep(Duration::from_millis(30)).await;
                    Some(30.0)
                }
            }
        })
        .await;
        assert_eq!(winner, Some(30.0), "错峰探针应避开首波卡顿且不把错峰等待算入 RTT");
        assert!(started.lock().unwrap().get(1).is_some_and(|d| *d >= Duration::from_millis(35)));
    }
}
