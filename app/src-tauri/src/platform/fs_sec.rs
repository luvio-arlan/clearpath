#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::{
    fs,
    io::{self, Write},
    path::Path,
};

pub fn ensure_dir_restricted(path: &Path) -> Result<(), String> {
    fs::create_dir_all(path).map_err(|e| e.to_string())?;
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
        file.write_all(content)?;
        file.sync_all()?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(mode))?;
        drop(file);
        #[cfg(windows)]
        {
            if restricted {
                acl::restrict(tmp_path, false)?;
            }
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

    pub fn restrict(path: &Path, directory: bool) -> io::Result<()> {
        let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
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
            let mut system = [0u32; 17];
            let mut sid_len = std::mem::size_of_val(&system) as u32;
            if CreateWellKnownSid(
                WinLocalSystemSid,
                null_mut(),
                system.as_mut_ptr().cast(),
                &mut sid_len,
            ) == 0
            {
                return Err(io::Error::last_os_error());
            }
            let owner = (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid;
            let mut entries: [EXPLICIT_ACCESS_W; 2] = std::mem::zeroed();
            for (entry, sid) in entries.iter_mut().zip([owner, system.as_mut_ptr().cast()]) {
                BuildTrusteeWithSidW(&mut entry.Trustee, sid);
                entry.grfAccessMode = SET_ACCESS;
                entry.grfAccessPermissions = 0x001f01ff; // FILE_ALL_ACCESS
                entry.grfInheritance = if directory {
                    SUB_CONTAINERS_AND_OBJECTS_INHERIT
                } else {
                    0
                };
            }
            let mut raw = null_mut();
            let status = SetEntriesInAclW(2, entries.as_ptr(), null(), &mut raw);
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
}
