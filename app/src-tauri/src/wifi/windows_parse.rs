use super::parse::round1;
use crate::{models::PingHopStats, platform::uplink::is_virtual_tunnel_adapter};

pub fn classify_phy_mode(phy: u32) -> &'static str {
    match phy {
        7 => "802.11n (Wi-Fi 4)",
        8 => "802.11ac (Wi-Fi 5)",
        10 => "802.11ax (Wi-Fi 6)",
        11 => "802.11be (Wi-Fi 7)",
        _ => "unknown",
    }
}
pub fn freq_khz_to_channel_and_band(khz: u32) -> (Option<u32>, &'static str) {
    let (base, band) = match khz {
        2_484_000 => return (Some(14), "2.4GHz"),
        2_412_000..=2_472_000 => (2_407_000, "2.4GHz"),
        4_910_000..=4_980_000 => (4_000_000, "5GHz"),
        5_005_000..=5_895_000 => (5_000_000, "5GHz"),
        5_935_000 => return (Some(2), "6GHz"),
        5_955_000..=7_115_000 => (5_950_000, "6GHz"),
        _ => return (None, "unknown"),
    };
    if (khz - base).is_multiple_of(5000) {
        (Some((khz - base) / 5000), band)
    } else {
        (None, "unknown")
    }
}

pub fn parse_bss_ie_channel_width(mut ies: &[u8]) -> Option<u32> {
    let mut widest = None;
    while let [id, len, rest @ ..] = ies {
        let Some((body, next)) = rest.split_at_checked(usize::from(*len)) else {
            break;
        };
        ies = next;
        let width = match (id, body) {
            (61, [_, flags, ..]) => {
                if flags & 4 != 0 {
                    40
                } else {
                    20
                }
            }
            (192, [1, center, other, ..]) if *other != 0 && other.abs_diff(*center) == 8 => 160,
            (192, [1, _, _, ..]) => 80,
            (192, [2 | 3, _, _, ..]) => 160,
            (255, [36, _, flags, present, _, _, _, optional @ ..]) if present & 2 != 0 => {
                let offset = 3 * usize::from(flags & 0x40 != 0) + usize::from(flags & 0x80 != 0);
                let Some([_, control, _, _, _, ..]) = optional.get(offset..) else {
                    continue;
                };
                20 << (control & 3)
            }
            (255, [106, flags, _, _, _, _, control, _, _, _, ..])
                if flags & 1 != 0 && control & 7 <= 4 =>
            {
                20 << (control & 7)
            }
            _ => continue,
        };
        widest = widest.max(Some(width));
    }
    widest
}

pub fn rank_windows_adapters(adapters: &[(String, u32, bool, bool)]) -> (Vec<String>, Option<u32>) {
    let mut physical: Vec<_> = adapters
        .iter()
        .filter(|(name, _, _, virtual_)| !virtual_ && !is_virtual_tunnel_adapter(name, ""))
        .collect();
    physical.sort_by_key(|(name, metric, _, _)| (*metric, name));
    let rank = physical.iter().position(|a| a.2).map(|i| i as u32 + 1);
    (physical.into_iter().map(|a| &a.0).cloned().collect(), rank)
}

pub fn parse_windows_ping_output(
    key: &str,
    label: &str,
    target: &str,
    text: &str,
    sent: u32,
) -> PingHopStats {
    let times: Vec<f64> = text
        .lines()
        .filter(|l| l.to_ascii_lowercase().contains("ttl="))
        .filter_map(|line| {
            let lower = line.to_ascii_lowercase();
            let before_ttl = lower.split("ttl=").next()?.trim_end();
            // "ms" (most locales) or "мс" (ru-RU); FR inserts a space before the unit.
            let unit_pos = before_ttl.rfind("ms").or_else(|| before_ttl.rfind("мс"))?;
            let prefix = before_ttl[..unit_pos].trim_end();
            let i = prefix.rfind(['=', '<'])?;
            if prefix.as_bytes()[i] == b'<' {
                Some(0.5)
            } else {
                prefix[i + 1..].trim().parse().ok()
            }
        })
        .take(sent as usize)
        .collect();
    let received = times.len() as u32;
    let avg = (received > 0).then(|| times.iter().sum::<f64>() / f64::from(received));
    PingHopStats {
        key: key.into(),
        label: label.into(),
        target: target.into(),
        sent,
        received,
        loss_pct: round1(100. * f64::from(sent - received) / f64::from(sent.max(1))),
        min_ms: times.iter().copied().reduce(f64::min).map(round1),
        max_ms: times.iter().copied().reduce(f64::max).map(round1),
        avg_ms: avg.map(round1),
        jitter_ms: avg.map(|a| {
            round1(
                (times.iter().map(|v| (v - a).powi(2)).sum::<f64>() / f64::from(received)).sqrt(),
            )
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bss_operating_widths() {
        for (ies, width) in [
            (&[61, 2, 1, 0][..], 20),
            (&[61, 2, 1, 4], 40),
            (&[192, 3, 1, 42, 0, 61, 2, 36, 4], 80),
            (&[192, 3, 2, 50, 0], 160),
            (&[61, 2, 36, 4, 192, 3, 1, 42, 50], 160),
            (
                &[255, 16, 36, 0, 0xc0, 2, 0, 0, 0, 0, 0, 0, 0, 5, 3, 0, 0, 0],
                160,
            ),
            (&[255, 10, 106, 1, 0, 0, 0, 0, 4, 0, 0, 0], 320),
        ] {
            assert_eq!(parse_bss_ie_channel_width(ies), Some(width));
        }
    }

    #[test]
    fn incomplete_or_unknown_operations_do_not_supply_a_width() {
        for ies in [
            &[61][..],
            &[61, 2, 1],
            &[192, 2, 2, 50],
            &[0, 0],
            &[255, 7, 36, 0, 0xc0, 2, 0, 0, 0],
            &[255, 10, 106, 1, 0, 0, 0, 0, 7, 0, 0, 0],
        ] {
            assert_eq!(parse_bss_ie_channel_width(ies), None);
        }
        assert_eq!(
            parse_bss_ie_channel_width(&[61, 2, 1, 4, 192, 255]),
            Some(40)
        );
    }
    #[test]
    fn radio_mapping() {
        for (f, c, b) in [
            (2484000, 14, "2.4GHz"),
            (5180000, 36, "5GHz"),
            (5935000, 2, "6GHz"),
            (7115000, 233, "6GHz"),
        ] {
            assert_eq!(freq_khz_to_channel_and_band(f), (Some(c), b));
        }
        assert_eq!(freq_khz_to_channel_and_band(5180001).0, None);
        assert!(classify_phy_mode(11).contains("Wi-Fi 7"));
    }
    #[test]
    fn locale_independent_replies() {
        let output = "来自 ams.host 的回复: 字节=32 时间<1ms TTL=64\nReply from ams.host: bytes=32 time=4ms TTL=64\nLost = 1";
        let h = parse_windows_ping_output("gw", "router", "ams.host", output, 3);
        assert_eq!(
            (h.received, h.min_ms, h.max_ms, h.loss_pct),
            (2, Some(0.5), Some(4.), 33.3)
        );
    }
    #[test]
    fn french_japanese_russian_replies() {
        let output = "Réponse de 1.1.1.1 : octets=32 temps=12 ms TTL=57\n\
            1.1.1.1 からの応答: バイト数 =32 時間 =14ms TTL=57\n\
            Ответ от 1.1.1.1: число байт=32 время=16мс TTL=57";
        let h = parse_windows_ping_output("intl", "海外", "1.1.1.1", output, 3);
        assert_eq!((h.received, h.min_ms, h.max_ms), (3, Some(12.), Some(16.)));
    }
    #[test]
    fn physical_metric_order() {
        let (_, rank) = rank_windows_adapters(&[
            ("WLAN".into(), 10, true, false),
            ("Wintun".into(), 1, false, false),
            ("Ethernet".into(), 5, false, false),
        ]);
        assert_eq!(rank, Some(2));
    }
}
