//! macOS 收件箱监听。用 Tokio 正在运行的事件循环等待 kqueue，不再另开轮询线程。
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::path::Path;
use tokio::io::{unix::AsyncFd, Interest};

pub(crate) struct InboxEvents {
    queue: AsyncFd<OwnedFd>,
    _dirs: [OwnedFd; 2],
}

fn subscribe(queue: &OwnedFd, path: &Path) -> io::Result<OwnedFd> {
    let dir = match super::fs_sec::event_directory(path) {
        Ok(dir) => dir,
        // 旧收件箱可能尚不存在。监听最近存在的父目录，等它出现后重新订阅。
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            let parent = subscribe(queue, path.parent().ok_or(e)?)?;
            if path.try_exists()? {
                // 创建发生在 open 和注册父目录之间，交给下一轮重新打开。
                return Err(io::ErrorKind::Interrupted.into());
            }
            return Ok(parent);
        }
        Err(e) => return Err(e),
    };
    let event = libc::kevent {
        ident: dir.as_raw_fd() as usize,
        filter: libc::EVFILT_VNODE,
        flags: libc::EV_ADD | libc::EV_ONESHOT,
        fflags: libc::NOTE_WRITE | libc::NOTE_DELETE | libc::NOTE_RENAME | libc::NOTE_REVOKE,
        data: 0,
        udata: std::ptr::null_mut(),
    };
    // SAFETY: 两个描述符在注册期间均有效。只提交一个事件，不读取结果缓冲区。
    if unsafe {
        libc::kevent(
            queue.as_raw_fd(),
            &event,
            1,
            std::ptr::null_mut(),
            0,
            std::ptr::null(),
        )
    } < 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(dir)
}

impl InboxEvents {
    pub(crate) fn arm(primary: &Path, legacy: &Path) -> io::Result<Self> {
        // SAFETY: kqueue 成功时返回独占的新描述符，由 OwnedFd 负责关闭。
        let fd = unsafe { libc::kqueue() };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let queue = unsafe { OwnedFd::from_raw_fd(fd) };
        if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } < 0 {
            return Err(io::Error::last_os_error());
        }
        let dirs = [subscribe(&queue, primary)?, subscribe(&queue, legacy)?];
        Ok(Self {
            // SAFETY: OwnedFd 被移交给 AsyncFd，注册期间没有其他所有者可以关闭或替换它。
            queue: unsafe { AsyncFd::register_with_interest(queue, Interest::READABLE)? },
            _dirs: dirs,
        })
    }

    pub(crate) async fn wait(self) {
        // 触发后重建整组监听，目录被替换时也不会继续盯着旧的 inode。
        let _ = self.queue.readable().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    use tokio::fs;

    #[tokio::test]
    async fn quiet_until_delivery_legacy_creation_or_directory_replacement() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let primary = root.join("primary");
        let legacy = root.join("legacy/inbox");
        fs::create_dir_all(&primary).await.unwrap();
        let arm = || InboxEvents::arm(&primary, &legacy).unwrap().wait();
        let mut event = Box::pin(arm());
        assert!(tokio::time::timeout(Duration::from_millis(40), &mut event)
            .await
            .is_err());
        fs::write(primary.join("example.json"), b"{}").await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), event)
            .await
            .unwrap();
        let event = arm();
        fs::create_dir_all(&legacy).await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), event)
            .await
            .unwrap();
        let event = arm();
        fs::write(legacy.join("example.json"), b"{}").await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), event)
            .await
            .unwrap();
        let event = arm();
        fs::rename(&primary, root.join("old")).await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), event)
            .await
            .unwrap();
        fs::remove_dir_all(root).await.unwrap();
    }
}
