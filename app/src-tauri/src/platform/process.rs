pub fn silent_command(program: &str) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(program);
    command.kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    command
}

use std::{
    io,
    os::{
        fd::{AsRawFd, BorrowedFd, OwnedFd},
        unix::net::UnixStream,
    },
    process::{Child, Command, Stdio},
};

// One shot after startup allocations have settled, never in the poller.
pub fn release_startup_buffers() {
    unsafe extern "C" {
        fn malloc_zone_pressure_relief(zone: *mut std::ffi::c_void, goal: usize) -> usize;
    }
    tauri::async_runtime::spawn(async {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        let _ = tokio::task::spawn_blocking(|| {
            // SAFETY: the documented null zone and zero goal let libmalloc reclaim unused pages.
            unsafe {
                malloc_zone_pressure_relief(std::ptr::null_mut(), 0);
            }
        })
        .await;
    });
}

// No named endpoint, capability token, or user configuration on the command line.
pub fn launch_ui(socket: UnixStream) -> io::Result<Child> {
    let mut launch = Command::new(std::env::current_exe()?);
    // Direct launches bypass the bundle's LSEnvironment. Select the same
    // space-efficient system allocator for the UI before libmalloc starts.
    if std::env::var_os("MallocSpaceEfficient").is_none() {
        launch.env("MallocSpaceEfficient", "1");
    }
    launch.arg("--clearpath-ui").stdin(Stdio::from(OwnedFd::from(socket)));
    if crate::smoke::active() {
        launch.args(std::env::args_os().skip(1));
    }
    launch.spawn()
}

pub fn inherited_service() -> io::Result<UnixStream> {
    // SAFETY: stdin is still open at entry. Duplicate it with CLOEXEC before
    // detaching fd 0 so neither WebKit nor a subsequently opened app inherits it.
    let stdin = unsafe { BorrowedFd::borrow_raw(libc::STDIN_FILENO) };
    let socket = UnixStream::from(stdin.try_clone_to_owned()?);
    let null = super::fs_sec::open_no_follow(std::path::Path::new("/dev/null"))?;
    let mut pid: libc::pid_t = 0;
    let mut len = std::mem::size_of_val(&pid) as libc::socklen_t;
    let mut path = [0_u8; 4096];
    // SAFETY: both output buffers match the lengths supplied to the OS.
    let n = unsafe {
        if libc::dup2(null.as_raw_fd(), libc::STDIN_FILENO) < 0
            || libc::getsockopt(
                socket.as_raw_fd(),
                libc::SOL_LOCAL,
                libc::LOCAL_PEERPID,
                (&raw mut pid).cast(),
                &raw mut len,
            ) != 0
            || pid <= 1
            || pid != libc::getppid()
        {
            return Err(io::Error::other("invalid UI parent"));
        }
        libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32)
    };
    if n <= 0 || path[..n as usize] != *std::env::current_exe()?.canonicalize()?.as_os_str().as_encoded_bytes() {
        return Err(io::Error::other("unrecognized UI parent"));
    }
    Ok(socket)
}
