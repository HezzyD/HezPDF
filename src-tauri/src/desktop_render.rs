use crate::desktop_hw;
pub use crate::pdfium_worker::{
    CompactSearchRun, DesktopDocOutlineAndLabelsResult, DesktopPageLinksResult,
    DesktopPageTextResult, DesktopPageVectorLinesResult, DesktopSearchDocumentResult,
    DesktopSearchMatch, DesktopVectorLine, FastOpenPageDim, PageSearchIndex,
};
use crate::pdfium_worker::{
    normalize_search_text, read_frame, write_frame, SearchPageIndexBatchResult,
    WorkerInspectResult, WorkerRequest, WorkerResponse,
};
use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::{Duration, Instant};
use tauri::{Emitter, State};
use tokio::sync::oneshot;

pub const SEARCH_INDEX_PROGRESS_EVENT: &str = "search-index-progress";

const TEMP_RENDER_DIR_NAME: &str = "HezPDF-Render";
const TEMP_CLEAN_HEZ_DIR_NAME: &str = "hezpdf-clean";
pub(crate) const INLINE_BYTES_THRESHOLD: usize = 8 * 1024 * 1024; // 8 MiB
const MIN_CACHE_BUDGET_BYTES: u64 = 128 * 1024 * 1024; // 128 MiB
const MAX_CACHE_BUDGET_BYTES: u64 = 1024 * 1024 * 1024; // 1024 MiB (startup auto-scale cap)
const MAX_DYNAMIC_CACHE_BUDGET_BYTES: u64 = 4096 * 1024 * 1024; // 4096 MiB (4 GiB user-configured cap)
const MIN_FREE_RAM_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB
const RAM_CHECK_INTERVAL_MS: u64 = 250;
const MAX_FG_QUEUE: usize = 24;
const MAX_BG_PREFETCH_QUEUE: usize = 128;
const MAX_BG_L2_QUEUE: usize = 32;
const SEARCH_INDEX_BATCH_PAGES: usize = 16;
const MAX_SEARCH_MATCHES: usize = 5000;
const MAX_TEMP_UNDO_SNAPSHOTS_PER_DOC: usize = 24;

pub(crate) static NEXT_TEMP_DOC_ID: AtomicU64 = AtomicU64::new(1);

fn paths_match(a: &Path, b: &Path) -> bool {
    #[cfg(target_os = "windows")]
    {
        let norm_a = a.to_string_lossy().replace('/', r"\");
        let norm_b = b.to_string_lossy().replace('/', r"\");
        norm_a.eq_ignore_ascii_case(&norm_b)
    }
    #[cfg(not(target_os = "windows"))]
    {
        a == b
    }
}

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

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchIndexProgressPayload {
    pub doc_key: String,
    pub revision: u32,
    pub indexed_pages: u32,
    pub total_pages: u32,
    pub done: bool,
}

type SearchProgressCallback = Arc<dyn Fn(SearchIndexProgressPayload) + Send + Sync>;

fn make_app_search_progress_cb(app: &tauri::AppHandle) -> SearchProgressCallback {
    let app_handle = app.clone();
    Arc::new(move |payload: SearchIndexProgressPayload| {
        let _ = app_handle.emit(SEARCH_INDEX_PROGRESS_EVENT, payload);
    })
}

fn store_search_batch_and_emit(
    idx_guard: &mut HashMap<(String, u32), Vec<Option<PageSearchIndex>>>,
    doc_key: &str,
    revision: u32,
    batch_res: SearchPageIndexBatchResult,
    on_progress: Option<&SearchProgressCallback>,
) {
    let target_len = batch_res.page_count as usize;
    let slots = idx_guard
        .entry((doc_key.to_string(), revision))
        .or_insert_with(|| vec![None; target_len]);
    if slots.len() != target_len && (slots.len() < target_len || target_len > 0) {
        slots.resize(target_len, None);
    }

    let mut newly_indexed = 0usize;
    for page in batch_res.pages {
        let p_idx = page.page_number.saturating_sub(1) as usize;
        if p_idx < slots.len() {
            if slots[p_idx].is_none() {
                newly_indexed += 1;
            }
            slots[p_idx] = Some(page);
        }
    }

    let total_pages = slots.len() as u32;
    let indexed_pages = slots.iter().filter(|s| s.is_some()).count() as u32;
    let done = indexed_pages == total_pages;

    if newly_indexed > 0 || total_pages == 0 {
        if let Some(cb) = on_progress {
            cb(SearchIndexProgressPayload {
                doc_key: doc_key.to_string(),
                revision,
                indexed_pages,
                total_pages,
                done,
            });
        }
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
    pub is_encrypted: bool,
    pub has_acro_form: bool,
    pub reused_original_path: bool,
    pub hez_inspect_ms: f64,
}

#[derive(Clone)]
pub(crate) enum DocSource {
    Path(PathBuf),
    InlineBytes(Arc<Vec<u8>>),
    TempFile(PathBuf),
}

#[derive(Clone)]
struct RegisteredDoc {
    revision: u32,
    generation: u64,
    source: DocSource,
    page_count: Option<u32>,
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
    printing: bool,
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

    fn rekey_doc_dirty_pages(
        &mut self,
        doc_key: &str,
        old_revision: u32,
        new_revision: u32,
        dirty_pages: &HashSet<u32>,
    ) {
        let old_entries = std::mem::take(&mut self.entries);
        let mut next_entries = HashMap::with_capacity(old_entries.len());
        let mut next_total: u64 = 0;

        for (mut key, entry) in old_entries {
            if key.doc_key != doc_key {
                next_total = next_total.saturating_add(entry.size_bytes);
                next_entries.insert(key, entry);
            } else if key.revision == old_revision && !dirty_pages.contains(&key.page_index) {
                key.revision = new_revision;
                next_total = next_total.saturating_add(entry.size_bytes);
                next_entries.entry(key).or_insert(entry);
            } else if key.revision == new_revision {
                next_total = next_total.saturating_add(entry.size_bytes);
                next_entries.insert(key, entry);
            }
        }

        // Recompute exact total in case any `or_insert` skipped a duplicate key
        let exact_total: u64 = next_entries.values().map(|v| v.size_bytes).sum();
        self.entries = next_entries;
        self.total_bytes = exact_total;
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
    printing: bool,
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
            printing: self.printing,
        }
    }

    fn is_prefetch(&self) -> bool {
        matches!(self.delivery, JobDelivery::PrefetchIntoCache)
    }
}

struct InspectJob {
    doc_key: String,
    revision: u32,
    generation: u64,
    path: String,
    reply: oneshot::Sender<Result<WorkerInspectResult, String>>,
}

struct QueryJob {
    doc_key: String,
    revision: u32,
    priority: u8,
    request: WorkerRequest,
    payload: Vec<u8>,
    reply: oneshot::Sender<Result<Vec<u8>, String>>,
}

fn insert_bg_query_sorted(queue: &mut VecDeque<QueryJob>, job: QueryJob) {
    if let Some(idx) = queue
        .iter()
        .position(|existing| existing.priority > job.priority)
    {
        queue.insert(idx, job);
    } else {
        queue.push_back(job);
    }
}

enum PooledTask {
    DrainCloses,
    Inspect(InspectJob),
    Render(RenderJob),
    Query(QueryJob),
}

struct SharedPoolQueues {
    fg_inspect_queue: VecDeque<InspectJob>,
    fg_queue: VecDeque<RenderJob>,
    bg_query_queue: VecDeque<QueryJob>,
    bg_prefetch_queue: VecDeque<RenderJob>,
    bg_l2_queue: VecDeque<RenderJob>,
    prefetch_keys: HashSet<RenderCacheKey>,
    shutdown: bool,
}

fn pop_next_bg_task(state: &mut SharedPoolQueues) -> Option<PooledTask> {
    // 1. bg_query_queue items with priority == 0 (visible-page ExtractPageText & SearchDocument)
    if state
        .bg_query_queue
        .front()
        .map(|j| j.priority == 0)
        .unwrap_or(false)
    {
        if let Some(qj) = state.bg_query_queue.pop_front() {
            return Some(PooledTask::Query(qj));
        }
    }
    // 2. bg_prefetch_queue (Ring 1-2 / adjacent tile prefetch)
    if let Some(rj) = state.bg_prefetch_queue.pop_front() {
        return Some(PooledTask::Render(rj));
    }
    // 3. remaining bg_query_queue items (priority >= 1: outlines/labels, title-block batch)
    if let Some(qj) = state.bg_query_queue.pop_front() {
        return Some(PooledTask::Query(qj));
    }
    // 4. bg_l2_queue
    if let Some(rj) = state.bg_l2_queue.pop_front() {
        return Some(PooledTask::Render(rj));
    }
    None
}

struct WorkerProcess {
    child: Child,
    stdin: BufWriter<ChildStdin>,
    stdout: BufReader<ChildStdout>,
    synced_docs: HashMap<String, (u32, u64)>,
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
        if self.synced_docs.get(doc_key) == Some(&(doc.revision, doc.generation)) {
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

        self.synced_docs
            .insert(doc_key.to_string(), (doc.revision, doc.generation));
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
                            if let Some(bg_task) = pop_next_bg_task(&mut state) {
                                break bg_task;
                            }
                        }
                    } else if let Some(bg_task) = pop_next_bg_task(&mut state) {
                        break bg_task;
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
                PooledTask::Query(qj) => {
                    if qj.reply.is_closed() {
                        continue;
                    }
                    let doc_snapshot = if matches!(
                        qj.request,
                        WorkerRequest::FlattenNativeAnnotsForPrint
                    ) {
                        None
                    } else {
                        let guard = match self.docs.read() {
                            Ok(g) => g,
                            Err(_) => {
                                let _ =
                                    qj.reply.send(Err("Document registry lock poisoned".into()));
                                continue;
                            }
                        };
                        match guard.get(&qj.doc_key) {
                            Some(d) if d.revision == qj.revision => Some(d.clone()),
                            Some(d) => {
                                let _ = qj.reply.send(Err(format!(
                                    "Document '{}' revision mismatch (requested {}, registered {})",
                                    qj.doc_key, qj.revision, d.revision
                                )));
                                continue;
                            }
                            None => {
                                let _ = qj.reply.send(Err(format!(
                                    "Document '{}' is not registered",
                                    qj.doc_key
                                )));
                                continue;
                            }
                        }
                    };
                    let res = self.execute_query_with_respawn(
                        &mut proc_opt,
                        &qj,
                        doc_snapshot.as_ref(),
                    );
                    let _ = qj.reply.send(res);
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
                    proc.synced_docs
                        .insert(job.doc_key.clone(), (job.revision, job.generation));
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
                printing: job.printing,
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

    fn execute_query_with_respawn(
        &self,
        proc_opt: &mut Option<WorkerProcess>,
        job: &QueryJob,
        doc: Option<&RegisteredDoc>,
    ) -> Result<Vec<u8>, String> {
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

            if let Some(doc) = doc {
                if let Err(e) = proc.ensure_doc_open(&job.doc_key, doc) {
                    last_err = e;
                    if let Some(dead) = proc_opt.take() {
                        dead.terminate();
                    }
                    continue;
                }
            }

            match proc.send_cmd(&job.request, &job.payload) {
                Ok((resp, payload)) if resp.ok => return Ok(payload),
                Ok((resp, _)) if resp.code.as_deref() == Some("DOC_NOT_OPEN") => {
                    let Some(doc) = doc else {
                        let msg = resp
                            .error
                            .unwrap_or_else(|| "PDFium query failed".to_string());
                        return Err(format_worker_err_with_code(resp.code.as_deref(), msg));
                    };
                    proc.synced_docs.remove(&job.doc_key);
                    if let Err(e) = proc.ensure_doc_open(&job.doc_key, doc) {
                        last_err = e;
                        if let Some(dead) = proc_opt.take() {
                            dead.terminate();
                        }
                        continue;
                    }
                    match proc.send_cmd(&job.request, &job.payload) {
                        Ok((resp2, payload2)) if resp2.ok => return Ok(payload2),
                        Ok((resp2, _)) => {
                            let msg = resp2
                                .error
                                .unwrap_or_else(|| "PDFium query failed".to_string());
                            return Err(format_worker_err_with_code(resp2.code.as_deref(), msg));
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
                    let msg = resp
                        .error
                        .unwrap_or_else(|| "PDFium query failed".to_string());
                    return Err(format_worker_err_with_code(resp.code.as_deref(), msg));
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
            "PDFium worker failed to execute query".to_string()
        } else {
            last_err
        })
    }
}

fn format_worker_err_with_code(code: Option<&str>, msg: String) -> String {
    if let Some(c) = code.map(str::trim).filter(|c| !c.is_empty() && *c != "DOC_NOT_OPEN") {
        let prefix = format!("{c}:");
        if msg.starts_with(&prefix) {
            msg
        } else {
            format!("{c}: {msg}")
        }
    } else {
        msg
    }
}

struct UndoSnapshotEntry {
    doc_key: String,
    source: DocSource,
    created_seq: u64,
    coalesce_key: Option<String>,
}

pub struct RenderEngineState {
    pdfium_available: Arc<AtomicBool>,
    pdfium_path: Option<PathBuf>,
    pdfium_error: Arc<Mutex<Option<String>>>,
    foreground_workers: u32,
    background_workers: u32,
    docs: Arc<RwLock<HashMap<String, RegisteredDoc>>>,
    next_doc_generation: Arc<AtomicU64>,
    undo_snapshots: Arc<Mutex<HashMap<String, UndoSnapshotEntry>>>,
    next_undo_seq: AtomicU64,
    cache: Arc<Mutex<RustRenderCache>>,
    search_index_cache: Arc<Mutex<HashMap<(String, u32), Vec<Option<PageSearchIndex>>>>>,
    search_prewarm_in_flight: Arc<Mutex<HashSet<(String, u32)>>>,
    print_scan_cache:
        Arc<Mutex<HashMap<(String, u64), Vec<crate::desktop_print_scan::PrintScanPageClass>>>>,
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
        let next_doc_generation = Arc::new(AtomicU64::new(1));
        let undo_snapshots = Arc::new(Mutex::new(HashMap::new()));
        let cache = Arc::new(Mutex::new(RustRenderCache::new(cache_budget_bytes)));
        let search_index_cache = Arc::new(Mutex::new(HashMap::new()));
        let search_prewarm_in_flight = Arc::new(Mutex::new(HashSet::new()));
        let print_scan_cache = Arc::new(Mutex::new(HashMap::new()));
        let clean_hez_temp_files = Arc::new(Mutex::new(HashMap::new()));
        let queues = Arc::new((
            Mutex::new(SharedPoolQueues {
                fg_inspect_queue: VecDeque::new(),
                fg_queue: VecDeque::new(),
                bg_query_queue: VecDeque::new(),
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
                    next_doc_generation,
                    undo_snapshots,
                    next_undo_seq: AtomicU64::new(1),
                    cache,
                    search_index_cache,
                    search_prewarm_in_flight,
                    print_scan_cache,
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
            next_doc_generation,
            undo_snapshots,
            next_undo_seq: AtomicU64::new(1),
            cache,
            search_index_cache,
            search_prewarm_in_flight,
            print_scan_cache,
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

    fn is_temp_path_referenced(&self, path: &Path) -> bool {
        if let Ok(guard) = self.docs.read() {
            if guard
                .values()
                .any(|d| matches!(&d.source, DocSource::TempFile(p) if paths_match(p, path)))
            {
                return true;
            }
        }
        if let Ok(guard) = self.undo_snapshots.lock() {
            if guard
                .values()
                .any(|entry| matches!(&entry.source, DocSource::TempFile(p) if paths_match(p, path)))
            {
                return true;
            }
        }
        false
    }

    pub(crate) fn get_doc_source(&self, doc_key: &str) -> Result<DocSource, String> {
        let guard = self
            .docs
            .read()
            .map_err(|_| "Document registry lock poisoned".to_string())?;
        guard
            .get(doc_key)
            .map(|d| d.source.clone())
            .ok_or_else(|| format!("Document '{doc_key}' is not registered"))
    }

    pub(crate) fn get_doc_source_and_revision(
        &self,
        doc_key: &str,
    ) -> Result<(DocSource, u32), String> {
        let guard = self
            .docs
            .read()
            .map_err(|_| "Document registry lock poisoned".to_string())?;
        guard
            .get(doc_key)
            .map(|d| (d.source.clone(), d.revision))
            .ok_or_else(|| format!("Document '{doc_key}' is not registered"))
    }

    pub(crate) fn get_cached_print_scan(
        &self,
        doc_key: &str,
        revision: u64,
    ) -> Option<Vec<crate::desktop_print_scan::PrintScanPageClass>> {
        self.print_scan_cache
            .lock()
            .ok()
            .and_then(|map| map.get(&(doc_key.to_string(), revision)).cloned())
    }

    pub(crate) fn set_cached_print_scan(
        &self,
        doc_key: String,
        revision: u64,
        pages: Vec<crate::desktop_print_scan::PrintScanPageClass>,
    ) {
        let still_registered = self
            .docs
            .read()
            .ok()
            .map(|g| g.contains_key(&doc_key))
            .unwrap_or(false);
        if !still_registered {
            return;
        }
        if let Ok(mut map) = self.print_scan_cache.lock() {
            map.retain(|(k, rev), _| !(k == &doc_key && *rev != revision));
            map.insert((doc_key, revision), pages);
        }
    }

    fn prune_old_temp_undo_snapshots_locked(
        map: &mut HashMap<String, UndoSnapshotEntry>,
        doc_key: &str,
    ) -> Vec<PathBuf> {
        let mut temp_entries: Vec<(String, u64)> = map
            .iter()
            .filter_map(|(k, entry)| {
                if entry.doc_key == doc_key && matches!(entry.source, DocSource::TempFile(_)) {
                    Some((k.clone(), entry.created_seq))
                } else {
                    None
                }
            })
            .collect();

        if temp_entries.len() <= MAX_TEMP_UNDO_SNAPSHOTS_PER_DOC {
            return Vec::new();
        }

        temp_entries.sort_by_key(|(_, seq)| *seq);
        let remove_count = temp_entries.len() - MAX_TEMP_UNDO_SNAPSHOTS_PER_DOC;
        let mut evicted_paths = Vec::with_capacity(remove_count);
        for (key, _) in temp_entries.into_iter().take(remove_count) {
            if let Some(removed) = map.remove(&key) {
                if let DocSource::TempFile(p) = removed.source {
                    evicted_paths.push(p);
                }
            }
        }
        evicted_paths
    }

    pub(crate) fn save_undo_snapshot(
        &self,
        snapshot_key: String,
        doc_key: String,
        source: DocSource,
    ) -> Result<(), String> {
        let mut candidate_temps = Vec::new();
        {
            let mut guard = self
                .undo_snapshots
                .lock()
                .map_err(|_| "Undo snapshots lock poisoned".to_string())?;
            let seq = self.next_undo_seq.fetch_add(1, Ordering::Relaxed);
            if let Some(old_entry) = guard.insert(
                snapshot_key,
                UndoSnapshotEntry {
                    doc_key: doc_key.clone(),
                    source,
                    created_seq: seq,
                    coalesce_key: None,
                },
            ) {
                if let DocSource::TempFile(p) = old_entry.source {
                    candidate_temps.push(p);
                }
            }
            candidate_temps.extend(Self::prune_old_temp_undo_snapshots_locked(
                &mut guard,
                &doc_key,
            ));
        }

        for old_path in candidate_temps {
            if !self.is_temp_path_referenced(&old_path) {
                remove_temp_file_best_effort(old_path);
            }
        }

        Ok(())
    }

    fn save_flat_edit_undo_snapshot_locked(
        guard: &mut HashMap<String, UndoSnapshotEntry>,
        next_undo_seq: &AtomicU64,
        doc_key: &str,
        source: DocSource,
        coalesce_key: Option<&str>,
    ) -> (String, Vec<PathBuf>) {
        let normalized_ck = coalesce_key.map(str::trim).filter(|s| !s.is_empty());
        let mut candidate_temps = Vec::new();

        if let Some(ck) = normalized_ck {
            let latest_match = guard
                .iter()
                .filter(|(_, entry)| entry.doc_key == doc_key)
                .max_by_key(|(_, entry)| entry.created_seq)
                .and_then(|(k, entry)| {
                    if entry.coalesce_key.as_deref() == Some(ck) {
                        Some(k.clone())
                    } else {
                        None
                    }
                });
            if let Some(existing_key) = latest_match {
                return (existing_key, candidate_temps);
            }
        }

        let seq = next_undo_seq.fetch_add(1, Ordering::Relaxed);
        let key = format!("flat_undo_{doc_key}_{seq}");
        if let Some(old_entry) = guard.insert(
            key.clone(),
            UndoSnapshotEntry {
                doc_key: doc_key.to_string(),
                source,
                created_seq: seq,
                coalesce_key: normalized_ck.map(|s| s.to_string()),
            },
        ) {
            if let DocSource::TempFile(p) = old_entry.source {
                candidate_temps.push(p);
            }
        }
        candidate_temps.extend(Self::prune_old_temp_undo_snapshots_locked(guard, doc_key));
        (key, candidate_temps)
    }

    #[cfg(test)]
    pub(crate) fn save_flat_edit_undo_snapshot(
        &self,
        doc_key: &str,
        source: DocSource,
        coalesce_key: Option<&str>,
    ) -> Result<String, String> {
        let (snapshot_key, candidate_temps) = {
            let mut guard = self
                .undo_snapshots
                .lock()
                .map_err(|_| "Undo snapshots lock poisoned".to_string())?;
            Self::save_flat_edit_undo_snapshot_locked(
                &mut guard,
                &self.next_undo_seq,
                doc_key,
                source,
                coalesce_key,
            )
        };

        for old_path in candidate_temps {
            if !self.is_temp_path_referenced(&old_path) {
                remove_temp_file_best_effort(old_path);
            }
        }

        Ok(snapshot_key)
    }

    pub(crate) fn take_or_get_undo_snapshot(
        &self,
        snapshot_key: &str,
    ) -> Result<Option<DocSource>, String> {
        let guard = self
            .undo_snapshots
            .lock()
            .map_err(|_| "Undo snapshots lock poisoned".to_string())?;
        Ok(guard.get(snapshot_key).map(|entry| entry.source.clone()))
    }

    pub(crate) fn delete_undo_snapshots(&self, snapshot_keys: &[String]) {
        let mut candidate_temps = Vec::new();
        if let Ok(mut guard) = self.undo_snapshots.lock() {
            for key in snapshot_keys {
                if let Some(entry) = guard.remove(key) {
                    if let DocSource::TempFile(p) = entry.source {
                        candidate_temps.push(p);
                    }
                }
            }
        }
        for path in candidate_temps {
            if !self.is_temp_path_referenced(&path) {
                remove_temp_file_best_effort(path);
            }
        }
    }

    pub(crate) fn clear_undo_snapshots_for_doc(&self, doc_key: &str) {
        let mut candidate_temps = Vec::new();
        if let Ok(mut guard) = self.undo_snapshots.lock() {
            guard.retain(|_, entry| {
                if entry.doc_key == doc_key {
                    if let DocSource::TempFile(p) = &entry.source {
                        candidate_temps.push(p.clone());
                    }
                    false
                } else {
                    true
                }
            });
        }
        for path in candidate_temps {
            if !self.is_temp_path_referenced(&path) {
                remove_temp_file_best_effort(path);
            }
        }
    }

    pub(crate) fn detach_path_snapshots_before_overwrite(&self, target_path: &Path) {
        let has_matching = self
            .undo_snapshots
            .lock()
            .map(|guard| {
                guard
                    .values()
                    .any(|entry| matches!(&entry.source, DocSource::Path(p) if paths_match(p, target_path)))
            })
            .unwrap_or(false);

        if !has_matching || !target_path.is_file() {
            return;
        }

        let dir = temp_render_dir();
        if !dir.exists() && std::fs::create_dir_all(&dir).is_err() {
            return;
        }
        let seq = NEXT_TEMP_DOC_ID.fetch_add(1, Ordering::Relaxed);
        let copy_path = dir.join(format!("snap_{seq}.pdf"));
        if std::fs::copy(target_path, &copy_path).is_err() {
            let _ = std::fs::remove_file(&copy_path);
            return;
        }

        let mut updated_any = false;
        if let Ok(mut guard) = self.undo_snapshots.lock() {
            for entry in guard.values_mut() {
                if matches!(&entry.source, DocSource::Path(p) if paths_match(p, target_path)) {
                    entry.source = DocSource::TempFile(copy_path.clone());
                    updated_any = true;
                }
            }
        }

        if !updated_any {
            let _ = std::fs::remove_file(&copy_path);
        }
    }

    fn finish_dirty_page_registration(
        &self,
        doc_key: &str,
        old_rev: u32,
        next_rev: u32,
        old_doc: Option<RegisteredDoc>,
        dirty_pages: &[usize],
    ) {
        if let Some(prev) = old_doc {
            if let DocSource::TempFile(old_path) = prev.source {
                if !self.is_temp_path_referenced(&old_path) {
                    remove_temp_file_best_effort(old_path);
                }
            }
        }

        let dirty_set: HashSet<u32> = dirty_pages
            .iter()
            .filter_map(|&p| u32::try_from(p).ok())
            .collect();

        if let Ok(mut cache) = self.cache.lock() {
            cache.rekey_doc_dirty_pages(doc_key, old_rev, next_rev, &dirty_set);
        }

        if let Ok(mut idx_cache) = self.search_index_cache.lock() {
            let old_key = (doc_key.to_string(), old_rev);
            if let Some(mut slots) = idx_cache.remove(&old_key) {
                for &p in &dirty_set {
                    if let Some(slot) = slots.get_mut(p as usize) {
                        *slot = None;
                    }
                }
                idx_cache.retain(|(k, _), _| k != doc_key);
                idx_cache.insert((doc_key.to_string(), next_rev), slots);
            } else {
                idx_cache.retain(|(k, rev), _| !(k == doc_key && *rev != next_rev));
            }
        }

        if let Ok(mut in_flight) = self.search_prewarm_in_flight.lock() {
            in_flight.retain(|(k, rev)| !(k == doc_key && *rev != next_rev));
        }

        if let Ok(mut scan_cache) = self.print_scan_cache.lock() {
            if dirty_set.is_empty() {
                let old_key = (doc_key.to_string(), old_rev as u64);
                if let Some(entry) = scan_cache.remove(&old_key) {
                    scan_cache.retain(|(k, _), _| k != doc_key);
                    scan_cache.insert((doc_key.to_string(), next_rev as u64), entry);
                } else {
                    scan_cache.retain(|(k, rev), _| !(k == doc_key && *rev != next_rev as u64));
                }
            } else {
                scan_cache.retain(|(k, rev), _| !(k == doc_key && *rev != next_rev as u64));
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn register_doc_dirty_pages(
        &self,
        doc_key: &str,
        expected_revision: u32,
        new_source: DocSource,
        dirty_pages: &[usize],
    ) -> Result<u64, String> {
        let result = {
            let mut guard = self
                .docs
                .write()
                .map_err(|_| "Document registry lock poisoned".to_string())?;
            let Some(existing) = guard.get(doc_key) else {
                drop(guard);
                if let DocSource::TempFile(p) = new_source {
                    if !self.is_temp_path_referenced(&p) {
                        remove_temp_file_best_effort(p);
                    }
                }
                return Err(format!("Document '{doc_key}' is not registered"));
            };
            let old_rev = existing.revision;
            if old_rev != expected_revision {
                drop(guard);
                if let DocSource::TempFile(p) = new_source {
                    if !self.is_temp_path_referenced(&p) {
                        remove_temp_file_best_effort(p);
                    }
                }
                return Err(format!(
                    "STALE_REVISION: Document '{doc_key}' changed concurrently (expected revision {expected_revision}, current revision {old_rev})"
                ));
            }
            let Some(next_rev) = old_rev.checked_add(1) else {
                drop(guard);
                if let DocSource::TempFile(p) = new_source {
                    if !self.is_temp_path_referenced(&p) {
                        remove_temp_file_best_effort(p);
                    }
                }
                return Err("Document revision overflow".to_string());
            };
            let page_count = existing.page_count;
            let generation = self.next_doc_generation.fetch_add(1, Ordering::Relaxed);
            let prev = guard.insert(
                doc_key.to_string(),
                RegisteredDoc {
                    revision: next_rev,
                    generation,
                    source: new_source,
                    page_count,
                },
            );
            (old_rev, next_rev, prev)
        };

        let (old_rev, next_rev, old_doc) = result;
        self.finish_dirty_page_registration(doc_key, old_rev, next_rev, old_doc, dirty_pages);
        Ok(next_rev as u64)
    }

    pub(crate) fn commit_flat_edit_mutation(
        &self,
        doc_key: &str,
        expected_revision: u32,
        current_source: DocSource,
        new_source: DocSource,
        dirty_pages: &[usize],
        coalesce_key: Option<&str>,
    ) -> Result<(u64, String), String> {
        let (old_rev, next_rev, old_doc, snapshot_key, candidate_temps) = {
            let mut guard = self
                .docs
                .write()
                .map_err(|_| "Document registry lock poisoned".to_string())?;
            let Some(existing) = guard.get(doc_key) else {
                drop(guard);
                if let DocSource::TempFile(p) = new_source {
                    if !self.is_temp_path_referenced(&p) {
                        remove_temp_file_best_effort(p);
                    }
                }
                return Err(format!("Document '{doc_key}' is not registered"));
            };
            let old_rev = existing.revision;
            if old_rev != expected_revision {
                drop(guard);
                if let DocSource::TempFile(p) = new_source {
                    if !self.is_temp_path_referenced(&p) {
                        remove_temp_file_best_effort(p);
                    }
                }
                return Err(format!(
                    "STALE_REVISION: Document '{doc_key}' changed concurrently (expected revision {expected_revision}, current revision {old_rev})"
                ));
            }
            let Some(next_rev) = old_rev.checked_add(1) else {
                drop(guard);
                if let DocSource::TempFile(p) = new_source {
                    if !self.is_temp_path_referenced(&p) {
                        remove_temp_file_best_effort(p);
                    }
                }
                return Err("Document revision overflow".to_string());
            };
            let page_count = existing.page_count;

            let (snapshot_key, candidate_temps) = {
                let mut undo_guard = match self.undo_snapshots.lock() {
                    Ok(g) => g,
                    Err(_) => {
                        drop(guard);
                        if let DocSource::TempFile(p) = new_source {
                            if !self.is_temp_path_referenced(&p) {
                                remove_temp_file_best_effort(p);
                            }
                        }
                        return Err("Undo snapshots lock poisoned".to_string());
                    }
                };
                Self::save_flat_edit_undo_snapshot_locked(
                    &mut undo_guard,
                    &self.next_undo_seq,
                    doc_key,
                    current_source,
                    coalesce_key,
                )
            };

            let generation = self.next_doc_generation.fetch_add(1, Ordering::Relaxed);
            let prev = guard.insert(
                doc_key.to_string(),
                RegisteredDoc {
                    revision: next_rev,
                    generation,
                    source: new_source,
                    page_count,
                },
            );
            (old_rev, next_rev, prev, snapshot_key, candidate_temps)
        };

        self.finish_dirty_page_registration(doc_key, old_rev, next_rev, old_doc, dirty_pages);

        for old_path in candidate_temps {
            if !self.is_temp_path_referenced(&old_path) {
                remove_temp_file_best_effort(old_path);
            }
        }

        Ok((next_rev as u64, snapshot_key))
    }

    pub(crate) fn register_doc(
        &self,
        doc_key: String,
        revision: u32,
        source: DocSource,
    ) -> Result<(), String> {
        let (rejected_stale_source, old_doc) = {
            let mut guard = self
                .docs
                .write()
                .map_err(|_| "Document registry lock poisoned".to_string())?;
            let generation = self.next_doc_generation.fetch_add(1, Ordering::Relaxed);
            if let Some(existing) = guard.get(&doc_key) {
                if revision < existing.revision {
                    (Some(source), None)
                } else {
                    let prev = guard.insert(
                        doc_key.clone(),
                        RegisteredDoc {
                            revision,
                            generation,
                            source,
                            page_count: None,
                        },
                    );
                    (None, prev)
                }
            } else {
                let prev = guard.insert(
                    doc_key.clone(),
                    RegisteredDoc {
                        revision,
                        generation,
                        source,
                        page_count: None,
                    },
                );
                (None, prev)
            }
        };

        if let Some(rejected) = rejected_stale_source {
            if let DocSource::TempFile(rejected_path) = rejected {
                if !self.is_temp_path_referenced(&rejected_path) {
                    remove_temp_file_best_effort(rejected_path);
                }
            }
            return Ok(());
        }

        if let Some(prev) = old_doc {
            if let DocSource::TempFile(old_path) = prev.source {
                if !self.is_temp_path_referenced(&old_path) {
                    remove_temp_file_best_effort(old_path);
                }
            }
        }

        if let Ok(mut cache) = self.cache.lock() {
            cache.remove_doc_older_revisions(&doc_key, revision);
        }

        if let Ok(mut idx_cache) = self.search_index_cache.lock() {
            idx_cache.retain(|(k, rev), _| !(k == &doc_key && *rev != revision));
        }

        if let Ok(mut in_flight) = self.search_prewarm_in_flight.lock() {
            in_flight.retain(|(k, rev)| !(k == &doc_key && *rev != revision));
        }

        if let Ok(mut scan_cache) = self.print_scan_cache.lock() {
            scan_cache.retain(|(k, rev), _| !(k == &doc_key && *rev != revision as u64));
        }

        Ok(())
    }

    pub(crate) fn force_register_doc_snapshot(
        &self,
        doc_key: String,
        revision: u32,
        source: DocSource,
    ) -> Result<(), String> {
        let generation = self.next_doc_generation.fetch_add(1, Ordering::Relaxed);
        let old_doc = {
            let mut guard = self
                .docs
                .write()
                .map_err(|_| "Document registry lock poisoned".to_string())?;
            guard.insert(
                doc_key.clone(),
                RegisteredDoc {
                    revision,
                    generation,
                    source,
                    page_count: None,
                },
            )
        };

        if let Some(prev) = old_doc {
            if let DocSource::TempFile(old_path) = prev.source {
                if !self.is_temp_path_referenced(&old_path) {
                    remove_temp_file_best_effort(old_path);
                }
            }
        }

        if let Ok(mut cache) = self.cache.lock() {
            cache.remove_doc(&doc_key);
        }
        if let Ok(mut idx_cache) = self.search_index_cache.lock() {
            idx_cache.retain(|(k, _), _| k != &doc_key);
        }
        if let Ok(mut in_flight) = self.search_prewarm_in_flight.lock() {
            in_flight.retain(|(k, _)| k != &doc_key);
        }
        if let Ok(mut scan_cache) = self.print_scan_cache.lock() {
            scan_cache.retain(|(k, _), _| k != &doc_key);
        }

        self.cancel_prefetch(&doc_key);
        self.cancel_queries_for_doc(&doc_key);

        Ok(())
    }

    fn set_doc_page_count(&self, doc_key: &str, revision: u32, page_count: u32) {
        if let Ok(mut guard) = self.docs.write() {
            if let Some(doc) = guard.get_mut(doc_key) {
                if doc.revision == revision {
                    doc.page_count = Some(page_count);
                }
            }
        }
    }

    fn is_doc_revision_active(&self, doc_key: &str, revision: u32) -> bool {
        self.docs
            .read()
            .ok()
            .and_then(|g| g.get(doc_key).map(|d| d.revision == revision))
            .unwrap_or(false)
    }

    fn unregister_doc(&self, doc_key: &str) -> Result<(), String> {
        let removed = {
            let mut guard = self
                .docs
                .write()
                .map_err(|_| "Document registry lock poisoned".to_string())?;
            guard.remove(doc_key)
        };

        self.clear_undo_snapshots_for_doc(doc_key);

        if let Some(prev) = removed {
            if let DocSource::TempFile(old_path) = prev.source {
                if !self.is_temp_path_referenced(&old_path) {
                    remove_temp_file_best_effort(old_path);
                }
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

        if let Ok(mut idx_cache) = self.search_index_cache.lock() {
            idx_cache.retain(|(k, _), _| k != doc_key);
        }

        if let Ok(mut in_flight) = self.search_prewarm_in_flight.lock() {
            in_flight.retain(|(k, _)| k != doc_key);
        }

        if let Ok(mut scan_cache) = self.print_scan_cache.lock() {
            scan_cache.retain(|(k, _), _| k != doc_key);
        }

        self.cancel_prefetch(doc_key);
        self.cancel_queries_for_doc(doc_key);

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
        let mut removed = false;
        if let Ok(mut guard) = self.docs.write() {
            if guard.get(doc_key).map(|d| d.revision) == Some(revision) {
                guard.remove(doc_key);
                removed = true;
            }
        }
        if removed {
            if let Ok(mut idx_cache) = self.search_index_cache.lock() {
                idx_cache.remove(&(doc_key.to_string(), revision));
            }
            if let Ok(mut in_flight) = self.search_prewarm_in_flight.lock() {
                in_flight.remove(&(doc_key.to_string(), revision));
            }
            if let Ok(mut scan_cache) = self.print_scan_cache.lock() {
                scan_cache.remove(&(doc_key.to_string(), revision as u64));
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

        let generation = self
            .docs
            .read()
            .ok()
            .and_then(|g| g.get(&doc_key).map(|d| d.generation))
            .unwrap_or(0);

        let (tx, rx) = oneshot::channel();
        let (lock, cvar) = &*self.queues;
        let mut state = lock
            .lock()
            .map_err(|_| "Render queue lock poisoned".to_string())?;

        state.fg_inspect_queue.push_back(InspectJob {
            doc_key,
            revision,
            generation,
            path,
            reply: tx,
        });
        cvar.notify_all();
        Ok(rx)
    }

    pub(crate) fn enqueue_standalone_query(
        &self,
        priority: u8,
        request: WorkerRequest,
        payload: Vec<u8>,
    ) -> Result<oneshot::Receiver<Result<Vec<u8>, String>>, String> {
        self.enqueue_query_with_payload(String::new(), 0, priority, request, payload)
    }

    pub(crate) fn enqueue_query(
        &self,
        doc_key: String,
        revision: u32,
        priority: u8,
        request: WorkerRequest,
    ) -> Result<oneshot::Receiver<Result<Vec<u8>, String>>, String> {
        self.enqueue_query_with_payload(doc_key, revision, priority, request, Vec::new())
    }

    pub(crate) fn enqueue_query_with_payload(
        &self,
        doc_key: String,
        revision: u32,
        priority: u8,
        request: WorkerRequest,
        payload: Vec<u8>,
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
        let job = QueryJob {
            doc_key,
            revision,
            priority,
            request,
            payload,
            reply: tx,
        };

        let (lock, cvar) = &*self.queues;
        let mut state = lock
            .lock()
            .map_err(|_| "Render queue lock poisoned".to_string())?;
        insert_bg_query_sorted(&mut state.bg_query_queue, job);
        cvar.notify_all();
        Ok(rx)
    }

    fn cancel_queries_for_doc(&self, doc_key: &str) {
        if let Ok(mut state) = self.queues.0.lock() {
            let mut idx = 0;
            while idx < state.bg_query_queue.len() {
                if state.bg_query_queue[idx].doc_key == doc_key {
                    if let Some(job) = state.bg_query_queue.remove(idx) {
                        let _ = job.reply.send(Err("Document closed".to_string()));
                    }
                } else {
                    idx += 1;
                }
            }
        }
    }

    fn cancel_low_prio_search_index_batches(&self, doc_key: &str, revision: u32) {
        if let Ok(mut state) = self.queues.0.lock() {
            let mut idx = 0;
            while idx < state.bg_query_queue.len() {
                let should_cancel = state.bg_query_queue[idx].priority > 0
                    && state.bg_query_queue[idx].doc_key == doc_key
                    && state.bg_query_queue[idx].revision == revision
                    && matches!(
                        state.bg_query_queue[idx].request,
                        WorkerRequest::BuildSearchPageIndexBatch { .. }
                    );
                if should_cancel {
                    if let Some(job) = state.bg_query_queue.remove(idx) {
                        let _ = job
                            .reply
                            .send(Err("Search index batch superseded".to_string()));
                    }
                } else {
                    idx += 1;
                }
            }
        }
    }

    async fn ensure_search_index_cached(
        &self,
        on_progress: Option<SearchProgressCallback>,
        doc_key: &str,
        revision: u32,
        priority: u8,
        emit_if_already_cached: bool,
    ) -> Result<(), String> {
        // Fast in-memory check before touching PDFium availability (also enables pure in-memory unit testing)
        let already_complete = {
            let idx_guard = self
                .search_index_cache
                .lock()
                .map_err(|_| "Search index cache lock poisoned".to_string())?;
            match idx_guard.get(&(doc_key.to_string(), revision)) {
                Some(slots) if slots.iter().all(|s| s.is_some()) => {
                    if emit_if_already_cached {
                        if let Some(ref cb) = on_progress {
                            let total_pages = slots.len() as u32;
                            cb(SearchIndexProgressPayload {
                                doc_key: doc_key.to_string(),
                                revision,
                                indexed_pages: total_pages,
                                total_pages,
                                done: true,
                            });
                        }
                    }
                    true
                }
                _ => false,
            }
        };
        if already_complete {
            return Ok(());
        }

        let known_page_count = {
            let guard = self
                .docs
                .read()
                .map_err(|_| "Document registry lock poisoned".to_string())?;
            match guard.get(doc_key) {
                Some(d) if d.revision == revision => d.page_count,
                Some(d) => {
                    return Err(format!(
                        "Document '{}' revision mismatch (requested {}, registered {})",
                        doc_key, revision, d.revision
                    ));
                }
                None => {
                    return Err(format!("Document '{}' is not registered", doc_key));
                }
            }
        };

        if priority == 0 {
            self.cancel_low_prio_search_index_batches(doc_key, revision);
        }

        // Ensure cache slot vector exists; if page_count is unknown (e.g. register_doc_bytes),
        // run initial 16-page discovery batch to obtain page_count while indexing pages 0..16.
        let (need_discovery, inserted_zero_page_doc) = {
            let mut idx_guard = self
                .search_index_cache
                .lock()
                .map_err(|_| "Search index cache lock poisoned".to_string())?;
            let key = (doc_key.to_string(), revision);
            if idx_guard.contains_key(&key) {
                (false, false)
            } else if let Some(pc) = known_page_count {
                idx_guard.insert(key, vec![None; pc as usize]);
                if pc == 0 {
                    if let Some(ref cb) = on_progress {
                        cb(SearchIndexProgressPayload {
                            doc_key: doc_key.to_string(),
                            revision,
                            indexed_pages: 0,
                            total_pages: 0,
                            done: true,
                        });
                    }
                }
                (false, pc == 0)
            } else {
                (true, false)
            }
        };
        if inserted_zero_page_doc {
            return Ok(());
        }

        if need_discovery {
            let initial_indices: Vec<u32> = (0..(SEARCH_INDEX_BATCH_PAGES as u32)).collect();
            let rx = self.enqueue_query(
                doc_key.to_string(),
                revision,
                priority,
                WorkerRequest::BuildSearchPageIndexBatch {
                    doc_key: doc_key.to_string(),
                    revision,
                    page_indices: initial_indices,
                },
            )?;
            let bytes = rx
                .await
                .map_err(|_| "Background worker dropped BuildSearchPageIndexBatch channel".to_string())??;
            let batch_res: SearchPageIndexBatchResult = serde_json::from_slice(&bytes)
                .map_err(|e| format!("Invalid BuildSearchPageIndexBatch JSON payload: {e}"))?;

            self.set_doc_page_count(doc_key, revision, batch_res.page_count);
            if self.is_doc_revision_active(doc_key, revision) {
                let mut idx_guard = self
                    .search_index_cache
                    .lock()
                    .map_err(|_| "Search index cache lock poisoned".to_string())?;
                store_search_batch_and_emit(
                    &mut idx_guard,
                    doc_key,
                    revision,
                    batch_res,
                    on_progress.as_ref(),
                );
            }
        }

        let missing_indices: Vec<u32> = {
            let idx_guard = self
                .search_index_cache
                .lock()
                .map_err(|_| "Search index cache lock poisoned".to_string())?;
            match idx_guard.get(&(doc_key.to_string(), revision)) {
                Some(slots) => slots
                    .iter()
                    .enumerate()
                    .filter_map(|(i, s)| if s.is_none() { Some(i as u32) } else { None })
                    .collect(),
                None => return Ok(()),
            }
        };

        if missing_indices.is_empty() {
            return Ok(());
        }

        let mut handles = Vec::with_capacity(
            missing_indices.len().div_ceil(SEARCH_INDEX_BATCH_PAGES),
        );
        for chunk in missing_indices.chunks(SEARCH_INDEX_BATCH_PAGES) {
            let page_indices = chunk.to_vec();
            let rx = self.enqueue_query(
                doc_key.to_string(),
                revision,
                priority,
                WorkerRequest::BuildSearchPageIndexBatch {
                    doc_key: doc_key.to_string(),
                    revision,
                    page_indices,
                },
            )?;
            let docs_arc = Arc::clone(&self.docs);
            let cache_arc = Arc::clone(&self.search_index_cache);
            let key_str = doc_key.to_string();
            let progress_cb = on_progress.clone();

            handles.push(tauri::async_runtime::spawn(async move {
                let bytes = rx.await.map_err(|_| {
                    "Background worker dropped BuildSearchPageIndexBatch channel".to_string()
                })??;
                let batch_res: SearchPageIndexBatchResult = serde_json::from_slice(&bytes)
                    .map_err(|e| format!("Invalid BuildSearchPageIndexBatch JSON payload: {e}"))?;

                let still_active = docs_arc
                    .read()
                    .ok()
                    .and_then(|g| g.get(&key_str).map(|d| d.revision == revision))
                    .unwrap_or(false);
                if still_active {
                    if let Ok(mut idx_guard) = cache_arc.lock() {
                        store_search_batch_and_emit(
                            &mut idx_guard,
                            &key_str,
                            revision,
                            batch_res,
                            progress_cb.as_ref(),
                        );
                    }
                }
                Ok::<(), String>(())
            }));
        }

        let mut first_err: Option<String> = None;
        for handle in handles {
            match handle.await {
                Ok(Ok(())) => {}
                Ok(Err(e)) => {
                    if first_err.is_none() {
                        first_err = Some(e);
                    }
                }
                Err(e) => {
                    if first_err.is_none() {
                        first_err = Some(format!("Search index batch task failed: {e}"));
                    }
                }
            }
        }

        if let Some(err) = first_err {
            return Err(err);
        }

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
        format: Option<String>,
        printing: bool,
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
            printing,
            bg_priority,
            delivery: JobDelivery::Reply(tx),
        };

        let (lock, cvar) = &*self.queues;
        let mut state = lock
            .lock()
            .map_err(|_| "Render queue lock poisoned".to_string())?;

        if tier.eq_ignore_ascii_case("fg") {
            // Preempt any queued FG job for the exact same (docKey, pageIndex, clip, printing)
            let mut idx = 0;
            while idx < state.fg_queue.len() {
                let same_target = state.fg_queue[idx].doc_key == job.doc_key
                    && state.fg_queue[idx].page_index == job.page_index
                    && state.fg_queue[idx].clip == job.clip
                    && state.fg_queue[idx].printing == job.printing;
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
            printing: false,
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
                printing: false,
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
    printing: Option<bool>,
) -> Result<tauri::ipc::Response, String> {
    let clip = match (clip_x, clip_y, clip_w, clip_h) {
        (Some(x), Some(y), Some(w), Some(h)) => Some(ClipRect { x, y, w, h }),
        _ => None,
    };
    let printing = printing.unwrap_or(false);

    let cache_key = RenderCacheKey {
        doc_key: doc_key.clone(),
        revision,
        page_index,
        width_px,
        height_px,
        clip: clip.clone(),
        printing,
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
        printing,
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

    state.set_doc_page_count(&doc_key, revision, inspect_res.page_count);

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
        false,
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

#[tauri::command]
pub async fn desktop_extract_page_text(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    revision: u32,
    page_index: u32,
) -> Result<DesktopPageTextResult, String> {
    let req = WorkerRequest::ExtractPageText {
        doc_key: doc_key.clone(),
        revision,
        page_index,
    };
    let rx = state.enqueue_query(doc_key, revision, 0, req)?;
    let bytes = rx
        .await
        .map_err(|_| "Background worker dropped ExtractPageText channel".to_string())??;
    serde_json::from_slice(&bytes)
        .map_err(|e| format!("Invalid ExtractPageText worker JSON payload: {e}"))
}

#[inline]
fn resolve_vector_lines_query_priority(priority: Option<&str>) -> u8 {
    match priority {
        Some(p) if p.eq_ignore_ascii_case("high") => 0,
        _ => 2,
    }
}

#[tauri::command]
pub async fn desktop_extract_page_vector_lines(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    revision: u32,
    page_index: u32,
    priority: Option<String>,
) -> Result<DesktopPageVectorLinesResult, String> {
    let queue_prio = resolve_vector_lines_query_priority(priority.as_deref());
    let req = WorkerRequest::ExtractPageVectorLines {
        doc_key: doc_key.clone(),
        revision,
        page_index,
    };
    let rx = state.enqueue_query(doc_key, revision, queue_prio, req)?;
    let bytes = rx
        .await
        .map_err(|_| "Background worker dropped ExtractPageVectorLines channel".to_string())??;
    serde_json::from_slice(&bytes)
        .map_err(|e| format!("Invalid ExtractPageVectorLines worker JSON payload: {e}"))
}

#[tauri::command]
pub async fn desktop_extract_page_links(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    revision: u32,
    page_index: u32,
) -> Result<DesktopPageLinksResult, String> {
    let req = WorkerRequest::ExtractPageLinks {
        doc_key: doc_key.clone(),
        revision,
        page_index,
    };
    let rx = state.enqueue_query(doc_key, revision, 2, req)?;
    let bytes = rx
        .await
        .map_err(|_| "Background worker dropped ExtractPageLinks channel".to_string())??;
    serde_json::from_slice(&bytes)
        .map_err(|e| format!("Invalid ExtractPageLinks worker JSON payload: {e}"))
}

#[tauri::command]
pub async fn desktop_extract_title_block_text_batch(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    revision: u32,
    page_indices: Vec<u32>,
) -> Result<Vec<DesktopPageTextResult>, String> {
    if page_indices.is_empty() {
        return Ok(Vec::new());
    }
    let req = WorkerRequest::ExtractTitleBlockTextBatch {
        doc_key: doc_key.clone(),
        revision,
        page_indices,
    };
    let rx = state.enqueue_query(doc_key, revision, 2, req)?;
    let bytes = rx
        .await
        .map_err(|_| "Background worker dropped ExtractTitleBlockTextBatch channel".to_string())??;
    serde_json::from_slice(&bytes)
        .map_err(|e| format!("Invalid ExtractTitleBlockTextBatch worker JSON payload: {e}"))
}

#[tauri::command]
pub async fn desktop_get_doc_outline_and_labels(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    revision: u32,
) -> Result<DesktopDocOutlineAndLabelsResult, String> {
    let req = WorkerRequest::GetDocOutlineAndLabels {
        doc_key: doc_key.clone(),
        revision,
    };
    let rx = state.enqueue_query(doc_key, revision, 1, req)?;
    let bytes = rx
        .await
        .map_err(|_| "Background worker dropped GetDocOutlineAndLabels channel".to_string())??;
    serde_json::from_slice(&bytes)
        .map_err(|e| format!("Invalid GetDocOutlineAndLabels worker JSON payload: {e}"))
}

struct PrewarmFlightGuard {
    set: Arc<Mutex<HashSet<(String, u32)>>>,
    key: (String, u32),
}

impl Drop for PrewarmFlightGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.set.lock() {
            guard.remove(&self.key);
        }
    }
}

const NUMBER_ONES_TEENS: [&str; 20] = [
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
];

const NUMBER_TENS: [&str; 10] = [
    "", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
];

const ORDINAL_PAIRS_1_TO_20: [(&str, &str); 20] = [
    ("1st", "first"),
    ("2nd", "second"),
    ("3rd", "third"),
    ("4th", "fourth"),
    ("5th", "fifth"),
    ("6th", "sixth"),
    ("7th", "seventh"),
    ("8th", "eighth"),
    ("9th", "ninth"),
    ("10th", "tenth"),
    ("11th", "eleventh"),
    ("12th", "twelfth"),
    ("13th", "thirteenth"),
    ("14th", "fourteenth"),
    ("15th", "fifteenth"),
    ("16th", "sixteenth"),
    ("17th", "seventeenth"),
    ("18th", "eighteenth"),
    ("19th", "nineteenth"),
    ("20th", "twentieth"),
];

pub fn number_to_words(n: u32) -> Option<String> {
    if n > 999_999_999 {
        return None;
    }
    if n == 0 {
        return Some("zero".to_string());
    }
    fn push_under_1000(c: u32, out: &mut Vec<&'static str>) {
        if c >= 100 {
            out.push(NUMBER_ONES_TEENS[(c / 100) as usize]);
            out.push("hundred");
        }
        let rem = c % 100;
        if rem >= 20 {
            out.push(NUMBER_TENS[(rem / 10) as usize]);
            if rem % 10 > 0 {
                out.push(NUMBER_ONES_TEENS[(rem % 10) as usize]);
            }
        } else if rem > 0 {
            out.push(NUMBER_ONES_TEENS[rem as usize]);
        }
    }
    let mut parts: Vec<&'static str> = Vec::with_capacity(12);
    let millions = n / 1_000_000;
    if millions > 0 {
        push_under_1000(millions, &mut parts);
        parts.push("million");
    }
    let thousands = (n / 1_000) % 1_000;
    if thousands > 0 {
        push_under_1000(thousands, &mut parts);
        parts.push("thousand");
    }
    let rest = n % 1_000;
    if rest > 0 {
        push_under_1000(rest, &mut parts);
    }
    Some(parts.join(" "))
}

fn word_to_small_number(word: &str) -> Option<(u32, bool)> {
    // Returns (value, is_tens)
    if let Some(idx) = NUMBER_ONES_TEENS.iter().position(|&w| w == word) {
        return Some((idx as u32, false));
    }
    if let Some(idx) = NUMBER_TENS
        .iter()
        .enumerate()
        .skip(2)
        .find_map(|(i, &w)| if w == word { Some(i) } else { None })
    {
        return Some(((idx as u32) * 10, true));
    }
    None
}

pub fn parse_number_words_prefix(tokens: &[&str]) -> Option<(u32, usize)> {
    if tokens.is_empty() {
        return None;
    }
    if tokens[0] == "zero" {
        return Some((0, 1));
    }

    let mut total: u32 = 0;
    let mut current: u32 = 0;
    let mut idx: usize = 0;

    if tokens[0] == "a"
        && matches!(
            tokens.get(1).copied(),
            Some("hundred" | "thousand" | "million")
        )
    {
        current = 1;
        idx = 1;
    }

    while idx < tokens.len() {
        let tok = tokens[idx];
        if tok == "and" {
            // Only consume "and" when already inside a hundred/thousand/million phrase
            // and immediately followed by a valid sub-100 continuation.
            if (current >= 100 && current % 100 == 0) || (total > 0 && current == 0) {
                if let Some(&next_tok) = tokens.get(idx + 1) {
                    if let Some((val, _)) = word_to_small_number(next_tok) {
                        if val > 0 {
                            idx += 1;
                            continue;
                        }
                    }
                }
            }
            break;
        } else if tok == "hundred" {
            if (1..=9).contains(&current) {
                current *= 100;
                idx += 1;
            } else if total == 0
                && (10..=99).contains(&current)
                && !matches!(tokens.get(idx + 1).copied(), Some("thousand" | "million"))
            {
                current *= 100;
                idx += 1;
            } else {
                break;
            }
        } else if tok == "thousand" {
            if current > 0 && current < 1_000 && total % 1_000_000 == 0 {
                total += current * 1_000;
                current = 0;
                idx += 1;
            } else {
                break;
            }
        } else if tok == "million" {
            if current > 0 && current < 1_000 && total == 0 {
                total += current * 1_000_000;
                current = 0;
                idx += 1;
            } else {
                break;
            }
        } else if let Some((val, is_tens)) = word_to_small_number(tok) {
            if val == 0 {
                break;
            }
            if is_tens {
                if current == 0 || (current >= 100 && current % 100 == 0) {
                    current += val;
                    idx += 1;
                } else {
                    break;
                }
            } else if current == 0 || (current >= 100 && current % 100 == 0) {
                current += val;
                idx += 1;
            } else if (1..=9).contains(&val) && current % 100 >= 20 && current % 10 == 0 {
                current += val;
                idx += 1;
            } else {
                break;
            }
        } else {
            break;
        }
    }

    let sum = total.checked_add(current)?;
    if idx > 0 && sum <= 999_999_999 {
        Some((sum, idx))
    } else {
        None
    }
}

fn parse_cardinal_numeral(tok: &str) -> Option<u32> {
    if tok.is_empty() {
        return None;
    }
    if tok.bytes().all(|b| b.is_ascii_digit()) {
        if tok.len() > 1 && tok.starts_with('0') {
            return None;
        }
        let val: u32 = tok.parse().ok()?;
        return if val <= 999_999_999 { Some(val) } else { None };
    }
    if tok.contains(',') {
        let mut groups = tok.split(',');
        let first = groups.next()?;
        if first.is_empty()
            || first.len() > 3
            || first.starts_with('0')
            || !first.bytes().all(|b| b.is_ascii_digit())
        {
            return None;
        }
        let mut digits = String::with_capacity(tok.len());
        digits.push_str(first);
        for g in groups {
            if g.len() != 3 || !g.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            digits.push_str(g);
        }
        let val: u32 = digits.parse().ok()?;
        return if val <= 999_999_999 { Some(val) } else { None };
    }
    None
}

fn ordinal_numeral_to_word(tok: &str) -> Option<&'static str> {
    ORDINAL_PAIRS_1_TO_20
        .iter()
        .find_map(|&(num, word)| if num == tok { Some(word) } else { None })
}

fn ordinal_word_to_numeral(tok: &str) -> Option<&'static str> {
    ORDINAL_PAIRS_1_TO_20
        .iter()
        .find_map(|&(num, word)| if word == tok { Some(num) } else { None })
}

pub fn expand_search_query_variants(norm_query: &str) -> Vec<(String, bool)> {
    let mut variants = vec![(norm_query.to_string(), false)];
    let trimmed = norm_query.trim();
    if trimmed.is_empty() {
        return variants;
    }

    let tokens: Vec<&str> = trimmed
        .split(|c: char| c.is_whitespace() || c == '-')
        .filter(|s| !s.is_empty())
        .collect();
    if tokens.is_empty() {
        return variants;
    }

    let mut primary_out: Vec<String> = Vec::with_capacity(tokens.len());
    let mut alt_a_out: Vec<String> = Vec::with_capacity(tokens.len());
    let mut changed = false;
    let mut has_alt_a = false;

    let mut i = 0usize;
    while i < tokens.len() {
        if let Some((num, consumed)) = parse_number_words_prefix(&tokens[i..]) {
            let s = num.to_string();
            primary_out.push(s.clone());
            alt_a_out.push(s);
            changed = true;
            i += consumed;
        } else if let Some(ord_num) = ordinal_word_to_numeral(tokens[i]) {
            primary_out.push(ord_num.to_string());
            alt_a_out.push(ord_num.to_string());
            changed = true;
            i += 1;
        } else if let Some(ord_word) = ordinal_numeral_to_word(tokens[i]) {
            primary_out.push(ord_word.to_string());
            alt_a_out.push(ord_word.to_string());
            changed = true;
            i += 1;
        } else if let Some(num) = parse_cardinal_numeral(tokens[i]) {
            if let Some(words) = number_to_words(num) {
                let alt = words.strip_prefix("one ").and_then(|rest| {
                    if rest.starts_with("hundred")
                        || rest.starts_with("thousand")
                        || rest.starts_with("million")
                    {
                        Some(format!("a {rest}"))
                    } else {
                        None
                    }
                });
                primary_out.push(words.clone());
                if let Some(a_form) = alt {
                    alt_a_out.push(a_form);
                    has_alt_a = true;
                } else {
                    alt_a_out.push(words);
                }
                changed = true;
            } else {
                primary_out.push(tokens[i].to_string());
                alt_a_out.push(tokens[i].to_string());
            }
            i += 1;
        } else {
            primary_out.push(tokens[i].to_string());
            alt_a_out.push(tokens[i].to_string());
            i += 1;
        }
    }

    if changed {
        variants.push((primary_out.join(" "), true));
        if has_alt_a {
            variants.push((alt_a_out.join(" "), true));
        }
    }

    variants
}

#[inline]
fn runs_have_inline_word_gap(prev: &CompactSearchRun, next: &CompactSearchRun) -> bool {
    let deg = prev.angle_deg;
    let gap_q: i32 = if deg.abs() <= 45 {
        (next.x0 as i32) - (prev.x1 as i32)
    } else if deg < -45 && deg > -135 {
        (prev.y0 as i32) - (next.y1 as i32)
    } else if deg > 45 && deg < 135 {
        (next.y0 as i32) - (prev.y1 as i32)
    } else {
        (prev.x0 as i32) - (next.x1 as i32)
    };
    let fs_q = prev.font_size_q.max(next.font_size_q).max(1) as f32;
    (gap_q as f32) >= 0.22 * fs_q
}

fn sub_rect_for_run_slice(
    run: &CompactSearchRun,
    char_start: usize,
    char_end: usize,
    total_chars: usize,
) -> (f32, f32, f32, f32) {
    let rx0 = (run.x0 as f32) / 65535.0;
    let ry0 = (run.y0 as f32) / 65535.0;
    let rx1 = (run.x1 as f32) / 65535.0;
    let ry1 = (run.y1 as f32) / 65535.0;
    let rw = (rx1 - rx0).max(0.0);
    let rh = (ry1 - ry0).max(0.0);

    let (frac0, frac1) = if run.char_starts_q.len() == total_chars
        && run.char_ends_q.len() == total_chars
        && char_start < char_end
        && char_end <= total_chars
    {
        let mut min_q = u16::MAX;
        let mut max_q = 0u16;
        for idx in char_start..char_end {
            min_q = min_q.min(run.char_starts_q[idx]);
            max_q = max_q.max(run.char_ends_q[idx]);
        }
        let f0 = ((min_q as f32) / 65535.0).clamp(0.0, 1.0);
        let f1 = ((max_q as f32) / 65535.0).clamp(f0, 1.0);
        (f0, f1)
    } else {
        let denom = (total_chars.max(1)) as f32;
        let f0 = (char_start as f32 / denom).clamp(0.0, 1.0);
        let f1 = (char_end as f32 / denom).clamp(f0, 1.0);
        (f0, f1)
    };

    let deg = run.angle_deg;
    if deg == 0 {
        return (rx0 + rw * frac0, ry0, rx0 + rw * frac1, ry1);
    }
    if deg == -90 {
        return (rx0, ry1 - rh * frac1, rx1, ry1 - rh * frac0);
    }
    if deg == 90 {
        return (rx0, ry0 + rh * frac0, rx1, ry0 + rh * frac1);
    }
    if deg == 180 || deg == -180 {
        return (rx1 - rw * frac1, ry0, rx1 - rw * frac0, ry1);
    }

    let rad = (deg as f32).to_radians();
    let dir_x = rad.cos();
    let dir_y = rad.sin();
    let fs_norm = (run.font_size_q as f32) / 65535.0;

    let thick_x = (dir_y.abs() * fs_norm).min(rw);
    let span_x = (rw - thick_x).max(0.0);
    let (sx0, sx1) = if dir_x >= 0.0 {
        (rx0 + span_x * frac0, rx0 + span_x * frac1 + thick_x)
    } else {
        (rx1 - span_x * frac1 - thick_x, rx1 - span_x * frac0)
    };

    let thick_y = (dir_x.abs() * fs_norm).min(rh);
    let span_y = (rh - thick_y).max(0.0);
    let (sy0, sy1) = if dir_y >= 0.0 {
        (ry0 + span_y * frac0, ry0 + span_y * frac1 + thick_y)
    } else {
        (ry1 - span_y * frac1 - thick_y, ry1 - span_y * frac0)
    };

    (sx0, sy0, sx1, sy1)
}

#[derive(Clone, Debug)]
struct CompiledQueryVariant {
    compact: String,
    require_start_boundary: bool,
    require_end_boundary: bool,
}

pub fn search_cached_pages_in_memory(
    pages: &[Option<PageSearchIndex>],
    query: &str,
) -> DesktopSearchDocumentResult {
    if query.is_empty() {
        return DesktopSearchDocumentResult {
            matches: Vec::new(),
            low_text_pages: Vec::new(),
        };
    }

    let user_require_start = query.starts_with(char::is_whitespace);
    let user_require_end = query.ends_with(char::is_whitespace);

    let norm_query = normalize_search_text(query);
    if norm_query.trim().is_empty() {
        return DesktopSearchDocumentResult {
            matches: Vec::new(),
            low_text_pages: Vec::new(),
        };
    }

    let raw_variants = expand_search_query_variants(&norm_query);
    let mut compiled_variants: Vec<CompiledQueryVariant> = Vec::with_capacity(raw_variants.len());
    for (v_str, force_bounds) in raw_variants {
        let compact: String = v_str
            .chars()
            .filter(|&c| c != ' ' && c != '-')
            .collect();
        if compact.is_empty() {
            continue;
        }
        let req_start = force_bounds || user_require_start;
        let req_end = force_bounds || user_require_end;
        if !compiled_variants.iter().any(|existing| {
            existing.compact == compact
                && existing.require_start_boundary == req_start
                && existing.require_end_boundary == req_end
        }) {
            compiled_variants.push(CompiledQueryVariant {
                compact,
                require_start_boundary: req_start,
                require_end_boundary: req_end,
            });
        }
    }

    let mut matches: Vec<DesktopSearchMatch> = Vec::new();
    let mut low_text_pages: Vec<u32> = Vec::new();

    // Reusable scratch buffers across all segments/pages (zero per-segment allocations)
    let mut full_chars: Vec<char> = Vec::new();
    let mut full_origins: Vec<Option<(usize, usize)>> = Vec::new();
    let mut compact_str = String::new();
    let mut compact_byte_starts: Vec<usize> = Vec::new();
    let mut compact_to_full: Vec<usize> = Vec::new();
    let mut seg_candidates: Vec<(usize, usize, usize)> = Vec::new();
    let mut seg_accepted: Vec<(usize, usize)> = Vec::new();

    for page_opt in pages {
        let Some(ref page) = page_opt else {
            continue;
        };
        if page.non_whitespace_chars < 8 {
            low_text_pages.push(page.page_number);
        }
        if matches.len() >= MAX_SEARCH_MATCHES
            || page.runs.is_empty()
            || compiled_variants.is_empty()
        {
            continue;
        }

        let mut seg_start = 0usize;
        while seg_start < page.runs.len() && matches.len() < MAX_SEARCH_MATCHES {
            let mut seg_end = seg_start + 1;
            while seg_end < page.runs.len() && !page.runs[seg_end].gap_from_prev_is_large {
                seg_end += 1;
            }
            let seg_runs = &page.runs[seg_start..seg_end];
            seg_start = seg_end;

            let seg_run_chars: Vec<Vec<char>> =
                seg_runs.iter().map(|r| r.text.chars().collect()).collect();

            full_chars.clear();
            full_origins.clear();
            compact_str.clear();
            compact_byte_starts.clear();
            compact_to_full.clear();

            for (local_i, run) in seg_runs.iter().enumerate() {
                let r_chars = &seg_run_chars[local_i];
                let dehyphenate = local_i + 1 < seg_runs.len()
                    && run.has_eol
                    && r_chars.last() == Some(&'-')
                    && ((r_chars.len() >= 2 && r_chars[r_chars.len() - 2].is_alphabetic())
                        || (r_chars.len() == 1
                            && full_chars.last().map(|c| c.is_alphabetic()).unwrap_or(false)))
                    && seg_run_chars[local_i + 1]
                        .first()
                        .map(|c| c.is_alphabetic())
                        .unwrap_or(false);

                let emit_len = if dehyphenate {
                    r_chars.len() - 1
                } else {
                    r_chars.len()
                };

                for (c_idx, &ch) in r_chars[..emit_len].iter().enumerate() {
                    let f_idx = full_chars.len();
                    full_chars.push(ch);
                    full_origins.push(Some((local_i, c_idx)));
                    if ch != ' ' && ch != '-' {
                        compact_byte_starts.push(compact_str.len());
                        compact_str.push(ch);
                        compact_to_full.push(f_idx);
                    }
                }

                if local_i + 1 < seg_runs.len() && !dehyphenate {
                    let prev_ends_ws = full_chars
                        .last()
                        .map(|c| c.is_whitespace())
                        .unwrap_or(true);
                    let next_starts_ws = seg_run_chars[local_i + 1]
                        .first()
                        .map(|c| c.is_whitespace())
                        .unwrap_or(true);
                    if !prev_ends_ws
                        && !next_starts_ws
                        && (run.has_eol
                            || runs_have_inline_word_gap(run, &seg_runs[local_i + 1]))
                    {
                        full_chars.push(' ');
                        full_origins.push(None);
                    }
                }
            }

            if compact_str.is_empty() {
                continue;
            }

            seg_candidates.clear();
            for (v_rank, variant) in compiled_variants.iter().enumerate() {
                let mut search_byte = 0usize;
                while let Some(rel) = compact_str[search_byte..].find(variant.compact.as_str()) {
                    let b_start = search_byte + rel;
                    let b_end = b_start + variant.compact.len();
                    let c_start = match compact_byte_starts.binary_search(&b_start) {
                        Ok(i) => i,
                        Err(i) => i,
                    };
                    let c_last = match compact_byte_starts.binary_search(&b_end) {
                        Ok(i) | Err(i) => i.saturating_sub(1),
                    };
                    let full_start = compact_to_full[c_start];
                    let full_last = compact_to_full[c_last];

                    let start_ok = !variant.require_start_boundary
                        || full_start == 0
                        || !full_chars[full_start - 1].is_alphanumeric();
                    let end_ok = !variant.require_end_boundary
                        || full_last + 1 >= full_chars.len()
                        || !full_chars[full_last + 1].is_alphanumeric();

                    if start_ok && end_ok {
                        seg_candidates.push((v_rank, full_start, full_last));
                        search_byte = b_end;
                    } else {
                        let step = compact_str[b_start..]
                            .chars()
                            .next()
                            .map(|c| c.len_utf8())
                            .unwrap_or(1);
                        search_byte = b_start + step;
                    }
                }
            }

            if seg_candidates.is_empty() {
                continue;
            }

            // Prefer primary variant over converted variants, then longer spans, then earlier offset
            seg_candidates.sort_by(|a, b| {
                a.0.cmp(&b.0)
                    .then_with(|| (b.2 - b.1).cmp(&(a.2 - a.1)))
                    .then_with(|| a.1.cmp(&b.1))
            });

            seg_accepted.clear();
            for &(_, f_start, f_last) in &seg_candidates {
                let overlaps = seg_accepted
                    .iter()
                    .any(|&(acc_s, acc_e)| f_start <= acc_e && acc_s <= f_last);
                if !overlaps {
                    seg_accepted.push((f_start, f_last));
                }
            }

            // Emit matches in true spatial reading order within the segment
            seg_accepted.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));

            for &(f_start, f_last) in &seg_accepted {
                if matches.len() >= MAX_SEARCH_MATCHES {
                    break;
                }

                let mut min_x = f32::INFINITY;
                let mut min_y = f32::INFINITY;
                let mut max_x = f32::NEG_INFINITY;
                let mut max_y = f32::NEG_INFINITY;

                let mut cur_run_slice: Option<(usize, usize, usize)> = None;
                for &origin in &full_origins[f_start..=f_last] {
                    let Some((r_idx, c_idx)) = origin else {
                        continue;
                    };
                    match cur_run_slice {
                        Some((cur_r, min_c, max_c)) if cur_r == r_idx => {
                            cur_run_slice = Some((cur_r, min_c.min(c_idx), max_c.max(c_idx)));
                        }
                        Some((cur_r, min_c, max_c)) => {
                            let (sx0, sy0, sx1, sy1) = sub_rect_for_run_slice(
                                &seg_runs[cur_r],
                                min_c,
                                max_c + 1,
                                seg_run_chars[cur_r].len(),
                            );
                            min_x = min_x.min(sx0);
                            min_y = min_y.min(sy0);
                            max_x = max_x.max(sx1);
                            max_y = max_y.max(sy1);
                            cur_run_slice = Some((r_idx, c_idx, c_idx));
                        }
                        None => {
                            cur_run_slice = Some((r_idx, c_idx, c_idx));
                        }
                    }
                }
                if let Some((cur_r, min_c, max_c)) = cur_run_slice {
                    let (sx0, sy0, sx1, sy1) = sub_rect_for_run_slice(
                        &seg_runs[cur_r],
                        min_c,
                        max_c + 1,
                        seg_run_chars[cur_r].len(),
                    );
                    min_x = min_x.min(sx0);
                    min_y = min_y.min(sy0);
                    max_x = max_x.max(sx1);
                    max_y = max_y.max(sy1);
                }

                if !min_x.is_finite() || !min_y.is_finite() {
                    continue;
                }

                let x = min_x.clamp(0.0, 1.0);
                let y = min_y.clamp(0.0, 1.0);
                let width = (max_x.clamp(0.0, 1.0) - x).max(0.002).min(1.0 - x);
                let height = (max_y.clamp(0.0, 1.0) - y).max(0.002).min(1.0 - y);
                let matched_text: String = full_chars[f_start..=f_last].iter().collect();

                matches.push(DesktopSearchMatch {
                    page_number: page.page_number,
                    text: matched_text,
                    x,
                    y,
                    width,
                    height,
                });
            }
        }
    }

    DesktopSearchDocumentResult {
        matches,
        low_text_pages,
    }
}

#[tauri::command]
pub async fn desktop_prewarm_search_index(
    app: tauri::AppHandle,
    state: State<'_, RenderEngineState>,
    doc_key: String,
    revision: u32,
) -> Result<(), String> {
    if !state.pdfium_available.load(Ordering::Relaxed) {
        return Ok(());
    }
    if !state.is_doc_revision_active(&doc_key, revision) {
        return Ok(());
    }

    let progress_cb = make_app_search_progress_cb(&app);

    let flight_key = (doc_key.clone(), revision);
    {
        let mut in_flight = state
            .search_prewarm_in_flight
            .lock()
            .map_err(|_| "Search prewarm lock poisoned".to_string())?;
        if !in_flight.insert(flight_key.clone()) {
            if let Ok(idx_guard) = state.search_index_cache.lock() {
                if let Some(slots) = idx_guard.get(&flight_key) {
                    let total_pages = slots.len() as u32;
                    if total_pages > 0 {
                        let indexed_pages = slots.iter().filter(|s| s.is_some()).count() as u32;
                        progress_cb(SearchIndexProgressPayload {
                            doc_key,
                            revision,
                            indexed_pages,
                            total_pages,
                            done: indexed_pages == total_pages,
                        });
                    }
                }
            }
            return Ok(());
        }
    }
    let _guard = PrewarmFlightGuard {
        set: Arc::clone(&state.search_prewarm_in_flight),
        key: flight_key,
    };

    match state
        .ensure_search_index_cached(Some(progress_cb), &doc_key, revision, 1, true)
        .await
    {
        Ok(()) => Ok(()),
        // Prewarm batches can be cancelled cleanly if priority=0 search supersedes them or doc closes
        Err(_) if !state.is_doc_revision_active(&doc_key, revision) => Ok(()),
        Err(e) if e.contains("superseded") || e.contains("Document closed") => Ok(()),
        Err(e) => Err(e),
    }
}

#[tauri::command]
pub async fn desktop_search_document(
    app: tauri::AppHandle,
    state: State<'_, RenderEngineState>,
    doc_key: String,
    revision: u32,
    query: String,
    _case_sensitive: Option<bool>,
) -> Result<DesktopSearchDocumentResult, String> {
    if query.is_empty() {
        return Ok(DesktopSearchDocumentResult {
            matches: Vec::new(),
            low_text_pages: Vec::new(),
        });
    }

    let progress_cb = make_app_search_progress_cb(&app);
    state
        .ensure_search_index_cached(Some(progress_cb), &doc_key, revision, 0, false)
        .await?;

    let pages_snapshot: Vec<Option<PageSearchIndex>> = {
        let idx_guard = state
            .search_index_cache
            .lock()
            .map_err(|_| "Search index cache lock poisoned".to_string())?;
        idx_guard
            .get(&(doc_key, revision))
            .cloned()
            .unwrap_or_default()
    };

    Ok(search_cached_pages_in_memory(&pages_snapshot, &query))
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

const FAST_PROBE_TIMEOUT: Duration = Duration::from_millis(2000);

#[derive(Debug, Default, Clone, Copy)]
struct FastPreScanFlags {
    has_hez_marker: bool,
    saw_annots: bool,
    saw_encrypt: bool,
    saw_acro_form: bool,
    saw_obj_stm: bool,
    timed_out: bool,
}

#[inline]
fn scan_chunk_for_probe_tokens(haystack: &[u8], flags: &mut FastPreScanFlags) {
    if flags.saw_annots && flags.saw_encrypt && flags.saw_acro_form && flags.saw_obj_stm {
        return;
    }

    const LO: u64 = 0x0101_0101_0101_0101;
    const HI: u64 = 0x8080_8080_8080_8080;
    const SLASH_MASK: u64 = 0x2F2F_2F2F_2F2F_2F2F;

    #[inline]
    fn check_token_at(haystack: &[u8], pos: usize, flags: &mut FastPreScanFlags) {
        let rest = &haystack[pos..];
        if rest.len() < 7 {
            return;
        }
        match rest[1] {
            b'A' => {
                if !flags.saw_annots && rest.starts_with(b"/Annots") {
                    flags.saw_annots = true;
                } else if !flags.saw_acro_form && rest.starts_with(b"/AcroForm") {
                    flags.saw_acro_form = true;
                }
            }
            b'E' => {
                if !flags.saw_encrypt && rest.starts_with(b"/Encrypt") {
                    flags.saw_encrypt = true;
                }
            }
            b'O' => {
                if !flags.saw_obj_stm && rest.starts_with(b"/ObjStm") {
                    flags.saw_obj_stm = true;
                }
            }
            _ => {}
        }
    }

    let len = haystack.len();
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
        let x = word ^ SLASH_MASK;
        let mut zero_bits = x.wrapping_sub(LO) & !x & HI;
        while zero_bits != 0 {
            let byte_offset = (zero_bits.trailing_zeros() / 8) as usize;
            check_token_at(haystack, i + byte_offset, flags);
            zero_bits &= zero_bits - 1;
        }
        if flags.saw_annots && flags.saw_encrypt && flags.saw_acro_form && flags.saw_obj_stm {
            return;
        }
        i += 8;
    }

    while i < len {
        if haystack[i] == b'/' {
            check_token_at(haystack, i, flags);
        }
        i += 1;
    }
}

fn pre_scan_file_for_markers(path: &Path, deadline: Instant) -> std::io::Result<FastPreScanFlags> {
    let mut file = std::fs::File::open(path)?;
    let mut buf = vec![0u8; HEZ_PRE_SCAN_OVERLAP_BYTES + HEZ_PRE_SCAN_CHUNK_BYTES];
    let mut carry = 0usize;
    let mut flags = FastPreScanFlags::default();

    loop {
        if Instant::now() >= deadline {
            flags.timed_out = true;
            return Ok(flags);
        }
        let n = file.read(&mut buf[carry..carry + HEZ_PRE_SCAN_CHUNK_BYTES])?;
        if n == 0 {
            break;
        }
        let valid_len = carry + n;
        let slice = &buf[..valid_len];
        if chunk_contains_any_hez_marker(slice) {
            flags.has_hez_marker = true;
            return Ok(flags);
        }
        scan_chunk_for_probe_tokens(slice, &mut flags);
        let keep = HEZ_PRE_SCAN_OVERLAP_BYTES.min(valid_len);
        buf.copy_within(valid_len - keep..valid_len, 0);
        carry = keep;
    }

    Ok(flags)
}

fn filter_probe_object(
    id: lopdf::ObjectId,
    obj: &mut lopdf::Object,
) -> Option<(lopdf::ObjectId, lopdf::Object)> {
    if let lopdf::Object::Stream(stream) = obj {
        let keep_stream = matches!(
            stream.dict.get(b"Type").and_then(|o| o.as_name()),
            Ok(b"ObjStm") | Ok(b"XRef")
        );
        if !keep_stream {
            return None;
        }
    }
    // IMPORTANT: lopdf's top-level XrefEntry::Normal path only checks `.is_none()` on
    // the filter return value and keeps the mutated `&mut obj` (including for `/ObjStm`
    // unpacking), while its `/ObjStm` inner-object path keeps the returned `Object`.
    // Never replace `obj` with `Object::Null` here; clone only kept non-image/non-content objects.
    Some((id, obj.clone()))
}

fn catalog_has_non_empty_acro_form(doc: &lopdf::Document) -> bool {
    let Ok(catalog) = doc.catalog() else {
        return false;
    };
    let Ok(acro_obj) = catalog.get(b"AcroForm") else {
        return false;
    };
    let Ok((_, lopdf::Object::Dictionary(acro_dict))) = doc.dereference(acro_obj) else {
        return false;
    };
    let Ok(fields_obj) = acro_dict.get(b"Fields") else {
        return false;
    };
    match doc.dereference(fields_obj) {
        Ok((_, lopdf::Object::Array(fields))) => !fields.is_empty(),
        _ => false,
    }
}

#[cfg(debug_assertions)]
#[derive(Debug, Default, Clone)]
struct AnnotProbeDebugStats {
    skipped_links_popups: u32,
    skipped_hidden: u32,
    skipped_other: u32,
    first_hit: Option<String>,
}

#[cfg(not(debug_assertions))]
#[derive(Debug, Default, Clone, Copy)]
struct AnnotProbeDebugStats;

impl AnnotProbeDebugStats {
    #[inline]
    fn inc_links_popups(&mut self) {
        #[cfg(debug_assertions)]
        {
            self.skipped_links_popups = self.skipped_links_popups.saturating_add(1);
        }
    }

    #[inline]
    fn inc_hidden(&mut self) {
        #[cfg(debug_assertions)]
        {
            self.skipped_hidden = self.skipped_hidden.saturating_add(1);
        }
    }

    #[inline]
    fn inc_other(&mut self) {
        #[cfg(debug_assertions)]
        {
            self.skipped_other = self.skipped_other.saturating_add(1);
        }
    }

    #[inline]
    fn record_hit(&mut self, #[allow(unused_variables)] page_num: u32, #[allow(unused_variables)] label: &str) {
        #[cfg(debug_assertions)]
        if self.first_hit.is_none() {
            self.first_hit = Some(format!("p{page_num}:{label}"));
        }
    }

    #[inline]
    fn record_hit_raw(&mut self, #[allow(unused_variables)] label: &str) {
        #[cfg(debug_assertions)]
        if self.first_hit.is_none() {
            self.first_hit = Some(label.to_string());
        }
    }
}

fn page_has_ingestable_external_annots(
    doc: &lopdf::Document,
    page_dict: &lopdf::Dictionary,
    page_num: u32,
    stats: &mut AnnotProbeDebugStats,
) -> bool {
    let Ok(annots_obj) = page_dict.get(b"Annots") else {
        return false;
    };

    let arr = match doc.dereference(annots_obj) {
        Ok((_, lopdf::Object::Null)) => return false,
        Ok((_, lopdf::Object::Array(arr))) => arr,
        _ => {
            stats.record_hit(page_num, "unresolved");
            return true;
        }
    };

    for item in arr {
        let annot_dict = match doc.dereference(item) {
            Ok((_, lopdf::Object::Null)) => continue,
            Ok((_, lopdf::Object::Dictionary(d))) => d,
            _ => {
                stats.record_hit(page_num, "unresolved");
                return true;
            }
        };

        let Ok(subtype_obj) = annot_dict.get(b"Subtype") else {
            stats.inc_other();
            continue;
        };

        let subtype_name = match doc.dereference(subtype_obj) {
            Ok((_, lopdf::Object::Name(name))) => name.as_slice(),
            _ => {
                stats.record_hit(page_num, "unresolved");
                return true;
            }
        };

        let is_ingestable = matches!(
            subtype_name,
            b"FreeText"
                | b"Text"
                | b"Square"
                | b"Circle"
                | b"Polygon"
                | b"Line"
                | b"Highlight"
                | b"Underline"
                | b"StrikeOut"
                | b"Squiggly"
                | b"Ink"
                | b"PolyLine"
                | b"Stamp"
                | b"Widget"
        );

        if !is_ingestable {
            if matches!(subtype_name, b"Link" | b"Popup") {
                stats.inc_links_popups();
            } else {
                stats.inc_other();
            }
            continue;
        }

        if subtype_name != b"Widget" {
            if let Ok(f_obj) = annot_dict.get(b"F") {
                if let Ok((_, lopdf::Object::Integer(f))) = doc.dereference(f_obj) {
                    if (*f & 2) != 0 || (*f & 32) != 0 {
                        stats.inc_hidden();
                        continue;
                    }
                }
            }
        }

        #[cfg(debug_assertions)]
        stats.record_hit(page_num, &String::from_utf8_lossy(subtype_name));
        return true;
    }

    false
}

struct PlainPdfProbeResult {
    has_external_annots: bool,
    is_encrypted: bool,
    has_acro_form: bool,
    debug_stats: AnnotProbeDebugStats,
}

fn probe_plain_pdf_metadata(
    path: &Path,
    scan: &FastPreScanFlags,
    deadline: Instant,
) -> PlainPdfProbeResult {
    let mut debug_stats = AnnotProbeDebugStats::default();

    if scan.timed_out || Instant::now() >= deadline {
        debug_stats.record_hit_raw("timeout");
        return PlainPdfProbeResult {
            has_external_annots: true,
            is_encrypted: scan.saw_encrypt,
            has_acro_form: scan.saw_acro_form,
            debug_stats,
        };
    }

    // Zero-lopdf fast path: no /ObjStm and none of /Annots, /Encrypt, /AcroForm appeared in raw bytes.
    if !scan.saw_annots && !scan.saw_encrypt && !scan.saw_acro_form && !scan.saw_obj_stm {
        return PlainPdfProbeResult {
            has_external_annots: false,
            is_encrypted: false,
            has_acro_form: false,
            debug_stats,
        };
    }

    let load_opts = lopdf::LoadOptions {
        filter: Some(filter_probe_object),
        ..Default::default()
    };
    let doc = match lopdf::Document::load_with_options(path, load_opts) {
        Ok(d) => d,
        Err(err) => {
            let is_encrypted = matches!(err, lopdf::Error::Decryption(_)) || scan.saw_encrypt;
            debug_stats.record_hit_raw("load_err");
            return PlainPdfProbeResult {
                has_external_annots: true,
                is_encrypted,
                has_acro_form: scan.saw_acro_form,
                debug_stats,
            };
        }
    };

    let is_encrypted = doc.is_encrypted() || doc.trailer.has(b"Encrypt");
    let has_acro_form = catalog_has_non_empty_acro_form(&doc);

    let has_external_annots = if !scan.saw_annots && !scan.saw_obj_stm {
        false
    } else {
        let pages = doc.get_pages();
        if pages.is_empty() {
            // Conservatively report true when page tree cannot be enumerated safely.
            debug_stats.record_hit_raw("empty_pages");
            true
        } else {
            let mut found = false;
            for (idx, (page_num, page_id)) in pages.into_iter().enumerate() {
                if (idx & 63) == 0 && Instant::now() >= deadline {
                    debug_stats.record_hit(page_num, "timeout");
                    found = true;
                    break;
                }
                let Ok(page_dict) = doc.get_dictionary(page_id) else {
                    debug_stats.record_hit(page_num, "unresolved");
                    found = true;
                    break;
                };
                if page_has_ingestable_external_annots(&doc, page_dict, page_num, &mut debug_stats) {
                    found = true;
                    break;
                }
            }
            found
        }
    };

    PlainPdfProbeResult {
        has_external_annots,
        is_encrypted,
        has_acro_form,
        debug_stats,
    }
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
    let next_doc_generation_arc = Arc::clone(&state.next_doc_generation);
    let cache_arc = Arc::clone(&state.cache);
    let search_index_cache_arc = Arc::clone(&state.search_index_cache);
    let search_prewarm_arc = Arc::clone(&state.search_prewarm_in_flight);
    let print_scan_cache_arc = Arc::clone(&state.print_scan_cache);
    let clean_files_arc = Arc::clone(&state.clean_hez_temp_files);

    tokio::task::spawn_blocking(move || {
        let start = Instant::now();
        let deadline = start + FAST_PROBE_TIMEOUT;

        let finish_probe = |result: ExtractHezProjectResult,
                            #[allow(unused_variables)] debug_stats: &AnnotProbeDebugStats|
         -> Result<ExtractHezProjectResult, String> {
            #[cfg(debug_assertions)]
            eprintln!(
                "[HezPDF][FastProbe] status={} annots={} (hit={} skipped_lp={} skipped_hid={} skipped_oth={}) enc={} acroform={} in {:.2}ms",
                result.status,
                result.has_external_annots,
                debug_stats.first_hit.as_deref().unwrap_or("none"),
                debug_stats.skipped_links_popups,
                debug_stats.skipped_hidden,
                debug_stats.skipped_other,
                result.is_encrypted,
                result.has_acro_form,
                result.hez_inspect_ms
            );
            Ok(result)
        };

        let make_none = |t0: Instant, probe: &PlainPdfProbeResult| ExtractHezProjectResult {
            status: "none",
            payload_json: None,
            stripped_overlay_count: 0,
            clean_pdf_path: None,
            clean_revision: None,
            has_external_annots: probe.has_external_annots,
            is_encrypted: probe.is_encrypted,
            has_acro_form: probe.has_acro_form,
            reused_original_path: false,
            hez_inspect_ms: round_ms(t0),
        };

        let make_fallback = |t0: Instant, is_encrypted: bool| ExtractHezProjectResult {
            status: "fallback_js",
            payload_json: None,
            stripped_overlay_count: 0,
            clean_pdf_path: None,
            clean_revision: None,
            has_external_annots: true,
            is_encrypted,
            has_acro_form: false,
            reused_original_path: false,
            hez_inspect_ms: round_ms(t0),
        };

        let empty_stats = AnnotProbeDebugStats::default();

        // 1. Fast raw-byte pre-scan (<15 ms on 101 MB)
        let scan = match pre_scan_file_for_markers(&path_buf, deadline) {
            Ok(s) => s,
            Err(_) => return finish_probe(make_fallback(start, false), &empty_stats),
        };

        if !scan.has_hez_marker {
            let probe = probe_plain_pdf_metadata(&path_buf, &scan, deadline);
            return finish_probe(make_none(start, &probe), &probe.debug_stats);
        }

        // 2. Parse with lopdf::Document::load(&path)
        let mut doc = match lopdf::Document::load(&path_buf) {
            Ok(d) => d,
            Err(err) => {
                let is_enc = matches!(err, lopdf::Error::Decryption(_)) || scan.saw_encrypt;
                return finish_probe(make_fallback(start, is_enc), &empty_stats);
            }
        };

        if doc.is_encrypted() || doc.trailer.has(b"Encrypt") {
            return finish_probe(make_fallback(start, true), &empty_stats);
        }

        let has_acro_form = catalog_has_non_empty_acro_form(&doc);

        // 3. Read /HezProject catalog stream
        let (hez_project_stream_id, payload_json) = {
            let Ok(catalog) = doc.catalog() else {
                return finish_probe(make_fallback(start, false), &empty_stats);
            };
            let Ok(hez_obj) = catalog.get(b"HezProject") else {
                return finish_probe(make_fallback(start, false), &empty_stats);
            };
            let Ok((stream_id, lopdf::Object::Stream(stream))) = doc.dereference(hez_obj) else {
                return finish_probe(make_fallback(start, false), &empty_stats);
            };
            let decoded_bytes = if stream.dict.has(b"Filter") {
                match stream.decompressed_content() {
                    Ok(bytes) => bytes,
                    Err(_) => return finish_probe(make_fallback(start, false), &empty_stats),
                }
            } else {
                stream.content.clone()
            };
            let Ok(json_str) = String::from_utf8(decoded_bytes) else {
                return finish_probe(make_fallback(start, false), &empty_stats);
            };
            if json_str.trim().is_empty() {
                return finish_probe(make_fallback(start, false), &empty_stats);
            }
            (stream_id, json_str)
        };

        // 4. Strip `/HezOverlay true` streams & check `/Annots` across all pages
        let pages = doc.get_pages();
        let page_count = pages.len() as u32;
        let mut stripped_overlay_count: u32 = 0;
        let mut has_external_annots = false;
        let mut hez_annot_stats = AnnotProbeDebugStats::default();
        let mut page_mutations: Vec<(lopdf::ObjectId, PageContentsMutation)> = Vec::new();
        let mut stripped_stream_ids: Vec<lopdf::ObjectId> = Vec::new();

        for (page_num, page_id) in pages {
            let Ok(page_dict) = doc.get_dictionary(page_id) else {
                continue;
            };

            if !has_external_annots
                && page_has_ingestable_external_annots(&doc, page_dict, page_num, &mut hez_annot_stats)
            {
                has_external_annots = true;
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
                        generation: next_doc_generation_arc.fetch_add(1, Ordering::Relaxed),
                        source: DocSource::Path(path_buf.clone()),
                        page_count: Some(page_count),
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
            if let Ok(mut idx_cache) = search_index_cache_arc.lock() {
                idx_cache.retain(|(k, rev), _| !(k == &doc_key && *rev != clean_revision));
            }
            if let Ok(mut in_flight) = search_prewarm_arc.lock() {
                in_flight.retain(|(k, rev)| !(k == &doc_key && *rev != clean_revision));
            }
            if let Ok(mut scan_cache) = print_scan_cache_arc.lock() {
                scan_cache.retain(|(k, rev), _| !(k == &doc_key && *rev != clean_revision as u64));
            }

            if let Some(old_clean) = prev_clean_temp {
                if old_clean != path_buf && is_clean_hez_temp_path(&old_clean) {
                    remove_temp_file_best_effort(old_clean);
                }
            }

            return finish_probe(
                ExtractHezProjectResult {
                    status: "restored",
                    payload_json: Some(payload_json),
                    stripped_overlay_count: 0,
                    clean_pdf_path: Some(trimmed),
                    clean_revision: Some(clean_revision),
                    has_external_annots,
                    is_encrypted: false,
                    has_acro_form,
                    reused_original_path: true,
                    hez_inspect_ms: round_ms(start),
                },
                &hez_annot_stats,
            );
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
            return finish_probe(make_fallback(start, false), &hez_annot_stats);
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
            return finish_probe(make_fallback(start, false), &hez_annot_stats);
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
            return finish_probe(make_fallback(start, false), &hez_annot_stats);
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
                    generation: next_doc_generation_arc.fetch_add(1, Ordering::Relaxed),
                    source: DocSource::Path(clean_pdf_path.clone()),
                    page_count: Some(page_count),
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
        if let Ok(mut idx_cache) = search_index_cache_arc.lock() {
            idx_cache.retain(|(k, rev), _| !(k == &doc_key && *rev != clean_revision));
        }
        if let Ok(mut in_flight) = search_prewarm_arc.lock() {
            in_flight.retain(|(k, rev)| !(k == &doc_key && *rev != clean_revision));
        }
        if let Ok(mut scan_cache) = print_scan_cache_arc.lock() {
            scan_cache.retain(|(k, rev), _| !(k == &doc_key && *rev != clean_revision as u64));
        }

        if let Some(old_clean) = prev_clean_temp {
            if old_clean != clean_pdf_path && is_clean_hez_temp_path(&old_clean) {
                remove_temp_file_best_effort(old_clean);
            }
        }

        let clean_pdf_path_str = clean_pdf_path.to_string_lossy().into_owned();
        finish_probe(
            ExtractHezProjectResult {
                status: "restored",
                payload_json: Some(payload_json),
                stripped_overlay_count,
                clean_pdf_path: Some(clean_pdf_path_str),
                clean_revision: Some(clean_revision),
                has_external_annots,
                is_encrypted: false,
                has_acro_form,
                reused_original_path: false,
                hez_inspect_ms: round_ms(start),
            },
            &hez_annot_stats,
        )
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
            next_doc_generation: Arc::new(AtomicU64::new(1)),
            cache: Arc::new(Mutex::new(RustRenderCache::new(MIN_CACHE_BUDGET_BYTES))),
            search_index_cache: Arc::new(Mutex::new(HashMap::new())),
            search_prewarm_in_flight: Arc::new(Mutex::new(HashSet::new())),
            print_scan_cache: Arc::new(Mutex::new(HashMap::new())),
            undo_snapshots: Arc::new(Mutex::new(HashMap::new())),
            next_undo_seq: AtomicU64::new(1),
            clean_hez_temp_files: Arc::new(Mutex::new(HashMap::new())),
            queues: Arc::new((
                Mutex::new(SharedPoolQueues {
                    fg_inspect_queue: VecDeque::new(),
                    fg_queue: VecDeque::new(),
                    bg_query_queue: VecDeque::new(),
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
            .enqueue_render("doc".into(), 1, 20, 512, 512, None, None, false, "prefetch-low")
            .unwrap();
        let _rx_diag_2 = state
            .enqueue_render("doc".into(), 1, 21, 512, 512, None, None, false, "prefetch-low")
            .unwrap();
        state
            .enqueue_prefetch("doc".into(), 1, 10, 512, 512, None, 1)
            .unwrap();
        state
            .enqueue_prefetch("doc".into(), 1, 11, 512, 512, None, 1)
            .unwrap();
        let _rx_card_1 = state
            .enqueue_render("doc".into(), 1, 0, 512, 512, None, None, false, "prefetch")
            .unwrap();
        let _rx_card_2 = state
            .enqueue_render("doc".into(), 1, 1, 512, 512, None, None, false, "prefetch")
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
                    .enqueue_render("doc".into(), 1, p, 512, 512, None, None, false, "prefetch")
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
                    .enqueue_render("doc".into(), 1, p, 512, 512, None, None, false, "prefetch-low")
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
            .enqueue_render("doc".into(), 1, 600, 512, 512, None, None, false, "prefetch-low")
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

    #[test]
    fn bg_worker_schedules_prio0_queries_before_prefetch_and_prio1_2_after_prefetch() {
        let state = make_headless_state();

        // Enqueue L2 render (tier 4)
        let _rx_l2 = state
            .enqueue_render("doc".into(), 1, 99, 256, 256, None, None, false, "l2")
            .unwrap();

        // Enqueue title-block batch query (priority 2, tier 3b)
        let _rx_tb = state
            .enqueue_query(
                "doc".into(),
                1,
                2,
                WorkerRequest::ExtractTitleBlockTextBatch {
                    doc_key: "doc".into(),
                    revision: 1,
                    page_indices: vec![0, 1],
                },
            )
            .unwrap();

        // Enqueue outline/labels query (priority 1, tier 3a)
        let _rx_outline = state
            .enqueue_query(
                "doc".into(),
                1,
                1,
                WorkerRequest::GetDocOutlineAndLabels {
                    doc_key: "doc".into(),
                    revision: 1,
                },
            )
            .unwrap();

        // Enqueue tile prefetch (tier 2)
        state
            .enqueue_prefetch("doc".into(), 1, 5, 512, 512, None, 1)
            .unwrap();

        // Enqueue active-page text extraction & search (priority 0, tier 1)
        let _rx_text = state
            .enqueue_query(
                "doc".into(),
                1,
                0,
                WorkerRequest::ExtractPageText {
                    doc_key: "doc".into(),
                    revision: 1,
                    page_index: 0,
                },
            )
            .unwrap();
        let _rx_search = state
            .enqueue_query(
                "doc".into(),
                1,
                0,
                WorkerRequest::SearchDocument {
                    doc_key: "doc".into(),
                    revision: 1,
                    query: "A1.01".into(),
                    case_sensitive: false,
                },
            )
            .unwrap();

        let mut q = state.queues.0.lock().unwrap();

        // 1. Prio 0 queries (FIFO: ExtractPageText then SearchDocument)
        match pop_next_bg_task(&mut q) {
            Some(PooledTask::Query(qj)) => {
                assert_eq!(qj.priority, 0);
                assert!(matches!(qj.request, WorkerRequest::ExtractPageText { .. }));
            }
            _ => panic!("Expected prio 0 ExtractPageText first"),
        }
        match pop_next_bg_task(&mut q) {
            Some(PooledTask::Query(qj)) => {
                assert_eq!(qj.priority, 0);
                assert!(matches!(qj.request, WorkerRequest::SearchDocument { .. }));
            }
            _ => panic!("Expected prio 0 SearchDocument second"),
        }

        // 2. bg_prefetch_queue before prio >= 1 queries
        match pop_next_bg_task(&mut q) {
            Some(PooledTask::Render(rj)) => {
                assert_eq!(rj.page_index, 5);
                assert!(rj.is_prefetch());
            }
            _ => panic!("Expected bg_prefetch_queue third"),
        }

        // 3. Remaining bg_query_queue (prio 1 GetDocOutlineAndLabels, then prio 2 ExtractTitleBlockTextBatch)
        match pop_next_bg_task(&mut q) {
            Some(PooledTask::Query(qj)) => {
                assert_eq!(qj.priority, 1);
                assert!(matches!(
                    qj.request,
                    WorkerRequest::GetDocOutlineAndLabels { .. }
                ));
            }
            _ => panic!("Expected prio 1 GetDocOutlineAndLabels fourth"),
        }
        match pop_next_bg_task(&mut q) {
            Some(PooledTask::Query(qj)) => {
                assert_eq!(qj.priority, 2);
                assert!(matches!(
                    qj.request,
                    WorkerRequest::ExtractTitleBlockTextBatch { .. }
                ));
            }
            _ => panic!("Expected prio 2 ExtractTitleBlockTextBatch fifth"),
        }

        // 4. bg_l2_queue last
        match pop_next_bg_task(&mut q) {
            Some(PooledTask::Render(rj)) => {
                assert_eq!(rj.page_index, 99);
            }
            _ => panic!("Expected bg_l2_queue sixth"),
        }

        assert!(pop_next_bg_task(&mut q).is_none());
    }

    fn build_test_page(
        page_number: u32,
        page_w: f32,
        page_h: f32,
        non_ws: u32,
        items: Vec<crate::pdfium_worker::DesktopTextItem>,
    ) -> Option<PageSearchIndex> {
        let res = DesktopPageTextResult {
            page_number,
            width: page_w,
            height: page_h,
            rotation: 0,
            native_char_count: non_ws,
            has_native_text: non_ws >= 12,
            colors_hydrated: true,
            text_items: items,
        };
        Some(crate::pdfium_worker::build_page_search_index_from_text_result(&res))
    }

    fn mk_text_item(
        s: &str,
        x: f32,
        y: f32,
        w: f32,
        fs: f32,
        angle_deg: f32,
        has_eol: bool,
    ) -> crate::pdfium_worker::DesktopTextItem {
        crate::pdfium_worker::DesktopTextItem {
            str: s.into(),
            x,
            y,
            width: w,
            height: fs,
            font_size_pt: fs,
            angle_deg,
            font_name: "Arial".into(),
            has_eol,
            raw_width: w,
            font_family: None,
            is_bold: None,
            is_italic: None,
            color: None,
            char_bounds: Vec::new(),
            prevent_merge_after: false,
        }
    }

    #[test]
    fn smart_search_respects_leading_and_trailing_space_word_boundaries() {
        let pages = vec![build_test_page(
            1,
            1000.0,
            1000.0,
            50,
            vec![mk_text_item(
                "floorplan planning (plan) plan.",
                100.0,
                100.0,
                300.0,
                10.0,
                0.0,
                false,
            )],
        )];

        // Substring (no leading/trailing spaces) -> matches all 4 occurrences
        let all = search_cached_pages_in_memory(&pages, "plan");
        assert_eq!(all.matches.len(), 4);

        // Leading space -> start boundary required (rejects "floorplan", matches "planning", "(plan)", "plan.")
        let start_bound = search_cached_pages_in_memory(&pages, " plan");
        let start_texts: Vec<&str> = start_bound.matches.iter().map(|m| m.text.as_str()).collect();
        assert_eq!(start_texts, vec!["plan", "plan", "plan"]);
        assert!(start_bound.matches[0].x > 0.18); // skips "floorplan" at x=0.10

        // Trailing space -> end boundary required (matches "floorplan", "(plan)", "plan.", rejects "planning")
        let end_bound = search_cached_pages_in_memory(&pages, "plan ");
        assert_eq!(end_bound.matches.len(), 3);
        assert!(end_bound.matches[0].x < 0.18); // hits "floorplan"

        // Both leading & trailing spaces -> whole-word match (only "(plan)" and "plan.")
        let exact_word = search_cached_pages_in_memory(&pages, " plan ");
        assert_eq!(exact_word.matches.len(), 2);
    }

    #[test]
    fn smart_search_dehyphenates_line_breaks_and_handles_extra_or_missing_spaces() {
        let pages = vec![build_test_page(
            1,
            1000.0,
            1000.0,
            80,
            vec![
                // Smart de-hyphenation across line break: "buil-\nding" -> "building"
                mk_text_item("SEE BUIL-", 100.0, 100.0, 90.0, 10.0, 0.0, true),
                mk_text_item("DING NOTES", 100.0, 114.0, 100.0, 10.0, 0.0, true),
                // Line-break word bridging: "ONE\nBUILDING" -> "one building"
                mk_text_item("MAIN ONE", 100.0, 200.0, 80.0, 10.0, 0.0, true),
                mk_text_item("BUILDING AREA", 100.0, 214.0, 130.0, 10.0, 0.0, false),
                // Spaced-out CAD tracking & concatenated runs in separate callouts
                mk_text_item("BUI LDING", 500.0, 400.0, 90.0, 10.0, 0.0, false),
                mk_text_item("ONEBUILDING", 500.0, 500.0, 110.0, 10.0, 0.0, false),
            ],
        )];

        // "building" matches:
        // 1. "buil-\nding"
        // 2. "BUILDING" in "ONE\nBUILDING"
        // 3. "BUI LDING"
        // 4. "BUILDING" inside "ONEBUILDING"
        let res_building = search_cached_pages_in_memory(&pages, "building");
        assert_eq!(res_building.matches.len(), 4);
        assert_eq!(res_building.matches[0].text, "building");
        assert_eq!(res_building.matches[2].text, "bui lding");

        // "buil " (requiring end word boundary) must NOT match de-hyphenated "buil-\nding"
        let res_buil_word = search_cached_pages_in_memory(&pages, "buil ");
        assert_eq!(res_buil_word.matches.len(), 0);

        // "one building" matches both line-wrapped "ONE\nBUILDING" and compact "ONEBUILDING"
        let res_one_building = search_cached_pages_in_memory(&pages, "one building");
        assert_eq!(res_one_building.matches.len(), 2);
        assert_eq!(res_one_building.matches[0].text, "one building");
        assert_eq!(res_one_building.matches[1].text, "onebuilding");

        // "onebuilding" also matches "ONE\nBUILDING" and "ONEBUILDING"
        let res_compact_q = search_cached_pages_in_memory(&pages, "onebuilding");
        assert_eq!(res_compact_q.matches.len(), 2);
    }

    #[test]
    fn smart_search_matches_ligatures_fractions_primes_and_preserves_0_o_1_l() {
        let pages = vec![
            build_test_page(
                1,
                1000.0,
                1000.0,
                60,
                vec![
                    mk_text_item("ﬁre-prooﬁng oﬃce baﬄe ﬂoor", 100.0, 100.0, 260.0, 10.0, 0.0, false),
                    mk_text_item("PIPE 12′–6½″ & ⅜″ PLATE", 100.0, 200.0, 240.0, 10.0, 0.0, false),
                    mk_text_item("SHEET A101 ROOM O01", 100.0, 300.0, 200.0, 10.0, 0.0, false),
                ],
            ),
            // Low-text scanned page (< 8 non-whitespace chars)
            build_test_page(2, 1000.0, 1000.0, 3, vec![]),
        ];

        assert_eq!(
            search_cached_pages_in_memory(&pages, "fireproofing").matches.len(),
            1
        );
        assert_eq!(
            search_cached_pages_in_memory(&pages, "office baffle").matches.len(),
            1
        );
        assert_eq!(
            search_cached_pages_in_memory(&pages, "12'-6 1/2\"").matches.len(),
            1
        );
        assert_eq!(
            search_cached_pages_in_memory(&pages, "3/8\"").matches.len(),
            1
        );

        // Must NOT fold 0 <-> O or 1 <-> l/I
        let exact_a101 = search_cached_pages_in_memory(&pages, "A101");
        assert_eq!(exact_a101.matches.len(), 1);
        assert_eq!(exact_a101.low_text_pages, vec![2]);
        assert_eq!(search_cached_pages_in_memory(&pages, "AlOl").matches.len(), 0);
        assert_eq!(search_cached_pages_in_memory(&pages, "A1O1").matches.len(), 0);
    }

    #[test]
    fn numeral_and_word_expansion_converts_cardinals_ordinals_and_enforces_boundaries() {
        // Verify converter round-trips across 0..999_999_999
        for &n in &[0_u32, 1, 12, 20, 42, 100, 105, 1_000, 12_345, 1_000_000, 999_999_999] {
            let words = number_to_words(n).unwrap();
            let toks: Vec<&str> = words.split_whitespace().collect();
            assert_eq!(parse_number_words_prefix(&toks), Some((n, toks.len())));
        }

        // Verify exact variant pairs
        assert_eq!(
            expand_search_query_variants("100"),
            vec![
                ("100".to_string(), false),
                ("one hundred".to_string(), true),
                ("a hundred".to_string(), true),
            ]
        );
        assert_eq!(
            expand_search_query_variants("one hundred"),
            vec![
                ("one hundred".to_string(), false),
                ("100".to_string(), true),
            ]
        );
        assert_eq!(
            expand_search_query_variants("2 hour"),
            vec![
                ("2 hour".to_string(), false),
                ("two hour".to_string(), true),
            ]
        );
        assert_eq!(
            expand_search_query_variants("1st floor"),
            vec![
                ("1st floor".to_string(), false),
                ("first floor".to_string(), true),
            ]
        );

        let pages = vec![build_test_page(
            1,
            1000.0,
            1000.0,
            120,
            vec![
                mk_text_item("100 PSI / ONE HUNDRED PSI / A HUNDRED PSI", 100.0, 100.0, 380.0, 10.0, 0.0, false),
                mk_text_item("TWO-HOUR FIRE WALL & 2 HR PARTITION", 100.0, 200.0, 340.0, 10.0, 0.0, false),
                mk_text_item("FIRST FLOOR PLAN / 1ST FLOOR / TWENTIETH LEVEL", 100.0, 300.0, 400.0, 10.0, 0.0, false),
                mk_text_item("DONE ZONE A101 DETAIL 1 - ROOF", 100.0, 400.0, 300.0, 10.0, 0.0, false),
            ],
        )];

        let m_100 = search_cached_pages_in_memory(&pages, "100");
        let texts_100: Vec<&str> = m_100.matches.iter().map(|m| m.text.as_str()).collect();
        assert_eq!(texts_100, vec!["100", "one hundred", "a hundred"]);

        let m_one_hundred = search_cached_pages_in_memory(&pages, "one hundred");
        let texts_oh: Vec<&str> = m_one_hundred.matches.iter().map(|m| m.text.as_str()).collect();
        assert_eq!(texts_oh, vec!["100", "one hundred"]);

        let m_2hr = search_cached_pages_in_memory(&pages, "2 hour");
        assert_eq!(m_2hr.matches.len(), 1);
        assert_eq!(m_2hr.matches[0].text, "two-hour");

        let m_1st = search_cached_pages_in_memory(&pages, "1st floor");
        let texts_1st: Vec<&str> = m_1st.matches.iter().map(|m| m.text.as_str()).collect();
        assert_eq!(texts_1st, vec!["first floor", "1st floor"]);

        let m_20th = search_cached_pages_in_memory(&pages, "20th level");
        assert_eq!(m_20th.matches.len(), 1);
        assert_eq!(m_20th.matches[0].text, "twentieth level");

        // Boundary safety: converted "one" from query "1" MUST NOT match inside "DONE" or "ZONE" (at y=0.40);
        // the only "one" match is the standalone word "ONE" in "ONE HUNDRED PSI" on line 1 (y ~ 0.10).
        let m_digit_1 = search_cached_pages_in_memory(&pages, "1");
        let word_one_hits: Vec<&DesktopSearchMatch> =
            m_digit_1.matches.iter().filter(|m| m.text == "one").collect();
        assert_eq!(word_one_hits.len(), 1);
        assert!(word_one_hits[0].y < 0.15);

        let done_zone_only = vec![build_test_page(
            1,
            1000.0,
            1000.0,
            20,
            vec![mk_text_item("DONE ZONE PHONED", 100.0, 100.0, 180.0, 10.0, 0.0, false)],
        )];
        assert_eq!(search_cached_pages_in_memory(&done_zone_only, "1").matches.len(), 0);

        // Boundary safety: "one" matches "ONE" in "ONE HUNDRED" and converted "1" in "DETAIL 1",
        // and without leading space "one" matches substring "one" in "DONE"/"ZONE",
        // while converted "1" MUST NOT match inside "A101", "100", or "1ST"!
        let m_word_one = search_cached_pages_in_memory(&pages, " one ");
        let texts_word_one: Vec<&str> = m_word_one.matches.iter().map(|m| m.text.as_str()).collect();
        assert_eq!(texts_word_one, vec!["one", "1"]);
    }

    #[test]
    fn cad_column_gap_rejection_and_proportional_sub_rects_horizontal_and_vertical() {
        let pages = vec![build_test_page(
            1,
            1000.0,
            1000.0,
            60,
            vec![
                // Two unrelated CAD callouts on opposite sides of the sheet (gap = 700pt >> 30pt)
                mk_text_item("NORTH", 100.0, 200.0, 50.0, 10.0, 0.0, false),
                mk_text_item("ELEVATION", 800.0, 200.0, 90.0, 10.0, 0.0, false),
                // 10-char horizontal run from x=0.10 to x=0.30 (width = 200pt -> 0.20)
                mk_text_item("ABCDEFGHIJ", 100.0, 500.0, 200.0, 10.0, 0.0, false),
                // 10-char -90 deg vertical title-block run from y=800 upward to y=600 (height span = 200pt -> 0.20)
                mk_text_item("0123456789", 950.0, 800.0, 200.0, 10.0, -90.0, false),
            ],
        )];

        // Must NOT bridge across wide CAD column gap
        assert_eq!(
            search_cached_pages_in_memory(&pages, "north elevation").matches.len(),
            0
        );

        // Horizontal proportional sub-rect: "FGHIJ" is second half [5..10] of x=0.10..0.30 -> x=0.20..0.30
        let h_hit = search_cached_pages_in_memory(&pages, "fghij");
        assert_eq!(h_hit.matches.len(), 1);
        assert!((h_hit.matches[0].x - 0.20).abs() < 0.005);
        assert!((h_hit.matches[0].width - 0.10).abs() < 0.005);

        // Vertical -90 deg (bottom-to-top) proportional sub-rect:
        // Run spans y=0.60..0.80 reading bottom-to-top, so "01234" [0..5] is bottom half y=0.70..0.80
        // and "56789" [5..10] is top half y=0.60..0.70!
        let v_bot = search_cached_pages_in_memory(&pages, "01234");
        assert_eq!(v_bot.matches.len(), 1);
        assert!((v_bot.matches[0].y - 0.70).abs() < 0.005);
        assert!((v_bot.matches[0].height - 0.10).abs() < 0.005);

        let v_top = search_cached_pages_in_memory(&pages, "56789");
        assert_eq!(v_top.matches.len(), 1);
        assert!((v_top.matches[0].y - 0.60).abs() < 0.005);
        assert!((v_top.matches[0].height - 0.10).abs() < 0.005);
    }

    #[test]
    fn search_index_cache_clears_older_revisions_and_unregistered_docs() {
        let state = make_headless_state();
        state
            .register_doc("blueprint".into(), 1, DocSource::Path(PathBuf::from("a.pdf")))
            .unwrap();
        state
            .search_index_cache
            .lock()
            .unwrap()
            .insert(("blueprint".into(), 1), vec![None; 10]);
        state
            .search_index_cache
            .lock()
            .unwrap()
            .insert(("other".into(), 1), vec![None; 4]);

        // Re-registering "blueprint" at revision 2 evicts revision 1 but preserves rev 2 & "other"
        state
            .register_doc("blueprint".into(), 2, DocSource::Path(PathBuf::from("a.pdf")))
            .unwrap();
        state
            .search_index_cache
            .lock()
            .unwrap()
            .insert(("blueprint".into(), 2), vec![None; 10]);
        {
            let guard = state.search_index_cache.lock().unwrap();
            assert!(!guard.contains_key(&("blueprint".into(), 1)));
            assert!(guard.contains_key(&("blueprint".into(), 2)));
            assert!(guard.contains_key(&("other".into(), 1)));
        }

        // Unregistering "blueprint" clears all revisions of "blueprint"
        state.unregister_doc("blueprint").unwrap();
        {
            let guard = state.search_index_cache.lock().unwrap();
            assert!(!guard.contains_key(&("blueprint".into(), 2)));
            assert!(guard.contains_key(&("other".into(), 1)));
        }
    }

    #[test]
    fn search_index_progress_emits_monotonic_chunk_counts_final_done_and_cached_prewarm() {
        let events: Arc<Mutex<Vec<SearchIndexProgressPayload>>> = Arc::new(Mutex::new(Vec::new()));
        let events_sink = Arc::clone(&events);
        let cb: SearchProgressCallback = Arc::new(move |payload| {
            events_sink.lock().unwrap().push(payload);
        });

        let mut cache: HashMap<(String, u32), Vec<Option<PageSearchIndex>>> = HashMap::new();
        cache.insert(("plan-set".into(), 3), vec![None; 40]);

        let make_batch = |range: std::ops::RangeInclusive<u32>| SearchPageIndexBatchResult {
            page_count: 40,
            pages: range
                .map(|p| PageSearchIndex {
                    page_number: p,
                    non_whitespace_chars: 10,
                    runs: Vec::new(),
                })
                .collect(),
        };

        // Chunk 1 (pages 1..=16)
        store_search_batch_and_emit(&mut cache, "plan-set", 3, make_batch(1..=16), Some(&cb));
        // Chunk 3 out-of-order (pages 33..=40)
        store_search_batch_and_emit(&mut cache, "plan-set", 3, make_batch(33..=40), Some(&cb));
        // Duplicate chunk 1 (e.g. overlapping prio-1 batch finishing after prio-0) -> must NOT re-emit
        store_search_batch_and_emit(&mut cache, "plan-set", 3, make_batch(1..=16), Some(&cb));
        // Final missing chunk 2 (pages 17..=32) -> hits 40/40 done: true
        store_search_batch_and_emit(&mut cache, "plan-set", 3, make_batch(17..=32), Some(&cb));

        let recorded = events.lock().unwrap().clone();
        assert_eq!(
            recorded,
            vec![
                SearchIndexProgressPayload {
                    doc_key: "plan-set".into(),
                    revision: 3,
                    indexed_pages: 16,
                    total_pages: 40,
                    done: false,
                },
                SearchIndexProgressPayload {
                    doc_key: "plan-set".into(),
                    revision: 3,
                    indexed_pages: 24,
                    total_pages: 40,
                    done: false,
                },
                SearchIndexProgressPayload {
                    doc_key: "plan-set".into(),
                    revision: 3,
                    indexed_pages: 40,
                    total_pages: 40,
                    done: true,
                },
            ]
        );

        // Verify exact camelCase JSON keys
        let json_val = serde_json::to_value(recorded.last().unwrap()).unwrap();
        assert_eq!(json_val["docKey"], "plan-set");
        assert_eq!(json_val["revision"], 3);
        assert_eq!(json_val["indexedPages"], 40);
        assert_eq!(json_val["totalPages"], 40);
        assert_eq!(json_val["done"], true);

        // Verify immediate done: true when ensure_search_index_cached is called with emit_if_already_cached = true
        let state = make_headless_state();
        *state.search_index_cache.lock().unwrap() = cache;
        events.lock().unwrap().clear();

        tauri::async_runtime::block_on(state.ensure_search_index_cached(
            Some(cb.clone()),
            "plan-set",
            3,
            1,
            true,
        ))
        .unwrap();

        let prewarm_cached_events = events.lock().unwrap().clone();
        assert_eq!(
            prewarm_cached_events,
            vec![SearchIndexProgressPayload {
                doc_key: "plan-set".into(),
                revision: 3,
                indexed_pages: 40,
                total_pages: 40,
                done: true,
            }]
        );
    }

    #[test]
    fn vector_line_query_priority_routes_high_ahead_of_prefetch_and_default_behind_prefetch() {
        assert_eq!(resolve_vector_lines_query_priority(Some("high")), 0);
        assert_eq!(resolve_vector_lines_query_priority(Some("HIGH")), 0);
        assert_eq!(resolve_vector_lines_query_priority(Some("low")), 2);
        assert_eq!(resolve_vector_lines_query_priority(None), 2);

        let state = make_headless_state();

        // Low-priority background vector prefetch -> priority 2
        let _rx_bg_vec = state
            .enqueue_query(
                "doc".into(),
                1,
                resolve_vector_lines_query_priority(None),
                WorkerRequest::ExtractPageVectorLines {
                    doc_key: "doc".into(),
                    revision: 1,
                    page_index: 4,
                },
            )
            .unwrap();

        // Ring 1-2 tile prefetch
        state
            .enqueue_prefetch("doc".into(), 1, 1, 512, 512, None, 1)
            .unwrap();

        // Active-page snapping vector extraction ("high") -> priority 0
        let _rx_fg_vec = state
            .enqueue_query(
                "doc".into(),
                1,
                resolve_vector_lines_query_priority(Some("high")),
                WorkerRequest::ExtractPageVectorLines {
                    doc_key: "doc".into(),
                    revision: 1,
                    page_index: 0,
                },
            )
            .unwrap();

        let mut q = state.queues.0.lock().unwrap();

        // 1. Active-page vector extraction (priority 0) pops BEFORE tile prefetch
        match pop_next_bg_task(&mut q) {
            Some(PooledTask::Query(qj)) => {
                assert_eq!(qj.priority, 0);
                assert!(matches!(
                    qj.request,
                    WorkerRequest::ExtractPageVectorLines { page_index: 0, .. }
                ));
            }
            _ => panic!("Expected priority 0 ExtractPageVectorLines first"),
        }

        // 2. Ring 1-2 tile prefetch pops second
        match pop_next_bg_task(&mut q) {
            Some(PooledTask::Render(rj)) => {
                assert_eq!(rj.page_index, 1);
                assert!(rj.is_prefetch());
            }
            _ => panic!("Expected tile prefetch second"),
        }

        // 3. Background vector prefetch (priority 2) pops AFTER tile prefetch
        match pop_next_bg_task(&mut q) {
            Some(PooledTask::Query(qj)) => {
                assert_eq!(qj.priority, 2);
                assert!(matches!(
                    qj.request,
                    WorkerRequest::ExtractPageVectorLines { page_index: 4, .. }
                ));
            }
            _ => panic!("Expected priority 2 ExtractPageVectorLines third"),
        }
    }

    #[test]
    fn proportional_char_bounds_highlight_mapa_and_ligatures_accurately() {
        // Simulate "MAPA P" with realistic proportional bounds (total width = 38.0pt incl. trailing RSB):
        // M: [0.0, 8.3], A: [8.3, 15.0], P: [15.0, 21.6], A: [21.6, 28.3], ' ': [28.3, 31.1], P: [31.1, 37.5]
        // True "MAPA" end fraction = 28.3 / 38.0 = 0.7447 (NOT uniform 4/6 = 0.6667!)
        let mut mapa_h = mk_text_item("MAPA P", 100.0, 200.0, 38.0, 10.0, 0.0, false);
        mapa_h.char_bounds = vec![
            (0.0, 8.3),
            (8.3, 15.0),
            (15.0, 21.6),
            (21.6, 28.3),
            (28.3, 31.1),
            (31.1, 37.5),
        ];

        // Same proportional run rotated -90 deg (vertical bottom-to-top)
        let mut mapa_v = mk_text_item("MAPA P", 500.0, 400.0, 38.0, 10.0, -90.0, false);
        mapa_v.char_bounds = mapa_h.char_bounds.clone();

        // Ligature expansion: "ﬁre" (3 raw chars -> 4 normalized chars "fire")
        let mut lig = mk_text_item("ﬁre", 100.0, 300.0, 20.0, 10.0, 0.0, false);
        lig.char_bounds = vec![(0.0, 8.0), (8.0, 13.0), (13.0, 20.0)];

        let pages = vec![build_test_page(
            1,
            1000.0,
            1000.0,
            40,
            vec![mapa_h, mapa_v, lig],
        )];

        let mapa_res = search_cached_pages_in_memory(&pages, "mapa");
        assert_eq!(mapa_res.matches.len(), 2);

        // Horizontal: width = 0.038 * (28.3 / 38.0) = 0.0283 (vs clipped 0.038 * 4/6 = 0.0253)
        let m_h = &mapa_res.matches[0];
        assert!((m_h.x - 0.100).abs() < 0.0005);
        assert!((m_h.width - 0.0283).abs() < 0.0005);

        // Vertical (-90 deg): bottom=0.400, match spans upward by 0.0283
        let m_v = &mapa_res.matches[1];
        assert!((m_v.y + m_v.height - 0.400).abs() < 0.0005);
        assert!((m_v.height - 0.0283).abs() < 0.0005);

        // Expanded ligature search: "fi" covers [0.0, 8.0] of 20.0 -> width 0.008; "fire" covers full 0.020
        let fi_res = search_cached_pages_in_memory(&pages, "fi");
        assert_eq!(fi_res.matches.len(), 1);
        assert!((fi_res.matches[0].width - 0.008).abs() < 0.0005);

        let fire_res = search_cached_pages_in_memory(&pages, "fire");
        assert_eq!(fire_res.matches.len(), 1);
        assert!((fire_res.matches[0].width - 0.020).abs() < 0.0005);
    }

    #[test]
    fn register_doc_rejects_stale_lower_revision_and_allows_same_revision_replace() {
        let state = make_headless_state();
        let pid = std::process::id();
        let seq = NEXT_TEMP_DOC_ID.fetch_add(1, Ordering::Relaxed);
        let stale_temp = std::env::temp_dir().join(format!("hezpdf_test_stale_{pid}_{seq}.pdf"));
        let replaced_temp =
            std::env::temp_dir().join(format!("hezpdf_test_replaced_{pid}_{seq}.pdf"));
        std::fs::write(&stale_temp, b"%PDF-stale").unwrap();
        std::fs::write(&replaced_temp, b"%PDF-replaced").unwrap();

        // 1. Register rev 2, then late out-of-order rev 1 with TempFile
        let rev2_bytes = Arc::new(b"%PDF-rev2".to_vec());
        state
            .register_doc(
                "doc-mono".to_string(),
                2,
                DocSource::InlineBytes(Arc::clone(&rev2_bytes)),
            )
            .unwrap();
        state
            .register_doc(
                "doc-mono".to_string(),
                1,
                DocSource::TempFile(stale_temp.clone()),
            )
            .unwrap();

        {
            let guard = state.docs.read().unwrap();
            let entry = guard.get("doc-mono").expect("doc-mono should remain registered");
            assert_eq!(entry.revision, 2);
            match &entry.source {
                DocSource::InlineBytes(bytes) => assert_eq!(bytes.as_slice(), b"%PDF-rev2"),
                _ => panic!("Expected rev 2 InlineBytes source to remain active"),
            }
        }
        assert!(
            !stale_temp.exists(),
            "Rejected stale TempFile should be cleaned up"
        );

        // 2. Same-revision replacements: Path -> TempFile -> InlineBytes
        state
            .register_doc(
                "doc-same-rev".to_string(),
                2,
                DocSource::Path(PathBuf::from("original.pdf")),
            )
            .unwrap();
        state
            .register_doc(
                "doc-same-rev".to_string(),
                2,
                DocSource::TempFile(replaced_temp.clone()),
            )
            .unwrap();
        state
            .register_doc(
                "doc-same-rev".to_string(),
                2,
                DocSource::InlineBytes(Arc::new(b"%PDF-same-rev-bytes".to_vec())),
            )
            .unwrap();

        {
            let guard = state.docs.read().unwrap();
            let entry = guard
                .get("doc-same-rev")
                .expect("doc-same-rev should be registered");
            assert_eq!(entry.revision, 2);
            match &entry.source {
                DocSource::InlineBytes(bytes) => {
                    assert_eq!(bytes.as_slice(), b"%PDF-same-rev-bytes")
                }
                _ => panic!("Expected same-rev InlineBytes source to replace TempFile"),
            }
        }
        assert!(
            !replaced_temp.exists(),
            "Replaced same-revision TempFile should be cleaned up"
        );
    }

    #[test]
    fn rekey_doc_dirty_pages_preserves_untouched_and_drops_dirty() {
        let mut cache = RustRenderCache::new(MIN_CACHE_BUDGET_BYTES);
        let mk_key = |doc: &str, rev: u32, page: u32| RenderCacheKey {
            doc_key: doc.to_string(),
            revision: rev,
            page_index: page,
            width_px: 100,
            height_px: 100,
            clip: None,
            printing: false,
        };
        cache.insert(mk_key("docA", 1, 0), Arc::new(vec![1u8; 10]));
        cache.insert(mk_key("docA", 1, 1), Arc::new(vec![2u8; 20]));
        cache.insert(mk_key("docA", 1, 2), Arc::new(vec![3u8; 30]));
        cache.insert(mk_key("docB", 1, 1), Arc::new(vec![4u8; 40]));
        assert_eq!(cache.stats().0, 100);

        let mut dirty = HashSet::new();
        dirty.insert(1);
        cache.rekey_doc_dirty_pages("docA", 1, 2, &dirty);

        assert!(cache.contains(&mk_key("docA", 2, 0)));
        assert!(!cache.contains(&mk_key("docA", 2, 1)));
        assert!(!cache.contains(&mk_key("docA", 1, 1)));
        assert!(cache.contains(&mk_key("docA", 2, 2)));
        assert!(cache.contains(&mk_key("docB", 1, 1)));
        assert_eq!(cache.stats().0, 80);
    }

    #[test]
    fn flat_edit_undo_snapshot_coalesces_and_prunes_temp_files() {
        let state = make_headless_state();
        let temp_dir = std::env::temp_dir().join(format!(
            "hezpdf_flat_undo_test_{}",
            std::process::id()
        ));
        let _ = std::fs::create_dir_all(&temp_dir);

        // Coalescing same coalesce_key reuses the first snapshot key
        let k1 = state
            .save_flat_edit_undo_snapshot(
                "doc1",
                DocSource::InlineBytes(Arc::new(b"v1".to_vec())),
                Some("drag-1"),
            )
            .unwrap();
        let k2 = state
            .save_flat_edit_undo_snapshot(
                "doc1",
                DocSource::InlineBytes(Arc::new(b"v2".to_vec())),
                Some("drag-1"),
            )
            .unwrap();
        assert_eq!(k1, k2);

        // Changing coalesce_key or passing None breaks coalescing
        let k3 = state
            .save_flat_edit_undo_snapshot(
                "doc1",
                DocSource::InlineBytes(Arc::new(b"v3".to_vec())),
                Some("drag-2"),
            )
            .unwrap();
        assert_ne!(k1, k3);
        let k4 = state
            .save_flat_edit_undo_snapshot(
                "doc1",
                DocSource::InlineBytes(Arc::new(b"v4".to_vec())),
                None,
            )
            .unwrap();
        assert_ne!(k3, k4);
        let k5 = state
            .save_flat_edit_undo_snapshot(
                "doc1",
                DocSource::InlineBytes(Arc::new(b"v5".to_vec())),
                Some("drag-2"),
            )
            .unwrap();
        assert_ne!(k3, k5);

        // Pruning oldest TempFile snapshots beyond MAX_TEMP_UNDO_SNAPSHOTS_PER_DOC
        let total = MAX_TEMP_UNDO_SNAPSHOTS_PER_DOC + 4;
        let mut temp_paths = Vec::new();
        let mut snap_keys = Vec::new();
        for i in 0..total {
            let p = temp_dir.join(format!("snap_{i}.pdf"));
            std::fs::write(&p, format!("snap-{i}")).unwrap();
            let k = state
                .save_flat_edit_undo_snapshot("doc-prune", DocSource::TempFile(p.clone()), None)
                .unwrap();
            temp_paths.push(p);
            snap_keys.push(k);
        }

        // Oldest 4 should have been evicted from undo_snapshots and deleted
        for i in 0..4 {
            assert!(
                state.take_or_get_undo_snapshot(&snap_keys[i]).unwrap().is_none(),
                "Expected oldest snapshot {i} to be pruned"
            );
            assert!(
                !temp_paths[i].exists(),
                "Expected evicted temp file {i} to be removed"
            );
        }
        // Remaining MAX_TEMP_UNDO_SNAPSHOTS_PER_DOC should still exist
        for i in 4..total {
            assert!(
                state.take_or_get_undo_snapshot(&snap_keys[i]).unwrap().is_some(),
                "Expected recent snapshot {i} to remain"
            );
        }

        state.clear_undo_snapshots_for_doc("doc-prune");
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn force_register_doc_snapshot_replaces_even_when_existing_revision_is_ahead() {
        let state = make_headless_state();
        state
            .register_doc(
                "doc-undo-desync".to_string(),
                2,
                DocSource::InlineBytes(Arc::new(b"%PDF-rev2".to_vec())),
            )
            .unwrap();
        for n in 3..=5u8 {
            let bumped = state
                .register_doc_dirty_pages(
                    "doc-undo-desync",
                    (n - 1) as u32,
                    DocSource::InlineBytes(Arc::new(format!("%PDF-rev{n}").into_bytes())),
                    &[0],
                )
                .unwrap();
            assert_eq!(bumped, n as u64);
        }

        let gen_before = {
            let guard = state.docs.read().unwrap();
            let entry = guard.get("doc-undo-desync").unwrap();
            assert_eq!(entry.revision, 5);
            entry.generation
        };

        let mk_key = |doc: &str, rev: u32, page: u32| RenderCacheKey {
            doc_key: doc.to_string(),
            revision: rev,
            page_index: page,
            width_px: 100,
            height_px: 100,
            clip: None,
            printing: false,
        };
        {
            let mut cache = state.cache.lock().unwrap();
            cache.insert(mk_key("doc-undo-desync", 3, 0), Arc::new(vec![1; 16]));
            cache.insert(mk_key("doc-undo-desync", 5, 0), Arc::new(vec![2; 16]));
            assert!(cache.contains(&mk_key("doc-undo-desync", 3, 0)));
            assert!(cache.contains(&mk_key("doc-undo-desync", 5, 0)));
        }

        state
            .force_register_doc_snapshot(
                "doc-undo-desync".to_string(),
                3,
                DocSource::InlineBytes(Arc::new(b"%PDF-restored".to_vec())),
            )
            .unwrap();

        {
            let guard = state.docs.read().unwrap();
            let entry = guard.get("doc-undo-desync").unwrap();
            assert_eq!(entry.revision, 3);
            assert!(
                entry.generation > gen_before,
                "Expected generation to advance: before={gen_before}, after={}",
                entry.generation
            );
            match &entry.source {
                DocSource::InlineBytes(bytes) => assert_eq!(bytes.as_slice(), b"%PDF-restored"),
                _ => panic!("Expected restored InlineBytes source"),
            }
        }

        {
            let cache = state.cache.lock().unwrap();
            assert!(!cache.contains(&mk_key("doc-undo-desync", 3, 0)));
            assert!(!cache.contains(&mk_key("doc-undo-desync", 5, 0)));
        }
    }

    #[test]
    fn commit_and_register_reject_stale_revision_without_orphaning_undo() {
        let state = make_headless_state();
        let rev1 = DocSource::InlineBytes(Arc::new(b"%PDF-rev1".to_vec()));
        let rev2 = DocSource::InlineBytes(Arc::new(b"%PDF-rev2".to_vec()));
        let stale_edit = DocSource::InlineBytes(Arc::new(b"%PDF-stale".to_vec()));
        state
            .register_doc("doc-cas".to_string(), 1, rev1.clone())
            .unwrap();

        let (next_rev, snap_key) = state
            .commit_flat_edit_mutation("doc-cas", 1, rev1.clone(), rev2, &[0], None)
            .expect("commit at matching revision should succeed");
        assert_eq!(next_rev, 2);
        assert!(state.take_or_get_undo_snapshot(&snap_key).unwrap().is_some());

        let undo_count_before = state.undo_snapshots.lock().unwrap().len();
        let err = state
            .commit_flat_edit_mutation(
                "doc-cas",
                1,
                rev1,
                stale_edit.clone(),
                &[0],
                None,
            )
            .expect_err("stale expected_revision must be rejected");
        assert!(err.contains("STALE_REVISION"), "unexpected error: {err}");
        assert_eq!(
            state.undo_snapshots.lock().unwrap().len(),
            undo_count_before,
            "No orphaned undo snapshot should be stored on stale commit"
        );

        let reg_err = state
            .register_doc_dirty_pages("doc-cas", 1, stale_edit, &[0])
            .expect_err("stale register_doc_dirty_pages must be rejected");
        assert!(
            reg_err.contains("STALE_REVISION"),
            "unexpected error: {reg_err}"
        );

        let (current_source, current_rev) = state.get_doc_source_and_revision("doc-cas").unwrap();
        assert_eq!(current_rev, 2);
        match current_source {
            DocSource::InlineBytes(bytes) => assert_eq!(bytes.as_slice(), b"%PDF-rev2"),
            _ => panic!("Expected rev2 bytes to remain untouched"),
        }
    }

    #[test]
    fn render_cache_key_isolates_printing_flag() {
        let mut cache = RustRenderCache::new(MIN_CACHE_BUDGET_BYTES);
        let screen_key = RenderCacheKey {
            doc_key: "doc-print".to_string(),
            revision: 1,
            page_index: 0,
            width_px: 200,
            height_px: 200,
            clip: None,
            printing: false,
        };
        let print_key = RenderCacheKey {
            printing: true,
            ..screen_key.clone()
        };
        cache.insert(screen_key.clone(), Arc::new(vec![1u8; 8]));
        cache.insert(print_key.clone(), Arc::new(vec![2u8; 16]));

        assert_eq!(cache.get(&screen_key).unwrap().as_slice(), &[1u8; 8]);
        assert_eq!(cache.get(&print_key).unwrap().as_slice(), &[2u8; 16]);
        assert_ne!(screen_key, print_key);
    }
}
