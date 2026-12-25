use std::collections::VecDeque;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
#[cfg(feature = "embedded-sidecar")]
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::sync::watch;

const READY_PREFIX: &str = "FREEDISH_SIDECAR_READY ";
const STDERR_LINE_LIMIT: usize = 40;
const SHUTDOWN_WAIT_MS: u64 = 500;

const RELEASE_FORWARDED_ENV_VARS: &[&str] = &["DISABLE_LIVE_FETCH"];
const DEBUG_FORWARDED_ENV_VARS: &[&str] = &[
    "DISABLE_LIVE_FETCH",
    "ALLOW_LOOPBACK_PROXY",
    "PROXY_ALLOW_LOCAL_TEST_PORTS",
];
const RELEASE_STRIPPED_ENV_VARS: &[&str] = &[
    "ALLOW_LOOPBACK_PROXY",
    "PROXY_ALLOW_LOCAL_TEST_PORTS",
];

fn forwarded_env_vars_for_build(is_debug: bool) -> &'static [&'static str] {
    if is_debug {
        DEBUG_FORWARDED_ENV_VARS
    } else {
        RELEASE_FORWARDED_ENV_VARS
    }
}

fn stripped_env_vars_for_build(is_debug: bool) -> &'static [&'static str] {
    if is_debug {
        &[]
    } else {
        RELEASE_STRIPPED_ENV_VARS
    }
}

#[allow(dead_code)]
fn is_forwarded_env_var(name: &str) -> bool {
    forwarded_env_vars_for_build(cfg!(debug_assertions)).contains(&name)
}

#[cfg(feature = "embedded-sidecar")]
const EMBEDDED_SIDECAR_BYTES: &[u8] =
    include_bytes!("../binaries/freedish-sidecar-x86_64-pc-windows-msvc.exe");

#[derive(Debug, Deserialize)]
struct ReadyPayload {
    url: String,
}

#[cfg(windows)]
struct JobObjectGuard(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
unsafe impl Send for JobObjectGuard {}

#[cfg(windows)]
unsafe impl Sync for JobObjectGuard {}

#[cfg(windows)]
impl Drop for JobObjectGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(self.0);
            }
            self.0 = std::ptr::null_mut();
        }
    }
}

struct SidecarProcess {
    stdin: Option<ChildStdin>,
    child: Child,
    #[cfg(windows)]
    _job: Option<JobObjectGuard>,
}

pub struct SidecarState {
    ready_rx: watch::Receiver<Option<Result<String, String>>>,
    token: String,
    process: Mutex<Option<SidecarProcess>>,
}

impl SidecarState {
    pub fn spawn(app_version: String) -> Result<Self, String> {
        let sidecar_path = resolve_sidecar_binary(&app_version)?;
        let token = generate_sidecar_token()?;

        let mut cmd = Command::new(&sidecar_path);
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(not(debug_assertions))]
        {
            cmd.env_remove("ALLOW_LOOPBACK_PROXY");
            cmd.env_remove("PROXY_ALLOW_LOCAL_TEST_PORTS");
        }
        for key in stripped_env_vars_for_build(cfg!(debug_assertions)) {
            cmd.env_remove(key);
        }

        for key in forwarded_env_vars_for_build(cfg!(debug_assertions)) {
            if let Some(val) = std::env::var_os(key) {
                cmd.env(key, val);
            }
        }

        // Always bind to an ephemeral loopback port; never assume 4170 is available.
        cmd.env("HOST", "127.0.0.1");
        cmd.env("PORT", "0");
        cmd.env("FREEDISH_SIDECAR_TOKEN", &token);

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn().map_err(|err| {
            format!(
                "Failed to spawn sidecar at {}: {err}",
                sidecar_path.display()
            )
        })?;

        #[cfg(windows)]
        let job = assign_kill_on_close_job(&child);

        let stdin = child.stdin.take();
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Sidecar stdout pipe unavailable".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "Sidecar stderr pipe unavailable".to_string())?;

        let (ready_tx, ready_rx) = watch::channel(None);
        let stderr_lines = Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_LINE_LIMIT)));

        let stderr_buf = Arc::clone(&stderr_lines);
        let stderr_handle = std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                if let Ok(mut guard) = stderr_buf.lock() {
                    if guard.len() >= STDERR_LINE_LIMIT {
                        guard.pop_front();
                    }
                    guard.push_back(line);
                }
            }
        });

        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            let mut announced = false;

            for line in reader.lines().map_while(Result::ok) {
                if !announced {
                    if let Some(json_part) = line.strip_prefix(READY_PREFIX) {
                        match serde_json::from_str::<ReadyPayload>(json_part.trim()) {
                            Ok(payload) if is_valid_loopback_url(&payload.url) => {
                                let _ = ready_tx.send(Some(Ok(payload.url)));
                                announced = true;
                            }
                            Ok(payload) => {
                                let _ = ready_tx.send(Some(Err(format!(
                                    "Sidecar reported invalid backend URL: {}",
                                    payload.url
                                ))));
                                announced = true;
                            }
                            Err(err) => {
                                let _ = ready_tx.send(Some(Err(format!(
                                    "Failed to parse sidecar readiness payload: {err}"
                                ))));
                                announced = true;
                            }
                        }
                    }
                }
            }

            if !announced {
                let _ = stderr_handle.join();
                let stderr_summary = stderr_lines
                    .lock()
                    .map(|lines| lines.iter().cloned().collect::<Vec<_>>().join("\n"))
                    .unwrap_or_default();
                let message = if stderr_summary.is_empty() {
                    "Sidecar exited before reporting readiness.".to_string()
                } else {
                    format!(
                        "Sidecar exited before reporting readiness. Stderr:\n{stderr_summary}"
                    )
                };
                let _ = ready_tx.send(Some(Err(message)));
            }
        });

        Ok(Self {
            ready_rx,
            token,
            process: Mutex::new(Some(SidecarProcess {
                stdin,
                child,
                #[cfg(windows)]
                _job: job,
            })),
        })
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    pub async fn wait_ready(&self, timeout_duration: Duration) -> Result<String, String> {
        let mut rx = self.ready_rx.clone();
        let deadline = tokio::time::Instant::now() + timeout_duration;

        loop {
            if let Some(result) = rx.borrow().clone() {
                return result;
            }

            let now = tokio::time::Instant::now();
            if now >= deadline {
                return Err("Timed out waiting for FreeDish sidecar backend to start.".to_string());
            }

            let remaining = deadline.saturating_duration_since(now);
            match tokio::time::timeout(remaining, rx.changed()).await {
                Ok(Ok(())) => continue,
                Ok(Err(_)) => {
                    if let Some(result) = rx.borrow().clone() {
                        return result;
                    }
                    return Err("Sidecar readiness channel closed unexpectedly.".to_string());
                }
                Err(_) => {
                    return Err(
                        "Timed out waiting for FreeDish sidecar backend to start.".to_string()
                    );
                }
            }
        }
    }

    pub fn shutdown(&self) {
        let mut guard = match self.process.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };

        let Some(mut proc_state) = guard.take() else {
            return;
        };

        // Close stdin first so the Node sidecar's stdin EOF handler shuts down gracefully.
        drop(proc_state.stdin.take());

        let deadline = Instant::now() + Duration::from_millis(SHUTDOWN_WAIT_MS);
        let mut exited = false;
        loop {
            match proc_state.child.try_wait() {
                Ok(Some(_)) => {
                    exited = true;
                    break;
                }
                Ok(None) => {
                    if Instant::now() >= deadline {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(_) => break,
            }
        }

        if !exited {
            let _ = proc_state.child.kill();
            let _ = proc_state.child.wait();
        }
        // `_job` drops here, closing the Job Object handle cleanly.
    }
}

impl Drop for SidecarState {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(windows)]
fn assign_kill_on_close_job(child: &Child) -> Option<JobObjectGuard> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            eprintln!("Warning: CreateJobObjectW failed; relying on stdin EOF and exit cleanup.");
            return None;
        }

        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

        let ok_set = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok_set == 0 {
            eprintln!(
                "Warning: SetInformationJobObject failed; relying on stdin EOF and exit cleanup."
            );
            CloseHandle(job);
            return None;
        }

        let child_handle = child.as_raw_handle() as windows_sys::Win32::Foundation::HANDLE;
        let ok_assign = AssignProcessToJobObject(job, child_handle);
        if ok_assign == 0 {
            eprintln!(
                "Warning: AssignProcessToJobObject failed (possibly nested job restriction); relying on stdin EOF and exit cleanup."
            );
            CloseHandle(job);
            return None;
        }

        Some(JobObjectGuard(job))
    }
}

fn is_valid_loopback_url(url: &str) -> bool {
    let Some(port_str) = url.strip_prefix("http://127.0.0.1:") else {
        return false;
    };
    !port_str.is_empty()
        && port_str.bytes().all(|b| b.is_ascii_digit())
        && matches!(port_str.parse::<u16>(), Ok(p) if p >= 1)
}

fn resolve_sidecar_binary(app_version: &str) -> Result<PathBuf, String> {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let candidates = [
                exe_dir.join("freedish-sidecar.exe"),
                exe_dir.join("freedish-sidecar-x86_64-pc-windows-msvc.exe"),
            ];
            for candidate in candidates {
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }
    }

    #[cfg(feature = "embedded-sidecar")]
    {
        return extract_embedded_sidecar(app_version);
    }

    #[cfg(not(feature = "embedded-sidecar"))]
    {
        let _ = app_version;
        Err(
            "Sidecar binary 'freedish-sidecar.exe' was not found next to the application executable."
                .to_string(),
        )
    }
}

#[cfg(feature = "embedded-sidecar")]
fn extract_embedded_sidecar(app_version: &str) -> Result<PathBuf, String> {
    let expected_hash = sha256_hex(EMBEDDED_SIDECAR_BYTES);
    let mut errors = Vec::new();

    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        let base = PathBuf::from(local_app_data);
        match extract_to_base(&base, EMBEDDED_SIDECAR_BYTES, &expected_hash, app_version) {
            Ok(path) => return Ok(path),
            Err(err) => errors.push(format!("LOCALAPPDATA: {err}")),
        }
    }

    let temp_base = std::env::temp_dir();
    match extract_to_base(
        &temp_base,
        EMBEDDED_SIDECAR_BYTES,
        &expected_hash,
        app_version,
    ) {
        Ok(path) => Ok(path),
        Err(err) => {
            errors.push(format!("TEMP: {err}"));
            Err(format!(
                "Failed to extract embedded sidecar ({})",
                errors.join("; ")
            ))
        }
    }
}

#[cfg(feature = "embedded-sidecar")]
fn extract_to_base(
    base_dir: &Path,
    bytes: &[u8],
    expected_hash: &str,
    app_version: &str,
) -> Result<PathBuf, String> {
    let expected_len = bytes.len() as u64;
    let folder = base_dir.join("FreeDishTV").join("sidecar").join(format!(
        "{app_version}-{expected_len}-{}",
        &expected_hash[..16]
    ));
    let target = folder.join("freedish-sidecar.exe");

    if file_matches_expected(&target, expected_len, expected_hash) {
        return Ok(target);
    }

    fs::create_dir_all(&folder)
        .map_err(|err| format!("Unable to create directory {}: {err}", folder.display()))?;

    let temp_path = folder.join(format!("freedish-sidecar.tmp.{}", std::process::id()));
    {
        let mut file = File::create(&temp_path)
            .map_err(|err| format!("Unable to create {}: {err}", temp_path.display()))?;
        file.write_all(bytes)
            .map_err(|err| format!("Unable to write {}: {err}", temp_path.display()))?;
        file.sync_all()
            .map_err(|err| format!("Unable to flush {}: {err}", temp_path.display()))?;
    }

    match fs::rename(&temp_path, &target) {
        Ok(()) => Ok(target),
        Err(rename_err) => {
            let _ = fs::remove_file(&temp_path);
            if file_matches_expected(&target, expected_len, expected_hash) {
                Ok(target)
            } else {
                Err(format!(
                    "Unable to place sidecar at {}: {rename_err}",
                    target.display()
                ))
            }
        }
    }
}

fn generate_sidecar_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|err| format!("Failed to generate CSPRNG sidecar token: {err}"))?;
    Ok(bytes_to_hex(&bytes))
}

fn bytes_to_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

#[allow(dead_code)]
fn file_matches_expected(path: &Path, expected_len: u64, expected_hash: &str) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() || meta.len() != expected_len {
        return false;
    }
    sha256_hex_file(path).as_deref() == Some(expected_hash)
}

#[allow(dead_code)]
fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    bytes_to_hex(&digest)
}

#[allow(dead_code)]
fn sha256_hex_file(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    Some(bytes_to_hex(&digest))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_hex_matches_known_digest_and_rejects_mismatch() {
        let digest = sha256_hex(b"abc");
        assert_eq!(digest.len(), 64);
        assert!(digest.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        assert_eq!(
            digest,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_ne!(sha256_hex(b"tampered-sidecar"), digest);
    }

    #[test]
    fn file_matches_expected_verifies_sha256_and_rejects_tampering() {
        let temp_dir = std::env::temp_dir().join(format!(
            "freedish-sidecar-sha256-test-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&temp_dir).expect("create temp test dir");
        let file_path = temp_dir.join("payload.bin");
        let payload = b"hello sidecar binary";
        std::fs::write(&file_path, payload).expect("write test payload");

        let expected_hash = sha256_hex(payload);
        assert!(file_matches_expected(
            &file_path,
            payload.len() as u64,
            &expected_hash
        ));
        assert!(!file_matches_expected(
            &file_path,
            payload.len() as u64,
            &"0".repeat(64)
        ));
        assert!(!file_matches_expected(
            &file_path,
            (payload.len() + 1) as u64,
            &expected_hash
        ));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn generate_sidecar_token_returns_distinct_64_char_lowercase_hex_tokens() {
        let token_a = generate_sidecar_token().expect("token_a");
        let token_b = generate_sidecar_token().expect("token_b");

        assert_eq!(token_a.len(), 64);
        assert_eq!(token_b.len(), 64);
        assert!(token_a
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        assert!(token_b
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        assert_ne!(token_a, token_b);
    }

    #[test]
    fn release_env_policy_excludes_and_strips_test_proxy_overrides() {
        assert!(is_forwarded_env_var("DISABLE_LIVE_FETCH"));
        assert!(!forwarded_env_vars_for_build(false).contains(&"ALLOW_LOOPBACK_PROXY"));
        assert!(!forwarded_env_vars_for_build(false).contains(&"PROXY_ALLOW_LOCAL_TEST_PORTS"));
        assert!(stripped_env_vars_for_build(false).contains(&"ALLOW_LOOPBACK_PROXY"));
        assert!(stripped_env_vars_for_build(false).contains(&"PROXY_ALLOW_LOCAL_TEST_PORTS"));

        #[cfg(not(debug_assertions))]
        {
            assert!(!is_forwarded_env_var("ALLOW_LOOPBACK_PROXY"));
            assert!(!is_forwarded_env_var("PROXY_ALLOW_LOCAL_TEST_PORTS"));
        }
        #[cfg(debug_assertions)]
        {
            assert!(is_forwarded_env_var("ALLOW_LOOPBACK_PROXY"));
            assert!(is_forwarded_env_var("PROXY_ALLOW_LOCAL_TEST_PORTS"));
        }
    }
}
