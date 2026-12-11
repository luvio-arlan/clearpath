use std::time::{Duration, Instant};
use tokio::net::TcpStream;

const RTT_BURST: usize = 3;

/// 并发发起一组握手、取最先成功者：单次 SYN 丢失会被 1s 初始 RTO 放大成「1000+ms 延迟」，
/// 也会让相邻样本差值（抖动）虚高；整组都失败才算丢包。
pub(crate) async fn first_ok<F>(make: impl Fn() -> F) -> Option<f64>
where
    F: std::future::Future<Output = Option<f64>> + Send + 'static,
{
    let mut set = tokio::task::JoinSet::new();
    for _ in 0..RTT_BURST {
        set.spawn(make());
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
    }
}
