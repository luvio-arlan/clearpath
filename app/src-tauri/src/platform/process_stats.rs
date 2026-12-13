//! 当前进程累计 CPU 时间与常驻内存，供 `--smoke` 冒烟模式测量空闲开销。只统计主进程，不含 WebView 子进程。

use std::time::Duration;

#[derive(Debug, Clone, Copy)]
pub struct Sample {
    pub cpu: Duration,
    pub resident_bytes: u64,
}

#[cfg(unix)]
fn cpu_time() -> Option<Duration> {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::zeroed();
    // SAFETY: getrusage fills the whole struct on success; we only read it when it returns 0.
    if unsafe { libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()) } != 0 {
        return None;
    }
    // SAFETY: initialised by the successful getrusage call above.
    let usage = unsafe { usage.assume_init() };
    let tv = |t: libc::timeval| Duration::from_secs(u64::try_from(t.tv_sec).unwrap_or(0)) + Duration::from_micros(u64::try_from(t.tv_usec).unwrap_or(0));
    Some(tv(usage.ru_utime) + tv(usage.ru_stime))
}

#[cfg(target_os = "macos")]
fn resident_bytes() -> Option<u64> {
    let mut info = std::mem::MaybeUninit::<libc::rusage_info_v2>::zeroed();
    // SAFETY: RUSAGE_INFO_V2 matches the rusage_info_v2 buffer we pass; the kernel writes at most its size.
    let rc = unsafe { libc::proc_pid_rusage(libc::getpid(), libc::RUSAGE_INFO_V2, info.as_mut_ptr().cast()) };
    if rc != 0 {
        return None;
    }
    // SAFETY: initialised by the successful proc_pid_rusage call above.
    Some(unsafe { info.assume_init() }.ri_resident_size)
}

/// 只发布 macOS 与 Windows；其他 Unix 不提供内存读数，冒烟模式会如实报 unavailable。
#[cfg(all(unix, not(target_os = "macos")))]
fn resident_bytes() -> Option<u64> {
    None
}

#[cfg(windows)]
fn cpu_time() -> Option<Duration> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
    let zero = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
    let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
    // SAFETY: GetCurrentProcess returns a pseudo-handle that needs no closing; all out-pointers are valid FILETIMEs.
    if unsafe { GetProcessTimes(GetCurrentProcess(), &mut created, &mut exited, &mut kernel, &mut user) } == 0 {
        return None;
    }
    let ticks = |t: FILETIME| (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime);
    Some(Duration::from_nanos((ticks(kernel) + ticks(user)) * 100))
}

#[cfg(windows)]
fn resident_bytes() -> Option<u64> {
    use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    let size = u32::try_from(std::mem::size_of::<PROCESS_MEMORY_COUNTERS>()).ok()?;
    let mut counters = std::mem::MaybeUninit::<PROCESS_MEMORY_COUNTERS>::zeroed();
    // SAFETY: the buffer is sized as PROCESS_MEMORY_COUNTERS and `size` tells the API exactly that.
    if unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), counters.as_mut_ptr(), size) } == 0 {
        return None;
    }
    // SAFETY: initialised by the successful call above.
    u64::try_from(unsafe { counters.assume_init() }.WorkingSetSize).ok()
}

pub fn sample() -> Option<Sample> {
    Some(Sample { cpu: cpu_time()?, resident_bytes: resident_bytes()? })
}
