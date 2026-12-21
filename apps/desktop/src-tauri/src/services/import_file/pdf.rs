use std::io::{self, Read, Write};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use crate::error::AppError;

const MAX_OUTPUT: usize = super::MAX_TEXT_CHARS * 4 + 4;
const MEMORY_LIMIT: usize = 512 * 1024 * 1024;
const TIME_LIMIT: Duration = Duration::from_secs(20);

pub(super) fn parse(bytes: &[u8]) -> Result<String, AppError> {
    let invalid = || AppError::validation("PDF 提取失败。请检查文件，或复制正文后重试。");
    let mut command = Command::new(std::env::current_exe().map_err(|_| invalid())?);
    command
        .arg("--mjb-pdf-worker")
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
        command.creation_flags(CREATE_NO_WINDOW);
        if let Some(root) = std::env::var_os("SystemRoot") {
            command.env("SystemRoot", root);
        }
    }
    let mut child = command.spawn().map_err(|_| invalid())?;
    #[cfg(windows)]
    let _job = match attach_job(&child) {
        Ok(job) => job,
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(invalid());
        }
    };
    // Input does not reach the parser until the worker has resource limits.
    let mut input = child.stdin.take().expect("stdin is piped");
    let output = child.stdout.take().expect("stdout is piped");
    let deadline = Instant::now() + TIME_LIMIT;
    thread::scope(|scope| {
        let sender = scope.spawn(move || input.write_all(bytes));
        let receiver = scope.spawn(move || {
            let mut bytes = Vec::new();
            output.take(MAX_OUTPUT as u64 + 1).read_to_end(&mut bytes)?;
            Ok::<_, io::Error>(bytes)
        });
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Ok(None) if Instant::now() < deadline => {
                    #[cfg(target_os = "macos")]
                    if !within_budget(child.id()) {
                        // The child can exit between try_wait and proc_pidinfo.
                        if let Ok(Some(status)) = child.try_wait() {
                            break Ok(status);
                        }
                        let _ = child.kill();
                        let _ = child.wait();
                        break Err(invalid());
                    }
                    thread::sleep(Duration::from_millis(10));
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err(invalid());
                }
            }
        }?;
        sender
            .join()
            .map_err(|_| invalid())?
            .map_err(|_| invalid())?;
        let bytes = receiver
            .join()
            .map_err(|_| invalid())?
            .map_err(|_| invalid())?;
        if !status.success() || bytes.len() > MAX_OUTPUT {
            return Err(invalid());
        }
        String::from_utf8(bytes).map_err(|_| invalid())
    })
}

#[cfg(windows)]
fn attach_job(child: &std::process::Child) -> io::Result<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::ptr::null;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PROCESS_MEMORY,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };

    // SAFETY: an unnamed, non-inherited job is created and its handle is transferred once.
    let handle = unsafe { CreateJobObjectW(null(), null()) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    let job = unsafe { OwnedHandle::from_raw_handle(handle) };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_PROCESS_MEMORY
        | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
    limits.BasicLimitInformation.ActiveProcessLimit = 1;
    limits.ProcessMemoryLimit = MEMORY_LIMIT;
    // SAFETY: the buffer matches the information class and both handles remain live.
    let limited = unsafe {
        SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of_val(&limits) as u32,
        )
    };
    if limited == 0
        || unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(job)
}

// macOS rejects RLIMIT_DATA and RLIMIT_AS with EINVAL. Monitor only the
// dedicated child from its parent, including when the parser is unresponsive.
#[cfg(target_os = "macos")]
fn within_budget(pid: u32) -> bool {
    let mut info = std::mem::MaybeUninit::<libc::proc_taskinfo>::uninit();
    let size = std::mem::size_of::<libc::proc_taskinfo>() as libc::c_int;
    // SAFETY: the pointer addresses writable memory sized for PROC_PIDTASKINFO.
    let read = unsafe {
        libc::proc_pidinfo(
            pid as libc::pid_t,
            libc::PROC_PIDTASKINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        )
    };
    if read != size {
        return false;
    }
    // SAFETY: proc_pidinfo returned the entire requested structure.
    let task = unsafe { info.assume_init() };
    task.pti_resident_size <= MEMORY_LIMIT as u64
}

pub(crate) fn worker() {
    if run_worker().is_err() {
        std::process::exit(1);
    }
}

fn run_worker() -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(unix)]
    {
        #[cfg(not(target_os = "macos"))]
        let memory = libc::rlimit {
            rlim_cur: MEMORY_LIMIT as libc::rlim_t,
            rlim_max: MEMORY_LIMIT as libc::rlim_t,
        };
        let cpu = libc::rlimit {
            rlim_cur: 16,
            rlim_max: 16,
        };
        // SAFETY: these limits apply only to the isolated worker.
        #[cfg(not(target_os = "macos"))]
        if unsafe { libc::setrlimit(libc::RLIMIT_DATA, &memory) } != 0 {
            return Err(io::Error::last_os_error().into());
        }
        // SAFETY: cpu is a valid limit for the current process.
        if unsafe { libc::setrlimit(libc::RLIMIT_CPU, &cpu) } != 0 {
            return Err(io::Error::last_os_error().into());
        }
    }
    let mut buffer = Vec::new();
    io::stdin()
        .take(super::MAX_BYTES as u64 + 1)
        .read_to_end(&mut buffer)?;
    if buffer.len() > super::MAX_BYTES {
        return Err(io::Error::other("PDF input exceeds the limit").into());
    }
    let text = extract_text(&buffer)?;
    io::stdout().lock().write_all(&text)?;
    Ok(())
}

#[derive(Default)]
struct Output {
    bytes: Vec<u8>,
    full: bool,
}

impl Write for Output {
    fn write(&mut self, input: &[u8]) -> io::Result<usize> {
        if !self.full {
            let limit = input.len().min(MAX_OUTPUT - self.bytes.len());
            let valid =
                std::str::from_utf8(&input[..limit]).map_or_else(|err| err.valid_up_to(), str::len);
            self.bytes.extend_from_slice(&input[..valid]);
            self.full = valid < input.len();
        }
        Ok(input.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn extract_text(bytes: &[u8]) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let mut output = Output::default();
    let mut document = pdf_extract::Document::load_mem(bytes)?;
    if document.is_encrypted() {
        document.decrypt("")?;
    }
    let mut device = pdf_extract::PlainTextOutput::new(&mut output as &mut dyn Write);
    pdf_extract::output_doc(&document, &mut device)?;
    Ok(output.bytes)
}
