//! A single click-through layer for the main window's local traffic plot.
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
pub(crate) struct Line {
    color: u32,
    runs: Vec<Vec<f64>>,
    keys: Vec<[f64; 4]>,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Frame {
    bounds: [f64; 4],
    viewport: [f64; 2],
    mid: f64,
    head: f64,
    shift: f64,
    advance: f64,
    scroll: f64,
    duration: f64,
    lines: [Line; 2],
}

impl Frame {
    fn valid(&self) -> bool {
        let [x, y, w, h] = self.bounds;
        let [vw, vh] = self.viewport;
        let coord = |v: &f64| v.abs() <= 32768.;
        if !(self.bounds.iter().chain(&self.viewport).all(coord)
            && x >= 0.
            && y >= 0.
            && x + w <= vw + 1.
            && y + h <= vh + 1.
            && (8.0..=8192.).contains(&w)
            && (16.0..=4096.).contains(&h)
            && (4.0..=h - 4.).contains(&self.mid)
            && (0.0..=w).contains(&self.head)
            && (0.0..=w - self.head).contains(&self.advance)
            && (0.0..=w).contains(&self.scroll)
            && coord(&self.shift)
            && (100.0..=1500.).contains(&self.duration))
        {
            return false;
        }
        self.lines.iter().all(|line| {
            line.color <= 0xffffff
                && (1..=64).contains(&line.runs.len())
                && line.runs.iter().all(|r| {
                    (2..=1532).contains(&r.len()) && (r.len() - 2) % 6 == 0 && r.iter().all(coord)
                })
                && line.runs.iter().map(Vec::len).sum::<usize>() <= 2048
                && (2..=91).contains(&line.keys.len())
                && line.keys[0][0] == 0.
                && line.keys.last().is_some_and(|key| key[0] == 1.)
                && line.keys.windows(2).all(|pair| pair[0][0] < pair[1][0])
                && line.keys.iter().all(|k| {
                    k.iter().all(coord)
                        && (0.0..=h).contains(&k[1])
                        && (-1.0..=2.).contains(&k[2])
                        && (-1.0..=2.).contains(&k[3])
                })
        })
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) async fn update(_: tauri::WebviewWindow, _: u64, _: Option<Frame>) -> bool {
    false
}

#[cfg(target_os = "macos")]
pub(crate) async fn update(
    window: tauri::WebviewWindow,
    sequence: u64,
    frame: Option<Frame>,
) -> bool {
    unsafe extern "C" {
        fn cp_traffic_update(
            view: *mut std::ffi::c_void,
            sequence: u64,
            bytes: *const u8,
            len: usize,
        ) -> bool;
    }
    // Invalid frames also clear the last native drawing before the SVG takes over.
    let (valid, bytes) = match frame {
        None => (true, Vec::new()),
        Some(value) if value.valid() => match serde_json::to_vec(&value) {
            Ok(data) => (true, data),
            Err(_) => (false, Vec::new()),
        },
        _ => (false, Vec::new()),
    };
    let (send, receive) = tokio::sync::oneshot::channel();
    if window
        .with_webview(move |view| {
            // SAFETY: Tauri supplies its live WKWebView on the main thread. The native
            // function consumes the bounded geometry synchronously and retains no bytes.
            let applied = unsafe {
                cp_traffic_update(view.inner().cast(), sequence, bytes.as_ptr(), bytes.len())
            };
            let _ = send.send(valid && applied);
        })
        .is_err()
    {
        return false;
    }
    receive.await.unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_geometry_requires_bounded_cubics_and_ordered_keys() {
        let mut frame = Frame {
            bounds: [50., 30., 350., 120.],
            viewport: [940., 640.],
            mid: 73.,
            head: 310.,
            shift: -10.,
            advance: 4.,
            scroll: 0.,
            duration: 1000.,
            lines: std::array::from_fn(|_| Line {
                color: 0x112233,
                runs: vec![vec![0., 34., 1., 22., 2., 44., 3., 53.]],
                keys: vec![[0., 34., 0.25, 0.65], [1., 53., 0., 1.]],
            }),
        };
        assert!(frame.valid());
        frame.lines[0].runs[0].pop();
        assert!(!frame.valid());
        frame.lines[0].runs[0].push(53.);
        frame.lines[1].keys[1][0] = 0.;
        assert!(!frame.valid());
        frame.lines[1].keys[1][0] = 1.;
        frame.lines[0].runs[0][2] = f64::INFINITY;
        assert!(!frame.valid());
        frame.lines[0].runs[0][2] = 2.;
        frame.bounds[0] = 800.;
        assert!(!frame.valid());
    }
}
