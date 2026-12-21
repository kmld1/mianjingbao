use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

pub(crate) fn lock(path: &Path, wait: bool) -> io::Result<File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)?;
    lock_file(&file, wait)?;
    Ok(file)
}

#[cfg(unix)]
fn lock_file(file: &File, wait: bool) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    let mode = libc::LOCK_EX | if wait { 0 } else { libc::LOCK_NB };
    loop {
        // The descriptor remains valid while borrowed.
        if unsafe { libc::flock(file.as_raw_fd(), mode) } == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

#[cfg(windows)]
fn lock_file(file: &File, wait: bool) -> io::Result<()> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        LOCKFILE_EXCLUSIVE_LOCK, LOCKFILE_FAIL_IMMEDIATELY, LockFileEx,
    };
    use windows_sys::Win32::System::IO::OVERLAPPED;

    let flags = LOCKFILE_EXCLUSIVE_LOCK | if wait { 0 } else { LOCKFILE_FAIL_IMMEDIATELY };
    let mut range = OVERLAPPED::default();
    // The synchronous handle and byte range remain valid for this call.
    if unsafe { LockFileEx(file.as_raw_handle(), flags, 0, 1, 0, &mut range) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(crate) fn create_synced(path: &Path, content: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    file.write_all(content)?;
    file.sync_all()?;
    sync_parent(path)
}

pub(crate) fn mkdir(path: &Path) -> io::Result<()> {
    fs::create_dir(path)?;
    sync_parent(path)
}

pub(crate) fn retire(operation: &Path) -> io::Result<()> {
    let done = operation.with_file_name(format!(".finished-{}", uuid::Uuid::new_v4()));
    rename(operation, &done, false)?;
    fs::remove_dir_all(done)
}

pub(crate) fn retire_file(path: &Path) -> io::Result<()> {
    let done = path.with_file_name(format!(".finished-{}", uuid::Uuid::new_v4()));
    rename(path, &done, false)?;
    let _ = fs::remove_file(done);
    Ok(())
}

#[cfg(unix)]
fn sync_parent(path: &Path) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        File::open(parent)?.sync_all()?;
    }
    Ok(())
}

#[cfg(windows)]
fn sync_parent(_path: &Path) -> io::Result<()> {
    // File contents use FlushFileBuffers through sync_all. Publication uses
    // MoveFileExW with WRITE_THROUGH.
    Ok(())
}

#[cfg(unix)]
pub(crate) fn rename(from: &Path, to: &Path, replace: bool) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    if !replace {
        use std::os::unix::ffi::OsStrExt;
        let source = std::ffi::CString::new(from.as_os_str().as_bytes())?;
        let dest = std::ffi::CString::new(to.as_os_str().as_bytes())?;
        // SAFETY: the two C strings live through this call. RENAME_EXCL
        // makes the existence test and publication a single operation.
        if unsafe { libc::renamex_np(source.as_ptr(), dest.as_ptr(), libc::RENAME_EXCL) } != 0 {
            return Err(io::Error::last_os_error());
        }
        sync_parent(from)?;
        if from.parent() != to.parent() {
            sync_parent(to)?;
        }
        return Ok(());
    }
    // Non-replacing operations use unique names and run under the caller's lock.
    if !replace && to.try_exists()? {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    fs::rename(from, to)?;
    sync_parent(from)?;
    if from.parent() != to.parent() {
        sync_parent(to)?;
    }
    Ok(())
}

#[cfg(windows)]
pub(crate) fn rename(from: &Path, to: &Path, replace: bool) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
    };
    let wide_path = |path: &Path| -> io::Result<Vec<u16>> {
        let absolute = std::path::absolute(path)?;
        let parent = absolute.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let name = absolute.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        // Canonicalize the parent for a verbatim Windows path. Keep the leaf
        // unchanged so MoveFileExW renames that exact directory entry.
        let verbatim = parent.canonicalize()?.join(name);
        Ok(verbatim.as_os_str().encode_wide().chain([0]).collect())
    };
    let from = wide_path(from)?;
    let to = wide_path(to)?;
    let flags = MOVEFILE_WRITE_THROUGH
        | if replace {
            MOVEFILE_REPLACE_EXISTING
        } else {
            0
        };
    // Both buffers are NUL-terminated and live for the synchronous call.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), flags) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(crate) fn atomic_write(path: &Path, content: &[u8]) -> io::Result<()> {
    let temp = path.with_file_name(format!(".write-{}", uuid::Uuid::new_v4()));
    create_synced(&temp, content)?;
    rename(&temp, path, true)
}
