use super::{sys, LOG_TAIL_BYTES};
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;

const COMPACT_AT: u64 = 4 * 1024 * 1024;

pub(super) struct Output {
    control: File,
    writer: File,
}

impl Output {
    pub(super) fn open(path: &Path) -> io::Result<Self> {
        // Atomic replacement in the private state directory never truncates an old link target.
        sys::write_private(path, &[])?;
        let control = OpenOptions::new().read(true).write(true).open(path)?;
        let writer = OpenOptions::new().append(true).open(path)?;
        Ok(Self { control, writer })
    }

    pub(super) fn stream(&self) -> io::Result<File> {
        // Both streams append even after compaction. The control handle has its own cursor.
        self.writer.try_clone()
    }

    pub(super) fn maintain(&mut self) -> io::Result<()> {
        let len = self.control.metadata()?.len();
        if len <= COMPACT_AT {
            return Ok(());
        }
        let mut tail = vec![0; LOG_TAIL_BYTES];
        self.control.seek(SeekFrom::Start(len - LOG_TAIL_BYTES as u64))?;
        self.control.read_exact(&mut tail)?;
        self.control.set_len(0)?;
        self.writer.write_all(&tail)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    #[test]
    fn compaction_keeps_recent_diagnostics_and_both_writers_append_without_holes() {
        let dir = std::env::temp_dir().join(format!("clearpath-log-{}", sys::random_hex(8).unwrap()));
        sys::ensure_private_dir(&dir).unwrap();
        let path = dir.join("core.log");
        let mut monitor = Output::open(&path).unwrap();
        let mut stdout = monitor.stream().unwrap();
        let mut stderr = monitor.stream().unwrap();
        for _ in 0..3 {
            monitor.control.set_len(COMPACT_AT).unwrap();
            monitor.maintain().unwrap();
            assert_eq!(monitor.control.metadata().unwrap().len(), COMPACT_AT);
            stderr.write_all(b"recent error\n").unwrap();
            monitor.maintain().unwrap();
            assert_eq!(monitor.control.metadata().unwrap().len(), LOG_TAIL_BYTES as u64);
            stdout.write_all(b"out\n").unwrap();
            stderr.write_all(b"err\n").unwrap();
            let kept = std::fs::read(&path).unwrap();
            assert_eq!(kept.len(), LOG_TAIL_BYTES + 8);
            assert!(kept.ends_with(b"recent error\nout\nerr\n"));
        }
        assert_eq!(monitor.control.metadata().unwrap().permissions().mode() & 0o077, 0);
        assert_eq!(Output::open(&path).unwrap().control.metadata().unwrap().len(), 0);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn log_creation_never_truncates_another_file_via_links() {
        let dir = std::env::temp_dir().join(format!("clearpath-log-{}", sys::random_hex(8).unwrap()));
        sys::ensure_private_dir(&dir).unwrap();
        let target = dir.join("original");
        std::fs::write(&target, b"keep").unwrap();
        let link = dir.join("linked");
        symlink(&target, &link).unwrap();
        Output::open(&link).unwrap().stream().unwrap().write_all(b"fresh").unwrap();
        let hard = dir.join("hard");
        std::fs::hard_link(&target, &hard).unwrap();
        Output::open(&hard).unwrap().stream().unwrap().write_all(b"fresh").unwrap();
        let kept = std::fs::read(&target).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
        assert_eq!(kept, b"keep");
    }
}
