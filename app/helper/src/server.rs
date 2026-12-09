//! Local control endpoint. Every connection carries exactly one request frame; callers are
//! authenticated by the OS (peer uid on unix, pipe DACL + client image path on Windows).

use crate::kernel::CoreHandle;
use crate::protocol::{
    decode_request, read_frame, write_frame, Command, Request, Response, VersionInfo, MAX_START_FRAME,
    PROTOCOL_VERSION,
};
use crate::sys::InstallRecord;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{Notify, Semaphore};

const READ_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_CONNECTIONS: usize = 8;

pub struct Ctx {
    pub core: CoreHandle,
    pub record: InstallRecord,
    /// Fired once an Uninstall reply has been written; the service layer then removes itself.
    pub uninstall: Notify,
}

pub fn version_info() -> VersionInfo {
    VersionInfo {
        protocol: PROTOCOL_VERSION,
        helper: env!("CARGO_PKG_VERSION").to_string(),
        core_sha256: crate::sys::CORE_SHA256.to_string(),
    }
}

async fn dispatch(ctx: &Ctx, req: Request) -> (Response, bool) {
    let with_status = |mut r: Response| {
        r.status = Some(ctx.core.status());
        r
    };
    match req.command {
        Command::Start(args) => match ctx.core.start(args.config).await {
            Ok(()) => (with_status(Response::ok()), false),
            Err(e) => (with_status(Response::err(e)), false),
        },
        Command::Stop => {
            ctx.core.stop().await;
            (with_status(Response::ok()), false)
        }
        Command::Status => (with_status(Response::ok()), false),
        Command::Restore => {
            ctx.core.restore().await;
            (with_status(Response::ok()), false)
        }
        Command::Version => (Response { version: Some(version_info()), ..Response::ok() }, false),
        Command::Uninstall => {
            ctx.core.stop().await;
            (Response::ok(), true)
        }
    }
}

pub async fn serve_conn<S: AsyncRead + AsyncWrite + Unpin>(ctx: &Ctx, mut stream: S) {
    let Ok(Ok(bytes)) = tokio::time::timeout(READ_TIMEOUT, read_frame(&mut stream, MAX_START_FRAME)).await else {
        return;
    };
    let (resp, uninstall) = match decode_request(&bytes) {
        Ok(req) => dispatch(ctx, req).await,
        Err(e) => (Response::err(e), false),
    };
    let _ = write_frame(&mut stream, &resp).await;
    if uninstall {
        ctx.uninstall.notify_one();
    }
}

#[cfg(unix)]
pub async fn serve(ctx: Arc<Ctx>) -> std::io::Result<()> {
    use crate::protocol::SOCKET_PATH;
    use std::os::unix::fs::PermissionsExt;

    let dir = crate::paths::socket_dir();
    std::fs::create_dir_all(&dir)?;
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755))?;
    let _ = std::fs::remove_file(SOCKET_PATH);
    // SAFETY: umask only changes this process's file-creation mask; restored right after bind.
    let old = unsafe { libc::umask(0o177) };
    let bound = tokio::net::UnixListener::bind(SOCKET_PATH);
    // SAFETY: see above.
    unsafe { libc::umask(old) };
    let listener = bound?;
    std::os::unix::fs::chown(SOCKET_PATH, Some(ctx.record.uid), None)?;
    std::fs::set_permissions(SOCKET_PATH, std::fs::Permissions::from_mode(0o600))?;

    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    loop {
        let Ok((stream, _)) = listener.accept().await else { continue };
        let allowed = stream.peer_cred().is_ok_and(|c| c.uid() == ctx.record.uid || c.uid() == 0);
        let Ok(permit) = Arc::clone(&slots).try_acquire_owned() else { continue };
        if !allowed {
            continue;
        }
        let ctx = Arc::clone(&ctx);
        tokio::spawn(async move {
            serve_conn(&ctx, stream).await;
            drop(permit);
        });
    }
}

#[cfg(windows)]
pub async fn serve(ctx: Arc<Ctx>) -> std::io::Result<()> {
    use crate::protocol::PIPE_NAME;
    use tokio::net::windows::named_pipe::ServerOptions;

    let sa = win::SecurityAttributes::for_user(&ctx.record.user_sid)?;
    let create = |first: bool| {
        let mut opts = ServerOptions::new();
        opts.first_pipe_instance(first).reject_remote_clients(true);
        // SAFETY: `sa` outlives every pipe instance created in this function.
        unsafe { opts.create_with_security_attributes_raw(PIPE_NAME, sa.as_ptr()) }
    };
    let mut server = create(true)?;
    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    loop {
        let connected = server.connect().await;
        let conn = std::mem::replace(&mut server, create(false)?);
        if connected.is_err() || !win::client_is(&conn, &ctx.record.app_exe) {
            continue;
        }
        let Ok(permit) = Arc::clone(&slots).try_acquire_owned() else { continue };
        let ctx = Arc::clone(&ctx);
        tokio::spawn(async move {
            serve_conn(&ctx, conn).await;
            drop(permit);
        });
    }
}

#[cfg(windows)]
mod win {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{CloseHandle, LocalFree};
    use windows_sys::Win32::Security::Authorization::ConvertStringSecurityDescriptorToSecurityDescriptorW;
    use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
    use windows_sys::Win32::System::Pipes::GetNamedPipeClientProcessId;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    pub fn valid_sid(sid: &str) -> bool {
        sid.starts_with("S-1-") && sid.len() <= 184 && sid.chars().all(|c| c.is_ascii_digit() || c == '-' || c == 'S')
    }

    pub struct SecurityAttributes {
        sa: SECURITY_ATTRIBUTES,
    }

    impl SecurityAttributes {
        /// SYSTEM + Administrators full control, the installing user read/write; nobody else.
        pub fn for_user(sid: &str) -> std::io::Result<Self> {
            if !valid_sid(sid) {
                return Err(std::io::Error::other("invalid user SID in install record"));
            }
            let sddl: Vec<u16> = format!("D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;{sid})\0").encode_utf16().collect();
            let mut descriptor = std::ptr::null_mut();
            // SAFETY: `sddl` is NUL-terminated; the descriptor is released in Drop via LocalFree.
            let ok = unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), 1, &mut descriptor, std::ptr::null_mut())
            };
            if ok == 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(Self {
                sa: SECURITY_ATTRIBUTES {
                    nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                    lpSecurityDescriptor: descriptor,
                    bInheritHandle: 0,
                },
            })
        }
        pub fn as_ptr(&self) -> *mut std::ffi::c_void {
            std::ptr::from_ref(&self.sa).cast_mut().cast()
        }
    }

    impl Drop for SecurityAttributes {
        fn drop(&mut self) {
            // SAFETY: allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW.
            unsafe { LocalFree(self.sa.lpSecurityDescriptor) };
        }
    }

    /// Defense in depth on top of the DACL: the peer must be the registered Clearpath executable.
    pub fn client_is(pipe: &tokio::net::windows::named_pipe::NamedPipeServer, app_exe: &str) -> bool {
        if app_exe.is_empty() {
            return true;
        }
        let mut pid = 0u32;
        // SAFETY: the pipe handle is live for the duration of the call; `pid` is a valid out ptr.
        if unsafe { GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut pid) } == 0 {
            return false;
        }
        // SAFETY: handle checked for null and closed below; buffer outlives the call.
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return false;
            }
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) != 0;
            CloseHandle(h);
            ok && String::from_utf16_lossy(&buf[..len as usize]).eq_ignore_ascii_case(app_exe)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::Request;
    use crate::sanitize::Controller;

    #[tokio::test]
    async fn rejects_unknown_and_foreign_frames_and_answers_version() {
        let ctx = Ctx {
            core: crate::kernel::spawn_detached_for_test(Controller { addr: "127.0.0.1:1".into(), secret: "x".into() }),
            record: InstallRecord::default(),
            uninstall: Notify::new(),
        };
        async fn roundtrip(ctx: &Ctx, body: &[u8]) -> Response {
            let (mut client, server) = tokio::io::duplex(4096);
            let len = (body.len() as u32).to_be_bytes();
            tokio::io::AsyncWriteExt::write_all(&mut client, &len).await.unwrap();
            tokio::io::AsyncWriteExt::write_all(&mut client, body).await.unwrap();
            serve_conn(ctx, server).await;
            serde_json::from_slice(&read_frame(&mut client, MAX_START_FRAME).await.unwrap()).unwrap()
        }
        let v = roundtrip(&ctx, &serde_json::to_vec(&Request { v: PROTOCOL_VERSION, command: Command::Version }).unwrap()).await;
        assert_eq!(v.version.map(|v| v.protocol), Some(PROTOCOL_VERSION));
        let bad = roundtrip(&ctx, br#"{"v":1,"command":{"cmd":"exec","args":"rm -rf /"}}"#).await;
        assert_eq!((bad.ok, bad.error.as_deref()), (false, Some("unknown command")));
        let status = roundtrip(&ctx, br#"{"v":1,"command":{"cmd":"status"}}"#).await;
        assert!(status.ok && status.status.is_some());
    }
}
