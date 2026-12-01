use super::parse::{classify_phy_mode, freq_khz_to_channel_and_band, is_dfs_channel, NeighborAp};
use crate::models::WifiRadioInfo;
use std::{
    io,
    ptr::{addr_of, null, null_mut},
};
use windows_sys::{
    core::GUID,
    Win32::{
        Foundation::{ERROR_ACCESS_DENIED, HANDLE},
        NetworkManagement::WiFi::*,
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
    fn scan(&self) -> io::Result<Scan> {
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
            let Some(interface) = interfaces
                .iter()
                .find(|i| i.isState == wlan_interface_state_connected)
            else {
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
            let max_items = total_size
                .saturating_sub(header_size)
                / std::mem::size_of::<WLAN_BSS_ENTRY>().max(1);
            let count = ((*bss.0).dwNumberOfItems as usize).min(max_items);
            let entries = std::slice::from_raw_parts(
                addr_of!((*bss.0).wlanBssEntries).cast::<WLAN_BSS_ENTRY>(),
                count,
            );
            for b in entries {
                let (ch, band) = freq_khz_to_channel_and_band(b.ulChCenterFrequency);
                if b.dot11Bssid == a.dot11Bssid {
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
pub(super) async fn scan() -> Result<Scan, String> {
    tokio::task::spawn_blocking(|| Wlan::open()?.scan())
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
    tokio::time::sleep(std::time::Duration::from_secs(6)).await;
    Ok(())
}
