use super::parse::round1;
use crate::models::BufferbloatStats;

fn median(samples: &mut [f64]) -> Option<f64> {
    if samples.is_empty() {
        return None;
    }
    samples.sort_by(f64::total_cmp);
    Some((samples[(samples.len() - 1) / 2] + samples[samples.len() / 2]) / 2.)
}
fn compute_bufferbloat_stats(
    idle: &mut [f64],
    loaded: &mut [f64],
    down: f64,
    up: Option<f64>,
    interface_name: Option<String>,
) -> Option<BufferbloatStats> {
    let latency = median(loaded)?;
    if latency <= 0. {
        return None;
    }
    let rpm = (60000. / latency).round() as u32;
    Some(BufferbloatStats {
        downlink_mbps: Some(round1(down)),
        uplink_mbps: up.map(round1),
        idle_latency_ms: Some(round1(median(idle)?)),
        loaded_latency_ms: Some(round1(latency)),
        rpm: Some(rpm),
        responsiveness_grade: Some(
            match rpm {
                800.. => "High",
                300.. => "Medium",
                _ => "Low",
            }
            .into(),
        ),
        interface_name,
        test_endpoint: Some("speed.cloudflare.com".into()),
    })
}

#[cfg(windows)]
pub use engine::run_cloudflare_bufferbloat_probe;
#[cfg(windows)]
mod engine {
    use super::*;
    use reqwest::Client;
    use std::{
        sync::{
            atomic::{AtomicU64, Ordering},
            Arc,
        },
        time::Duration,
    };
    use tokio::{
        task::JoinSet,
        time::{sleep, timeout, Instant},
    };
    const IDLE: &str = "https://speed.cloudflare.com/__down?bytes=0";
    async fn probe(client: &Client) -> Option<f64> {
        let start = Instant::now();
        client
            .head(IDLE)
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?;
        Some(start.elapsed().as_secs_f64() * 1000.)
    }
    async fn phase(client: &Client, upload: bool, loaded: &mut Vec<f64>) -> Option<f64> {
        let count = Arc::new(AtomicU64::new(0));
        let mut tasks = JoinSet::new();
        let start = Instant::now();
        let deadline = Duration::from_secs(if upload { 6 } else { 8 });
        let upload_chunk = upload.then(|| bytes::Bytes::from(vec![0u8; 512_000]));
        for _ in 0..if upload { 2 } else { 4 } {
            let client = client.clone();
            let count = Arc::clone(&count);
            let chunk = upload_chunk.clone();
            tasks.spawn(async move {
                if let Some(payload) = chunk {
                    for _ in 0..8 {
                        client
                            .post("https://speed.cloudflare.com/__up")
                            .body(payload.slice(..))
                            .send()
                            .await?
                            .error_for_status()?;
                        count.fetch_add(payload.len() as u64, Ordering::Relaxed);
                    }
                } else {
                    let mut response = client
                        .get("https://speed.cloudflare.com/__down?bytes=10000000")
                        .send()
                        .await?
                        .error_for_status()?;
                    let mut remaining = 10_000_000;
                    while remaining > 0 {
                        let Some(chunk) = response.chunk().await? else {
                            break;
                        };
                        let n = remaining.min(chunk.len());
                        count.fetch_add(n as u64, Ordering::Relaxed);
                        remaining -= n;
                    }
                }
                Ok::<_, reqwest::Error>(())
            });
        }
        let sample = async {
            loop {
                let tick = Instant::now();
                if let Ok(Some(ms)) = timeout(Duration::from_secs(3), probe(client)).await {
                    loaded.push(ms);
                }
                tokio::time::sleep_until(tick + Duration::from_millis(250)).await;
            }
        };
        tokio::select! {
            _ = sleep(deadline) => {},
            _ = async { while tasks.join_next().await.is_some() {} } => {},
            _ = sample => {},
        }
        let elapsed = start.elapsed().as_secs_f64().max(0.001);
        tasks.shutdown().await;
        let bytes = count.load(Ordering::Relaxed);
        (bytes > 0).then(|| bytes as f64 * 8. / 1e6 / elapsed)
    }
    pub async fn run_cloudflare_bufferbloat_probe(
        interface_name: Option<String>,
    ) -> Option<BufferbloatStats> {
        let client = Client::builder()
            .timeout(Duration::from_secs(8))
            .connect_timeout(Duration::from_secs(3))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .ok()?;
        let mut idle = Vec::new();
        let mut loaded = Vec::new();
        for _ in 0..6 {
            if let Ok(Some(ms)) = timeout(Duration::from_secs(3), probe(&client)).await {
                idle.push(ms);
            }
        }
        let down = phase(&client, false, &mut loaded).await?;
        let up = phase(&client, true, &mut loaded).await;
        compute_bufferbloat_stats(&mut idle, &mut loaded, down, up, interface_name)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn grades_use_loaded_median() {
        let stats =
            compute_bufferbloat_stats(&mut [4., 6.], &mut [130., 70., 100.], 80., Some(32.), None)
                .unwrap();
        assert_eq!(stats.idle_latency_ms, Some(5.));
        assert_eq!(stats.uplink_mbps, Some(32.));
        assert_eq!(stats.rpm, Some(600));
        assert_eq!(stats.responsiveness_grade.as_deref(), Some("Medium"));
        assert!(compute_bufferbloat_stats(&mut [], &mut [], 0., None, None).is_none());
    }
}
