#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SoundCue {
    Tap = 0,
    On = 1,
    Off = 2,
    Success = 3,
    Error = 4,
}

impl SoundCue {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "tap" => Ok(Self::Tap),
            "on" => Ok(Self::On),
            "off" => Ok(Self::Off),
            "success" => Ok(Self::Success),
            "error" => Ok(Self::Error),
            _ => Err(format!("未知音效标识: {raw}")),
        }
    }
}

#[cfg(any(target_os = "macos", test))]
mod synth {
    use super::SoundCue;
    use std::f64::consts::PI;

    const SAMPLE_RATE: u32 = 44_100;
    const TAIL_SECS: f64 = 0.025;
    const ATTACK_SECS: f64 = 0.002;
    const HIGHPASS_HZ: f64 = 420.0;
    const MIN_ENV: f64 = 0.0001;

    // 玻璃/瓷片的非谐泛音比（自由梁振动模态），与前端 sound.ts 保持一致。
    const PARTIALS: [(f64, f64, f64); 3] = [(1.0, 1.0, 1.0), (2.76, 0.32, 0.55), (5.4, 0.12, 0.3)];

    #[derive(Clone, Copy)]
    struct Note {
        freq: f64,
        at: f64,
        decay: f64,
        gain: f64,
    }

    fn notes_for(cue: SoundCue) -> &'static [Note] {
        const TAP: [Note; 1] = [Note { freq: 2200.0, at: 0.0, decay: 0.085, gain: 0.105 }];
        const ON: [Note; 2] = [
            Note { freq: 1568.0, at: 0.0, decay: 0.1, gain: 0.1 },
            Note { freq: 2349.0, at: 0.05, decay: 0.15, gain: 0.095 },
        ];
        const OFF: [Note; 2] = [
            Note { freq: 2093.0, at: 0.0, decay: 0.09, gain: 0.095 },
            Note { freq: 1397.0, at: 0.05, decay: 0.13, gain: 0.085 },
        ];
        const SUCCESS: [Note; 3] = [
            Note { freq: 1760.0, at: 0.0, decay: 0.17, gain: 0.085 },
            Note { freq: 2217.0, at: 0.06, decay: 0.19, gain: 0.08 },
            Note { freq: 2637.0, at: 0.12, decay: 0.32, gain: 0.09 },
        ];
        const ERROR: [Note; 2] = [
            Note { freq: 784.0, at: 0.0, decay: 0.11, gain: 0.1 },
            Note { freq: 622.0, at: 0.08, decay: 0.17, gain: 0.1 },
        ];
        match cue {
            SoundCue::Tap => &TAP,
            SoundCue::On => &ON,
            SoundCue::Off => &OFF,
            SoundCue::Success => &SUCCESS,
            SoundCue::Error => &ERROR,
        }
    }

    pub(super) fn synthesize_wav(cue: SoundCue) -> Vec<u8> {
        let notes = notes_for(cue);
        let total_secs = notes
            .iter()
            .map(|n| n.at + n.decay)
            .fold(0.0_f64, f64::max)
            + TAIL_SECS;
        let sr = f64::from(SAMPLE_RATE);
        let len = (total_secs * sr).ceil() as usize;
        let mut mix = vec![0.0_f64; len];

        for note in notes {
            for (ratio, amp, decay_scale) in PARTIALS {
                let freq = note.freq * ratio;
                if freq >= sr * 0.5 {
                    continue;
                }
                let peak = note.gain * amp;
                let dur = (note.decay * decay_scale).max(ATTACK_SECS + 0.001);
                let start_idx = (note.at * sr).floor() as usize;
                let end_idx = ((note.at + dur) * sr).ceil().min(len as f64) as usize;
                let attack_ratio = peak / MIN_ENV;
                let decay_ratio = MIN_ENV / peak;
                let decay_span = (dur - ATTACK_SECS).max(0.001);
                let omega = 2.0 * PI * freq;

                for (i, sample) in mix.iter_mut().enumerate().take(end_idx).skip(start_idx) {
                    let local_t = (i as f64 / sr) - note.at;
                    if local_t < 0.0 || local_t > dur {
                        continue;
                    }
                    let env = if local_t <= ATTACK_SECS {
                        MIN_ENV * attack_ratio.powf(local_t / ATTACK_SECS)
                    } else {
                        peak * decay_ratio.powf((local_t - ATTACK_SECS) / decay_span)
                    };
                    *sample += (omega * local_t).sin() * env;
                }
            }
        }

        // 420 Hz 一阶高通滤波 + 末尾 5ms 归零淡出，杜绝低频嗡声与尾音爆点。
        let dt = 1.0 / sr;
        let rc = 1.0 / (2.0 * PI * HIGHPASS_HZ);
        let alpha = rc / (rc + dt);
        let fade_samples = (0.005 * sr) as usize;
        let mut prev_x = 0.0_f64;
        let mut prev_y = 0.0_f64;
        let mut pcm = Vec::with_capacity(len);
        for (i, &x) in mix.iter().enumerate() {
            let y = alpha * (prev_y + x - prev_x);
            prev_x = x;
            prev_y = y;
            let tail = if i + fade_samples >= len && fade_samples > 0 {
                (len - i) as f64 / fade_samples as f64
            } else {
                1.0
            };
            let scaled = (y * tail).clamp(-0.98, 0.98);
            pcm.push((scaled * f64::from(i16::MAX)).round() as i16);
        }

        encode_pcm_wav(&pcm, SAMPLE_RATE)
    }

    fn encode_pcm_wav(samples: &[i16], sample_rate: u32) -> Vec<u8> {
        let data_bytes = (samples.len() * 2) as u32;
        let riff_size = 36u32.saturating_add(data_bytes);
        let byte_rate = sample_rate.saturating_mul(2);
        let mut out = Vec::with_capacity(44 + samples.len() * 2);
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&riff_size.to_le_bytes());
        out.extend_from_slice(b"WAVE");
        out.extend_from_slice(b"fmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&sample_rate.to_le_bytes());
        out.extend_from_slice(&byte_rate.to_le_bytes());
        out.extend_from_slice(&2u16.to_le_bytes());
        out.extend_from_slice(&16u16.to_le_bytes());
        out.extend_from_slice(b"data");
        out.extend_from_slice(&data_bytes.to_le_bytes());
        for &s in samples {
            out.extend_from_slice(&s.to_le_bytes());
        }
        out
    }
}

#[cfg(target_os = "macos")]
fn cached_wav(cue: SoundCue) -> &'static [u8] {
    use std::sync::OnceLock;
    static CACHE: OnceLock<[Vec<u8>; 5]> = OnceLock::new();
    let all = CACHE.get_or_init(|| {
        [
            synth::synthesize_wav(SoundCue::Tap),
            synth::synthesize_wav(SoundCue::On),
            synth::synthesize_wav(SoundCue::Off),
            synth::synthesize_wav(SoundCue::Success),
            synth::synthesize_wav(SoundCue::Error),
        ]
    });
    &all[cue as usize]
}

#[cfg(target_os = "macos")]
fn play_macos_wav(wav: &'static [u8]) {
    use objc2::rc::Retained;
    use objc2::AnyThread;
    use objc2_app_kit::NSSound;
    use objc2_foundation::NSData;
    use std::cell::RefCell;

    const RING_SIZE: usize = 6;
    thread_local! {
        static RING: RefCell<([Option<Retained<NSSound>>; RING_SIZE], usize)> =
            const { RefCell::new(([const { None }; RING_SIZE], 0)) };
    }

    let data = NSData::with_bytes(wav);
    let Some(sound) = NSSound::initWithData(NSSound::alloc(), &data) else {
        return;
    };
    if sound.play() {
        RING.with(|cell| {
            let mut guard = cell.borrow_mut();
            let idx = guard.1;
            if let Some(prev) = guard.0[idx].take() {
                if prev.isPlaying() {
                    let _ = prev.stop();
                }
            }
            guard.0[idx] = Some(sound);
            guard.1 = (idx + 1) % RING_SIZE;
        });
    }
}

pub fn play(app: &tauri::AppHandle, cue: &str) -> Result<bool, String> {
    let parsed = SoundCue::parse(cue)?;
    #[cfg(target_os = "macos")]
    {
        let wav = cached_wav(parsed);
        let _ = app.run_on_main_thread(move || play_macos_wav(wav));
        Ok(true)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, parsed);
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn synthesizes_valid_non_silent_wav_for_all_cues() {
        for name in ["tap", "on", "off", "success", "error"] {
            let cue = SoundCue::parse(name).unwrap();
            let wav = synth::synthesize_wav(cue);
            assert_eq!(&wav[0..4], b"RIFF");
            assert_eq!(&wav[8..12], b"WAVE");
            assert_eq!(&wav[36..40], b"data");
            assert!(wav.len() > 4000, "{name} wav too short");
            let peak = wav[44..]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|c| i16::from_le_bytes(*c).unsigned_abs())
                .max()
                .unwrap_or(0);
            assert!(peak > 1500 && peak < 32_000, "{name} unexpected peak {peak}");
            #[cfg(target_os = "macos")]
            {
                use objc2::AnyThread;
                use objc2_app_kit::NSSound;
                use objc2_foundation::NSData;
                let data = NSData::with_bytes(&wav);
                assert!(
                    NSSound::initWithData(NSSound::alloc(), &data).is_some(),
                    "AppKit NSSound failed to decode synthesized WAV for {name}"
                );
            }
        }
        assert!(SoundCue::parse("unknown").is_err());
    }
}
