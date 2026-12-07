use super::parse::{
    classify_phy_mode, freq_khz_to_channel_and_band, is_dfs_channel, parse_bss_ie_channel_width,
    NeighborAp,
};
use crate::models::WifiRadioInfo;
use std::{
    ffi::c_void,
    io,
    ptr::{addr_of, null, null_mut},
    sync::{Condvar, Mutex},
    time::{Duration, Instant},
};
use windows_sys::{
    core::GUID,
    Win32::{
        Foundation::{ERROR_ACCESS_DENIED, HANDLE},
        NetworkManagement::{
            IpHelper::{ConvertInterfaceGuidToLuid, ConvertInterfaceLuidToIndex},
            Ndis::NET_LUID_LH,
            WiFi::*,
        },
    },
};

pub(super) struct Profile {
    guid: GUID,
    name: [u16; 256],
}
#[derive(Default)]
pub(super) struct Scan {
    pub radio: WifiRadioInfo,
    pub neighbors: Vec<NeighborAp>,
    pub profile: Option<Profile>,
    pub denied: bool,
}
/// Drivers must finish an active scan within 4 s (WLAN spec), so never wait longer than that.
const SCAN_WAIT: Duration = Duration::from_secs(4);
/// Scan-complete/-fail notification generation counter. Static (not a callback context) so a
/// late ACM callback can never touch freed memory.
static SCAN_DONE: (Mutex<std::collections::BTreeMap<u128, u64>>, Condvar) = (
    Mutex::new(std::collections::BTreeMap::new()),
    Condvar::new(),
);

fn guid_key(guid: &GUID) -> u128 {
    (u128::from(guid.data1) << 96)
        | (u128::from(guid.data2) << 80)
        | (u128::from(guid.data3) << 64)
        | u128::from(u64::from_be_bytes(guid.data4))
}

unsafe extern "system" fn on_acm_notification(data: *mut L2_NOTIFICATION_DATA, _ctx: *mut c_void) {
    if data.is_null() || (*data).NotificationSource != WLAN_NOTIFICATION_SOURCE_ACM {
        return;
    }
    let code = (*data).NotificationCode;
    if code == wlan_notification_acm_scan_complete as u32
        || code == wlan_notification_acm_scan_fail as u32
    {
        if let Ok(mut generation) = SCAN_DONE.0.lock() {
            let count = generation
                .entry(guid_key(&(*data).InterfaceGuid))
                .or_default();
            *count = count.wrapping_add(1);
            SCAN_DONE.1.notify_all();
        }
    }
}

struct Wlan(HANDLE);
impl Drop for Wlan {
    fn drop(&mut self) {
        unsafe {
            WlanCloseHandle(self.0, null());
        }
    }
}
struct Memory<T>(*mut T);
impl<T> Drop for Memory<T> {
    fn drop(&mut self) {
        unsafe {
            WlanFreeMemory(self.0.cast());
        }
    }
}
fn status(code: u32) -> io::Result<()> {
    if code == 0 {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(code as i32))
    }
}
impl Wlan {
    fn open() -> io::Result<Self> {
        let mut handle = null_mut();
        let mut version = 0;
        unsafe {
            status(WlanOpenHandle(2, null(), &mut version, &mut handle))?;
        }
        Ok(Self(handle))
    }
    /// Triggers a fresh active scan and waits (bounded) for it, so neighbor/channel data is not
    /// the OS's possibly minute-old cached BSS list. Best effort: on any failure the cache is used.
    unsafe fn active_scan(&self, guid: &GUID) {
        let key = guid_key(guid);
        let start_gen = SCAN_DONE
            .0
            .lock()
            .ok()
            .and_then(|g| g.get(&key).copied())
            .unwrap_or(0);
        let registered = WlanRegisterNotification(
            self.0,
            WLAN_NOTIFICATION_SOURCE_ACM,
            1,
            Some(on_acm_notification),
            null(),
            null(),
            null_mut(),
        ) == 0;
        if WlanScan(self.0, guid, null(), null(), null()) == 0 {
            let deadline = Instant::now() + SCAN_WAIT;
            if let Ok(mut generation) = SCAN_DONE.0.lock() {
                while registered && generation.get(&key).copied().unwrap_or(0) == start_gen {
                    let left = deadline.saturating_duration_since(Instant::now());
                    if left.is_zero() {
                        break;
                    }
                    match SCAN_DONE.1.wait_timeout(generation, left) {
                        Ok((g, _)) => generation = g,
                        Err(_) => break,
                    }
                }
            }
            if !registered {
                std::thread::sleep(SCAN_WAIT);
            }
        }
        if registered {
            WlanRegisterNotification(
                self.0,
                WLAN_NOTIFICATION_SOURCE_NONE,
                1,
                None,
                null(),
                null(),
                null_mut(),
            );
        }
    }
    unsafe fn query<T: Copy>(&self, guid: &GUID, opcode: WLAN_INTF_OPCODE) -> io::Result<T> {
        let mut p = null_mut();
        let mut size = 0;
        status(WlanQueryInterface(
            self.0,
            guid,
            opcode,
            null(),
            &mut size,
            &mut p,
            null_mut(),
        ))?;
        let memory = Memory(p.cast::<T>());
        if (size as usize) < std::mem::size_of::<T>() || p.is_null() {
            return Err(io::Error::other("invalid WLAN response"));
        }
        Ok(*memory.0)
    }
    fn scan(&self, refresh: bool, route_index: Option<u32>) -> io::Result<Scan> {
        let mut scan = Scan {
            radio: WifiRadioInfo {
                band: "unknown".into(),
                ..Default::default()
            },
            ..Default::default()
        };
        unsafe {
            let mut p = null_mut();
            status(WlanEnumInterfaces(self.0, null(), &mut p))?;
            if p.is_null() {
                return Ok(scan);
            }
            let list = Memory(p);
            let interfaces = std::slice::from_raw_parts(
                addr_of!((*list.0).InterfaceInfo).cast::<WLAN_INTERFACE_INFO>(),
                (*list.0).dwNumberOfItems as usize,
            );
            let Some(interface) = interfaces.iter().find(|i| {
                i.isState == wlan_interface_state_connected
                    && route_index.is_none_or(|expected| {
                        let mut luid = NET_LUID_LH { Value: 0 };
                        let mut index = 0;
                        ConvertInterfaceGuidToLuid(&i.InterfaceGuid, &mut luid) == 0
                            && ConvertInterfaceLuidToIndex(&luid, &mut index) == 0
                            && index == expected
                    })
            }) else {
                return Ok(scan);
            };
            let guid = &interface.InterfaceGuid;
            let desc = &interface.strInterfaceDescription;
            scan.radio.interface = String::from_utf16_lossy(
                &desc[..desc.iter().position(|c| *c == 0).unwrap_or(desc.len())],
            );
            scan.radio.connected = true;
            let conn = match self
                .query::<WLAN_CONNECTION_ATTRIBUTES>(guid, wlan_intf_opcode_current_connection)
            {
                Ok(c) => c,
                Err(e) if e.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => {
                    scan.denied = true;
                    return Ok(scan);
                }
                Err(e) => return Err(e),
            };
            let a = conn.wlanAssociationAttributes;
            scan.profile = Some(Profile {
                guid: *guid,
                name: conn.strProfileName,
            });
            scan.radio.phy_mode = Some(classify_phy_mode(a.dot11PhyType as u32).into());
            scan.radio.tx_rate_mbps = Some(f64::from(a.ulTxRate) / 1000.);
            scan.radio.rx_rate_mbps = Some(f64::from(a.ulRxRate) / 1000.);
            scan.radio.signal_quality = Some(a.wlanSignalQuality);
            let fallback_rssi = (a.wlanSignalQuality as i32 / 2) - 100;
            scan.radio.rssi_dbm = self
                .query::<i32>(guid, wlan_intf_opcode_rssi)
                .ok()
                .or(Some(fallback_rssi));
            scan.radio.noise_dbm = Some(-95);
            scan.radio.snr_db = scan.radio.rssi_dbm.map(|r| (r + 95).max(0));
            scan.radio.channel = self
                .query::<u32>(guid, wlan_intf_opcode_channel_number)
                .ok();
            if let Some(ch) = scan.radio.channel {
                let fallback_band = if (1..=14).contains(&ch) {
                    "2.4GHz"
                } else if (36..=177).contains(&ch) {
                    "5GHz"
                } else {
                    "unknown"
                };
                scan.radio.band = fallback_band.into();
                scan.radio.is_dfs = is_dfs_channel(fallback_band, Some(ch));
            }
            if refresh {
                self.active_scan(guid);
            }
            let mut p = null_mut();
            let code =
                WlanGetNetworkBssList(self.0, guid, null(), dot11_BSS_type_any, 0, null(), &mut p);
            if code == ERROR_ACCESS_DENIED {
                scan.denied = true;
                return Ok(scan);
            }
            status(code)?;
            if p.is_null() {
                return Ok(scan);
            }
            let bss = Memory(p);
            let total_size = (*bss.0).dwTotalSize as usize;
            let header_size = std::mem::size_of::<WLAN_BSS_LIST>()
                .saturating_sub(std::mem::size_of::<WLAN_BSS_ENTRY>());
            let max_items = total_size.saturating_sub(header_size)
                / std::mem::size_of::<WLAN_BSS_ENTRY>().max(1);
            let count = ((*bss.0).dwNumberOfItems as usize).min(max_items);
            let entries = std::slice::from_raw_parts(
                addr_of!((*bss.0).wlanBssEntries).cast::<WLAN_BSS_ENTRY>(),
                count,
            );
            for b in entries {
                let (ch, band) = freq_khz_to_channel_and_band(b.ulChCenterFrequency);
                if b.dot11Bssid == a.dot11Bssid {
                    let list_start = bss.0.cast::<u8>();
                    let entry_ptr = (b as *const WLAN_BSS_ENTRY).cast::<u8>();
                    let entry_offset = entry_ptr.addr() - list_start.addr();
                    let size = b.ulIeSize as usize;
                    if let Some(start) =
                        entry_offset
                            .checked_add(b.ulIeOffset as usize)
                            .filter(|&s| {
                                s >= header_size + std::mem::size_of_val(entries)
                                    && s <= total_size
                                    && size <= total_size - s
                            })
                    {
                        let ies = std::slice::from_raw_parts(list_start.add(start), size);
                        if let Some(width) = parse_bss_ie_channel_width(ies) {
                            scan.radio.channel_width_mhz = Some(width);
                        }
                    }
                    if ch.is_some() {
                        scan.radio.channel = ch;
                    }
                    if band != "unknown" {
                        scan.radio.band = band.into();
                        scan.radio.is_dfs = is_dfs_channel(band, scan.radio.channel);
                    }
                    scan.radio.rssi_dbm = Some(b.lRssi);
                    scan.radio.noise_dbm = Some(-95);
                    scan.radio.snr_db = Some((b.lRssi + 95).max(0));
                } else if let Some(channel) = ch {
                    scan.neighbors.push(NeighborAp {
                        channel,
                        band: band.into(),
                        rssi_dbm: Some(b.lRssi),
                    });
                }
            }
        }
        Ok(scan)
    }
}
/// `refresh = true` runs an active scan first (diagnostics); `false` reads the cached list.
pub(super) async fn scan(refresh: bool, route_index: Option<u32>) -> Result<Scan, String> {
    tokio::task::spawn_blocking(move || Wlan::open()?.scan(refresh, route_index))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
pub(super) async fn cycle(profile: Profile) -> Result<(), String> {
    tokio::task::spawn_blocking(move || -> io::Result<()> {
        let wlan = Wlan::open()?;
        if profile.name[0] == 0 || !profile.name.contains(&0) {
            return Err(io::Error::other("无可用 WLAN 配置"));
        }
        unsafe {
            status(WlanDisconnect(wlan.0, &profile.guid, null()))?;
        }
        std::thread::sleep(std::time::Duration::from_secs(2));
        let params = WLAN_CONNECTION_PARAMETERS {
            wlanConnectionMode: wlan_connection_mode_profile,
            strProfile: profile.name.as_ptr(),
            dot11BssType: dot11_BSS_type_any,
            pDot11Ssid: null_mut(),
            pDesiredBssidList: null_mut(),
            dwFlags: 0,
        };
        unsafe { status(WlanConnect(wlan.0, &profile.guid, &params, null())) }
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    Ok(())
}
