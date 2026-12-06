use crate::desktop_hw;
pub use crate::pdfium_worker::FastOpenPageDim;
use crate::pdfium_worker::{
    read_frame, write_frame, WorkerInspectResult, WorkerRequest, WorkerResponse,
};
use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::{Duration, Instant};
use tauri::State;
use tokio::sync::oneshot;

const TEMP_RENDER_DIR_NAME: &str = "HezPDF-Render";
const TEMP_CLEAN_HEZ_DIR_NAME: &str = "hezpdf-clean";
const INLINE_BYTES_THRESHOLD: usize = 8 * 1024 * 1024; // 8 MiB
const MIN_CACHE_BUDGET_BYTES: u64 = 128 * 1024 * 1024; // 128 MiB
const MAX_CACHE_BUDGET_BYTES: u64 = 1024 * 1024 * 1024; // 1024 MiB (startup auto-scale cap)
const MAX_DYNAMIC_CACHE_BUDGET_BYTES: u64 = 4096 * 1024 * 1024; // 4096 MiB (4 GiB user-configured cap)
const MIN_FREE_RAM_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB
const RAM_CHECK_INTERVAL_MS: u64 = 250;
const MAX_FG_QUEUE: usize = 24;
const MAX_BG_PREFETCH_QUEUE: usize = 128;
const MAX_BG_L2_QUEUE: usize = 32;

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

pub fn temp_clean_hez_dir() -> PathBuf {
    std::env::temp_dir().join(TEMP_CLEAN_HEZ_DIR_NAME)
}

fn is_clean_hez_temp_path(path: &Path) -> bool {
    let dir = temp_clean_hez_dir();
    if path == dir {
        return false;
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(parent) = path.parent() {
            parent
                .to_string_lossy()
                .eq_ignore_ascii_case(&dir.to_string_lossy())
        } else {
            false
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        path.parent() == Some(dir.as_path())
    }
}

pub fn clear_temp_clean_hez_dir_internal() {
    let dir = temp_clean_hez_dir();
    if dir.exists() {
        let _ = std::fs::remove_dir_all(&dir);
    }
}

fn remove_temp_file_best_effort(path: PathBuf) {
    if !path.exists() {
        return;
    }
    if std::fs::remove_file(&path).is_ok() || !path.exists() {
        return;
    }
    // On Windows, a PDFium worker closing its FPDF_DOCUMENT handle may release the file lock
    // a few milliseconds after CloseDoc is queued; retry briefly in a detached thread.
    let _ = std::thread::Builder::new()
        .name("hezpdf-temp-unlink".into())
        .spawn(move || {
            for delay_ms in [15u64, 75, 250] {
                std::thread::sleep(Duration::from_millis(delay_ms));
                if !path.exists() || std::fs::remove_file(&path).is_ok() {
                    break;
                }
            }
        });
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
    pub rust_cache_max_bytes: u64,
    pub rust_cache_entries: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FastOpenPdfResult {
    pub file_size_bytes: u64,
    pub page_count: u32,
    #[serde(rename = "page1WidthPt")]
    pub page1_width_pt: f32,
    #[serde(rename = "page1HeightPt")]
    pub page1_height_pt: f32,
    #[serde(rename = "page1Rotation")]
    pub page1_rotation: i32,
    pub pages: Vec<FastOpenPageDim>,
    pub has_hez_project: bool,
}

pub type DesktopFastOpenPdfInfo = FastOpenPdfResult;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractHezProjectResult {
    pub status: &'static str,
    pub payload_json: Option<String>,
    pub stripped_overlay_count: u32,
    pub clean_pdf_path: Option<String>,
    pub clean_revision: Option<u32>,
    pub has_external_annots: bool,
    pub reused_original_path: bool,
    pub hez_inspect_ms: f64,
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
struct ClipRect {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct RenderCacheKey {
    doc_key: String,
    revision: u32,
    page_index: u32,
    width_px: u32,
    height_px: u32,
    clip: Option<ClipRect>,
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

    fn contains(&self, key: &RenderCacheKey) -> bool {
        self.entries.contains_key(key)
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

    fn set_max_bytes(&mut self, max_bytes: u64) {
        let clamped = max_bytes.clamp(MIN_CACHE_BUDGET_BYTES, MAX_DYNAMIC_CACHE_BUDGET_BYTES);
        self.max_bytes = clamped;
        while self.total_bytes > self.max_bytes && !self.entries.is_empty() {
            self.evict_one_lru();
        }
    }

    fn stats(&self) -> (u64, u64, usize) {
        (self.total_bytes, self.max_bytes, self.entries.len())
    }
}

enum JobDelivery {
    Reply(oneshot::Sender<Result<Vec<u8>, String>>),
    PrefetchIntoCache,
}

struct RenderJob {
    doc_key: String,
    revision: u32,
    page_index: u32,
    width_px: u32,
    height_px: u32,
    clip: Option<ClipRect>,
    format: Option<String>,
    bg_priority: u8,
    delivery: JobDelivery,
}

fn insert_bg_prefetch_sorted(queue: &mut VecDeque<RenderJob>, job: RenderJob) {
    if let Some(idx) = queue
        .iter()
        .position(|existing| existing.bg_priority > job.bg_priority)
    {
        queue.insert(idx, job);
    } else {
        queue.push_back(job);
    }
}

impl RenderJob {
    fn cache_key(&self) -> RenderCacheKey {
        RenderCacheKey {
            doc_key: self.doc_key.clone(),
            revision: self.revision,
            page_index: self.page_index,
            width_px: self.width_px,
            height_px: self.height_px,
            clip: self.clip.clone(),
        }
    }

    fn is_prefetch(&self) -> bool {
        matches!(self.delivery, JobDelivery::PrefetchIntoCache)
    }
}

struct InspectJob {
    doc_key: String,
    revision: u32,
    path: String,
    reply: oneshot::Sender<Result<WorkerInspectResult, String>>,
}

enum PooledTask {
    DrainCloses,
    Inspect(InspectJob),
    Render(RenderJob),
}

struct SharedPoolQueues {
    fg_inspect_queue: VecDeque<InspectJob>,
    fg_queue: VecDeque<RenderJob>,
    bg_prefetch_queue: VecDeque<RenderJob>,
    bg_l2_queue: VecDeque<RenderJob>,
    prefetch_keys: HashSet<RenderCacheKey>,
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
    cache: Arc<Mutex<RustRenderCache>>,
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
            let task = {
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
                    if self
                        .pending_closes
                        .lock()
                        .map(|g| !g.is_empty())
                        .unwrap_or(false)
                    {
                        break PooledTask::DrainCloses;
                    }
                    if self.is_foreground {
                        if let Some(ij) = state.fg_inspect_queue.pop_front() {
                            break PooledTask::Inspect(ij);
                        }
                        // Foreground worker pops newest FG job (LIFO) for immediate viewport responsiveness
                        if let Some(j) = state.fg_queue.pop_back() {
                            break PooledTask::Render(j);
                        }
                        if self.allow_bg_fallback {
                            if let Some(j) = state.bg_prefetch_queue.pop_front() {
                                break PooledTask::Render(j);
                            }
                            if let Some(j) = state.bg_l2_queue.pop_front() {
                                break PooledTask::Render(j);
                            }
                        }
                    } else if let Some(j) = state.bg_prefetch_queue.pop_front() {
                        break PooledTask::Render(j);
                    } else if let Some(j) = state.bg_l2_queue.pop_front() {
                        break PooledTask::Render(j);
                    }
                    state = match cvar.wait(state) {
                        Ok(g) => g,
                        Err(_) => return,
                    };
                }
            };

            let job = match task {
                PooledTask::DrainCloses => continue,
                PooledTask::Inspect(ij) => {
                    if ij.reply.is_closed() {
                        continue;
                    }
                    let res = self.execute_inspect_with_respawn(&mut proc_opt, &ij);
                    let _ = ij.reply.send(res);
                    continue;
                }
                PooledTask::Render(rj) => rj,
            };

            // Skip if caller already dropped its receiver, or if prefetch is already cached
            let prefetch_key = match &job.delivery {
                JobDelivery::Reply(tx) => {
                    if tx.is_closed() {
                        continue;
                    }
                    None
                }
                JobDelivery::PrefetchIntoCache => {
                    let key = job.cache_key();
                    let already_cached = self
                        .cache
                        .lock()
                        .map(|c| c.contains(&key))
                        .unwrap_or(false);
                    if already_cached {
                        if let Ok(mut q) = self.queues.0.lock() {
                            q.prefetch_keys.remove(&key);
                        }
                        continue;
                    }
                    Some(key)
                }
            };

            let doc_snapshot = {
                let guard = match self.docs.read() {
                    Ok(g) => g,
                    Err(_) => {
                        if let Some(key) = prefetch_key {
                            if let Ok(mut q) = self.queues.0.lock() {
                                q.prefetch_keys.remove(&key);
                            }
                        }
                        if let JobDelivery::Reply(tx) = job.delivery {
                            let _ = tx.send(Err("Document registry lock poisoned".into()));
                        }
                        continue;
                    }
                };
                match guard.get(&job.doc_key) {
                    Some(d) if d.revision == job.revision => d.clone(),
                    Some(d) => {
                        if let Some(key) = prefetch_key {
                            if let Ok(mut q) = self.queues.0.lock() {
                                q.prefetch_keys.remove(&key);
                            }
                        }
                        if let JobDelivery::Reply(tx) = job.delivery {
                            let _ = tx.send(Err(format!(
                                "Document '{}' revision mismatch (requested {}, registered {})",
                                job.doc_key, job.revision, d.revision
                            )));
                        }
                        continue;
                    }
                    None => {
                        if let Some(key) = prefetch_key {
                            if let Ok(mut q) = self.queues.0.lock() {
                                q.prefetch_keys.remove(&key);
                            }
                        }
                        if let JobDelivery::Reply(tx) = job.delivery {
                            let _ = tx.send(Err(format!(
                                "Document '{}' is not registered",
                                job.doc_key
                            )));
                        }
                        continue;
                    }
                }
            };

            let result = self.execute_render_with_respawn(&mut proc_opt, &job, &doc_snapshot);
            match job.delivery {
                JobDelivery::Reply(tx) => {
                    let _ = tx.send(result);
                }
                JobDelivery::PrefetchIntoCache => {
                    if let Some(key) = prefetch_key {
                        if let Ok(rendered) = result {
                            if let Ok(mut cache) = self.cache.lock() {
                                cache.insert(key.clone(), Arc::new(rendered));
                            }
                        }
                        if let Ok(mut q) = self.queues.0.lock() {
                            q.prefetch_keys.remove(&key);
                        }
                    }
                }
            }
        }

        if let Some(p) = proc_opt.take() {
            p.terminate();
        }
    }

    fn execute_inspect_with_respawn(
        &self,
        proc_opt: &mut Option<WorkerProcess>,
        job: &InspectJob,
    ) -> Result<WorkerInspectResult, String> {
        let mut last_err = String::new();

        for attempt in 0..2 {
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

            proc.synced_docs.remove(&job.doc_key);

            let req = WorkerRequest::InspectPath {
                doc_key: job.doc_key.clone(),
                revision: job.revision,
                path: job.path.clone(),
            };

            match proc.send_cmd(&req, &[]) {
                Ok((resp, payload)) if resp.ok => {
                    let info: WorkerInspectResult = serde_json::from_slice(&payload)
                        .map_err(|e| format!("Invalid worker inspect payload JSON: {e}"))?;
                    proc.synced_docs.insert(job.doc_key.clone(), job.revision);
                    return Ok(info);
                }
                Ok((resp, _)) => {
                    return Err(resp
                        .error
                        .unwrap_or_else(|| "PDFium failed to inspect PDF".to_string()));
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

        Err(if last_err.is_empty() {
            "PDFium worker failed to inspect PDF".to_string()
        } else {
            last_err
        })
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
                format: job.format.clone(),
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
    clean_hez_temp_files: Arc<Mutex<HashMap<String, PathBuf>>>,
    queues: Arc<(Mutex<SharedPoolQueues>, Condvar)>,
    worker_close_queues: Vec<Arc<Mutex<Vec<String>>>>,
    _job_object: Option<Arc<win_platform::WorkerJobObject>>,
}

impl RenderEngineState {
    pub fn initialize(resource_dir: Option<&Path>) -> Self {
        clear_temp_render_dir_internal();
        clear_temp_clean_hez_dir_internal();

        let hw = desktop_hw::collect_hardware_info();
        let total_ram_gb = (hw.total_ram_bytes as f64 / (1024.0 * 1024.0 * 1024.0)).round() as u64;
        let cache_budget_bytes: u64 =
            (hw.total_ram_bytes / 4).clamp(MIN_CACHE_BUDGET_BYTES, MAX_CACHE_BUDGET_BYTES);

        let docs = Arc::new(RwLock::new(HashMap::new()));
        let cache = Arc::new(Mutex::new(RustRenderCache::new(cache_budget_bytes)));
        let clean_hez_temp_files = Arc::new(Mutex::new(HashMap::new()));
        let queues = Arc::new((
            Mutex::new(SharedPoolQueues {
                fg_inspect_queue: VecDeque::new(),
                fg_queue: VecDeque::new(),
                bg_prefetch_queue: VecDeque::new(),
                bg_l2_queue: VecDeque::new(),
                prefetch_keys: HashSet::new(),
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
                    clean_hez_temp_files,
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
        let effective_cores = hw.performance_cores.max(hw.physical_cores);
        let background_workers: u32 = if total_ram_gb >= 12 && effective_cores >= 4 {
            effective_cores
                .saturating_sub(2)
                .min((total_ram_gb / 6) as u32)
                .clamp(2, 6)
        } else {
            1
        };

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
                cache: Arc::clone(&cache),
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
                cache: Arc::clone(&cache),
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
            clean_hez_temp_files,
            queues,
            worker_close_queues,
            _job_object: job_object,
        }
    }

    pub fn status(&self) -> RenderEngineStatus {
        let available = self.pdfium_available.load(Ordering::Relaxed);
        let error = self.pdfium_error.lock().ok().and_then(|g| g.clone());
        let (rust_cache_bytes, rust_cache_max_bytes, rust_cache_entries) = self
            .cache
            .lock()
            .map(|c| c.stats())
            .unwrap_or((0, 0, 0));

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
            rust_cache_max_bytes,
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
                remove_temp_file_best_effort(old_path);
            }
        }

        let tracked_clean_temp = self
            .clean_hez_temp_files
            .lock()
            .ok()
            .and_then(|mut map| map.remove(doc_key));

        if let Ok(mut cache) = self.cache.lock() {
            cache.remove_doc(doc_key);
        }

        self.cancel_prefetch(doc_key);

        for cq in &self.worker_close_queues {
            if let Ok(mut list) = cq.lock() {
                list.push(doc_key.to_string());
            }
        }
        self.queues.1.notify_all();

        if let Some(clean_path) = tracked_clean_temp {
            if is_clean_hez_temp_path(&clean_path) {
                remove_temp_file_best_effort(clean_path);
            }
        }

        Ok(())
    }

    fn unregister_doc_if_revision(&self, doc_key: &str, revision: u32) {
        if let Ok(mut guard) = self.docs.write() {
            if guard.get(doc_key).map(|d| d.revision) == Some(revision) {
                guard.remove(doc_key);
            }
        }
    }

    fn enqueue_inspect_path(
        &self,
        doc_key: String,
        revision: u32,
        path: String,
    ) -> Result<oneshot::Receiver<Result<WorkerInspectResult, String>>, String> {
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
        let (lock, cvar) = &*self.queues;
        let mut state = lock
            .lock()
            .map_err(|_| "Render queue lock poisoned".to_string())?;

        state.fg_inspect_queue.push_back(InspectJob {
            doc_key,
            revision,
            path,
            reply: tx,
        });
        cvar.notify_all();
        Ok(rx)
    }

    fn enqueue_render(
        &self,
        doc_key: String,
        revision: u32,
        page_index: u32,
        width_px: u32,
        height_px: u32,
        clip: Option<ClipRect>,
        format: Option<String>,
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

        let is_prefetch_high = tier.eq_ignore_ascii_case("prefetch");
        let is_prefetch_low = tier.eq_ignore_ascii_case("prefetch-low");
        let bg_priority = if is_prefetch_low { 2 } else { 0 };

        let (tx, rx) = oneshot::channel();
        let job = RenderJob {
            doc_key,
            revision,
            page_index,
            width_px,
            height_px,
            clip,
            format,
            bg_priority,
            delivery: JobDelivery::Reply(tx),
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
                        if let JobDelivery::Reply(reply) = stale.delivery {
                            let _ = reply.send(Err("Render superseded".to_string()));
                        }
                    }
                } else {
                    idx += 1;
                }
            }
            while state.fg_queue.len() >= MAX_FG_QUEUE {
                if let Some(oldest) = state.fg_queue.pop_front() {
                    if let JobDelivery::Reply(reply) = oldest.delivery {
                        let _ = reply.send(Err("Render superseded".to_string()));
                    }
                }
            }
            state.fg_queue.push_back(job);
        } else if is_prefetch_high || is_prefetch_low {
            let key = job.cache_key();
            if state.prefetch_keys.remove(&key) {
                state
                    .bg_prefetch_queue
                    .retain(|j| !(j.is_prefetch() && j.cache_key() == key));
            }
            while state.bg_prefetch_queue.len() >= MAX_BG_PREFETCH_QUEUE {
                if let Some(dropped) = state.bg_prefetch_queue.pop_back() {
                    match dropped.delivery {
                        JobDelivery::PrefetchIntoCache => {
                            state.prefetch_keys.remove(&dropped.cache_key());
                        }
                        JobDelivery::Reply(reply) => {
                            let _ = reply.send(Err("Prefetch superseded".to_string()));
                        }
                    }
                }
            }
            insert_bg_prefetch_sorted(&mut state.bg_prefetch_queue, job);
        } else {
            while state.bg_l2_queue.len() >= MAX_BG_L2_QUEUE {
                if let Some(oldest) = state.bg_l2_queue.pop_front() {
                    if let JobDelivery::Reply(reply) = oldest.delivery {
                        let _ = reply.send(Err("Background render queue full".to_string()));
                    }
                }
            }
            state.bg_l2_queue.push_back(job);
        }

        cvar.notify_all();
        Ok(rx)
    }

    fn enqueue_prefetch(
        &self,
        doc_key: String,
        revision: u32,
        page_index: u32,
        width_px: u32,
        height_px: u32,
        clip: Option<ClipRect>,
        priority: u8,
    ) -> Result<(), String> {
        if !self.pdfium_available.load(Ordering::Relaxed) {
            return Ok(());
        }

        let bg_priority = priority.clamp(1, 3);

        let key = RenderCacheKey {
            doc_key: doc_key.clone(),
            revision,
            page_index,
            width_px,
            height_px,
            clip: clip.clone(),
        };

        if let Ok(cache) = self.cache.lock() {
            if cache.contains(&key) {
                return Ok(());
            }
        }

        let (lock, cvar) = &*self.queues;
        let mut state = lock
            .lock()
            .map_err(|_| "Render queue lock poisoned".to_string())?;

        // Deduplicate identical queued or in-flight prefetch requests
        if state
            .bg_prefetch_queue
            .iter()
            .any(|j| !j.is_prefetch() && j.cache_key() == key)
        {
            return Ok(());
        }
        if !state.prefetch_keys.insert(key.clone()) {
            if let Some(old_idx) = state
                .bg_prefetch_queue
                .iter()
                .position(|j| j.is_prefetch() && j.cache_key() == key)
            {
                if state.bg_prefetch_queue[old_idx].bg_priority > bg_priority {
                    if let Some(mut promoted) = state.bg_prefetch_queue.remove(old_idx) {
                        promoted.bg_priority = bg_priority;
                        insert_bg_prefetch_sorted(&mut state.bg_prefetch_queue, promoted);
                    }
                }
            }
            return Ok(());
        }

        while state.bg_prefetch_queue.len() >= MAX_BG_PREFETCH_QUEUE {
            let can_drop_back = state
                .bg_prefetch_queue
                .back()
                .map(|back| back.is_prefetch() && back.bg_priority >= bg_priority)
                .unwrap_or(false);
            if can_drop_back {
                if let Some(dropped) = state.bg_prefetch_queue.pop_back() {
                    state.prefetch_keys.remove(&dropped.cache_key());
                }
            } else {
                state.prefetch_keys.remove(&key);
                return Ok(());
            }
        }

        insert_bg_prefetch_sorted(
            &mut state.bg_prefetch_queue,
            RenderJob {
                doc_key,
                revision,
                page_index,
                width_px,
                height_px,
                clip,
                format: None,
                bg_priority,
                delivery: JobDelivery::PrefetchIntoCache,
            },
        );
        cvar.notify_all();
        Ok(())
    }

    fn cancel_prefetch(&self, doc_key: &str) {
        if let Ok(mut state) = self.queues.0.lock() {
            let SharedPoolQueues {
                bg_prefetch_queue,
                prefetch_keys,
                ..
            } = &mut *state;
            let mut idx = 0;
            while idx < bg_prefetch_queue.len() {
                if bg_prefetch_queue[idx].doc_key == doc_key {
                    if let Some(job) = bg_prefetch_queue.remove(idx) {
                        match job.delivery {
                            JobDelivery::PrefetchIntoCache => {
                                prefetch_keys.remove(&job.cache_key());
                            }
                            JobDelivery::Reply(reply) => {
                                let _ = reply.send(Err("Prefetch cancelled".to_string()));
                            }
                        }
                    }
                } else {
                    idx += 1;
                }
            }
        }
    }
}

impl Drop for RenderEngineState {
    fn drop(&mut self) {
        if let Ok(mut state) = self.queues.0.lock() {
            state.shutdown = true;
        }
        self.queues.1.notify_all();

        if let Ok(mut map) = self.clean_hez_temp_files.lock() {
            for (_, path) in map.drain() {
                if is_clean_hez_temp_path(&path) {
                    let _ = std::fs::remove_file(path);
                }
            }
        }
        clear_temp_clean_hez_dir_internal();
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

    let cache_key = RenderCacheKey {
        doc_key: doc_key.clone(),
        revision,
        page_index,
        width_px,
        height_px,
        clip: clip.clone(),
    };

    if let Ok(mut cache) = state.cache.lock() {
        if let Some(hit) = cache.get(&cache_key) {
            return Ok(tauri::ipc::Response::new(hit.as_ref().clone()));
        }
    }

    let rx = state.enqueue_render(
        doc_key,
        revision,
        page_index,
        width_px,
        height_px,
        clip.clone(),
        None,
        &tier,
    )?;

    let rendered = rx
        .await
        .map_err(|_| "Render worker dropped request channel".to_string())??;

    // Skip storing tier == "l2" full-page renders in Rust RAM (frontend compresses L2 to WebP)
    let skip_cache_insert = tier.eq_ignore_ascii_case("l2") && clip.is_none();
    if !skip_cache_insert {
        if let Ok(mut cache) = state.cache.lock() {
            cache.insert(cache_key, Arc::new(rendered.clone()));
        }
    }

    Ok(tauri::ipc::Response::new(rendered))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn desktop_render_prefetch_region(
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
    priority: Option<u8>,
) -> Result<(), String> {
    let clip = match (clip_x, clip_y, clip_w, clip_h) {
        (Some(x), Some(y), Some(w), Some(h)) => Some(ClipRect { x, y, w, h }),
        _ => None,
    };

    state.enqueue_prefetch(
        doc_key,
        revision,
        page_index,
        width_px,
        height_px,
        clip,
        priority.unwrap_or(3),
    )
}

#[tauri::command]
pub fn desktop_render_cancel_prefetch(
    state: State<'_, RenderEngineState>,
    doc_key: String,
) -> Result<(), String> {
    state.cancel_prefetch(&doc_key);
    Ok(())
}

#[tauri::command]
pub fn desktop_render_set_cache_budget_mb(
    state: State<'_, RenderEngineState>,
    budget_mb: u32,
) -> Result<(), String> {
    let max_bytes = (budget_mb as u64).saturating_mul(1024 * 1024);
    let mut cache = state
        .cache
        .lock()
        .map_err(|_| "Render cache lock poisoned".to_string())?;
    cache.set_max_bytes(max_bytes);
    Ok(())
}

#[tauri::command]
pub async fn desktop_open_pdf_fast(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    revision: u32,
    path: String,
) -> Result<FastOpenPdfResult, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Document path cannot be empty".to_string());
    }

    let path_buf = PathBuf::from(trimmed);
    let metadata = std::fs::metadata(&path_buf)
        .map_err(|e| format!("Failed to read PDF file metadata '{}': {e}", path_buf.display()))?;
    if !metadata.is_file() {
        return Err(format!("Path is not a file: '{}'", path_buf.display()));
    }
    let file_size_bytes = metadata.len();

    state.register_doc(doc_key.clone(), revision, DocSource::Path(path_buf.clone()))?;

    let inspect_rx = match state.enqueue_inspect_path(
        doc_key.clone(),
        revision,
        path_buf.to_string_lossy().into_owned(),
    ) {
        Ok(rx) => rx,
        Err(err) => {
            state.unregister_doc_if_revision(&doc_key, revision);
            return Err(err);
        }
    };

    let inspect_res = match inspect_rx.await {
        Ok(Ok(info)) => info,
        Ok(Err(err)) => {
            state.unregister_doc_if_revision(&doc_key, revision);
            return Err(err);
        }
        Err(_) => {
            state.unregister_doc_if_revision(&doc_key, revision);
            return Err("Foreground render worker dropped inspect channel".to_string());
        }
    };

    Ok(FastOpenPdfResult {
        file_size_bytes,
        page_count: inspect_res.page_count,
        page1_width_pt: inspect_res.page1_width_pt,
        page1_height_pt: inspect_res.page1_height_pt,
        page1_rotation: inspect_res.page1_rotation,
        pages: inspect_res.pages,
        has_hez_project: false,
    })
}

#[tauri::command]
pub async fn desktop_render_page_preview_jpeg(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    revision: u32,
    page_index: u32,
    width_px: u32,
    height_px: u32,
) -> Result<tauri::ipc::Response, String> {
    let rx = state.enqueue_render(
        doc_key,
        revision,
        page_index,
        width_px,
        height_px,
        None,
        Some("jpeg".to_string()),
        "l2",
    )?;

    let jpeg_bytes = rx
        .await
        .map_err(|_| "Render worker dropped request channel".to_string())??;

    Ok(tauri::ipc::Response::new(jpeg_bytes))
}

#[tauri::command]
pub async fn desktop_render_page_webp(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    revision: u32,
    page_index: u32,
    width_px: u32,
    height_px: u32,
) -> Result<tauri::ipc::Response, String> {
    desktop_render_page_preview_jpeg(state, doc_key, revision, page_index, width_px, height_px)
        .await
}

const HEZ_PRE_SCAN_CHUNK_BYTES: usize = 256 * 1024;
const HEZ_PRE_SCAN_OVERLAP_BYTES: usize = 16;

#[inline]
fn check_hez_marker_at_z(haystack: &[u8], z_idx: usize) -> bool {
    if z_idx < 2 || (haystack[z_idx] | 0x20) != b'z' {
        return false;
    }
    if (haystack[z_idx - 1] | 0x20) != b'e' || (haystack[z_idx - 2] | 0x20) != b'h' {
        return false;
    }

    // 1. "hezpdf" (case-insensitive)
    if z_idx + 3 < haystack.len()
        && (haystack[z_idx + 1] | 0x20) == b'p'
        && (haystack[z_idx + 2] | 0x20) == b'd'
        && (haystack[z_idx + 3] | 0x20) == b'f'
    {
        return true;
    }

    // 2. ".hez", "/hezproject", or "/hezoverlay" (case-insensitive)
    if z_idx >= 3 {
        let prefix = haystack[z_idx - 3];
        if prefix == b'.' {
            return true;
        }
        if prefix == b'/' && z_idx + 7 < haystack.len() {
            let suffix = &haystack[z_idx + 1..z_idx + 8];
            if suffix.eq_ignore_ascii_case(b"project") || suffix.eq_ignore_ascii_case(b"overlay") {
                return true;
            }
        }
    }

    false
}

fn chunk_contains_any_hez_marker(haystack: &[u8]) -> bool {
    const LO: u64 = 0x0101_0101_0101_0101;
    const HI: u64 = 0x8080_8080_8080_8080;
    const Z_MASK: u64 = 0x7A7A_7A7A_7A7A_7A7A;
    const CASE_BIT: u64 = 0x2020_2020_2020_2020;

    let len = haystack.len();
    if len < 4 {
        return false;
    }

    let mut i = 0usize;
    while i + 8 <= len {
        let word = u64::from_le_bytes([
            haystack[i],
            haystack[i + 1],
            haystack[i + 2],
            haystack[i + 3],
            haystack[i + 4],
            haystack[i + 5],
            haystack[i + 6],
            haystack[i + 7],
        ]);
        let x = (word | CASE_BIT) ^ Z_MASK;
        let mut zero_bits = x.wrapping_sub(LO) & !x & HI;
        while zero_bits != 0 {
            let byte_offset = (zero_bits.trailing_zeros() / 8) as usize;
            if check_hez_marker_at_z(haystack, i + byte_offset) {
                return true;
            }
            zero_bits &= zero_bits - 1;
        }
        i += 8;
    }

    while i < len {
        if check_hez_marker_at_z(haystack, i) {
            return true;
        }
        i += 1;
    }

    false
}

fn pre_scan_file_for_hez_markers(path: &Path) -> std::io::Result<bool> {
    let mut file = std::fs::File::open(path)?;
    let mut buf = vec![0u8; HEZ_PRE_SCAN_OVERLAP_BYTES + HEZ_PRE_SCAN_CHUNK_BYTES];
    let mut carry = 0usize;

    loop {
        let n = file.read(&mut buf[carry..carry + HEZ_PRE_SCAN_CHUNK_BYTES])?;
        if n == 0 {
            break;
        }
        let valid_len = carry + n;
        if chunk_contains_any_hez_marker(&buf[..valid_len]) {
            return Ok(true);
        }
        let keep = HEZ_PRE_SCAN_OVERLAP_BYTES.min(valid_len);
        buf.copy_within(valid_len - keep..valid_len, 0);
        carry = keep;
    }

    Ok(false)
}

fn sanitize_doc_key_for_clean_pdf(doc_key: &str) -> String {
    let mut had_unsafe_char = false;
    let mut cleaned = String::with_capacity(doc_key.len().min(80));

    for ch in doc_key.chars() {
        if cleaned.len() >= 64 {
            had_unsafe_char = true;
            break;
        }
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
            cleaned.push(ch);
        } else {
            had_unsafe_char = true;
            cleaned.push('_');
        }
    }

    let trimmed = cleaned.trim_matches(|c| c == '.' || c == ' ').to_string();
    let mut base = if trimmed.is_empty() {
        had_unsafe_char = true;
        "doc".to_string()
    } else {
        trimmed
    };

    let stem_upper = base
        .split('.')
        .next()
        .unwrap_or("")
        .to_ascii_uppercase();
    if matches!(
        stem_upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    ) {
        had_unsafe_char = true;
        base.insert_str(0, "doc_");
    }

    if had_unsafe_char {
        let mut hash: u64 = 0xcbf29ce484222325;
        for &b in doc_key.as_bytes() {
            hash ^= b as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
        format!("{base}_{:08x}", (hash as u32) ^ ((hash >> 32) as u32))
    } else {
        base
    }
}

fn is_hez_overlay_object(doc: &lopdf::Document, item: &lopdf::Object) -> Option<Option<lopdf::ObjectId>> {
    let Ok((resolved_id, lopdf::Object::Stream(stream))) = doc.dereference(item) else {
        return None;
    };
    let Ok(flag_obj) = stream.dict.get(b"HezOverlay") else {
        return None;
    };
    if matches!(doc.dereference(flag_obj), Ok((_, lopdf::Object::Boolean(true)))) {
        Some(resolved_id)
    } else {
        None
    }
}

enum PageContentsMutation {
    Unchanged,
    RemoveContents,
    ReplaceContents(lopdf::Object),
}

fn round_ms(start: Instant) -> f64 {
    (start.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0
}

#[tauri::command]
pub async fn desktop_extract_hez_project_fast(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    clean_revision: u32,
    path: String,
) -> Result<ExtractHezProjectResult, String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err("Document path cannot be empty".to_string());
    }

    let path_buf = PathBuf::from(&trimmed);
    let docs_arc = Arc::clone(&state.docs);
    let cache_arc = Arc::clone(&state.cache);
    let clean_files_arc = Arc::clone(&state.clean_hez_temp_files);

    tokio::task::spawn_blocking(move || {
        let start = Instant::now();

        let make_none = |t0: Instant| ExtractHezProjectResult {
            status: "none",
            payload_json: None,
            stripped_overlay_count: 0,
            clean_pdf_path: None,
            clean_revision: None,
            has_external_annots: false,
            reused_original_path: false,
            hez_inspect_ms: round_ms(t0),
        };

        let make_fallback = |t0: Instant| ExtractHezProjectResult {
            status: "fallback_js",
            payload_json: None,
            stripped_overlay_count: 0,
            clean_pdf_path: None,
            clean_revision: None,
            has_external_annots: false,
            reused_original_path: false,
            hez_inspect_ms: round_ms(t0),
        };

        // 1. Fast raw-byte pre-scan (<15 ms on 101 MB)
        match pre_scan_file_for_hez_markers(&path_buf) {
            Ok(false) => return Ok(make_none(start)),
            Ok(true) => {}
            Err(_) => return Ok(make_fallback(start)),
        }

        // 2. Parse with lopdf::Document::load(&path)
        let mut doc = match lopdf::Document::load(&path_buf) {
            Ok(d) => d,
            Err(_) => return Ok(make_fallback(start)),
        };

        if doc.is_encrypted() || doc.trailer.has(b"Encrypt") {
            return Ok(make_fallback(start));
        }

        // 3. Read /HezProject catalog stream
        let (hez_project_stream_id, payload_json) = {
            let Ok(catalog) = doc.catalog() else {
                return Ok(make_fallback(start));
            };
            let Ok(hez_obj) = catalog.get(b"HezProject") else {
                return Ok(make_fallback(start));
            };
            let Ok((stream_id, lopdf::Object::Stream(stream))) = doc.dereference(hez_obj) else {
                return Ok(make_fallback(start));
            };
            let decoded_bytes = if stream.dict.has(b"Filter") {
                match stream.decompressed_content() {
                    Ok(bytes) => bytes,
                    Err(_) => return Ok(make_fallback(start)),
                }
            } else {
                stream.content.clone()
            };
            let Ok(json_str) = String::from_utf8(decoded_bytes) else {
                return Ok(make_fallback(start));
            };
            if json_str.trim().is_empty() {
                return Ok(make_fallback(start));
            }
            (stream_id, json_str)
        };

        // 4. Strip `/HezOverlay true` streams & check `/Annots` across all pages
        let pages = doc.get_pages();
        let mut stripped_overlay_count: u32 = 0;
        let mut has_external_annots = false;
        let mut page_mutations: Vec<(lopdf::ObjectId, PageContentsMutation)> = Vec::new();
        let mut stripped_stream_ids: Vec<lopdf::ObjectId> = Vec::new();

        for (_, page_id) in pages {
            let Ok(page_dict) = doc.get_dictionary(page_id) else {
                continue;
            };

            if !has_external_annots {
                if let Ok(annots_obj) = page_dict.get(b"Annots") {
                    if let Ok((_, lopdf::Object::Array(arr))) = doc.dereference(annots_obj) {
                        if !arr.is_empty() {
                            has_external_annots = true;
                        }
                    }
                }
            }

            if let Ok(contents_obj) = page_dict.get(b"Contents") {
                let mutation = match contents_obj {
                    lopdf::Object::Array(items) => {
                        let mut kept = Vec::with_capacity(items.len());
                        let mut removed_here = 0u32;
                        for item in items {
                            if let Some(opt_id) = is_hez_overlay_object(&doc, item) {
                                removed_here = removed_here.saturating_add(1);
                                if let Some(sid) = opt_id {
                                    stripped_stream_ids.push(sid);
                                }
                            } else {
                                kept.push(item.clone());
                            }
                        }
                        if removed_here == 0 {
                            PageContentsMutation::Unchanged
                        } else {
                            stripped_overlay_count =
                                stripped_overlay_count.saturating_add(removed_here);
                            if kept.is_empty() {
                                PageContentsMutation::RemoveContents
                            } else {
                                PageContentsMutation::ReplaceContents(lopdf::Object::Array(kept))
                            }
                        }
                    }
                    lopdf::Object::Reference(_) => {
                        if let Some(opt_id) = is_hez_overlay_object(&doc, contents_obj) {
                            stripped_overlay_count = stripped_overlay_count.saturating_add(1);
                            if let Some(sid) = opt_id {
                                stripped_stream_ids.push(sid);
                            }
                            PageContentsMutation::RemoveContents
                        } else if let Ok((_, lopdf::Object::Array(items))) =
                            doc.dereference(contents_obj)
                        {
                            let mut kept = Vec::with_capacity(items.len());
                            let mut removed_here = 0u32;
                            for item in items {
                                if let Some(opt_id) = is_hez_overlay_object(&doc, item) {
                                    removed_here = removed_here.saturating_add(1);
                                    if let Some(sid) = opt_id {
                                        stripped_stream_ids.push(sid);
                                    }
                                } else {
                                    kept.push(item.clone());
                                }
                            }
                            if removed_here == 0 {
                                PageContentsMutation::Unchanged
                            } else {
                                stripped_overlay_count =
                                    stripped_overlay_count.saturating_add(removed_here);
                                if kept.is_empty() {
                                    PageContentsMutation::RemoveContents
                                } else {
                                    PageContentsMutation::ReplaceContents(lopdf::Object::Array(
                                        kept,
                                    ))
                                }
                            }
                        } else {
                            PageContentsMutation::Unchanged
                        }
                    }
                    lopdf::Object::Stream(_) => {
                        if is_hez_overlay_object(&doc, contents_obj).is_some() {
                            stripped_overlay_count = stripped_overlay_count.saturating_add(1);
                            PageContentsMutation::RemoveContents
                        } else {
                            PageContentsMutation::Unchanged
                        }
                    }
                    _ => PageContentsMutation::Unchanged,
                };

                if !matches!(mutation, PageContentsMutation::Unchanged) {
                    page_mutations.push((page_id, mutation));
                }
            }
        }

        if stripped_overlay_count == 0 {
            drop(doc);

            // CRITICAL SAFETY: Never insert the user's original path into `clean_hez_temp_files`.
            // Remove any prior `%TEMP%\hezpdf-clean` entry for this `doc_key` so unregister/exit
            // cleanup never touches `path_buf`.
            let prev_clean_temp = clean_files_arc
                .lock()
                .ok()
                .and_then(|mut map| map.remove(&doc_key));

            let prev_doc = {
                let Ok(mut guard) = docs_arc.write() else {
                    return Err("Document registry lock poisoned".to_string());
                };
                guard.insert(
                    doc_key.clone(),
                    RegisteredDoc {
                        revision: clean_revision,
                        source: DocSource::Path(path_buf.clone()),
                    },
                )
            };

            if let Some(prev) = prev_doc {
                if let DocSource::TempFile(old_path) = prev.source {
                    remove_temp_file_best_effort(old_path);
                }
            }

            if let Ok(mut cache) = cache_arc.lock() {
                cache.remove_doc_older_revisions(&doc_key, clean_revision);
            }

            if let Some(old_clean) = prev_clean_temp {
                if old_clean != path_buf && is_clean_hez_temp_path(&old_clean) {
                    remove_temp_file_best_effort(old_clean);
                }
            }

            return Ok(ExtractHezProjectResult {
                status: "restored",
                payload_json: Some(payload_json),
                stripped_overlay_count: 0,
                clean_pdf_path: Some(trimmed),
                clean_revision: Some(clean_revision),
                has_external_annots,
                reused_original_path: true,
                hez_inspect_ms: round_ms(start),
            });
        }

        for (page_id, mutation) in page_mutations {
            if let Ok(page_dict) = doc.get_dictionary_mut(page_id) {
                match mutation {
                    PageContentsMutation::Unchanged => {}
                    PageContentsMutation::RemoveContents => {
                        page_dict.remove(b"Contents");
                    }
                    PageContentsMutation::ReplaceContents(updated) => {
                        page_dict.set(b"Contents", updated);
                    }
                }
            }
        }

        let Ok(catalog_mut) = doc.catalog_mut() else {
            return Ok(make_fallback(start));
        };
        catalog_mut.remove(b"HezProject");

        if let Some(pid) = hez_project_stream_id {
            doc.delete_object(pid);
        }
        for sid in stripped_stream_ids {
            doc.delete_object(sid);
        }

        // 5. Save clean base PDF to %TEMP%\hezpdf-clean\<sanitized_doc_key>-rev<clean_revision>.pdf
        let clean_dir = temp_clean_hez_dir();
        if !clean_dir.exists() && std::fs::create_dir_all(&clean_dir).is_err() {
            return Ok(make_fallback(start));
        }

        let safe_key = sanitize_doc_key_for_clean_pdf(&doc_key);
        let mut clean_pdf_path = clean_dir.join(format!("{safe_key}-rev{clean_revision}.pdf"));
        if clean_pdf_path.exists() && std::fs::remove_file(&clean_pdf_path).is_err() {
            let seq = NEXT_TEMP_DOC_ID.fetch_add(1, Ordering::Relaxed);
            clean_pdf_path = clean_dir.join(format!("{safe_key}-rev{clean_revision}-{seq}.pdf"));
        }

        let save_ok = (|| -> std::io::Result<()> {
            let out_file = std::fs::File::create(&clean_pdf_path)?;
            let mut writer = BufWriter::with_capacity(512 * 1024, out_file);
            doc.save_to(&mut writer)
                .map_err(std::io::Error::other)?;
            writer.flush()
        })();

        if save_ok.is_err() {
            let _ = std::fs::remove_file(&clean_pdf_path);
            return Ok(make_fallback(start));
        }

        let prev_clean_temp = if is_clean_hez_temp_path(&clean_pdf_path) {
            clean_files_arc
                .lock()
                .ok()
                .and_then(|mut map| map.insert(doc_key.clone(), clean_pdf_path.clone()))
        } else {
            clean_files_arc
                .lock()
                .ok()
                .and_then(|mut map| map.remove(&doc_key))
        };

        let prev_doc = {
            let Ok(mut guard) = docs_arc.write() else {
                return Err("Document registry lock poisoned".to_string());
            };
            guard.insert(
                doc_key.clone(),
                RegisteredDoc {
                    revision: clean_revision,
                    source: DocSource::Path(clean_pdf_path.clone()),
                },
            )
        };

        if let Some(prev) = prev_doc {
            if let DocSource::TempFile(old_path) = prev.source {
                remove_temp_file_best_effort(old_path);
            }
        }

        if let Ok(mut cache) = cache_arc.lock() {
            cache.remove_doc_older_revisions(&doc_key, clean_revision);
        }

        if let Some(old_clean) = prev_clean_temp {
            if old_clean != clean_pdf_path && is_clean_hez_temp_path(&old_clean) {
                remove_temp_file_best_effort(old_clean);
            }
        }

        let clean_pdf_path_str = clean_pdf_path.to_string_lossy().into_owned();
        Ok(ExtractHezProjectResult {
            status: "restored",
            payload_json: Some(payload_json),
            stripped_overlay_count,
            clean_pdf_path: Some(clean_pdf_path_str),
            clean_revision: Some(clean_revision),
            has_external_annots,
            reused_original_path: false,
            hez_inspect_ms: round_ms(start),
        })
    })
    .await
    .map_err(|e| format!("HezProject fast extract task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::ManuallyDrop;

    fn make_headless_state() -> ManuallyDrop<RenderEngineState> {
        ManuallyDrop::new(RenderEngineState {
            pdfium_available: Arc::new(AtomicBool::new(true)),
            pdfium_path: None,
            pdfium_error: Arc::new(Mutex::new(None)),
            foreground_workers: 0,
            background_workers: 0,
            docs: Arc::new(RwLock::new(HashMap::new())),
            cache: Arc::new(Mutex::new(RustRenderCache::new(MIN_CACHE_BUDGET_BYTES))),
            clean_hez_temp_files: Arc::new(Mutex::new(HashMap::new())),
            queues: Arc::new((
                Mutex::new(SharedPoolQueues {
                    fg_inspect_queue: VecDeque::new(),
                    fg_queue: VecDeque::new(),
                    bg_prefetch_queue: VecDeque::new(),
                    bg_l2_queue: VecDeque::new(),
                    prefetch_keys: HashSet::new(),
                    shutdown: false,
                }),
                Condvar::new(),
            )),
            worker_close_queues: Vec::new(),
            _job_object: None,
        })
    }

    #[test]
    fn bg_prefetch_queue_orders_by_priority_and_preserves_fifo() {
        let state = make_headless_state();

        // Enqueue out of priority order: corridor (3), diagonal (2), adjacent (1), cardinal (0)
        state
            .enqueue_prefetch("doc".into(), 1, 30, 512, 512, None, 3)
            .unwrap();
        state
            .enqueue_prefetch("doc".into(), 1, 31, 512, 512, None, 3)
            .unwrap();
        let _rx_diag_1 = state
            .enqueue_render("doc".into(), 1, 20, 512, 512, None, None, "prefetch-low")
            .unwrap();
        let _rx_diag_2 = state
            .enqueue_render("doc".into(), 1, 21, 512, 512, None, None, "prefetch-low")
            .unwrap();
        state
            .enqueue_prefetch("doc".into(), 1, 10, 512, 512, None, 1)
            .unwrap();
        state
            .enqueue_prefetch("doc".into(), 1, 11, 512, 512, None, 1)
            .unwrap();
        let _rx_card_1 = state
            .enqueue_render("doc".into(), 1, 0, 512, 512, None, None, "prefetch")
            .unwrap();
        let _rx_card_2 = state
            .enqueue_render("doc".into(), 1, 1, 512, 512, None, None, "prefetch")
            .unwrap();

        let q = state.queues.0.lock().unwrap();
        let pages_and_prios: Vec<(u32, u8)> = q
            .bg_prefetch_queue
            .iter()
            .map(|j| (j.page_index, j.bg_priority))
            .collect();

        assert_eq!(
            pages_and_prios,
            vec![
                (0, 0),
                (1, 0),
                (10, 1),
                (11, 1),
                (20, 2),
                (21, 2),
                (30, 3),
                (31, 3),
            ]
        );
    }

    #[test]
    fn corridor_flood_never_evicts_higher_priority_jobs() {
        let state = make_headless_state();

        let mut receivers = Vec::new();
        // 32 Ring 1/2 cardinal (prio 0)
        for p in 0..32 {
            receivers.push(
                state
                    .enqueue_render("doc".into(), 1, p, 512, 512, None, None, "prefetch")
                    .unwrap(),
            );
        }
        // 64 Adjacent page tiles (prio 1)
        for p in 100..164 {
            state
                .enqueue_prefetch("doc".into(), 1, p, 512, 512, None, 1)
                .unwrap();
        }
        // 32 Ring 2 diagonal (prio 2) -> total = 128 = MAX_BG_PREFETCH_QUEUE
        for p in 200..232 {
            receivers.push(
                state
                    .enqueue_render("doc".into(), 1, p, 512, 512, None, None, "prefetch-low")
                    .unwrap(),
            );
        }

        assert_eq!(MAX_BG_PREFETCH_QUEUE, 128);
        assert_eq!(
            state.queues.0.lock().unwrap().bg_prefetch_queue.len(),
            MAX_BG_PREFETCH_QUEUE
        );

        // Flood with 50 corridor tiles (prio 3): none may evict prio 0, 1, or 2
        for p in 300..350 {
            state
                .enqueue_prefetch("doc".into(), 1, p, 512, 512, None, 3)
                .unwrap();
        }

        let q = state.queues.0.lock().unwrap();
        assert_eq!(q.bg_prefetch_queue.len(), 128);
        assert!(q.bg_prefetch_queue.iter().all(|j| j.bg_priority <= 2));
        assert_eq!(q.prefetch_keys.len(), 64);
    }

    #[test]
    fn adjacent_and_gpu_promotions_evict_corridors_from_back() {
        let state = make_headless_state();

        // Fill queue with 128 corridor jobs (prio 3)
        for p in 0..128 {
            state
                .enqueue_prefetch("doc".into(), 1, p, 512, 512, None, 3)
                .unwrap();
        }

        // Enqueue an adjacent-page prefetch (prio 1) -> evicts page 127 (back corridor)
        state
            .enqueue_prefetch("doc".into(), 1, 500, 512, 512, None, 1)
            .unwrap();

        // Enqueue a Ring 2 diagonal promotion (prio 2) -> evicts page 126 (back corridor)
        let _rx_diag = state
            .enqueue_render("doc".into(), 1, 600, 512, 512, None, None, "prefetch-low")
            .unwrap();

        let q = state.queues.0.lock().unwrap();
        assert_eq!(q.bg_prefetch_queue.len(), 128);
        assert_eq!(q.bg_prefetch_queue[0].page_index, 500);
        assert_eq!(q.bg_prefetch_queue[0].bg_priority, 1);
        assert_eq!(q.bg_prefetch_queue[1].page_index, 600);
        assert_eq!(q.bg_prefetch_queue[1].bg_priority, 2);
        assert_eq!(q.bg_prefetch_queue.back().unwrap().page_index, 125);
        assert_eq!(q.prefetch_keys.len(), 127);
    }
}
