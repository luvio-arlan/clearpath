use std::{
    fs,
    io::{self, Write},
    path::Path,
};
#[cfg(unix)]
use std::{
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::PathBuf,
};

// Only cache a successful scan with no matching names. Recheck the two
// pinned endpoints independently, including sockets inside subdirectories.
#[cfg(unix)]
#[derive(PartialEq, Eq)]
struct DirectoryStamp(u64, u64, i64, i64, i64, i64, u64);

#[cfg(unix)]
fn directory_stamp(dir: &Path) -> Option<DirectoryStamp> {
    use std::os::unix::fs::MetadataExt;
    let m = fs::metadata(dir).ok()?;
    Some(DirectoryStamp(
        m.dev(),
        m.ino(),
        m.mtime(),
        m.mtime_nsec(),
        m.ctime(),
        m.ctime_nsec(),
        m.len(),
    ))
}

#[cfg(unix)]
struct NoSocket {
    stamp: DirectoryStamp,
    checked: std::time::Instant,
    matches: fn(&str) -> bool,
}

#[cfg(unix)]
pub(super) fn scan_socket_paths(
    mut paths: Vec<PathBuf>,
    dirs: [PathBuf; 2],
    is_core_name: fn(&str) -> bool,
) -> Vec<PathBuf> {
    use std::{
        sync::Mutex,
        time::{Duration, Instant},
    };
    static EMPTY: [Mutex<Option<NoSocket>>; 2] = [const { Mutex::new(None) }; 2];
    for (dir, slot) in dirs.into_iter().zip(&EMPTY) {
        let before = directory_stamp(&dir);
        if let Ok(previous) = slot.lock() {
            if previous.as_ref().is_some_and(|entry| {
                Some(&entry.stamp) == before.as_ref()
                    && std::ptr::fn_addr_eq(entry.matches, is_core_name)
                    && entry.checked.elapsed() < Duration::from_secs(30)
            }) {
                continue;
            }
        }
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        let mut empty = true;
        for entry in rd {
            let Ok(entry) = entry else {
                empty = false;
                break;
            };
            let name = entry.file_name();
            if !name.as_encoded_bytes().ends_with(b".sock")
                || !is_core_name(&name.to_string_lossy())
            {
                continue;
            }
            empty = false;
            let path = entry.path();
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
        // Never reuse a partial scan or one that raced a directory change.
        if empty {
            if let Some(stamp) =
                before.filter(|stamp| directory_stamp(&dir).as_ref() == Some(stamp))
            {
                if let Ok(mut last) = slot.lock() {
                    *last = Some(NoSocket {
                        stamp,
                        checked: Instant::now(),
                        matches: is_core_name,
                    });
                }
            }
        }
    }
    paths.retain(|path| path.exists());
    paths
}

#[cfg(target_os = "macos")]
pub(super) fn event_directory(path: &Path) -> io::Result<std::os::fd::OwnedFd> {
    fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_EVTONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(path)
        .map(Into::into)
}

pub fn open_no_follow(path: &Path) -> io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "macos")]
    options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    #[cfg(not(target_os = "macos"))]
    if !fs::symlink_metadata(path)?.is_file() {
        return Err(io::Error::other("expected a regular file"));
    }
    options.open(path)
}

pub fn create_private(path: &Path) -> io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let file = options.open(path)?;
    #[cfg(windows)]
    acl::restrict(path, false)?;
    Ok(file)
}

pub fn ensure_dir_restricted(path: &Path) -> Result<(), String> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    builder.mode(0o700);
    builder
        .recursive(true)
        .create(path)
        .map_err(|e| e.to_string())?;
    if !fs::symlink_metadata(path)
        .map_err(|e| e.to_string())?
        .file_type()
        .is_dir()
    {
        return Err(format!("不是私有目录：{}", path.display()));
    }
    #[cfg(unix)]
    let result = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
    #[cfg(windows)]
    let result = acl::restrict(path, true);
    result.map_err(|e| format!("restrict {}: {e}", path.display()))
}

pub fn write_atomic_restricted(
    path: &Path,
    tmp_path: &Path,
    content: &[u8],
    restricted: bool,
) -> Result<(), String> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    let mode = if restricted { 0o600 } else { 0o644 };
    #[cfg(unix)]
    options.mode(mode);
    let mut file = options
        .open(tmp_path)
        .map_err(|e| format!("create temporary file: {e}"))?;
    let result = (move || -> io::Result<()> {
        #[cfg(windows)]
        if restricted {
            acl::restrict(tmp_path, false)?;
        }
        file.write_all(content)?;
        file.sync_all()?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(mode))?;
        drop(file);
        #[cfg(windows)]
        {
            use windows_sys::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION};
            for attempt in 0..5 {
                match fs::rename(tmp_path, path) {
                    Err(e)
                        if matches!(
                            e.raw_os_error().map(|n| n as u32),
                            Some(ERROR_ACCESS_DENIED | ERROR_SHARING_VIOLATION)
                        ) =>
                    {
                        std::thread::sleep(std::time::Duration::from_millis(20 << attempt.min(3)))
                    }
                    result => return result,
                }
            }
        }
        fs::rename(tmp_path, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp_path);
    }
    result.map_err(|e| format!("write {}: {e}", path.display()))
}

#[cfg(windows)]
mod acl {
    use super::*;
    use std::{
        os::windows::ffi::OsStrExt,
        ptr::{null, null_mut},
    };
    use windows_sys::Win32::{
        Foundation::{CloseHandle, LocalFree, HANDLE},
        Security::{Authorization::*, *},
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    };
    struct Token(HANDLE);
    impl Drop for Token {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
    struct AllocatedAcl(*mut ACL);
    impl Drop for AllocatedAcl {
        fn drop(&mut self) {
            unsafe {
                LocalFree(self.0.cast());
            }
        }
    }

    pub(super) fn current_token_user() -> io::Result<Vec<usize>> {
        unsafe {
            let mut handle = null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut handle) == 0 {
                return Err(io::Error::last_os_error());
            }
            let token = Token(handle);
            let mut size = 0;
            let _ = GetTokenInformation(token.0, TokenUser, null_mut(), 0, &mut size);
            if (size as usize) < std::mem::size_of::<TOKEN_USER>() {
                return Err(io::Error::last_os_error());
            }
            let mut user = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
            if GetTokenInformation(
                token.0,
                TokenUser,
                user.as_mut_ptr().cast(),
                size,
                &mut size,
            ) == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(user)
        }
    }

    pub fn restrict(path: &Path, directory: bool) -> io::Result<()> {
        let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let user = current_token_user()?;
        unsafe {
            let owner = (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid;
            let mut entry: EXPLICIT_ACCESS_W = std::mem::zeroed();
            BuildTrusteeWithSidW(&mut entry.Trustee, owner);
            entry.grfAccessMode = SET_ACCESS;
            entry.grfAccessPermissions = 0x001f01ff;
            entry.grfInheritance = if directory {
                SUB_CONTAINERS_AND_OBJECTS_INHERIT
            } else {
                0
            };
            let mut raw = null_mut();
            let status = SetEntriesInAclW(1, &entry, null(), &mut raw);
            if status != 0 {
                return Err(io::Error::from_raw_os_error(status as i32));
            }
            let acl = AllocatedAcl(raw);
            let status = SetNamedSecurityInfoW(
                path.as_ptr(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                acl.0,
                null(),
            );
            if status != 0 {
                return Err(io::Error::from_raw_os_error(status as i32));
            }
        }
        Ok(())
    }
}

#[cfg(all(test, unix))]
mod socket_tests {
    use super::*;

    #[test]
    fn empty_scan_never_hides_a_new_controller_or_a_pinned_child() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let dir = root.join("scan");
        let child = dir.join("child");
        fs::create_dir_all(&child).unwrap();
        let pinned = child.join("pinned.sock");
        let fresh = dir.join("core-new.sock");
        let discover = || {
            scan_socket_paths(vec![pinned.clone()], [dir.clone(), dir.clone()], |name| {
                name.starts_with("core-")
            })
        };
        assert!(discover().is_empty());
        assert!(discover().is_empty());
        fs::write(&pinned, []).unwrap();
        assert_eq!(discover().as_slice(), std::slice::from_ref(&pinned));
        fs::write(&fresh, []).unwrap();
        assert_eq!(discover(), [pinned.clone(), fresh.clone()]);
        fs::remove_file(&fresh).unwrap();
        assert_eq!(discover().as_slice(), std::slice::from_ref(&pinned));
        fs::rename(&dir, root.join("previous")).unwrap();
        fs::create_dir(&dir).unwrap();
        fs::write(&fresh, []).unwrap();
        assert_eq!(discover(), [fresh]);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn discovery_preserves_priority_and_observes_new_and_removed_sockets() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir).unwrap();
        let known = dir.join("core-known.sock");
        let new = dir.join("core-new.sock");
        let discover = || {
            scan_socket_paths(
                vec![known.clone(), dir.join("missing.sock")],
                [dir.clone(), dir.clone()],
                |name| name.starts_with("core-"),
            )
        };
        for file in [
            &known,
            &dir.join("core-log.txt"),
            &dir.join("unrelated.sock"),
        ] {
            fs::write(file, []).unwrap();
        }
        assert_eq!(discover().as_slice(), std::slice::from_ref(&known));
        fs::write(&new, []).unwrap();
        assert_eq!(discover(), [known.clone(), new.clone()]);
        fs::remove_file(&known).unwrap();
        assert_eq!(discover(), [new]);
        fs::remove_dir_all(dir).unwrap();
    }
}

#[cfg(test)]
mod atomic_tests {
    use super::*;

    #[test]
    fn collision_preserves_both_existing_files() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        ensure_dir_restricted(&dir).unwrap();
        let dest = dir.join("dest");
        let tmp = dir.join("tmp");
        write_atomic_restricted(&dest, &tmp, b"original", true).unwrap();
        fs::write(&tmp, b"other writer").unwrap();
        assert!(write_atomic_restricted(&dest, &tmp, b"new", true).is_err());
        assert_eq!(fs::read(&tmp).unwrap(), b"other writer");
        assert_eq!(fs::read(&dest).unwrap(), b"original");
        #[cfg(unix)]
        {
            assert_eq!(
                fs::metadata(&dir).unwrap().permissions().mode() & 0o777,
                0o700
            );
            assert_eq!(
                fs::metadata(&dest).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn restricted_file_has_one_protected_owner_allow_entry() {
        use std::{os::windows::ffi::OsStrExt, ptr::null_mut};
        use windows_sys::Win32::{
            Foundation::LocalFree,
            Security::{Authorization::*, *},
        };

        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        ensure_dir_restricted(&dir).unwrap();
        let path = dir.join("secret");
        write_atomic_restricted(&path, &dir.join("tmp"), b"data", true).unwrap();
        let wide: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        unsafe {
            let user = acl::current_token_user().unwrap();
            let owner = (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid;
            let (mut dacl, mut sd) = (null_mut(), null_mut());
            assert_eq!(
                GetNamedSecurityInfoW(
                    wide.as_ptr(),
                    SE_FILE_OBJECT,
                    DACL_SECURITY_INFORMATION,
                    null_mut(),
                    null_mut(),
                    &mut dacl,
                    null_mut(),
                    &mut sd
                ),
                0
            );
            let (mut control, mut revision) = (0, 0);
            assert_ne!(
                GetSecurityDescriptorControl(sd, &mut control, &mut revision),
                0
            );
            assert_ne!(control & SE_DACL_PROTECTED, 0);
            assert!(!dacl.is_null());
            assert_eq!((*dacl).AceCount, 1);
            let mut ace = null_mut();
            assert_ne!(GetAce(dacl, 0, &mut ace), 0);
            let ace = &*ace.cast::<ACCESS_ALLOWED_ACE>();
            assert_eq!(ace.Header.AceType, 0);
            assert_ne!(
                EqualSid(owner, std::ptr::addr_of!(ace.SidStart).cast_mut().cast()),
                0
            );
            LocalFree(sd);
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
