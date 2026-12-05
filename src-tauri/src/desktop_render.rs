use crate::desktop_hw;
use crate::pdfium_worker::{read_frame, write_frame, WorkerRequest, WorkerResponse};
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::io::{BufReader, BufWriter};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::{Duration, Instant};
use tauri::State;
use tokio::sync::oneshot;

const TEMP_RENDER_DIR_NAME: &str = "HezPDF-Render";
const INLINE_BYTES_THRESHOLD: usize = 8 * 1024 * 1024; // 8 MiB
const MIN_FREE_RAM_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB
const RAM_CHECK_INTERVAL_MS: u64 = 250;
const MAX_FG_QUEUE: usize = 12;
const MAX_BG_QUEUE: usize = 32;

static NEXT_TEMP_DOC_ID: AtomicU64 = AtomicU64::new(1);

pub fn temp_render_dir() -> PathBuf {
    std::env::temp_dir().join(TEMP_RENDER_DIR_NAME)
}

pub fn clear_temp_render_dir_internal() {
    let dir = temp_render_dir();
    if dir.exists() {
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Shared `pdfium.dll` locator used by both `desktop_print.rs` and `desktop_render.rs`.
/// Exact search order:
/// 1. `resource_dir` (`pdfium.dll`, `resources/pdfium.dll`)
/// 2. `src-tauri/resources/pdfium.dll` (CARGO_MANIFEST_DIR and relative)
/// 3. Next to current executable (`pdfium.dll`, `resources/pdfium.dll`)
/// 4. System PATH
pub fn locate_pdfium_dll(resource_dir: Option<&Path>) -> Result<PathBuf, String> {
    #[cfg(target_os = "windows")]
    let lib_name = "pdfium.dll";
    #[cfg(target_os = "macos")]
    let lib_name = "libpdfium.dylib";
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let lib_name = "libpdfium.so";

    let mut candidates: Vec<PathBuf> = Vec::new();

    // 1. Tauri resource_dir
    if let Some(dir) = resource_dir {
        candidates.push(dir.join(lib_name));
        candidates.push(dir.join("resources").join(lib_name));
    }

    // 2. Dev fallback: src-tauri/resources/pdfium.dll
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join(lib_name),
    );
    candidates.push(PathBuf::from("src-tauri").join("resources").join(lib_name));

    // 3. Directory next to current executable
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join(lib_name));
            candidates.push(exe_dir.join("resources").join(lib_name));
        }
    }

    for path in &candidates {
        if path.is_file() {
            return Ok(path.clone());
        }
    }

    // 4. System PATH
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(lib_name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }

    let searched: Vec<String> = candidates
        .iter()
        .map(|p| p.display().to_string())
        .collect();
    Err(format!(
        "Could not locate {lib_name}. Searched: [{}], and system PATH",
        searched.join(", ")
    ))
}

#[cfg(target_os = "windows")]
mod win_platform {
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    use windows::Win32::System::Threading::{
        BELOW_NORMAL_PRIORITY_CLASS, CREATE_NO_WINDOW, NORMAL_PRIORITY_CLASS,
    };

    // PORTABILITY-AUDIT [Linux, macOS]: Replace Win32 creation flags (CREATE_NO_WINDOW,
    // NORMAL_PRIORITY_CLASS, BELOW_NORMAL_PRIORITY_CLASS) with `setpriority(PRIO_PROCESS, pid, 10)`
    // / `nice` on Linux and `setpriority` or `pthread_set_qos_class_self_np(QOS_CLASS_UTILITY)` on macOS.
    pub fn worker_creation_flags(is_foreground: bool) -> u32 {
        let priority = if is_foreground {
            NORMAL_PRIORITY_CLASS.0
        } else {
            BELOW_NORMAL_PRIORITY_CLASS.0
        };
        CREATE_NO_WINDOW.0 | priority
    }

    // PORTABILITY-AUDIT [Linux, macOS]: Replace Win32 Job Object (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)
    // with `prctl(PR_SET_PDEATHSIG, SIGKILL)` in the child `pre_exec` hook on Linux, and a parent-PID
    // kqueue `EVFILT_PROC`/`NOTE_EXIT` monitor (or stdin EOF watchdog) on macOS.
    pub struct WorkerJobObject {
        handle: HANDLE,
    }

    unsafe impl Send for WorkerJobObject {}
    unsafe impl Sync for WorkerJobObject {}

    impl WorkerJobObject {
        pub fn new() -> Result<Self, String> {
            unsafe {
                let handle = CreateJobObjectW(None, PCWSTR::null())
                    .map_err(|e| format!("CreateJobObjectW failed: {e}"))?;

                let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

                if let Err(e) = SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const std::ffi::c_void,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                ) {
                    let _ = CloseHandle(handle);
                    return Err(format!("SetInformationJobObject failed: {e}"));
                }

                Ok(Self { handle })
            }
        }

        pub fn assign_child(&self, child: &Child) -> Result<(), String> {
            let raw = child.as_raw_handle();
            unsafe {
                AssignProcessToJobObject(self.handle, HANDLE(raw))
                    .map_err(|e| format!("AssignProcessToJobObject failed: {e}"))
            }
        }
    }

    impl Drop for WorkerJobObject {
        fn drop(&mut self) {
            if !self.handle.is_invalid() {
                unsafe {
                    let _ = CloseHandle(self.handle);
                }
            }
        }
    }

    // PORTABILITY-AUDIT [Linux, macOS]: Replace Win32 GlobalMemoryStatusEx with Linux `/proc/meminfo`
    // (`MemAvailable`) and macOS `host_statistics64(HOST_VM_INFO64)` for live RAM pressure eviction.
    pub fn query_available_ram_bytes() -> u64 {
        let mut status = MEMORYSTATUSEX {
            dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        if unsafe { GlobalMemoryStatusEx(&mut status) }.is_ok() {
            status.ullAvailPhys
        } else {
            0
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod win_platform {
    use std::process::Child;

    pub struct WorkerJobObject;

    impl WorkerJobObject {
        pub fn new() -> Result<Self, String> {
            Ok(Self)
        }

        pub fn assign_child(&self, _child: &Child) -> Result<(), String> {
            Ok(())
        }
    }

    // PORTABILITY-AUDIT [Linux, macOS]: Replace Win32 GlobalMemoryStatusEx with Linux `/proc/meminfo`
    // (`MemAvailable`) and macOS `host_statistics64(HOST_VM_INFO64)` for live RAM pressure eviction.
    pub fn query_available_ram_bytes() -> u64 {
        0
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderEngineStatus {
    pub pdfium_available: bool,
    pub pdfium_path: Option<String>,
    pub pdfium_error: Option<String>,
    pub foreground_workers: u32,
    pub background_workers: u32,
    pub rust_cache_bytes: u64,
    pub rust_cache_entries: usize,
}

#[derive(Clone)]
enum DocSource {
    Path(PathBuf),
    InlineBytes(Arc<Vec<u8>>),
    TempFile(PathBuf),
}

#[derive(Clone)]
struct RegisteredDoc {
    revision: u32,
    source: DocSource,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct RenderCacheKey {
    doc_key: String,
    revision: u32,
    page_index: u32,
    width_px: u32,
    height_px: u32,
}

struct RenderCacheEntry {
    data: Arc<Vec<u8>>,
    size_bytes: u64,
    last_used: u64,
}

struct RustRenderCache {
    entries: HashMap<RenderCacheKey, RenderCacheEntry>,
    total_bytes: u64,
    max_bytes: u64,
    access_counter: u64,
    last_ram_check: Option<Instant>,
    last_avail_ram: u64,
}

impl RustRenderCache {
    fn new(max_bytes: u64) -> Self {
        Self {
            entries: HashMap::new(),
            total_bytes: 0,
            max_bytes,
            access_counter: 0,
            last_ram_check: None,
            last_avail_ram: u64::MAX,
        }
    }

    fn check_ram_pressure(&mut self) -> bool {
        let now = Instant::now();
        let should_poll = match self.last_ram_check {
            Some(prev) => now.duration_since(prev) >= Duration::from_millis(RAM_CHECK_INTERVAL_MS),
            None => true,
        };
        if should_poll {
            self.last_ram_check = Some(now);
            let avail = win_platform::query_available_ram_bytes();
            if avail > 0 {
                self.last_avail_ram = avail;
            }
        }

        if self.last_avail_ram > 0 && self.last_avail_ram < MIN_FREE_RAM_BYTES {
            self.evict_under_pressure();
            return true;
        }
        false
    }

    fn evict_under_pressure(&mut self) {
        if self.entries.is_empty() {
            return;
        }
        // Evict oldest half (or all if small) to relieve memory pressure quickly
        let target_bytes = self.total_bytes / 4;
        while self.total_bytes > target_bytes && !self.entries.is_empty() {
            self.evict_one_lru();
        }
    }

    fn evict_one_lru(&mut self) {
        let oldest = self
            .entries
            .iter()
            .min_by_key(|(_, v)| v.last_used)
            .map(|(k, _)| k.clone());
        if let Some(key) = oldest {
            if let Some(removed) = self.entries.remove(&key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.size_bytes);
            }
        }
    }

    fn get(&mut self, key: &RenderCacheKey) -> Option<Arc<Vec<u8>>> {
        self.check_ram_pressure();
        if let Some(entry) = self.entries.get_mut(key) {
            self.access_counter = self.access_counter.wrapping_add(1);
            entry.last_used = self.access_counter;
            return Some(Arc::clone(&entry.data));
        }
        None
    }

    fn insert(&mut self, key: RenderCacheKey, data: Arc<Vec<u8>>) {
        if self.check_ram_pressure() {
            return;
        }
        let size = data.len() as u64;
        if size > self.max_bytes {
            return;
        }
        if let Some(prev) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.size_bytes);
        }
        while self.total_bytes + size > self.max_bytes && !self.entries.is_empty() {
            self.evict_one_lru();
        }
        self.access_counter = self.access_counter.wrapping_add(1);
        self.entries.insert(
            key,
            RenderCacheEntry {
                data,
                size_bytes: size,
                last_used: self.access_counter,
            },
        );
        self.total_bytes = self.total_bytes.saturating_add(size);
    }

    fn remove_doc(&mut self, doc_key: &str) {
        self.entries.retain(|k, v| {
            if k.doc_key == doc_key {
                self.total_bytes = self.total_bytes.saturating_sub(v.size_bytes);
                false
            } else {
                true
            }
        });
    }

    fn remove_doc_older_revisions(&mut self, doc_key: &str, keep_revision: u32) {
        self.entries.retain(|k, v| {
            if k.doc_key == doc_key && k.revision != keep_revision {
                self.total_bytes = self.total_bytes.saturating_sub(v.size_bytes);
                false
            } else {
                true
            }
        });
    }

    fn stats(&self) -> (u64, usize) {
        (self.total_bytes, self.entries.len())
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ClipRect {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
}

struct RenderJob {
    doc_key: String,
    revision: u32,
    page_index: u32,
    width_px: u32,
    height_px: u32,
    clip: Option<ClipRect>,
    reply: oneshot::Sender<Result<Vec<u8>, String>>,
}

struct SharedPoolQueues {
    fg_queue: VecDeque<RenderJob>,
    bg_queue: VecDeque<RenderJob>,
    shutdown: bool,
}

struct WorkerProcess {
    child: Child,
    stdin: BufWriter<ChildStdin>,
    stdout: BufReader<ChildStdout>,
    synced_docs: HashMap<String, u32>,
}

impl WorkerProcess {
    fn spawn(
        pdfium_path: &Path,
        job_object: Option<&win_platform::WorkerJobObject>,
        is_foreground: bool,
    ) -> Result<Self, String> {
        let exe = std::env::current_exe()
            .map_err(|e| format!("Failed to resolve current executable path: {e}"))?;

        let mut cmd = Command::new(&exe);
        cmd.arg("--pdfium-worker")
            .arg("--pdfium-path")
            .arg(pdfium_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(win_platform::worker_creation_flags(is_foreground));
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = is_foreground;
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn --pdfium-worker process: {e}"))?;

        if let Some(job) = job_object {
            if let Err(e) = job.assign_child(&child) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e);
            }
        }

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Failed to acquire worker stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to acquire worker stdout".to_string())?;

        Ok(Self {
            child,
            stdin: BufWriter::new(stdin),
            stdout: BufReader::new(stdout),
            synced_docs: HashMap::new(),
        })
    }

    fn send_cmd(
        &mut self,
        req: &WorkerRequest,
        payload: &[u8],
    ) -> Result<(WorkerResponse, Vec<u8>), String> {
        let header_json = serde_json::to_vec(req)
            .map_err(|e| format!("Failed to serialize worker request: {e}"))?;
        write_frame(&mut self.stdin, &header_json, payload)
            .map_err(|e| format!("Worker pipe write failed: {e}"))?;

        let (resp_header, resp_payload) = read_frame(&mut self.stdout)
            .map_err(|e| format!("Worker pipe read failed: {e}"))?
            .ok_or_else(|| "Worker process exited unexpectedly (EOF)".to_string())?;

        let resp: WorkerResponse = serde_json::from_slice(&resp_header)
            .map_err(|e| format!("Invalid worker response JSON: {e}"))?;

        Ok((resp, resp_payload))
    }

    fn ensure_doc_open(&mut self, doc_key: &str, doc: &RegisteredDoc) -> Result<(), String> {
        if self.synced_docs.get(doc_key) == Some(&doc.revision) {
            return Ok(());
        }

        let (resp, _) = match &doc.source {
            DocSource::Path(path) | DocSource::TempFile(path) => self.send_cmd(
                &WorkerRequest::OpenPath {
                    doc_key: doc_key.to_string(),
                    revision: doc.revision,
                    path: path.to_string_lossy().into_owned(),
                },
                &[],
            )?,
            DocSource::InlineBytes(bytes) => self.send_cmd(
                &WorkerRequest::OpenBytes {
                    doc_key: doc_key.to_string(),
                    revision: doc.revision,
                },
                bytes.as_slice(),
            )?,
        };

        if !resp.ok {
            return Err(resp
                .error
                .unwrap_or_else(|| "Worker failed to open document".to_string()));
        }

        self.synced_docs.insert(doc_key.to_string(), doc.revision);
        Ok(())
    }

    fn close_doc(&mut self, doc_key: &str) -> Result<(), String> {
        if self.synced_docs.remove(doc_key).is_none() {
            return Ok(());
        }
        let (resp, _) = self.send_cmd(
            &WorkerRequest::CloseDoc {
                doc_key: doc_key.to_string(),
            },
            &[],
        )?;
        if !resp.ok {
            return Err(resp
                .error
                .unwrap_or_else(|| "Worker failed to close document".to_string()));
        }
        Ok(())
    }

    fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    fn terminate(mut self) {
        drop(self.stdin);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct WorkerRuntime {
    pdfium_path: PathBuf,
    job_object: Option<Arc<win_platform::WorkerJobObject>>,
    docs: Arc<RwLock<HashMap<String, RegisteredDoc>>>,
    queues: Arc<(Mutex<SharedPoolQueues>, Condvar)>,
    pending_closes: Arc<Mutex<Vec<String>>>,
    pdfium_available: Arc<AtomicBool>,
    pdfium_error: Arc<Mutex<Option<String>>>,
    is_foreground: bool,
    allow_bg_fallback: bool,
}

impl WorkerRuntime {
    fn run_loop(self) {
        let mut proc_opt: Option<WorkerProcess> = None;

        loop {
            // Drain any pending CloseDoc notifications if process is alive
            let closes: Vec<String> = {
                if let Ok(mut guard) = self.pending_closes.lock() {
                    if guard.is_empty() {
                        Vec::new()
                    } else {
                        std::mem::take(&mut *guard)
                    }
                } else {
                    Vec::new()
                }
            };

            if !closes.is_empty() {
                if let Some(ref mut proc) = proc_opt {
                    let mut failed = false;
                    for key in closes {
                        if proc.close_doc(&key).is_err() {
                            failed = true;
                            break;
                        }
                    }
                    if failed {
                        if let Some(dead) = proc_opt.take() {
                            dead.terminate();
                        }
                    }
                }
            }

            // Wait for next job
            let job = {
                let (lock, cvar) = &*self.queues;
                let mut state = match lock.lock() {
                    Ok(g) => g,
                    Err(_) => break,
                };
                loop {
                    if state.shutdown {
                        if let Some(p) = proc_opt.take() {
                            p.terminate();
                        }
                        return;
                    }
                    if self.is_foreground {
                        // Foreground worker pops newest FG job (LIFO) for immediate viewport responsiveness
                        if let Some(j) = state.fg_queue.pop_back() {
                            break j;
                        }
                        if self.allow_bg_fallback {
                            if let Some(j) = state.bg_queue.pop_front() {
                                break j;
                            }
                        }
                    } else if let Some(j) = state.bg_queue.pop_front() {
                        break j;
                    }
                    state = match cvar.wait(state) {
                        Ok(g) => g,
                        Err(_) => return,
                    };
                }
            };

            // Skip if caller already dropped its receiver
            if job.reply.is_closed() {
                continue;
            }

            let doc_snapshot = {
                let guard = match self.docs.read() {
                    Ok(g) => g,
                    Err(_) => {
                        let _ = job.reply.send(Err("Document registry lock poisoned".into()));
                        continue;
                    }
                };
                match guard.get(&job.doc_key) {
                    Some(d) if d.revision == job.revision => d.clone(),
                    Some(d) => {
                        let _ = job.reply.send(Err(format!(
                            "Document '{}' revision mismatch (requested {}, registered {})",
                            job.doc_key, job.revision, d.revision
                        )));
                        continue;
                    }
                    None => {
                        let _ = job.reply.send(Err(format!(
                            "Document '{}' is not registered",
                            job.doc_key
                        )));
                        continue;
                    }
                }
            };

            let result = self.execute_render_with_respawn(&mut proc_opt, &job, &doc_snapshot);
            let _ = job.reply.send(result);
        }

        if let Some(p) = proc_opt.take() {
            p.terminate();
        }
    }

    fn execute_render_with_respawn(
        &self,
        proc_opt: &mut Option<WorkerProcess>,
        job: &RenderJob,
        doc: &RegisteredDoc,
    ) -> Result<Vec<u8>, String> {
        let mut last_err = String::new();

        for attempt in 0..2 {
            // Auto-respawn if missing or exited unexpectedly
            let needs_spawn = match proc_opt {
                Some(p) => !p.is_alive(),
                None => true,
            };
            if needs_spawn {
                if let Some(dead) = proc_opt.take() {
                    dead.terminate();
                }
                match WorkerProcess::spawn(
                    &self.pdfium_path,
                    self.job_object.as_deref(),
                    self.is_foreground,
                ) {
                    Ok(fresh) => *proc_opt = Some(fresh),
                    Err(e) => {
                        if attempt == 1 {
                            self.pdfium_available.store(false, Ordering::Relaxed);
                            if let Ok(mut err_guard) = self.pdfium_error.lock() {
                                *err_guard = Some(e.clone());
                            }
                            return Err(e);
                        }
                        last_err = e;
                        continue;
                    }
                }
            }

            let proc = match proc_opt.as_mut() {
                Some(p) => p,
                None => continue,
            };

            if let Err(e) = proc.ensure_doc_open(&job.doc_key, doc) {
                last_err = e;
                if let Some(dead) = proc_opt.take() {
                    dead.terminate();
                }
                continue;
            }

            let req = WorkerRequest::RenderRegion {
                doc_key: job.doc_key.clone(),
                revision: job.revision,
                page_index: job.page_index,
                width_px: job.width_px,
                height_px: job.height_px,
                clip_x: job.clip.as_ref().map(|c| c.x),
                clip_y: job.clip.as_ref().map(|c| c.y),
                clip_w: job.clip.as_ref().map(|c| c.w),
                clip_h: job.clip.as_ref().map(|c| c.h),
            };

            match proc.send_cmd(&req, &[]) {
                Ok((resp, payload)) if resp.ok => return Ok(payload),
                Ok((resp, _)) if resp.code.as_deref() == Some("DOC_NOT_OPEN") => {
                    // Worker evicted this doc from its LRU cache; re-open and retry once
                    proc.synced_docs.remove(&job.doc_key);
                    if let Err(e) = proc.ensure_doc_open(&job.doc_key, doc) {
                        last_err = e;
                        if let Some(dead) = proc_opt.take() {
                            dead.terminate();
                        }
                        continue;
                    }
                    match proc.send_cmd(&req, &[]) {
                        Ok((resp2, payload2)) if resp2.ok => return Ok(payload2),
                        Ok((resp2, _)) => {
                            return Err(resp2
                                .error
                                .unwrap_or_else(|| "PDFium render failed".to_string()));
                        }
                        Err(e) => {
                            last_err = e;
                            if let Some(dead) = proc_opt.take() {
                                dead.terminate();
                            }
                            continue;
                        }
                    }
                }
                Ok((resp, _)) => {
                    // Logical render error (e.g. invalid page index) — do not kill worker
                    return Err(resp
                        .error
                        .unwrap_or_else(|| "PDFium render failed".to_string()));
                }
                Err(e) => {
                    // Pipe/process error — kill and respawn on next iteration
                    last_err = e;
                    if let Some(dead) = proc_opt.take() {
                        dead.terminate();
                    }
                    continue;
                }
            }
        }

        Err(if last_err.is_empty() {
            "PDFium worker failed to render page".to_string()
        } else {
            last_err
        })
    }
}

pub struct RenderEngineState {
    pdfium_available: Arc<AtomicBool>,
    pdfium_path: Option<PathBuf>,
    pdfium_error: Arc<Mutex<Option<String>>>,
    foreground_workers: u32,
    background_workers: u32,
    docs: Arc<RwLock<HashMap<String, RegisteredDoc>>>,
    cache: Arc<Mutex<RustRenderCache>>,
    queues: Arc<(Mutex<SharedPoolQueues>, Condvar)>,
    worker_close_queues: Vec<Arc<Mutex<Vec<String>>>>,
    _job_object: Option<Arc<win_platform::WorkerJobObject>>,
}

impl RenderEngineState {
    pub fn initialize(resource_dir: Option<&Path>) -> Self {
        clear_temp_render_dir_internal();

        let hw = desktop_hw::collect_hardware_info();
        let ram_gb = (hw.total_ram_bytes as f64 / (1024.0 * 1024.0 * 1024.0)).round() as u64;
        let cache_budget_bytes: u64 = if ram_gb >= 16 {
            256 * 1024 * 1024
        } else if ram_gb >= 8 {
            128 * 1024 * 1024
        } else {
            64 * 1024 * 1024
        };

        let docs = Arc::new(RwLock::new(HashMap::new()));
        let cache = Arc::new(Mutex::new(RustRenderCache::new(cache_budget_bytes)));
        let queues = Arc::new((
            Mutex::new(SharedPoolQueues {
                fg_queue: VecDeque::new(),
                bg_queue: VecDeque::new(),
                shutdown: false,
            }),
            Condvar::new(),
        ));

        let pdfium_path = match locate_pdfium_dll(resource_dir) {
            Ok(p) => p,
            Err(reason) => {
                return Self {
                    pdfium_available: Arc::new(AtomicBool::new(false)),
                    pdfium_path: None,
                    pdfium_error: Arc::new(Mutex::new(Some(reason))),
                    foreground_workers: 0,
                    background_workers: 0,
                    docs,
                    cache,
                    queues,
                    worker_close_queues: Vec::new(),
                    _job_object: None,
                };
            }
        };

        let job_object = match win_platform::WorkerJobObject::new() {
            Ok(j) => Some(Arc::new(j)),
            Err(e) => {
                log::warn!("Failed to create Windows Job Object for PDFium workers: {e}");
                None
            }
        };

        let foreground_workers: u32 = 1;
        let by_cores = hw.cpu_physical_cores / 2;
        let by_ram = (ram_gb / 8) as u32;
        let background_workers: u32 = by_cores.min(by_ram).min(4);

        let pdfium_available = Arc::new(AtomicBool::new(true));
        let pdfium_error = Arc::new(Mutex::new(None));
        let mut worker_close_queues = Vec::new();

        // Spawn 1 dedicated Foreground worker thread
        {
            let close_q = Arc::new(Mutex::new(Vec::new()));
            worker_close_queues.push(Arc::clone(&close_q));
            let runtime = WorkerRuntime {
                pdfium_path: pdfium_path.clone(),
                job_object: job_object.clone(),
                docs: Arc::clone(&docs),
                queues: Arc::clone(&queues),
                pending_closes: close_q,
                pdfium_available: Arc::clone(&pdfium_available),
                pdfium_error: Arc::clone(&pdfium_error),
                is_foreground: true,
                allow_bg_fallback: background_workers == 0,
            };
            let _ = std::thread::Builder::new()
                .name("pdfium-fg-0".into())
                .spawn(move || runtime.run_loop());
        }

        // Spawn hardware-scaled Background L2 worker threads
        for idx in 0..background_workers {
            let close_q = Arc::new(Mutex::new(Vec::new()));
            worker_close_queues.push(Arc::clone(&close_q));
            let runtime = WorkerRuntime {
                pdfium_path: pdfium_path.clone(),
                job_object: job_object.clone(),
                docs: Arc::clone(&docs),
                queues: Arc::clone(&queues),
                pending_closes: close_q,
                pdfium_available: Arc::clone(&pdfium_available),
                pdfium_error: Arc::clone(&pdfium_error),
                is_foreground: false,
                allow_bg_fallback: false,
            };
            let _ = std::thread::Builder::new()
                .name(format!("pdfium-bg-{idx}"))
                .spawn(move || runtime.run_loop());
        }

        Self {
            pdfium_available,
            pdfium_path: Some(pdfium_path),
            pdfium_error,
            foreground_workers,
            background_workers,
            docs,
            cache,
            queues,
            worker_close_queues,
            _job_object: job_object,
        }
    }

    pub fn status(&self) -> RenderEngineStatus {
        let available = self.pdfium_available.load(Ordering::Relaxed);
        let error = self.pdfium_error.lock().ok().and_then(|g| g.clone());
        let (rust_cache_bytes, rust_cache_entries) = self
            .cache
            .lock()
            .map(|c| c.stats())
            .unwrap_or((0, 0));

        RenderEngineStatus {
            pdfium_available: available,
            pdfium_path: self
                .pdfium_path
                .as_ref()
                .map(|p| p.to_string_lossy().into_owned()),
            pdfium_error: error,
            foreground_workers: if available { self.foreground_workers } else { 0 },
            background_workers: if available { self.background_workers } else { 0 },
            rust_cache_bytes,
            rust_cache_entries,
        }
    }

    fn register_doc(&self, doc_key: String, revision: u32, source: DocSource) -> Result<(), String> {
        let old_doc = {
            let mut guard = self
                .docs
                .write()
                .map_err(|_| "Document registry lock poisoned".to_string())?;
            guard.insert(doc_key.clone(), RegisteredDoc { revision, source })
        };

        if let Some(prev) = old_doc {
            if let DocSource::TempFile(old_path) = prev.source {
                let _ = std::fs::remove_file(old_path);
            }
        }

        if let Ok(mut cache) = self.cache.lock() {
            cache.remove_doc_older_revisions(&doc_key, revision);
        }

        Ok(())
    }

    fn unregister_doc(&self, doc_key: &str) -> Result<(), String> {
        let removed = {
            let mut guard = self
                .docs
                .write()
                .map_err(|_| "Document registry lock poisoned".to_string())?;
            guard.remove(doc_key)
        };

        if let Some(prev) = removed {
            if let DocSource::TempFile(old_path) = prev.source {
                let _ = std::fs::remove_file(old_path);
            }
        }

        if let Ok(mut cache) = self.cache.lock() {
            cache.remove_doc(doc_key);
        }

        for cq in &self.worker_close_queues {
            if let Ok(mut list) = cq.lock() {
                list.push(doc_key.to_string());
            }
        }
        self.queues.1.notify_all();

        Ok(())
    }

    fn enqueue_render(
        &self,
        doc_key: String,
        revision: u32,
        page_index: u32,
        width_px: u32,
        height_px: u32,
        clip: Option<ClipRect>,
        tier: &str,
    ) -> Result<oneshot::Receiver<Result<Vec<u8>, String>>, String> {
        if !self.pdfium_available.load(Ordering::Relaxed) {
            let err = self
                .pdfium_error
                .lock()
                .ok()
                .and_then(|g| g.clone())
                .unwrap_or_else(|| "PDFium render engine is unavailable".to_string());
            return Err(err);
        }

        let (tx, rx) = oneshot::channel();
        let job = RenderJob {
            doc_key,
            revision,
            page_index,
            width_px,
            height_px,
            clip,
            reply: tx,
        };

        let (lock, cvar) = &*self.queues;
        let mut state = lock
            .lock()
            .map_err(|_| "Render queue lock poisoned".to_string())?;

        if tier.eq_ignore_ascii_case("fg") {
            // Preempt any queued FG job for the exact same (docKey, pageIndex, clip)
            let mut idx = 0;
            while idx < state.fg_queue.len() {
                let same_target = state.fg_queue[idx].doc_key == job.doc_key
                    && state.fg_queue[idx].page_index == job.page_index
                    && state.fg_queue[idx].clip == job.clip;
                if same_target {
                    if let Some(stale) = state.fg_queue.remove(idx) {
                        let _ = stale.reply.send(Err("Render superseded".to_string()));
                    }
                } else {
                    idx += 1;
                }
            }
            while state.fg_queue.len() >= MAX_FG_QUEUE {
                if let Some(oldest) = state.fg_queue.pop_front() {
                    let _ = oldest.reply.send(Err("Render superseded".to_string()));
                }
            }
            state.fg_queue.push_back(job);
        } else {
            while state.bg_queue.len() >= MAX_BG_QUEUE {
                if let Some(oldest) = state.bg_queue.pop_front() {
                    let _ = oldest.reply.send(Err("Background render queue full".to_string()));
                }
            }
            state.bg_queue.push_back(job);
        }

        cvar.notify_all();
        Ok(rx)
    }
}

impl Drop for RenderEngineState {
    fn drop(&mut self) {
        if let Ok(mut state) = self.queues.0.lock() {
            state.shutdown = true;
        }
        self.queues.1.notify_all();
    }
}

fn percent_decode_header(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("Incomplete percent-encoding in header".to_string());
            }
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3])
                .map_err(|_| "Invalid UTF-8 in percent-encoded sequence".to_string())?;
            let val = u8::from_str_radix(hex, 16)
                .map_err(|_| format!("Invalid hex in percent-encoded sequence: %{hex}"))?;
            out.push(val);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|e| format!("Decoded header is not valid UTF-8: {e}"))
}

#[tauri::command]
pub fn desktop_get_render_engine_status(
    state: State<'_, RenderEngineState>,
) -> RenderEngineStatus {
    state.status()
}

#[tauri::command]
pub fn desktop_render_register_doc_path(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    revision: u32,
    path: String,
) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Document path cannot be empty".to_string());
    }
    state.register_doc(doc_key, revision, DocSource::Path(PathBuf::from(trimmed)))
}

#[tauri::command]
pub async fn desktop_render_register_doc_bytes(
    state: State<'_, RenderEngineState>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let raw_key = request
        .headers()
        .get("x-doc-key")
        .ok_or_else(|| "Missing x-doc-key header".to_string())?
        .to_str()
        .map_err(|e| format!("Invalid x-doc-key header: {e}"))?;
    let doc_key = percent_decode_header(raw_key)?;

    let raw_rev = request
        .headers()
        .get("x-doc-revision")
        .ok_or_else(|| "Missing x-doc-revision header".to_string())?
        .to_str()
        .map_err(|e| format!("Invalid x-doc-revision header: {e}"))?;
    let revision: u32 = raw_rev
        .trim()
        .parse()
        .map_err(|e| format!("Invalid x-doc-revision value '{raw_rev}': {e}"))?;

    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(data) => data.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("Expected raw binary body for desktop_render_register_doc_bytes".to_string());
        }
    };

    if bytes.is_empty() {
        return Err("PDF bytes payload is empty".to_string());
    }

    if bytes.len() <= INLINE_BYTES_THRESHOLD {
        state.register_doc(doc_key, revision, DocSource::InlineBytes(Arc::new(bytes)))
    } else {
        let seq = NEXT_TEMP_DOC_ID.fetch_add(1, Ordering::Relaxed);
        let temp_path = tauri::async_runtime::spawn_blocking(move || {
            let dir = temp_render_dir();
            if !dir.exists() {
                std::fs::create_dir_all(&dir)
                    .map_err(|e| format!("Failed to create HezPDF-Render temp dir: {e}"))?;
            }
            let file_path = dir.join(format!("doc_{seq}_r{revision}.pdf"));
            std::fs::write(&file_path, &bytes)
                .map_err(|e| format!("Failed to write temp render PDF: {e}"))?;
            Ok::<PathBuf, String>(file_path)
        })
        .await
        .map_err(|e| format!("Temp render PDF write task failed: {e}"))??;

        state.register_doc(doc_key, revision, DocSource::TempFile(temp_path))
    }
}

#[tauri::command]
pub fn desktop_render_unregister_doc(
    state: State<'_, RenderEngineState>,
    doc_key: String,
) -> Result<(), String> {
    state.unregister_doc(&doc_key)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn desktop_render_page_rgba(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    revision: u32,
    page_index: u32,
    width_px: u32,
    height_px: u32,
    clip_x: Option<i32>,
    clip_y: Option<i32>,
    clip_w: Option<u32>,
    clip_h: Option<u32>,
    tier: String,
) -> Result<tauri::ipc::Response, String> {
    let clip = match (clip_x, clip_y, clip_w, clip_h) {
        (Some(x), Some(y), Some(w), Some(h)) => Some(ClipRect { x, y, w, h }),
        _ => None,
    };

    // Check Rust L2 render cache for unclipped full-page renders
    let cache_key = if clip.is_none() {
        Some(RenderCacheKey {
            doc_key: doc_key.clone(),
            revision,
            page_index,
            width_px,
            height_px,
        })
    } else {
        None
    };

    if let Some(ref key) = cache_key {
        if let Ok(mut cache) = state.cache.lock() {
            if let Some(hit) = cache.get(key) {
                return Ok(tauri::ipc::Response::new(hit.as_ref().clone()));
            }
        }
    }

    let rx = state.enqueue_render(
        doc_key,
        revision,
        page_index,
        width_px,
        height_px,
        clip,
        &tier,
    )?;

    let rendered = rx
        .await
        .map_err(|_| "Render worker dropped request channel".to_string())??;

    if let Some(key) = cache_key {
        if let Ok(mut cache) = state.cache.lock() {
            cache.insert(key, Arc::new(rendered.clone()));
        }
    }

    Ok(tauri::ipc::Response::new(rendered))
}
