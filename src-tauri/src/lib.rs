mod desktop_compress;
mod desktop_email;
mod desktop_flat_edit;
mod desktop_flat_edit_fonts;
mod desktop_flat_edit_preserve;
mod desktop_fs;
mod desktop_hw;
mod desktop_incremental_save;
mod desktop_ocr;
mod desktop_print;
mod desktop_print_scan;
mod desktop_render;
mod desktop_structural;
mod pdfium_worker;
mod tab_detach_ghost;
mod update_splash;

pub use desktop_render::{
    DesktopDocOutlineAndLabelsResult, DesktopFastOpenPdfInfo, DesktopPageTextResult,
    DesktopPageVectorLinesResult, DesktopSearchDocumentResult, DesktopVectorLine, FastOpenPageDim,
    SearchIndexProgressPayload,
};
pub use pdfium_worker::run_pdfium_worker;

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{
    LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Position, Size, State,
    WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

#[tauri::command]
fn show_tab_detach_ghost(app: tauri::AppHandle, window: WebviewWindow, file_name: String) {
    let source_hwnd = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    tab_detach_ghost::show_tab_detach_ghost(app, source_hwnd, file_name);
}

#[tauri::command]
fn show_tab_detach_ghost_bitmap(
    app: tauri::AppHandle,
    window: WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let parse_dim = |name: &str| -> Result<u32, String> {
        request
            .headers()
            .get(name)
            .ok_or_else(|| format!("Missing {name} header"))?
            .to_str()
            .map_err(|e| format!("Invalid {name} header: {e}"))?
            .trim()
            .parse::<u32>()
            .map_err(|e| format!("Invalid {name} value: {e}"))
    };

    let width = parse_dim("x-ghost-width")?;
    let height = parse_dim("x-ghost-height")?;

    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(data) => data.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("Expected raw binary body for show_tab_detach_ghost_bitmap".to_string());
        }
    };

    let source_hwnd = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    tab_detach_ghost::show_tab_detach_ghost_bitmap(app, source_hwnd, width, height, bytes)
}

#[tauri::command]
fn hide_tab_detach_ghost() {
    tab_detach_ghost::hide_tab_detach_ghost();
}

#[tauri::command]
fn desktop_get_hovered_tab_target() -> Option<tab_detach_ghost::HoveredTabTargetDto> {
    tab_detach_ghost::get_current_hovered_tab_target()
}

#[tauri::command]
async fn desktop_move_window_to_cursor(
    app: tauri::AppHandle,
    window: WebviewWindow,
) -> Result<(), String> {
    let scale = window.scale_factor().unwrap_or(1.0);
    let (orig_w, orig_h) = window
        .inner_size()
        .ok()
        .map(|sz| {
            let logical: LogicalSize<f64> = sz.to_logical(scale);
            (logical.width.max(320.0), logical.height.max(240.0))
        })
        .unwrap_or((1280.0, 800.0));
    let src_pos = window.outer_position().ok().map(|p| {
        let logical: LogicalPosition<f64> = p.to_logical(scale);
        (logical.x, logical.y)
    });
    let src_monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());

    if let Some((new_w, new_h, x, y)) = compute_drop_at_cursor_placement(
        &app,
        &window,
        scale,
        orig_w,
        orig_h,
        src_pos,
        src_monitor.as_ref(),
    ) {
        if (new_h - orig_h).abs() > 0.5 || (new_w - orig_w).abs() > 0.5 {
            window
                .set_size(LogicalSize::new(new_w, new_h))
                .map_err(|e| e.to_string())?;
        }
        window
            .set_position(LogicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
async fn show_tab_drag_context_menu(items: Vec<String>) -> Option<usize> {
    tauri::async_runtime::spawn_blocking(move || tab_detach_ghost::show_tab_drag_context_menu(items))
        .await
        .ok()
        .flatten()
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DropPositionDto {
    pub x: f64,
    pub y: f64,
    pub phys_w: f64,
    pub phys_h: f64,
    pub scale: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RawDropItemDto {
    path: String,
    is_dir: bool,
    name: String,
}

fn make_drop_position(
    window: &tauri::Window,
    position: tauri::PhysicalPosition<f64>,
) -> DropPositionDto {
    let (phys_w, phys_h) = window
        .inner_size()
        .map(|s| (s.width as f64, s.height as f64))
        .unwrap_or((0.0, 0.0));
    let scale = window.scale_factor().unwrap_or(1.0);
    DropPositionDto {
        x: position.x,
        y: position.y,
        phys_w,
        phys_h,
        scale,
    }
}

pub struct PendingWindowFile {
    pub path: Option<String>,
    pub transfer_path: Option<String>,
    pub delete_after_read: bool,
    pub retain_transfer_file: Option<bool>,
    pub insert_at_tab_index: Option<usize>,
    pub name: String,
    pub bytes: Vec<u8>,
    pub target_current_window: bool,
    pub source_kind: String,
    pub drop_position: Option<DropPositionDto>,
    pub tab_state_json: Option<String>,
}

const TEMP_TRANSFER_DIR_NAME: &str = "HezPDF-Transfer";
static NEXT_TRANSFER_ID: AtomicU64 = AtomicU64::new(1);

fn temp_transfer_dir() -> PathBuf {
    std::env::temp_dir().join(TEMP_TRANSFER_DIR_NAME)
}

fn clear_temp_transfer_dir_internal() {
    let dir = temp_transfer_dir();
    if dir.exists() {
        let _ = std::fs::remove_dir_all(&dir);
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
    String::from_utf8(out).map_err(|e| format!("Decoded string is not valid UTF-8: {e}"))
}

fn sanitize_transfer_file_name(raw: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(raw)
        .trim();

    let mut cleaned: String = base
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
                || (c as u32) < 0x20
            {
                '_'
            } else {
                c
            }
        })
        .collect();

    cleaned = cleaned.trim_matches(|c| c == '.' || c == ' ').to_string();

    if cleaned.is_empty() {
        return "document.pdf".to_string();
    }

    let stem = cleaned.split('.').next().unwrap_or("");
    let upper = stem.to_ascii_uppercase();
    let is_reserved = matches!(
        upper.as_str(),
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
    );
    if is_reserved {
        cleaned.insert(0, '_');
    }

    cleaned
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SavedWindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub is_maximized: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WindowSnapshotInfoDto {
    pub label: String,
    pub bounds: SavedWindowBounds,
}

#[derive(Clone, Debug)]
pub struct ClosedWindowSnapshot {
    pub bounds: SavedWindowBounds,
    pub files: Vec<IncomingNewWindowFile>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ExitUpdatePhase {
    Idle,
    Checking,
    Downloading { version: Option<String> },
    Installing { version: Option<String> },
}

impl Default for ExitUpdatePhase {
    fn default() -> Self {
        Self::Idle
    }
}

#[derive(Clone, Debug, Default)]
pub struct ExitUpdateState {
    pub phase: ExitUpdatePhase,
    pub reopen_requested: bool,
    pub queued_paths: Vec<String>,
}

const PENDING_UPDATE_OPEN_FILE_NAME: &str = "pending-update-open.json";
const PENDING_UPDATE_OPEN_MAX_AGE_MS: u64 = 120_000;

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct PendingUpdateOpenFile {
    timestamp_ms: u64,
    paths: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExitUpdateWakeResult {
    pub reopen_requested: bool,
    pub paths: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareExitUpdateInstallResult {
    pub should_restart: bool,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

fn append_deduped_paths(target: &mut Vec<String>, incoming: Vec<String>) {
    let mut seen: HashSet<String> = target
        .iter()
        .filter_map(|p| normalize_tracked_path(p))
        .collect();
    for path in incoming {
        if let Some(norm) = normalize_tracked_path(&path) {
            if seen.insert(norm) {
                target.push(path);
            }
        }
    }
}

fn normalize_update_version(version: Option<String>) -> Option<String> {
    version.and_then(|raw| {
        let trimmed = raw.trim();
        let stripped = trimmed
            .strip_prefix('v')
            .or_else(|| trimmed.strip_prefix('V'))
            .unwrap_or(trimmed)
            .trim();
        if stripped.is_empty() {
            None
        } else {
            Some(stripped.to_string())
        }
    })
}

fn parse_exit_update_phase(phase: &str, version: Option<String>) -> Result<ExitUpdatePhase, String> {
    let normalized = phase.trim().to_ascii_lowercase();
    let ver = normalize_update_version(version);
    match normalized.as_str() {
        "idle" => Ok(ExitUpdatePhase::Idle),
        "checking" => Ok(ExitUpdatePhase::Checking),
        "downloading" => Ok(ExitUpdatePhase::Downloading { version: ver }),
        "installing" => Ok(ExitUpdatePhase::Installing { version: ver }),
        other => Err(format!("Unknown exit update phase: {other}")),
    }
}

fn splash_copy_for_exit_update(phase: &ExitUpdatePhase, has_paths: bool) -> (String, String) {
    match phase {
        ExitUpdatePhase::Checking => (
            "Checking for updates...".to_string(),
            if has_paths {
                "Opening your PDF when done..."
            } else {
                "HezPDF will open automatically..."
            }
            .to_string(),
        ),
        ExitUpdatePhase::Downloading { version } => (
            if let Some(v) = version {
                format!("Updating HezPDF to v{v}...")
            } else {
                "Updating HezPDF...".to_string()
            },
            if has_paths {
                "Your PDF will open automatically..."
            } else {
                "HezPDF will open automatically..."
            }
            .to_string(),
        ),
        ExitUpdatePhase::Installing { version } => (
            if let Some(v) = version {
                format!("Installing update v{v}...")
            } else {
                "Installing update...".to_string()
            },
            if has_paths {
                "Opening your PDF when done..."
            } else {
                "HezPDF will open automatically..."
            }
            .to_string(),
        ),
        ExitUpdatePhase::Idle => (String::new(), String::new()),
    }
}

fn pending_update_open_file_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join(PENDING_UPDATE_OPEN_FILE_NAME))
}

fn write_pending_update_open_file_to_path(
    file_path: &std::path::Path,
    paths: &[String],
    timestamp_ms: u64,
) {
    if paths.is_empty() {
        return;
    }
    if let Some(parent) = file_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let payload = PendingUpdateOpenFile {
        timestamp_ms,
        paths: paths.to_vec(),
    };
    if let Ok(json) = serde_json::to_string(&payload) {
        let _ = std::fs::write(file_path, json);
    }
}

fn write_pending_update_open_file(app: &tauri::AppHandle, paths: &[String]) {
    if paths.is_empty() {
        return;
    }
    if let Some(file_path) = pending_update_open_file_path(app) {
        write_pending_update_open_file_to_path(&file_path, paths, now_epoch_ms());
    }
}

fn consume_pending_update_open_file_at_path(
    file_path: &std::path::Path,
    now_ms: u64,
) -> Vec<String> {
    if !file_path.is_file() {
        return Vec::new();
    }
    let content = std::fs::read_to_string(file_path).ok();
    // Always remove immediately so malformed or stale files never linger.
    let _ = std::fs::remove_file(file_path);

    let Some(raw) = content else {
        return Vec::new();
    };
    let Ok(record) = serde_json::from_str::<PendingUpdateOpenFile>(&raw) else {
        return Vec::new();
    };
    if now_ms.saturating_sub(record.timestamp_ms) > PENDING_UPDATE_OPEN_MAX_AGE_MS {
        return Vec::new();
    }

    let valid: Vec<String> = record
        .paths
        .into_iter()
        .filter(|p| is_supported_pdf_path(std::path::Path::new(p)))
        .collect();
    let mut deduped = Vec::new();
    append_deduped_paths(&mut deduped, valid);
    deduped
}

fn consume_pending_update_open_file(app: &tauri::AppHandle) -> Vec<String> {
    match pending_update_open_file_path(app) {
        Some(file_path) => consume_pending_update_open_file_at_path(&file_path, now_epoch_ms()),
        None => Vec::new(),
    }
}

pub struct DesktopAppState {
    pub next_window_id: AtomicUsize,
    pub unsaved_windows: Mutex<HashSet<String>>,
    pub pending_files_by_window: Mutex<HashMap<String, Vec<PendingWindowFile>>>,
    pub last_focused_window: Mutex<Option<String>>,
    pub open_files_by_window: Mutex<HashMap<String, Vec<String>>>,
    pub closed_windows: Mutex<Vec<ClosedWindowSnapshot>>,
    pub temp_dirs_cleaned: AtomicBool,
    pub exit_update: Mutex<ExitUpdateState>,
}

impl Default for DesktopAppState {
    fn default() -> Self {
        Self {
            next_window_id: AtomicUsize::new(2),
            unsaved_windows: Mutex::new(HashSet::new()),
            pending_files_by_window: Mutex::new(HashMap::new()),
            last_focused_window: Mutex::new(None),
            open_files_by_window: Mutex::new(HashMap::new()),
            closed_windows: Mutex::new(Vec::new()),
            temp_dirs_cleaned: AtomicBool::new(false),
            exit_update: Mutex::new(ExitUpdateState::default()),
        }
    }
}

fn normalize_tracked_path(path: &str) -> Option<String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return None;
    }
    #[cfg(target_os = "windows")]
    {
        Some(trimmed.to_lowercase())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Some(trimmed.to_string())
    }
}

fn broadcast_open_files_elsewhere(app: &tauri::AppHandle) {
    let state = app.state::<DesktopAppState>();
    let snapshot: HashMap<String, Vec<String>> = state
        .open_files_by_window
        .lock()
        .map(|map| map.clone())
        .unwrap_or_default();

    for (label, wv) in app.webview_windows() {
        let mut other_set: HashSet<String> = HashSet::new();
        for (other_label, files) in &snapshot {
            if other_label != &label {
                for f in files {
                    other_set.insert(f.clone());
                }
            }
        }
        let mut other_paths: Vec<String> = other_set.into_iter().collect();
        other_paths.sort();
        if let Ok(json) = serde_json::to_string(&other_paths) {
            let _ = wv.eval(format!(
                "window.__HEZPDF_OPEN_ELSEWHERE_EVENT__?.({json});"
            ));
        }
    }
}

fn cleanup_window_state(app: &tauri::AppHandle, label: &str) {
    let state = app.state::<DesktopAppState>();
    if let Ok(mut set) = state.unsaved_windows.lock() {
        set.remove(label);
    }
    if let Ok(mut map) = state.pending_files_by_window.lock() {
        map.remove(label);
    }
    if let Ok(mut last_focused) = state.last_focused_window.lock() {
        if last_focused.as_deref() == Some(label) {
            *last_focused = None;
        }
    }
    let removed_open_files = state
        .open_files_by_window
        .lock()
        .ok()
        .and_then(|mut map| map.remove(label))
        .is_some();

    if removed_open_files {
        broadcast_open_files_elsewhere(app);
    }

    let is_last_remaining = app.webview_windows().keys().all(|k| k == label);
    if is_last_remaining && !state.temp_dirs_cleaned.swap(true, Ordering::AcqRel) {
        desktop_email::clear_temp_email_dir_internal();
        clear_temp_transfer_dir_internal();
        desktop_render::clear_temp_render_dir_internal();
        desktop_render::clear_temp_clean_hez_dir_internal();
    }
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct IncomingNewWindowFile {
    pub name: String,
    pub path: Option<String>,
    pub transfer_path: Option<String>,
    pub retain_transfer_file: Option<bool>,
    pub insert_at_tab_index: Option<usize>,
    #[serde(alias = "bytes_base64")]
    pub bytes_base64: Option<String>,
    pub bytes: Option<Vec<u8>>,
    pub tab_state_json: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingFileDto {
    pub path: Option<String>,
    pub transfer_path: Option<String>,
    pub delete_after_read: bool,
    pub retain_transfer_file: Option<bool>,
    pub insert_at_tab_index: Option<usize>,
    pub name: String,
    pub bytes: Vec<u8>,
    pub target_current_window: bool,
    pub source_kind: String,
    pub drop_position: Option<DropPositionDto>,
    pub tab_state_json: Option<String>,
}

fn is_supported_pdf_path(path: &std::path::Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("pdf") || ext.eq_ignore_ascii_case("hez"))
            .unwrap_or(false)
}

fn extract_pdf_paths_from_args(args: &[String]) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|arg| !arg.starts_with('-'))
        .filter(|arg| is_supported_pdf_path(std::path::Path::new(arg)))
        .cloned()
        .collect()
}

fn queue_pending_entries_and_notify(
    app: &tauri::AppHandle,
    target_label: &str,
    entries: Vec<PendingWindowFile>,
) {
    if entries.is_empty() {
        return;
    }

    let state = app.state::<DesktopAppState>();
    if let Ok(mut pending) = state.pending_files_by_window.lock() {
        pending
            .entry(target_label.to_string())
            .or_default()
            .extend(entries);
    }

    if let Some(window) = app.get_webview_window(target_label) {
        let _ = window.eval(
            "window.__HEZPDF_FLUSH_PENDING_FILES__ && window.__HEZPDF_FLUSH_PENDING_FILES__();",
        );
    }
}

fn queue_and_notify_window(
    app: &tauri::AppHandle,
    target_label: &str,
    paths: Vec<String>,
    target_current_window: bool,
    source_kind: &str,
    drop_position: Option<DropPositionDto>,
) {
    if paths.is_empty() {
        return;
    }

    let entries: Vec<PendingWindowFile> = paths
        .into_iter()
        .map(|p| {
            let name = std::path::Path::new(&p)
                .file_name()
                .and_then(|n| n.to_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| p.clone());
            PendingWindowFile {
                path: Some(p),
                transfer_path: None,
                delete_after_read: false,
                retain_transfer_file: None,
                insert_at_tab_index: None,
                name,
                bytes: Vec::new(),
                target_current_window,
                source_kind: source_kind.to_string(),
                drop_position,
                tab_state_json: None,
            }
        })
        .collect();

    queue_pending_entries_and_notify(app, target_label, entries);
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    fn val(b: u8) -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }

    let cleaned: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();

    if cleaned.is_empty() {
        return Ok(Vec::new());
    }
    if cleaned.len() % 4 != 0 {
        return Err("Invalid base64 length".to_string());
    }

    let mut out = Vec::with_capacity((cleaned.len() / 4) * 3);
    for chunk in cleaned.chunks_exact(4) {
        let a = val(chunk[0]).ok_or_else(|| "Invalid base64 character".to_string())?;
        let b = val(chunk[1]).ok_or_else(|| "Invalid base64 character".to_string())?;
        out.push((a << 2) | (b >> 4));

        if chunk[2] != b'=' {
            let c = val(chunk[2]).ok_or_else(|| "Invalid base64 character".to_string())?;
            out.push((b << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d = val(chunk[3]).ok_or_else(|| "Invalid base64 character".to_string())?;
                out.push((c << 6) | d);
            }
        } else if chunk[3] != b'=' {
            return Err("Invalid base64 padding".to_string());
        }
    }
    Ok(out)
}

fn show_native_close_dialog(window: &WebviewWindow) {
    let label = window.label().to_string();
    let win_for_dialog = window.clone();
    let app_handle = window.app_handle().clone();
    app_handle
        .dialog()
        .message("This window has unsaved changes. Close anyway?")
        .title("Unsaved Changes")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancel)
        .parent(window)
        .show(move |confirmed| {
            if confirmed {
                cleanup_window_state(win_for_dialog.app_handle(), &label);
                let _ = win_for_dialog.destroy();
            }
        });
}

fn attach_close_guard(window: &WebviewWindow) {
    let win = window.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            let label = win.label().to_string();
            let state = win.state::<DesktopAppState>();
            let is_dirty = state
                .unsaved_windows
                .lock()
                .map(|set| set.contains(&label))
                .unwrap_or(false);
            let is_last_window = win.app_handle().webview_windows().len() <= 1;

            api.prevent_close();

            let script = format!(
                r#"(function () {{
                    if (typeof window.__HEZPDF_CLOSE_HANDLER__ === 'function') {{
                        try {{
                            window.__HEZPDF_CLOSE_HANDLER__({{ isLastWindow: {is_last_window} }});
                            return;
                        }} catch (err) {{
                            console.error('Error in close request handler:', err);
                        }}
                    }}
                    if (window.__HEZPDF_WINDOW_CLOSE_DISABLED__) {{
                        return;
                    }}
                    if (window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function') {{
                        window.__TAURI_INTERNALS__.invoke({is_dirty} ? 'desktop_prompt_native_close_fallback' : 'desktop_force_close');
                    }}
                }})();"#,
            );

            if win.eval(script).is_err() {
                if is_dirty {
                    show_native_close_dialog(&win);
                } else {
                    cleanup_window_state(win.app_handle(), &label);
                    let _ = win.destroy();
                }
            }
        }
    });
}

fn compute_drop_at_cursor_placement(
    app: &tauri::AppHandle,
    src: &WebviewWindow,
    src_scale: f64,
    w: f64,
    mut h: f64,
    src_pos: Option<(f64, f64)>,
    src_monitor: Option<&tauri::Monitor>,
) -> Option<(f64, f64, f64, f64)> {
    let cursor = app
        .cursor_position()
        .ok()
        .or_else(|| src.cursor_position().ok())?;

    let target_monitor = app
        .monitor_from_point(cursor.x, cursor.y)
        .ok()
        .flatten()
        .or_else(|| {
            app.available_monitors().ok().and_then(|monitors| {
                monitors.into_iter().find(|m| {
                    let mp = m.position();
                    let ms = m.size();
                    let x0 = mp.x as f64;
                    let y0 = mp.y as f64;
                    let x1 = x0 + ms.width as f64;
                    let y1 = y0 + ms.height as f64;
                    cursor.x >= x0 && cursor.x < x1 && cursor.y >= y0 && cursor.y < y1
                })
            })
        })
        .or_else(|| src_monitor.cloned());

    let is_different_monitor = match (&target_monitor, src_monitor) {
        (Some(tm), Some(sm)) => tm.position() != sm.position() || tm.size() != sm.size(),
        _ => false,
    };

    let target_scale = target_monitor
        .as_ref()
        .map(|m| m.scale_factor())
        .unwrap_or(src_scale);
    let cursor_x = cursor.x / target_scale;
    let cursor_y = cursor.y / target_scale;

    let src_h = h;
    let mut x = cursor_x - (w / 2.0);
    let mut y = if is_different_monitor {
        cursor_y - 20.0
    } else if let Some((_, src_y)) = src_pos {
        if cursor_y <= src_y - (src_h * 0.5) {
            cursor_y - 20.0
        } else {
            src_y
        }
    } else {
        cursor_y - 20.0
    };

    if let Some(m) = target_monitor {
        let m_scale = m.scale_factor();
        let work = m.work_area();
        let work_x = work.position.x as f64 / m_scale;
        let work_y = work.position.y as f64 / m_scale;
        let work_w = work.size.width as f64 / m_scale;
        let work_h = work.size.height as f64 / m_scale;

        h = h.min(work_h).max(240.0);
        x = x.clamp(work_x, (work_x + work_w - w).max(work_x));
        y = y.clamp(work_y, (work_y + work_h - h).max(work_y));
    }

    Some((w, h, x, y))
}

enum WindowSpawnPlacement {
    Logical {
        width: f64,
        height: f64,
        position: Option<(f64, f64)>,
    },
    Physical {
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        is_maximized: bool,
    },
}

fn capture_window_bounds(window: &WebviewWindow) -> Result<SavedWindowBounds, String> {
    let pos = window
        .outer_position()
        .map_err(|e| format!("Failed to get window outer position: {e}"))?;
    let size = window
        .outer_size()
        .map_err(|e| format!("Failed to get window outer size: {e}"))?;
    let is_maximized = window
        .is_maximized()
        .map_err(|e| format!("Failed to get window maximized state: {e}"))?;

    Ok(SavedWindowBounds {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        is_maximized,
    })
}

fn spawn_hezpdf_window_with_placement(
    app: &tauri::AppHandle,
    mut initial_files: Vec<PendingWindowFile>,
    placement: WindowSpawnPlacement,
) -> Result<WebviewWindow, String> {
    let state = app.state::<DesktopAppState>();
    let id = state.next_window_id.fetch_add(1, Ordering::Relaxed);
    let label = format!("hezpdf-win-{id}");

    if !initial_files.is_empty() {
        for file in &mut initial_files {
            file.target_current_window = true;
            if file.source_kind.is_empty() {
                file.source_kind = "os".to_string();
            }
        }
        let mut pending = state
            .pending_files_by_window
            .lock()
            .map_err(|_| "Failed to lock pending_files_by_window".to_string())?;
        pending.insert(label.clone(), initial_files);
    }

    let mut builder =
        WebviewWindowBuilder::new(app, &label, tauri::WebviewUrl::App("index.html".into()))
            .title("HezPDF")
            .decorations(false)
            .resizable(true)
            .visible(false);

    if let WindowSpawnPlacement::Logical {
        width,
        height,
        position,
    } = placement
    {
        builder = builder.inner_size(width, height);
        if let Some((x, y)) = position {
            builder = builder.position(x, y);
        }
    }

    let window = match builder.build() {
        Ok(w) => w,
        Err(e) => {
            if let Ok(mut pending) = state.pending_files_by_window.lock() {
                pending.remove(&label);
            }
            return Err(format!("Failed to create window '{label}': {e}"));
        }
    };

    if let WindowSpawnPlacement::Physical {
        x,
        y,
        width,
        height,
        is_maximized,
    } = placement
    {
        let _ = window.set_position(Position::Physical(PhysicalPosition::new(x, y)));
        let _ = window.set_size(Size::Physical(PhysicalSize::new(width, height)));
        if is_maximized {
            let _ = window.maximize();
        }
    }

    state.temp_dirs_cleaned.store(false, Ordering::Release);
    attach_close_guard(&window);
    let _ = window.show();

    Ok(window)
}

fn spawn_hezpdf_window_at_bounds(
    app: &tauri::AppHandle,
    initial_files: Vec<PendingWindowFile>,
    bounds: SavedWindowBounds,
) -> Result<(), String> {
    let width = bounds.width.max(640);
    let height = bounds.height.max(480);

    let monitors = app.available_monitors().unwrap_or_default();
    let bx0 = bounds.x as i64;
    let by0 = bounds.y as i64;
    let bx1 = bx0 + width as i64;
    let by1 = by0 + height as i64;

    let intersects_any = monitors.iter().any(|m| {
        let work = m.work_area();
        let wx0 = work.position.x as i64;
        let wy0 = work.position.y as i64;
        let wx1 = wx0 + work.size.width as i64;
        let wy1 = wy0 + work.size.height as i64;
        bx0 < wx1 && bx1 > wx0 && by0 < wy1 && by1 > wy0
    });

    let (x, y) = if intersects_any {
        (bounds.x, bounds.y)
    } else if let Some(primary) = app
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| monitors.into_iter().next())
    {
        let work = primary.work_area();
        let wx0 = work.position.x as i64;
        let wy0 = work.position.y as i64;
        let max_x = (wx0 + work.size.width as i64 - width as i64).max(wx0);
        let max_y = (wy0 + work.size.height as i64 - height as i64).max(wy0);
        (
            bx0.clamp(wx0, max_x) as i32,
            by0.clamp(wy0, max_y) as i32,
        )
    } else {
        (bounds.x, bounds.y)
    };

    spawn_hezpdf_window_with_placement(
        app,
        initial_files,
        WindowSpawnPlacement::Physical {
            x,
            y,
            width,
            height,
            is_maximized: bounds.is_maximized,
        },
    )?;

    Ok(())
}

pub fn spawn_hezpdf_window(
    app: &tauri::AppHandle,
    source_window: Option<&WebviewWindow>,
    initial_files: Vec<PendingWindowFile>,
    drop_at_cursor: bool,
) -> Result<WebviewWindow, String> {
    let (width, height, position) = if let Some(src) = source_window {
        let src_scale = src.scale_factor().unwrap_or(1.0);
        let (mut w, mut h) = src
            .inner_size()
            .ok()
            .map(|sz| {
                let logical: LogicalSize<f64> = sz.to_logical(src_scale);
                (logical.width.max(320.0), logical.height.max(240.0))
            })
            .unwrap_or((1280.0, 800.0));
        let src_pos = src.outer_position().ok().map(|p| {
            let logical: LogicalPosition<f64> = p.to_logical(src_scale);
            (logical.x, logical.y)
        });
        let src_monitor = src
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| src.primary_monitor().ok().flatten());

        let cursor_placement = if drop_at_cursor {
            compute_drop_at_cursor_placement(
                app,
                src,
                src_scale,
                w,
                h,
                src_pos,
                src_monitor.as_ref(),
            )
        } else {
            None
        };

        if let Some((placed_w, placed_h, x, y)) = cursor_placement {
            (placed_w, placed_h, Some((x, y)))
        } else {
            let mut pos = src_pos.map(|(x, y)| (x + 36.0, y));

            if let Some(m) = src_monitor {
                let m_scale = m.scale_factor();
                let work = m.work_area();
                let work_x = work.position.x as f64 / m_scale;
                let work_y = work.position.y as f64 / m_scale;
                let work_w = work.size.width as f64 / m_scale;
                let work_h = work.size.height as f64 / m_scale;

                h = h.min(work_h).max(240.0);

                if let Some((mut x, mut y)) = pos {
                    y = y.max(work_y).min((work_y + work_h - h).max(work_y));

                    if x + w > work_x + work_w {
                        if src.is_maximized().unwrap_or(false) {
                            w = (work_w - 36.0).max(320.0);
                        }
                        x = x.clamp(work_x, (work_x + work_w - w).max(work_x));
                    } else {
                        x = x.max(work_x);
                    }

                    pos = Some((x, y));
                }
            }

            (w, h, pos)
        }
    } else {
        (1280.0, 800.0, None)
    };

    spawn_hezpdf_window_with_placement(
        app,
        initial_files,
        WindowSpawnPlacement::Logical {
            width,
            height,
            position,
        },
    )
}

#[tauri::command]
fn desktop_set_has_unsaved_changes(
    window: WebviewWindow,
    state: State<'_, DesktopAppState>,
    has_unsaved: bool,
) {
    let label = window.label().to_string();
    if let Ok(mut set) = state.unsaved_windows.lock() {
        if has_unsaved {
            set.insert(label);
        } else {
            set.remove(&label);
        }
    }
}

#[tauri::command]
fn desktop_hide_window(window: WebviewWindow) {
    let _ = window.hide();
}

#[tauri::command]
fn desktop_set_exit_update_phase(
    state: State<'_, DesktopAppState>,
    phase: String,
    version: Option<String>,
) -> Result<(), String> {
    let new_phase = parse_exit_update_phase(&phase, version)?;
    let (reopen_requested, has_paths) = {
        let mut guard = state
            .exit_update
            .lock()
            .map_err(|_| "Failed to lock exit_update state".to_string())?;
        guard.phase = new_phase.clone();
        (guard.reopen_requested, !guard.queued_paths.is_empty())
    };

    if new_phase == ExitUpdatePhase::Idle {
        update_splash::hide();
    } else if reopen_requested
        && matches!(
            new_phase,
            ExitUpdatePhase::Checking
                | ExitUpdatePhase::Downloading { .. }
                | ExitUpdatePhase::Installing { .. }
        )
    {
        let (title, subtitle) = splash_copy_for_exit_update(&new_phase, has_paths);
        update_splash::show_or_update(&title, &subtitle);
    }

    Ok(())
}

#[tauri::command]
fn desktop_consume_exit_update_wake(
    app: tauri::AppHandle,
    state: State<'_, DesktopAppState>,
) -> ExitUpdateWakeResult {
    update_splash::hide();
    let (reopen_requested, paths) = match state.exit_update.lock() {
        Ok(mut guard) => {
            guard.phase = ExitUpdatePhase::Idle;
            let reopen = std::mem::take(&mut guard.reopen_requested);
            let queued = std::mem::take(&mut guard.queued_paths);
            (reopen, queued)
        }
        Err(_) => (false, Vec::new()),
    };

    if reopen_requested {
        let target_window = app
            .get_webview_window("main")
            .or_else(|| app.webview_windows().into_values().next());
        if let Some(window) = target_window {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
            if !paths.is_empty() {
                queue_and_notify_window(&app, window.label(), paths.clone(), false, "os", None);
            }
        }
    }

    ExitUpdateWakeResult {
        reopen_requested,
        paths,
    }
}

#[tauri::command]
fn desktop_prepare_exit_update_install(
    app: tauri::AppHandle,
    state: State<'_, DesktopAppState>,
) -> PrepareExitUpdateInstallResult {
    let (reopen_requested, queued_paths) = match state.exit_update.lock() {
        Ok(mut guard) => {
            let version = match &guard.phase {
                ExitUpdatePhase::Downloading { version }
                | ExitUpdatePhase::Installing { version } => version.clone(),
                _ => None,
            };
            guard.phase = ExitUpdatePhase::Installing { version };
            (guard.reopen_requested, guard.queued_paths.clone())
        }
        Err(_) => (false, Vec::new()),
    };

    if reopen_requested {
        if !queued_paths.is_empty() {
            write_pending_update_open_file(&app, &queued_paths);
        }
        let subtitle = if queued_paths.is_empty() {
            "HezPDF will open automatically..."
        } else {
            "Opening your PDF when done..."
        };
        update_splash::show_or_update("Installing update...", subtitle);
        PrepareExitUpdateInstallResult {
            should_restart: true,
        }
    } else {
        PrepareExitUpdateInstallResult {
            should_restart: false,
        }
    }
}

#[tauri::command]
fn desktop_force_close(window: WebviewWindow) -> Result<(), String> {
    let label = window.label().to_string();
    let app = window.app_handle().clone();
    update_splash::hide();
    let _ = window.hide();
    let destroy_res = window.destroy().map_err(|e| e.to_string());
    cleanup_window_state(&app, &label);
    destroy_res
}

#[tauri::command]
fn desktop_report_open_files(
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, DesktopAppState>,
    paths: Vec<String>,
) {
    let label = window.label().to_string();
    let mut seen = HashSet::new();
    let mut normalized = Vec::new();
    for raw in paths {
        if let Some(norm) = normalize_tracked_path(&raw) {
            if seen.insert(norm.clone()) {
                normalized.push(norm);
            }
        }
    }

    if let Ok(mut map) = state.open_files_by_window.lock() {
        if normalized.is_empty() {
            map.remove(&label);
        } else {
            map.insert(label, normalized);
        }
    }

    broadcast_open_files_elsewhere(&app);
}

#[tauri::command]
fn desktop_prompt_native_close_fallback(window: WebviewWindow) {
    show_native_close_dialog(&window);
}

#[tauri::command]
async fn desktop_open_new_blank_window(
    app: tauri::AppHandle,
    window: WebviewWindow,
    drop_at_cursor: Option<bool>,
) -> Result<(), String> {
    spawn_hezpdf_window(
        &app,
        Some(&window),
        Vec::new(),
        drop_at_cursor.unwrap_or(false),
    )?;
    Ok(())
}

#[tauri::command]
fn desktop_queue_dropped_pdfs(
    window: WebviewWindow,
    paths: Vec<String>,
    drop_position: DropPositionDto,
) {
    let valid_paths: Vec<String> = paths
        .into_iter()
        .filter(|p| is_supported_pdf_path(std::path::Path::new(p)))
        .collect();

    if !valid_paths.is_empty() {
        queue_and_notify_window(
            window.app_handle(),
            window.label(),
            valid_paths,
            false,
            "drag-drop",
            Some(drop_position),
        );
    }
}

#[tauri::command]
fn desktop_get_window_count(app: tauri::AppHandle) -> usize {
    app.webview_windows().len()
}

#[tauri::command]
async fn desktop_stage_transfer_file(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let raw_name = request
        .headers()
        .get("x-file-name")
        .ok_or_else(|| "Missing x-file-name header".to_string())?
        .to_str()
        .map_err(|e| format!("Invalid x-file-name header: {e}"))?;

    let decoded_name = percent_decode_header(raw_name)?;
    let safe_name = sanitize_transfer_file_name(&decoded_name);

    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(data) => data.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("Expected raw binary body for desktop_stage_transfer_file".to_string());
        }
    };

    let seq = NEXT_TRANSFER_ID.fetch_add(1, Ordering::Relaxed);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let unique_name = format!("{ts}_{seq}_{safe_name}");

    tauri::async_runtime::spawn_blocking(move || {
        let dir = temp_transfer_dir();
        if !dir.exists() {
            std::fs::create_dir_all(&dir)
                .map_err(|e| format!("Failed to create temp transfer directory: {e}"))?;
        }
        let target_path = dir.join(&unique_name);
        std::fs::write(&target_path, &bytes).map_err(|e| {
            format!(
                "Failed to write temp transfer file '{}': {e}",
                target_path.display()
            )
        })?;
        Ok(target_path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| format!("Failed to join temp transfer write task: {e}"))?
}

#[tauri::command]
fn desktop_delete_transfer_file(path: String) -> Result<(), String> {
    if path.trim().is_empty() {
        return Ok(());
    }
    let dir = temp_transfer_dir();
    if !dir.exists() {
        return Ok(());
    }
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Ok(());
    }
    let canon_dir = std::fs::canonicalize(&dir)
        .map_err(|e| format!("Failed to resolve temp transfer directory: {e}"))?;
    let canon_target = match std::fs::canonicalize(&target) {
        Ok(p) => p,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("Failed to resolve transfer file path: {e}")),
    };
    if !canon_target.starts_with(&canon_dir) || canon_target == canon_dir {
        return Err("Refusing to delete file outside HezPDF-Transfer directory".to_string());
    }
    if canon_target.is_file() {
        match std::fs::remove_file(&canon_target) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("Failed to delete temp transfer file: {e}")),
        }
    }
    Ok(())
}

fn incoming_file_to_pending(
    file: IncomingNewWindowFile,
    source_kind: &str,
    drop_position: Option<DropPositionDto>,
) -> Result<PendingWindowFile, String> {
    let normalized_path = file.path.filter(|p| !p.trim().is_empty());
    let normalized_transfer_path = file.transfer_path.filter(|p| !p.trim().is_empty());
    let delete_after_read =
        normalized_transfer_path.is_some() && !file.retain_transfer_file.unwrap_or(false);
    let bytes = if normalized_path.is_some() || normalized_transfer_path.is_some() {
        Vec::new()
    } else if let Some(ref b64) = file.bytes_base64 {
        decode_base64(b64)?
    } else if let Some(raw) = file.bytes {
        raw
    } else {
        Vec::new()
    };

    Ok(PendingWindowFile {
        path: normalized_path,
        transfer_path: normalized_transfer_path,
        delete_after_read,
        retain_transfer_file: file.retain_transfer_file,
        insert_at_tab_index: file.insert_at_tab_index,
        name: file.name,
        bytes,
        target_current_window: true,
        source_kind: source_kind.to_string(),
        drop_position,
        tab_state_json: file.tab_state_json,
    })
}

fn same_primary_file(a: &IncomingNewWindowFile, b: &IncomingNewWindowFile) -> bool {
    match (
        a.path.as_deref().and_then(normalize_tracked_path),
        b.path.as_deref().and_then(normalize_tracked_path),
    ) {
        (Some(pa), Some(pb)) => pa == pb,
        _ => a.name == b.name,
    }
}

#[tauri::command]
fn desktop_get_window_snapshot_info(window: WebviewWindow) -> Result<WindowSnapshotInfoDto, String> {
    Ok(WindowSnapshotInfoDto {
        label: window.label().to_string(),
        bounds: capture_window_bounds(&window)?,
    })
}

#[tauri::command]
fn desktop_record_closed_window(
    state: State<'_, DesktopAppState>,
    bounds: SavedWindowBounds,
    files: Vec<IncomingNewWindowFile>,
) -> Result<(), String> {
    if files.is_empty() {
        return Ok(());
    }
    let evicted = {
        let mut closed = state
            .closed_windows
            .lock()
            .map_err(|_| "Failed to lock closed_windows".to_string())?;
        closed.push(ClosedWindowSnapshot { bounds, files });
        if closed.len() > 8 {
            Some(closed.remove(0))
        } else {
            None
        }
    };
    if let Some(evicted_snapshot) = evicted {
        for file in evicted_snapshot.files {
            if let Some(tp) = file.transfer_path {
                if !tp.trim().is_empty() {
                    let _ = desktop_delete_transfer_file(tp);
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
fn desktop_get_closed_window_count(state: State<'_, DesktopAppState>) -> usize {
    state.closed_windows.lock().map(|v| v.len()).unwrap_or(0)
}

#[tauri::command]
async fn desktop_restore_last_closed_window(
    app: tauri::AppHandle,
    state: State<'_, DesktopAppState>,
) -> Result<bool, String> {
    let snapshot = {
        let mut closed = state
            .closed_windows
            .lock()
            .map_err(|_| "Failed to lock closed_windows".to_string())?;
        closed.pop()
    };
    let Some(snapshot) = snapshot else {
        return Ok(false);
    };
    let mut pending_files = Vec::with_capacity(snapshot.files.len());
    for file in snapshot.files {
        pending_files.push(incoming_file_to_pending(file, "restore", None)?);
    }
    spawn_hezpdf_window_at_bounds(&app, pending_files, snapshot.bounds)?;
    Ok(true)
}

#[tauri::command]
async fn desktop_restore_window_at_bounds(
    app: tauri::AppHandle,
    state: State<'_, DesktopAppState>,
    bounds: SavedWindowBounds,
    files: Vec<IncomingNewWindowFile>,
) -> Result<bool, String> {
    if let Some(primary) = files.first() {
        let mut closed = state
            .closed_windows
            .lock()
            .map_err(|_| "Failed to lock closed_windows".to_string())?;
        if let Some(top) = closed.last() {
            if let Some(top_primary) = top.files.first() {
                if same_primary_file(top_primary, primary) {
                    closed.pop();
                }
            }
        }
    }
    let mut pending_files = Vec::with_capacity(files.len());
    for file in files {
        pending_files.push(incoming_file_to_pending(file, "undo-restore", None)?);
    }
    spawn_hezpdf_window_at_bounds(&app, pending_files, bounds)?;
    Ok(true)
}

#[tauri::command]
async fn desktop_open_files_in_new_window(
    app: tauri::AppHandle,
    window: WebviewWindow,
    files: Vec<IncomingNewWindowFile>,
    drop_at_cursor: Option<bool>,
) -> Result<bool, String> {
    let mut initial_files = Vec::with_capacity(files.len());
    for file in files {
        initial_files.push(incoming_file_to_pending(file, "os", None)?);
    }

    spawn_hezpdf_window(
        &app,
        Some(&window),
        initial_files,
        drop_at_cursor.unwrap_or(false),
    )?;
    Ok(true)
}

#[tauri::command]
async fn desktop_drop_tab_into_window(
    app: tauri::AppHandle,
    target_label: String,
    file: IncomingNewWindowFile,
    drop_position: Option<DropPositionDto>,
) -> Result<bool, String> {
    let target_wv = app
        .get_webview_window(&target_label)
        .ok_or_else(|| format!("Target window '{target_label}' not found"))?;

    let _ = target_wv.eval("window.__HEZPDF_NATIVE_DRAG_EVENT__?.({ type: 'leave' });");

    let pending_file = incoming_file_to_pending(file, "drag-drop", drop_position)?;
    queue_pending_entries_and_notify(&app, &target_label, vec![pending_file]);
    Ok(true)
}

#[tauri::command]
async fn desktop_restore_tab_to_window(
    app: tauri::AppHandle,
    target_label: String,
    file: IncomingNewWindowFile,
    insert_at_index: Option<usize>,
) -> Result<bool, String> {
    let Some(target_wv) = app.get_webview_window(&target_label) else {
        return Ok(false);
    };
    let mut pending_file = incoming_file_to_pending(file, "undo-restore", None)?;
    pending_file.target_current_window = true;
    pending_file.delete_after_read = true;
    pending_file.retain_transfer_file = Some(false);
    pending_file.insert_at_tab_index = insert_at_index;
    queue_pending_entries_and_notify(&app, &target_label, vec![pending_file]);
    let _ = target_wv.set_focus();
    Ok(true)
}

#[tauri::command]
fn desktop_take_pending_open_files(
    window: WebviewWindow,
    state: State<'_, DesktopAppState>,
) -> Vec<PendingFileDto> {
    let label = window.label();
    let files = state
        .pending_files_by_window
        .lock()
        .ok()
        .and_then(|mut map| map.remove(label))
        .unwrap_or_default();

    files
        .into_iter()
        .map(|f| {
            let bytes = if f.path.is_some() || f.transfer_path.is_some() {
                Vec::new()
            } else {
                f.bytes
            };
            PendingFileDto {
                path: f.path,
                transfer_path: f.transfer_path,
                delete_after_read: f.delete_after_read,
                retain_transfer_file: f.retain_transfer_file,
                insert_at_tab_index: f.insert_at_tab_index,
                name: f.name,
                bytes,
                target_current_window: f.target_current_window,
                source_kind: f.source_kind,
                drop_position: f.drop_position,
                tab_state_json: f.tab_state_json,
            }
        })
        .collect()
}

#[tauri::command]
fn app_minimize(window: WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
fn app_toggle_maximize(window: WebviewWindow) -> Result<(), String> {
    if window.is_maximized().unwrap_or(false) {
        window.unmaximize().map_err(|e| e.to_string())
    } else {
        window.maximize().map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn app_is_maximized(window: WebviewWindow) -> bool {
    window.is_maximized().unwrap_or(false)
}

#[tauri::command]
fn app_close(window: WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn app_start_dragging(window: WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

#[cfg(target_os = "windows")]
#[link(name = "user32")]
extern "system" {
    fn GetClipboardSequenceNumber() -> u32;
}

#[tauri::command]
fn get_clipboard_sequence_number() -> Option<u32> {
    #[cfg(target_os = "windows")]
    {
        Some(unsafe { GetClipboardSequenceNumber() })
    }
    #[cfg(not(target_os = "windows"))]
    {
        // TODO(linux): implement clipboard sequence number tracking for Linux (X11/Wayland)
        None
    }
}

const TITLEBAR_SCRIPT: &str = r#"
(function () {
  if (window.__HEZPDF_TITLEBAR_INIT__) return;
  window.__HEZPDF_TITLEBAR_INIT__ = true;

  function invokeCmd(cmd) {
    try {
      if (window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function') {
        return window.__TAURI_INTERNALS__.invoke(cmd);
      }
      if (window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function') {
        return window.__TAURI__.core.invoke(cmd);
      }
    } catch (e) {
      console.error('Titlebar command failed:', cmd, e);
    }
  }

  const MAXIMIZE_SVG = '<svg width="10" height="10" viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>';
  const RESTORE_SVG = '<svg width="10" height="10" viewBox="0 0 10 10"><path d="M2.5 3.5h5v5h-5z" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M3.5 3.5V1.5h5v5h-2" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>';

  function syncMaximizeIcon() {
    const btn = document.getElementById('hezpdf-win-max-btn');
    if (!btn) return;
    Promise.resolve(invokeCmd('app_is_maximized'))
      .then((isMax) => {
        if (isMax) {
          btn.innerHTML = RESTORE_SVG;
          btn.title = 'Restore Down';
        } else {
          btn.innerHTML = MAXIMIZE_SVG;
          btn.title = 'Maximize';
        }
      })
      .catch(() => {});
  }

  function mountCaptionButtons() {
    if (!document.body || document.getElementById('hezpdf-win-controls')) return;

    const style = document.createElement('style');
    style.textContent = `
      #hezpdf-win-controls {
        position: fixed;
        top: 0;
        right: 0;
        height: 32px;
        display: flex;
        align-items: stretch;
        z-index: 2147483647;
        user-select: none;
        -webkit-app-region: no-drag;
      }
      .hezpdf-win-btn {
        width: 46px;
        height: 32px;
        border: none;
        background: transparent;
        color: #e2e8f0;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background-color 0.12s ease, color 0.12s ease;
        padding: 0;
        margin: 0;
      }
      .hezpdf-win-btn:hover {
        background: rgba(255, 255, 255, 0.10);
        color: #ffffff;
      }
      .hezpdf-win-btn-close:hover {
        background: #e81123;
        color: #ffffff;
      }
      .hezpdf-win-btn-close.hezpdf-win-btn-disabled {
        opacity: 0.35;
        cursor: not-allowed;
      }
      .hezpdf-win-btn-close.hezpdf-win-btn-disabled:hover {
        background: transparent;
        color: #e2e8f0;
      }
      [data-hezpdf-titlebar="true"] {
        padding-right: 146px !important;
      }
    `;
    document.head.appendChild(style);

    const bar = document.createElement('div');
    bar.id = 'hezpdf-win-controls';
    bar.setAttribute('data-tauri-drag-region', 'false');

    const minBtn = document.createElement('button');
    minBtn.className = 'hezpdf-win-btn';
    minBtn.title = 'Minimize';
    minBtn.innerHTML = '<svg width="11" height="11" viewBox="0 0 11 11"><path d="M1 5.5h9" stroke="currentColor" stroke-width="1.2"/></svg>';
    minBtn.onclick = () => invokeCmd('app_minimize');

    const maxBtn = document.createElement('button');
    maxBtn.id = 'hezpdf-win-max-btn';
    maxBtn.className = 'hezpdf-win-btn';
    maxBtn.title = 'Maximize';
    maxBtn.innerHTML = MAXIMIZE_SVG;
    maxBtn.onclick = () => {
      Promise.resolve(invokeCmd('app_toggle_maximize')).finally(syncMaximizeIcon);
    };

    const closeBtn = document.createElement('button');
    closeBtn.className = 'hezpdf-win-btn hezpdf-win-btn-close';
    closeBtn.title = 'Close';
    closeBtn.innerHTML = '<svg width="11" height="11" viewBox="0 0 11 11"><path d="M1.5 1.5l8 8M9.5 1.5l-8 8" stroke="currentColor" stroke-width="1.25"/></svg>';
    closeBtn.onclick = () => {
      if (window.__HEZPDF_WINDOW_CLOSE_DISABLED__) return;
      invokeCmd('app_close');
    };

    bar.appendChild(minBtn);
    bar.appendChild(maxBtn);
    bar.appendChild(closeBtn);
    document.body.appendChild(bar);
    syncMaximizeIcon();
    syncCloseButtonState();
  }

  function syncCloseButtonState() {
    const closeBtn = document.querySelector('.hezpdf-win-btn-close');
    if (!closeBtn) return;
    const disabled = Boolean(window.__HEZPDF_WINDOW_CLOSE_DISABLED__);
    closeBtn.classList.toggle('hezpdf-win-btn-disabled', disabled);
    closeBtn.style.opacity = disabled ? '0.35' : '';
    closeBtn.style.cursor = disabled ? 'not-allowed' : '';
    closeBtn.title = disabled ? 'Close Print Studio first' : 'Close';
    closeBtn.setAttribute('aria-disabled', disabled ? 'true' : 'false');
  }

  window.__HEZPDF_SYNC_CLOSE_BUTTON__ = syncCloseButtonState;

  function isTopHeaderRect(rect) {
    return (
      rect.top <= 10 &&
      rect.width >= window.innerWidth * 0.8 &&
      rect.height >= 32 &&
      rect.height <= 76
    );
  }

  function findTopHeader() {
    const explicitTitlebar = document.querySelector('[data-hezpdf-titlebar="true"]');
    if (explicitTitlebar) {
      return explicitTitlebar;
    }

    const headers = Array.from(document.querySelectorAll('header'));
    for (const el of headers) {
      if (isTopHeaderRect(el.getBoundingClientRect())) {
        return el;
      }
    }

    const candidates = Array.from(
      document.querySelectorAll('body > div, #root > div, #root > div > div, nav, [role="banner"]')
    );
    let best = null;
    let bestTop = Infinity;
    for (const el of candidates) {
      if (el.id === 'hezpdf-win-controls') continue;
      const rect = el.getBoundingClientRect();
      if (isTopHeaderRect(rect) && rect.top < bestTop) {
        best = el;
        bestTop = rect.top;
      }
    }
    if (best) return best;

    const topElements = Array.from(document.querySelectorAll('button, [role="tab"], a, span, div'));
    for (const el of topElements) {
      if (el.closest('#hezpdf-win-controls')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.height === 0 || rect.width === 0 || rect.top < 0 || rect.top > 48) continue;
      let cur = el;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (cur.id !== 'hezpdf-win-controls' && isTopHeaderRect(cur.getBoundingClientRect())) {
          return cur;
        }
        cur = cur.parentElement;
      }
    }

    return null;
  }

  const INTERACTIVE_TITLEBAR_SELECTOR =
    'button, input, a, [role="tab"], [data-tauri-drag-region="false"]';

  function getEventElement(e) {
    if (!e || !e.target) return null;
    if (typeof e.target.closest === 'function') return e.target;
    if (e.target.parentElement && typeof e.target.parentElement.closest === 'function') {
      return e.target.parentElement;
    }
    return null;
  }

  function wireDelegatedTitlebarListeners() {
    if (document.__hezpdfTitlebarDelegated) return;
    document.__hezpdfTitlebarDelegated = true;

    document.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const target = getEventElement(e);
      if (!target) return;
      if (!target.closest('[data-hezpdf-titlebar="true"]')) return;
      if (target.closest(INTERACTIVE_TITLEBAR_SELECTOR)) return;
      invokeCmd('app_start_dragging');
    });

    document.addEventListener('dblclick', (e) => {
      const target = getEventElement(e);
      if (!target) return;
      if (!target.closest('[data-hezpdf-titlebar="true"]')) return;
      if (target.closest(INTERACTIVE_TITLEBAR_SELECTOR)) return;
      Promise.resolve(invokeCmd('app_toggle_maximize')).finally(syncMaximizeIcon);
    });
  }

  wireDelegatedTitlebarListeners();

  let cachedHeaderEl = null;

  function enhanceTopHeader() {
    const explicitTitlebar = document.querySelector('[data-hezpdf-titlebar="true"]');
    if (explicitTitlebar) {
      cachedHeaderEl = explicitTitlebar;
    } else if (!cachedHeaderEl || !cachedHeaderEl.isConnected) {
      cachedHeaderEl = findTopHeader();
    }
    const headerEl = cachedHeaderEl;
    if (!headerEl || headerEl === document.body) return;

    const h = Math.max(32, Math.min(44, Math.round(headerEl.getBoundingClientRect().height)));
    const hPx = h + 'px';
    const controls = document.getElementById('hezpdf-win-controls');
    if (controls && controls.style.height !== hPx) {
      controls.style.height = hPx;
      controls.querySelectorAll('.hezpdf-win-btn').forEach((btn) => {
        btn.style.height = hPx;
      });
    }

    if (headerEl.getAttribute('data-hezpdf-titlebar') === 'true') {
      return;
    }

    if (headerEl.style.paddingRight !== '146px') {
      headerEl.style.paddingRight = '146px';
    }
    if (!headerEl.hasAttribute('data-tauri-drag-region')) {
      headerEl.setAttribute('data-tauri-drag-region', '');
    }

    headerEl.querySelectorAll('button, input, a, [role="tab"]').forEach((el) => {
      if (el.getAttribute('data-tauri-drag-region') !== 'false') {
        el.setAttribute('data-tauri-drag-region', 'false');
      }
      if (el.style.webkitAppRegion !== 'no-drag') {
        el.style.webkitAppRegion = 'no-drag';
      }
    });

    if (!headerEl.__hezpdfDragWired) {
      headerEl.__hezpdfDragWired = true;
      headerEl.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        const target = getEventElement(e);
        const interactive = target ? target.closest(INTERACTIVE_TITLEBAR_SELECTOR) : null;
        if (!interactive) {
          invokeCmd('app_start_dragging');
        }
      });
      headerEl.addEventListener('dblclick', (e) => {
        const target = getEventElement(e);
        const interactive = target ? target.closest(INTERACTIVE_TITLEBAR_SELECTOR) : null;
        if (!interactive) {
          Promise.resolve(invokeCmd('app_toggle_maximize')).finally(syncMaximizeIcon);
        }
      });
    }
  }

  function tick() {
    mountCaptionButtons();
    enhanceTopHeader();
  }

  let tickTimer = null;
  function scheduleTick() {
    if (tickTimer !== null) {
      clearTimeout(tickTimer);
    }
    tickTimer = setTimeout(() => {
      tickTimer = null;
      tick();
    }, 150);
  }

  const observer = new MutationObserver(scheduleTick);
  if (document.documentElement) {
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }
  window.addEventListener('DOMContentLoaded', tick);
  window.addEventListener('load', tick);
  window.requestAnimationFrame(tick);
  window.addEventListener('resize', () => {
    syncMaximizeIcon();
    scheduleTick();
  });
})();
"#;

const DESKTOP_BRIDGE_SCRIPT: &str = r#"
(function () {
  if (window.__HEZPDF_DESKTOP__ && window.__HEZPDF_DESKTOP__.__fsWired) return;

  function tauriInvoke(cmd, args, options) {
    if (window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function') {
      return window.__TAURI_INTERNALS__.invoke(cmd, args, options);
    }
    return Promise.reject(new Error('Tauri internals invoke is unavailable'));
  }

  function basename(filePath) {
    const parts = String(filePath).split(/[\\/]/);
    return parts[parts.length - 1] || filePath;
  }

  async function readFileFromPath(path) {
    const buf = await tauriInvoke('desktop_read_file_bytes', { path });
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    return {
      path,
      name: basename(path),
      bytes,
    };
  }

  async function openFileDialog(options) {
    const opts = options || {};
    const paths = await tauriInvoke('desktop_open_file_dialog', {
      multiple: Boolean(opts.multiple),
      defaultDir: opts.defaultDir || null,
    });
    if (!Array.isArray(paths) || paths.length === 0) return null;

    return paths.map((p) => ({ path: p, name: basename(p) }));
  }

  async function saveFileInPlace(path, bytes) {
    const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    await tauriInvoke('desktop_write_file_bytes', payload, {
      headers: {
        'x-file-path': encodeURIComponent(path),
      },
    });
  }

  function uint8ArrayToBase64(bytes) {
    if (!bytes || bytes.length === 0) return '';
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const chunkSize = 0x8000;
    const chunks = [];
    for (let i = 0; i < u8.length; i += chunkSize) {
      const slice = u8.subarray(i, Math.min(i + chunkSize, u8.length));
      chunks.push(String.fromCharCode.apply(null, slice));
    }
    return btoa(chunks.join(''));
  }

  async function incrementalSavePdf(payload) {
    const opts = payload || {};
    const rawDonor = opts.donorPdfBytes;
    const donorPdfBytes = typeof rawDonor === 'string'
      ? rawDonor
      : (rawDonor ? uint8ArrayToBase64(rawDonor) : '');

    const res = await tauriInvoke('desktop_incremental_save_pdf', {
      filePath: String(opts.filePath || ''),
      expectedPageCount: Number(opts.expectedPageCount || 0),
      dirtyPageNumbers: Array.isArray(opts.dirtyPageNumbers) ? opts.dirtyPageNumbers : [],
      donorPageMap: Array.isArray(opts.donorPageMap) ? opts.donorPageMap : [],
      donorPdfBytes,
      hezProjectJson: String(opts.hezProjectJson || ''),
      clearAcroForm: Boolean(opts.clearAcroForm),
    });

    if (res && res.ok) {
      return {
        ok: true,
        bytesAppended: Number(res.bytesAppended || 0),
        elapsedMs: Number(res.elapsedMs || 0),
      };
    }
    return {
      ok: false,
      fallbackReason: (res && res.fallbackReason) ? String(res.fallbackReason) : 'unknown-error',
    };
  }

  async function rotatePdfPagesNative(bytes, pageNumbers, deltaDegrees) {
    const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    const list = Array.isArray(pageNumbers) ? pageNumbers : [];
    const res = await tauriInvoke('desktop_rotate_pdf_pages', payload, {
      headers: {
        'x-page-numbers': list.join(','),
        'x-delta-degrees': String(deltaDegrees),
      },
    });
    return res instanceof Uint8Array ? res : new Uint8Array(res);
  }

  async function deletePdfPagesNative(bytes, pageNumbers) {
    const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    const list = Array.isArray(pageNumbers) ? pageNumbers : [];
    const res = await tauriInvoke('desktop_delete_pdf_pages', payload, {
      headers: {
        'x-page-numbers': list.join(','),
      },
    });
    return res instanceof Uint8Array ? res : new Uint8Array(res);
  }

  async function reorderPdfPagesNative(bytes, newOrderOldPages) {
    const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    const list = Array.isArray(newOrderOldPages) ? newOrderOldPages : [];
    const res = await tauriInvoke('desktop_reorder_pdf_pages', payload, {
      headers: {
        'x-new-order': list.join(','),
      },
    });
    return res instanceof Uint8Array ? res : new Uint8Array(res);
  }

  async function structuralRotateDoc(params) {
    const p = params || {};
    return await tauriInvoke('desktop_structural_rotate_doc', {
      docKey: String(p.docKey),
      nextRevision: Number(p.nextRevision) >>> 0,
      undoSnapshotKey: p.undoSnapshotKey != null ? String(p.undoSnapshotKey) : null,
      pageNumbers: Array.isArray(p.pageNumbers) ? p.pageNumbers.map((n) => Number(n) >>> 0) : [],
      deltaDegrees: Math.trunc(Number(p.deltaDegrees) || 0),
    });
  }

  async function structuralDeleteDoc(params) {
    const p = params || {};
    return await tauriInvoke('desktop_structural_delete_doc', {
      docKey: String(p.docKey),
      nextRevision: Number(p.nextRevision) >>> 0,
      undoSnapshotKey: p.undoSnapshotKey != null ? String(p.undoSnapshotKey) : null,
      pageNumbers: Array.isArray(p.pageNumbers) ? p.pageNumbers.map((n) => Number(n) >>> 0) : [],
    });
  }

  async function structuralReorderDoc(params) {
    const p = params || {};
    return await tauriInvoke('desktop_structural_reorder_doc', {
      docKey: String(p.docKey),
      nextRevision: Number(p.nextRevision) >>> 0,
      undoSnapshotKey: p.undoSnapshotKey != null ? String(p.undoSnapshotKey) : null,
      newOrder: Array.isArray(p.newOrder) ? p.newOrder.map((n) => Number(n) >>> 0) : [],
    });
  }

  async function structuralRestoreSnapshot(params) {
    const p = params || {};
    return await tauriInvoke('desktop_structural_restore_snapshot', {
      docKey: String(p.docKey),
      nextRevision: Number(p.nextRevision) >>> 0,
      restoreSnapshotKey: String(p.restoreSnapshotKey),
      saveCurrentAsKey: p.saveCurrentAsKey != null ? String(p.saveCurrentAsKey) : null,
    });
  }

  async function structuralGetDocBytes(docKey) {
    const res = await tauriInvoke('desktop_structural_get_doc_bytes', {
      docKey: String(docKey),
    });
    return res instanceof Uint8Array ? res : new Uint8Array(res);
  }

  async function structuralDeleteSnapshots(snapshotKeys) {
    const list = Array.isArray(snapshotKeys) ? snapshotKeys.map(String) : [];
    await tauriInvoke('desktop_structural_delete_snapshots', {
      snapshotKeys: list,
    });
  }

  async function structuralExtractDoc(params) {
    const p = params || {};
    const res = await tauriInvoke('desktop_structural_extract_doc', {
      docKey: String(p.docKey),
      pageNumbers: Array.isArray(p.pageNumbers) ? p.pageNumbers.map((n) => Number(n) >>> 0) : [],
    });
    return res instanceof Uint8Array ? res : new Uint8Array(res);
  }

  async function structuralInsertBlankDoc(params) {
    const p = params || {};
    return await tauriInvoke('desktop_structural_insert_blank_doc', {
      docKey: String(p.docKey),
      nextRevision: Number(p.nextRevision) >>> 0,
      undoSnapshotKey: p.undoSnapshotKey != null ? String(p.undoSnapshotKey) : null,
      insertAtPage: Number(p.insertAtPage) >>> 0,
      widthPt: Number(p.widthPt),
      heightPt: Number(p.heightPt),
    });
  }

  async function structuralInsertDoc(params) {
    const p = params || {};
    const rawList = Array.isArray(p.pdfBuffers) ? p.pdfBuffers : [];
    const buffers = rawList.map((b) => (b instanceof Uint8Array ? b : new Uint8Array(b || [])));
    let totalSize = 4;
    for (const buf of buffers) {
      totalSize += 4 + buf.byteLength;
    }
    const packed = new Uint8Array(totalSize);
    const view = new DataView(packed.buffer);
    let offset = 0;
    view.setUint32(offset, buffers.length >>> 0, true);
    offset += 4;
    for (const buf of buffers) {
      view.setUint32(offset, buf.byteLength >>> 0, true);
      offset += 4;
      packed.set(buf, offset);
      offset += buf.byteLength;
    }
    const headers = {
      'x-doc-key': encodeURIComponent(String(p.docKey)),
      'x-next-revision': String(Number(p.nextRevision) >>> 0),
      'x-insert-at-page': String(Number(p.insertAtPage) >>> 0),
    };
    if (p.undoSnapshotKey != null && String(p.undoSnapshotKey).length > 0) {
      headers['x-undo-snapshot-key'] = encodeURIComponent(String(p.undoSnapshotKey));
    }
    return await tauriInvoke('desktop_structural_insert_doc', packed, { headers });
  }

  async function structuralBatchExportToDir(params) {
    const p = params || {};
    const rawEntries = Array.isArray(p.entries) ? p.entries : [];
    const entries = rawEntries.map((e) => ({
      fileName: String(e && e.fileName != null ? e.fileName : ''),
      pages: Array.isArray(e && e.pages) ? e.pages.map((n) => Number(n) >>> 0) : [],
    }));
    return await tauriInvoke('desktop_structural_batch_export_to_dir', {
      docKey: String(p.docKey),
      outputDir: String(p.outputDir),
      entries,
    });
  }

  async function saveFileAsDialog(options) {
    const opts = options || {};
    const chosenPath = await tauriInvoke('desktop_save_file_as_dialog', {
      defaultName: opts.defaultName,
      defaultDir: opts.defaultDir || null,
    });
    if (!chosenPath) return null;

    await saveFileInPlace(chosenPath, opts.bytes);
    return {
      path: chosenPath,
      name: basename(chosenPath),
    };
  }

  async function pickSavePathDialog(options) {
    const opts = options || {};
    const picked = await tauriInvoke('desktop_pick_save_path_dialog', {
      defaultName: typeof opts.defaultName === 'string' ? opts.defaultName : '',
      defaultDir: opts.defaultDir || null,
    });
    return picked || null;
  }

  async function pickFolderDialog(options) {
    const opts = options || {};
    return await tauriInvoke('desktop_pick_folder_dialog', {
      defaultDir: opts.defaultDir || null,
      title: opts.title || null,
    });
  }

  async function writeFilesToFolder(folderPath, files) {
    if (!Array.isArray(files) || files.length === 0) return;
    const trimmed = String(folderPath).replace(/[\\/]+$/, '');
    const sep = trimmed.includes('\\') || /^[a-zA-Z]:$/.test(trimmed) ? '\\' : '/';
    for (const file of files) {
      const targetPath = trimmed + sep + file.name;
      await saveFileInPlace(targetPath, file.bytes);
    }
  }

  async function revealInExplorer(path) {
    await tauriInvoke('desktop_reveal_in_explorer', { path });
  }

  async function openExternalUrl(url) {
    await tauriInvoke('desktop_open_external_url', { url: String(url || '') });
  }

  async function renameFile(oldPath, newPath) {
    await tauriInvoke('desktop_rename_file', { oldPath, newPath });
  }

  async function listPrinters() {
    return await tauriInvoke('desktop_list_printers');
  }

  async function openPrinterProperties(printerName) {
    await tauriInvoke('desktop_open_printer_properties', { printerName });
  }

  async function printPdfNative(payload) {
    const p = payload || {};
    const pdfBytes = p.pdfBytes instanceof Uint8Array ? p.pdfBytes : new Uint8Array(p.pdfBytes || []);
    const meta = {
      jobName: p.jobName || '',
      printerName: p.printerName || '',
      copies: Number(p.copies) || 1,
      collate: Boolean(p.collate),
      duplex: p.duplex || 'none',
      paperTray: p.paperTray || undefined,
      paperWidthIn: Number(p.paperWidthIn) || 0,
      paperHeightIn: Number(p.paperHeightIn) || 0,
      landscape: Boolean(p.landscape),
      printAsImage: Boolean(p.printAsImage),
      printAsImageDpi: Number(p.printAsImageDpi) || 300,
      choosePaperSourceByPdfSize: Boolean(p.choosePaperSourceByPdfSize),
      autoRotate: p.autoRotate !== undefined ? Boolean(p.autoRotate) : true,
      trueBlackScannedText: Boolean(p.trueBlackScannedText),
      trueBlackIncludeBlueprints: Boolean(p.trueBlackIncludeBlueprints),
    };
    return await tauriInvoke('desktop_print_pdf_native', pdfBytes, {
      headers: {
        'x-print-payload': encodeURIComponent(JSON.stringify(meta)),
      },
    });
  }

  async function cancelPrintPdfNative() {
    return await tauriInvoke('desktop_cancel_print_native');
  }

  async function flattenNativeAnnotsForPrint(pdfBytes) {
    const bytes = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes || []);
    const buf = await tauriInvoke('desktop_flatten_native_annots_for_print', bytes);
    if (buf instanceof ArrayBuffer) return new Uint8Array(buf);
    return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  }

  async function flatEditExtractEmbeddedFont(docKey, pageIndex, objectPath) {
    const buf = await tauriInvoke('desktop_flat_edit_extract_embedded_font', {
      docKey: String(docKey || ''),
      pageIndex: Number(pageIndex) || 0,
      objectPath: Array.isArray(objectPath) ? objectPath.map((n) => Number(n) || 0) : [],
    });
    const u8 =
      buf instanceof Uint8Array
        ? buf
        : buf instanceof ArrayBuffer
        ? new Uint8Array(buf)
        : Array.isArray(buf)
        ? new Uint8Array(buf)
        : new Uint8Array(0);
    return u8.byteLength > 0 ? u8 : null;
  }

  async function inspectPrintScanPages(params) {
    const p = params || {};
    return await tauriInvoke('desktop_inspect_print_scan_pages', {
      docKey: String(p.docKey || ''),
      revision: Number(p.revision) || 0,
    });
  }

  function onPrintProgress(cb) {
    if (typeof cb !== 'function') {
      return function () {};
    }
    let disposed = false;
    let unlistenFn = null;
    const tauriEvent = window.__TAURI__ && window.__TAURI__.event;
    if (tauriEvent && typeof tauriEvent.listen === 'function') {
      Promise.resolve(
        tauriEvent.listen('hezpdf://print-progress', function (e) {
          if (disposed || !e) return;
          try {
            cb(e.payload);
          } catch (err) {
            console.error('Error in onPrintProgress listener:', err);
          }
        })
      )
        .then(function (fn) {
          if (disposed) {
            if (typeof fn === 'function') fn();
          } else {
            unlistenFn = fn;
          }
        })
        .catch(function (err) {
          console.error('Failed to attach hezpdf://print-progress listener:', err);
        });
    } else if (
      window.__TAURI_INTERNALS__ &&
      typeof window.__TAURI_INTERNALS__.invoke === 'function' &&
      typeof window.__TAURI_INTERNALS__.transformCallback === 'function'
    ) {
      const handlerId = window.__TAURI_INTERNALS__.transformCallback(function (e) {
        if (disposed || !e) return;
        try {
          cb(e.payload);
        } catch (err) {
          console.error('Error in onPrintProgress listener:', err);
        }
      });
      window.__TAURI_INTERNALS__
        .invoke('plugin:event|listen', {
          event: 'hezpdf://print-progress',
          target: { kind: 'Any' },
          handler: handlerId,
        })
        .then(function (eventId) {
          const fn = function () {
            window.__TAURI_INTERNALS__
              .invoke('plugin:event|unlisten', {
                event: 'hezpdf://print-progress',
                eventId: eventId,
              })
              .catch(function () {});
          };
          if (disposed) {
            fn();
          } else {
            unlistenFn = fn;
          }
        })
        .catch(function (err) {
          console.error('Failed to attach hezpdf://print-progress listener:', err);
        });
    }
    return function unlisten() {
      if (disposed) return;
      disposed = true;
      if (typeof unlistenFn === 'function') {
        const fn = unlistenFn;
        unlistenFn = null;
        fn();
      }
    };
  }

  function uint8ToBase64(bytes) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (arr.length === 0) return '';
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < arr.length; i += chunkSize) {
      const sub = arr.subarray(i, Math.min(i + chunkSize, arr.length));
      binary += String.fromCharCode.apply(null, sub);
    }
    return btoa(binary);
  }

  function base64ToUint8(b64) {
    if (!b64) return new Uint8Array(0);
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }

  function normalizeIncomingFiles(rawFiles) {
    if (!Array.isArray(rawFiles)) return [];
    const normalized = [];
    for (const item of rawFiles) {
      if (!item) continue;
      const path = typeof item.path === 'string' ? item.path : '';
      let bytes;
      if (item.bytes instanceof Uint8Array) {
        bytes = item.bytes;
      } else if (item.bytes instanceof ArrayBuffer) {
        bytes = new Uint8Array(item.bytes);
      } else if (Array.isArray(item.bytes)) {
        bytes = new Uint8Array(item.bytes);
      } else if (typeof item.bytesBase64 === 'string') {
        bytes = base64ToUint8(item.bytesBase64);
      } else if (typeof item.bytes_base64 === 'string') {
        bytes = base64ToUint8(item.bytes_base64);
      } else {
        bytes = path ? undefined : new Uint8Array(0);
      }
      const name = item.name || (path ? basename(path) : 'document.pdf');
      const entry = { path, name, bytes };
      if (typeof item.transferPath === 'string' && item.transferPath.trim()) {
        entry.transferPath = item.transferPath;
      }
      if (typeof item.retainTransferFile === 'boolean') {
        entry.retainTransferFile = item.retainTransferFile;
      }
      if (typeof item.insertAtTabIndex === 'number' && Number.isFinite(item.insertAtTabIndex)) {
        entry.insertAtTabIndex = item.insertAtTabIndex;
      }
      if (typeof item.tabStateJson === 'string') {
        entry.tabStateJson = item.tabStateJson;
      }
      normalized.push(entry);
    }
    return normalized;
  }

  function setHasUnsavedChanges(hasUnsaved) {
    tauriInvoke('desktop_set_has_unsaved_changes', {
      hasUnsaved: Boolean(hasUnsaved),
    }).catch((err) => {
      console.error('Failed to update unsaved changes state:', err);
    });
  }

  function setWindowCloseDisabled(disabled) {
    window.__HEZPDF_WINDOW_CLOSE_DISABLED__ = Boolean(disabled);
    if (typeof window.__HEZPDF_SYNC_CLOSE_BUTTON__ === 'function') {
      window.__HEZPDF_SYNC_CLOSE_BUTTON__();
    } else {
      const closeBtn = document.querySelector('.hezpdf-win-btn-close');
      if (closeBtn) {
        const isDisabled = Boolean(disabled);
        closeBtn.classList.toggle('hezpdf-win-btn-disabled', isDisabled);
        closeBtn.style.opacity = isDisabled ? '0.35' : '';
        closeBtn.style.cursor = isDisabled ? 'not-allowed' : '';
        closeBtn.title = isDisabled ? 'Close Print Studio first' : 'Close';
        closeBtn.setAttribute('aria-disabled', isDisabled ? 'true' : 'false');
      }
    }
  }

  async function forceCloseWindow() {
    await tauriInvoke('desktop_force_close');
  }

  function onCloseRequested(cb) {
    if (typeof cb !== 'function') {
      return function () {};
    }
    window.__HEZPDF_CLOSE_HANDLER__ = cb;
    return function unsubscribe() {
      if (window.__HEZPDF_CLOSE_HANDLER__ === cb) {
        window.__HEZPDF_CLOSE_HANDLER__ = null;
      }
    };
  }

  async function openNewBlankWindow(options) {
    await tauriInvoke('desktop_open_new_blank_window', {
      dropAtCursor: Boolean(options && options.dropAtCursor),
    });
  }

  async function stageTransferFile(fileName, bytes) {
    const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    return await tauriInvoke('desktop_stage_transfer_file', payload, {
      headers: {
        'x-file-name': encodeURIComponent(String(fileName || 'document.pdf')),
      },
    });
  }

  async function openFilesInNewWindow(files, options) {
    if (!Array.isArray(files) || files.length === 0) return false;
    const payload = [];
    for (const file of files) {
      const rawPath = file && typeof file.path === 'string' && file.path.trim() ? file.path : null;
      const name = (file && file.name) || (rawPath ? basename(rawPath) : 'document.pdf');
      const hasBytes = Boolean(
        file &&
        (file.bytes instanceof Uint8Array ||
          file.bytes instanceof ArrayBuffer ||
          Array.isArray(file.bytes))
      );
      const isDirtyOrInMemory =
        !rawPath || Boolean(file && (file.isDirty || file.dirty || file.useBytes));
      const tabStateJson =
        file && typeof file.tabStateJson === 'string' ? file.tabStateJson : null;

      if (isDirtyOrInMemory && hasBytes) {
        const transferPath = await stageTransferFile(name, file.bytes);
        payload.push({
          name,
          path: rawPath,
          transferPath,
          tabStateJson,
        });
      } else {
        payload.push({
          name,
          path: rawPath,
          transferPath: null,
          tabStateJson,
        });
      }
    }
    return await tauriInvoke('desktop_open_files_in_new_window', {
      files: payload,
      dropAtCursor: Boolean(options && options.dropAtCursor),
    });
  }

  const openFileListeners = [];
  let bufferedOpenFileDeliveries = [];
  let flushPendingFilesInFlight = false;
  let flushPendingFilesQueued = false;

  function deliverOpenFiles(rawFiles, opts) {
    const normalized = normalizeIncomingFiles(rawFiles);
    if (normalized.length === 0) return;
    if (openFileListeners.length === 0) {
      bufferedOpenFileDeliveries.push({ files: normalized, opts });
      return;
    }
    const listenersSnapshot = openFileListeners.slice();
    for (const listener of listenersSnapshot) {
      try {
        listener(normalized, opts);
      } catch (err) {
        console.error('Error in onOpenFileRequest listener:', err);
      }
    }
  }

  window.__HEZPDF_DELIVER_OPEN_FILES__ = deliverOpenFiles;

  function toCssDropCoords(pos) {
    if (!pos || typeof pos.x !== 'number' || typeof pos.y !== 'number') return undefined;
    if (pos.physW > 0 && pos.physH > 0 && window.innerWidth > 0 && window.innerHeight > 0) {
      return {
        x: (pos.x / pos.physW) * window.innerWidth,
        y: (pos.y / pos.physH) * window.innerHeight,
      };
    }
    const dpr = (window.devicePixelRatio && window.devicePixelRatio > 0)
      ? window.devicePixelRatio
      : (pos.scale || 1);
    return { x: pos.x / dpr, y: pos.y / dpr };
  }

  function flushPendingFiles() {
    if (flushPendingFilesInFlight) {
      flushPendingFilesQueued = true;
      return;
    }
    flushPendingFilesInFlight = true;
    tauriInvoke('desktop_take_pending_open_files')
      .then(async (pending) => {
        if (!Array.isArray(pending) || pending.length === 0) return;

        const resolvedItems = [];
        for (const item of pending) {
          if (!item) continue;
          const transferPath =
            typeof item.transferPath === 'string' && item.transferPath.trim()
              ? item.transferPath
              : '';
          let path = typeof item.path === 'string' ? item.path : '';
          const name = item.name || (path ? basename(path) : 'document.pdf');
          let bytes;

          if (transferPath) {
            try {
              const staged = await readFileFromPath(transferPath);
              bytes = staged.bytes;
            } catch (err) {
              console.error('Failed to read staged transfer file:', transferPath, err);
              continue;
            } finally {
              if (item.deleteAfterRead !== false && item.retainTransferFile !== true) {
                tauriInvoke('desktop_delete_transfer_file', { path: transferPath }).catch((err) => {
                  console.error('Failed to delete transfer file:', err);
                });
              }
            }
          } else {
            bytes =
              item.bytes instanceof Uint8Array
                ? item.bytes
                : item.bytes instanceof ArrayBuffer
                  ? new Uint8Array(item.bytes)
                  : Array.isArray(item.bytes)
                    ? new Uint8Array(item.bytes)
                    : undefined;

            if (path && (!bytes || bytes.length === 0)) {
              bytes = undefined;
            } else if (!path && !bytes) {
              bytes = new Uint8Array(0);
            }
          }

          resolvedItems.push({
            path,
            name,
            bytes,
            transferPath: transferPath || undefined,
            retainTransferFile: typeof item.retainTransferFile === 'boolean' ? item.retainTransferFile : undefined,
            insertAtTabIndex: typeof item.insertAtTabIndex === 'number' ? item.insertAtTabIndex : undefined,
            tabStateJson: typeof item.tabStateJson === 'string' ? item.tabStateJson : undefined,
            targetCurrentWindow: Boolean(item.targetCurrentWindow),
            sourceKind: item.sourceKind || 'os',
            dropPosition: toCssDropCoords(item.dropPosition),
          });
        }

        let currentBatch = [];
        let currentTarget = null;
        let currentSourceKind = null;
        let currentDropPosition = undefined;

        function dropPositionsEqual(a, b) {
          if (!a && !b) return true;
          if (!a || !b) return false;
          return a.x === b.x && a.y === b.y;
        }

        function emitBatch() {
          if (currentBatch.length === 0) return;
          window.__HEZPDF_DELIVER_OPEN_FILES__(currentBatch, {
            targetCurrentWindow: Boolean(currentTarget),
            sourceKind: currentSourceKind || 'os',
            dropPosition: currentDropPosition || undefined,
          });
          currentBatch = [];
        }

        for (const item of resolvedItems) {
          if (!item) continue;
          const targetCurrent = item.targetCurrentWindow;
          const sourceKind = item.sourceKind;
          const dropPosition = item.dropPosition;

          if (
            (currentTarget !== null && currentTarget !== targetCurrent) ||
            (currentSourceKind !== null && currentSourceKind !== sourceKind) ||
            (currentBatch.length > 0 && !dropPositionsEqual(currentDropPosition, dropPosition))
          ) {
            emitBatch();
          }
          currentTarget = targetCurrent;
          currentSourceKind = sourceKind;
          currentDropPosition = dropPosition;
          const batchEntry = { path: item.path, name: item.name, bytes: item.bytes };
          if (item.transferPath) batchEntry.transferPath = item.transferPath;
          if (typeof item.retainTransferFile === 'boolean') batchEntry.retainTransferFile = item.retainTransferFile;
          if (typeof item.insertAtTabIndex === 'number') batchEntry.insertAtTabIndex = item.insertAtTabIndex;
          if (typeof item.tabStateJson === 'string') batchEntry.tabStateJson = item.tabStateJson;
          currentBatch.push(batchEntry);
        }
        emitBatch();
      })
      .catch((err) => {
        console.error('Failed to take pending open files:', err);
      })
      .finally(() => {
        flushPendingFilesInFlight = false;
        if (flushPendingFilesQueued) {
          flushPendingFilesQueued = false;
          flushPendingFiles();
        }
      });
  }

  window.__HEZPDF_FLUSH_PENDING_FILES__ = flushPendingFiles;

  function onOpenFileRequest(cb) {
    if (typeof cb !== 'function') {
      return function () {};
    }
    openFileListeners.push(cb);

    if (bufferedOpenFileDeliveries.length > 0) {
      const toFlush = bufferedOpenFileDeliveries;
      bufferedOpenFileDeliveries = [];
      for (const delivery of toFlush) {
        try {
          cb(delivery.files, delivery.opts);
        } catch (err) {
          console.error('Error flushing buffered open files:', err);
        }
      }
    }

    flushPendingFiles();

    return function unsubscribe() {
      const idx = openFileListeners.indexOf(cb);
      if (idx !== -1) {
        openFileListeners.splice(idx, 1);
      }
    };
  }

  const nativeDragListeners = [];

  window.__HEZPDF_NATIVE_DRAG_EVENT__ = function dispatchNativeDragEvent(event) {
    let dispatchedEvent = event;
    if (event && (event.type === 'enter' || event.type === 'over')) {
      const coords = toCssDropCoords(event);
      if (coords) {
        dispatchedEvent = Object.assign({}, event, { x: coords.x, y: coords.y });
      }
    }
    const listenersSnapshot = nativeDragListeners.slice();
    for (const listener of listenersSnapshot) {
      try {
        listener(dispatchedEvent);
      } catch (err) {
        console.error('Error in onNativeFileDrag listener:', err);
      }
    }
  };

  function onNativeFileDrag(cb) {
    if (typeof cb !== 'function') {
      return function () {};
    }
    nativeDragListeners.push(cb);
    return function unsubscribe() {
      const idx = nativeDragListeners.indexOf(cb);
      if (idx !== -1) {
        nativeDragListeners.splice(idx, 1);
      }
    };
  }

  const rawDropListeners = [];

  window.__HEZPDF_RAW_DROP_EVENT__ = function dispatchRawDropEvent(items) {
    const list = Array.isArray(items) ? items : [];
    const listenersSnapshot = rawDropListeners.slice();
    for (const listener of listenersSnapshot) {
      try {
        if (listener(list) === true) {
          return true;
        }
      } catch (err) {
        console.error('Error in onDesktopRawDrop listener:', err);
      }
    }
    return false;
  };

  function onDesktopRawDrop(cb) {
    if (typeof cb !== 'function') {
      return function () {};
    }
    rawDropListeners.push(cb);
    return function unsubscribe() {
      const idx = rawDropListeners.indexOf(cb);
      if (idx !== -1) {
        rawDropListeners.splice(idx, 1);
      }
    };
  }

  async function writeTempEmailFile(fileName, bytes) {
    const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    return await tauriInvoke('desktop_write_temp_email_file', payload, {
      headers: {
        'x-file-name': encodeURIComponent(String(fileName || 'document.pdf')),
      },
    });
  }

  async function clearTempEmailDir() {
    await tauriInvoke('desktop_clear_temp_email_dir');
  }

  async function copyFilesToClipboard(paths) {
    const list = Array.isArray(paths) ? paths.map(String) : [];
    await tauriInvoke('desktop_copy_files_to_clipboard', { paths: list });
  }

  async function startFileDrag(paths) {
    const list = Array.isArray(paths) ? paths.map(String) : [];
    await tauriInvoke('desktop_start_file_drag', { paths: list });
  }

  async function pickAnyFilesDialog(options) {
    const opts = options || {};
    const files = await tauriInvoke('desktop_pick_any_files_dialog', {
      defaultDir: opts.defaultDir || null,
    });
    return Array.isArray(files) ? files : [];
  }

  function reportOpenFiles(paths) {
    const list = Array.isArray(paths) ? paths.map(String) : [];
    return tauriInvoke('desktop_report_open_files', { paths: list }).catch((err) => {
      console.error('Failed to report open files:', err);
    });
  }

  const openElsewhereListeners = [];
  let lastOpenElsewherePaths = [];

  window.__HEZPDF_OPEN_ELSEWHERE_EVENT__ = function dispatchOpenElsewhereEvent(paths) {
    const list = Array.isArray(paths) ? paths : [];
    lastOpenElsewherePaths = list;
    const listenersSnapshot = openElsewhereListeners.slice();
    for (const listener of listenersSnapshot) {
      try {
        listener(list);
      } catch (err) {
        console.error('Error in onOpenFilesElsewhereChanged listener:', err);
      }
    }
  };

  function onOpenFilesElsewhereChanged(cb) {
    if (typeof cb !== 'function') {
      return function () {};
    }
    openElsewhereListeners.push(cb);
    if (lastOpenElsewherePaths.length > 0) {
      try {
        cb(lastOpenElsewherePaths);
      } catch (err) {
        console.error('Error in onOpenFilesElsewhereChanged listener:', err);
      }
    }
    return function unsubscribe() {
      const idx = openElsewhereListeners.indexOf(cb);
      if (idx !== -1) {
        openElsewhereListeners.splice(idx, 1);
      }
    };
  }

  async function getRenderEngineStatus() {
    return await tauriInvoke('desktop_get_render_engine_status');
  }

  async function renderRegisterDocPath(docKey, revision, path) {
    await tauriInvoke('desktop_render_register_doc_path', {
      docKey: String(docKey),
      revision: Number(revision) >>> 0,
      path: String(path),
    });
  }

  async function renderRegisterDocBytes(docKey, revision, bytes) {
    const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    await tauriInvoke('desktop_render_register_doc_bytes', payload, {
      headers: {
        'x-doc-key': encodeURIComponent(String(docKey)),
        'x-doc-revision': String(Number(revision) >>> 0),
      },
    });
  }

  async function renderUnregisterDoc(docKey) {
    await tauriInvoke('desktop_render_unregister_doc', {
      docKey: String(docKey),
    });
  }

  async function renderPageRgba(params) {
    const p = params || {};
    const buf = await tauriInvoke('desktop_render_page_rgba', {
      docKey: String(p.docKey),
      revision: Number(p.revision) >>> 0,
      pageIndex: Number(p.pageIndex) >>> 0,
      widthPx: Number(p.widthPx) >>> 0,
      heightPx: Number(p.heightPx) >>> 0,
      clipX: p.clipX != null ? Math.trunc(Number(p.clipX)) : null,
      clipY: p.clipY != null ? Math.trunc(Number(p.clipY)) : null,
      clipW: p.clipW != null ? (Number(p.clipW) >>> 0) : null,
      clipH: p.clipH != null ? (Number(p.clipH) >>> 0) : null,
      tier: String(p.tier || 'fg'),
      printing: Boolean(p.printing),
    });
    if (buf instanceof ArrayBuffer) return buf;
    return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  }

  async function prefetchPageRegion(params) {
    const p = params || {};
    await tauriInvoke('desktop_render_prefetch_region', {
      docKey: String(p.docKey),
      revision: Number(p.revision) >>> 0,
      pageIndex: Number(p.pageIndex) >>> 0,
      widthPx: Number(p.widthPx) >>> 0,
      heightPx: Number(p.heightPx) >>> 0,
      clipX: p.clipX != null ? Math.trunc(Number(p.clipX)) : null,
      clipY: p.clipY != null ? Math.trunc(Number(p.clipY)) : null,
      clipW: p.clipW != null ? (Number(p.clipW) >>> 0) : null,
      clipH: p.clipH != null ? (Number(p.clipH) >>> 0) : null,
    });
  }

  async function cancelRenderPrefetch(docKey) {
    await tauriInvoke('desktop_render_cancel_prefetch', {
      docKey: String(docKey),
    });
  }

  async function setRenderCacheBudgetMb(mb) {
    await tauriInvoke('desktop_render_set_cache_budget_mb', {
      budgetMb: Number(mb) >>> 0,
    });
  }

  async function openPdfDiskFast(docKey, revision, path) {
    return await tauriInvoke('desktop_open_pdf_fast', {
      docKey: String(docKey),
      revision: Number(revision) >>> 0,
      path: String(path),
    });
  }

  async function extractHezProjectFast(docKey, cleanRevision, path) {
    return await tauriInvoke('desktop_extract_hez_project_fast', {
      docKey: String(docKey),
      cleanRevision: Number(cleanRevision) >>> 0,
      path: String(path),
    });
  }

  async function renderPagePreviewJpeg(params) {
    const p = params || {};
    const buf = await tauriInvoke('desktop_render_page_preview_jpeg', {
      docKey: String(p.docKey),
      revision: Number(p.revision) >>> 0,
      pageIndex: Number(p.pageIndex) >>> 0,
      widthPx: Number(p.widthPx) >>> 0,
      heightPx: Number(p.heightPx) >>> 0,
    });
    if (buf instanceof ArrayBuffer) return buf;
    return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  }

  async function renderPageWebp(params) {
    const p = params || {};
    const buf = await tauriInvoke('desktop_render_page_webp', {
      docKey: String(p.docKey),
      revision: Number(p.revision) >>> 0,
      pageIndex: Number(p.pageIndex) >>> 0,
      widthPx: Number(p.widthPx) >>> 0,
      heightPx: Number(p.heightPx) >>> 0,
    });
    if (buf instanceof ArrayBuffer) return buf;
    return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  }

  async function extractPageText(params) {
    const p = params || {};
    return await tauriInvoke('desktop_extract_page_text', {
      docKey: String(p.docKey),
      revision: Number(p.revision) >>> 0,
      pageIndex: Number(p.pageIndex) >>> 0,
    });
  }

  async function extractPageVectorLines(params) {
    const p = params || {};
    return await tauriInvoke('desktop_extract_page_vector_lines', {
      docKey: String(p.docKey),
      revision: Number(p.revision) >>> 0,
      pageIndex: Number(p.pageIndex) >>> 0,
      priority: p.priority != null ? String(p.priority) : null,
    });
  }

  async function extractPageLinks(params) {
    const p = params || {};
    return await tauriInvoke('desktop_extract_page_links', {
      docKey: String(p.docKey),
      revision: Number(p.revision) >>> 0,
      pageIndex: Number(p.pageIndex) >>> 0,
    });
  }

  async function extractTitleBlockTextBatch(params) {
    const p = params || {};
    const rawIndices = Array.isArray(p.pageIndices) ? p.pageIndices : [];
    return await tauriInvoke('desktop_extract_title_block_text_batch', {
      docKey: String(p.docKey),
      revision: Number(p.revision) >>> 0,
      pageIndices: rawIndices.map((idx) => Number(idx) >>> 0),
    });
  }

  async function getDocOutlineAndLabels(params) {
    const p = params || {};
    return await tauriInvoke('desktop_get_doc_outline_and_labels', {
      docKey: String(p.docKey),
      revision: Number(p.revision) >>> 0,
    });
  }

  async function prewarmSearchIndex(params, maybeRevision) {
    const isObj = params && typeof params === 'object';
    const docKey = isObj ? params.docKey : params;
    const revision = isObj ? params.revision : maybeRevision;
    return await tauriInvoke('desktop_prewarm_search_index', {
      docKey: String(docKey),
      revision: Number(revision) >>> 0,
    });
  }

  async function searchDocument(params) {
    const p = params || {};
    return await tauriInvoke('desktop_search_document', {
      docKey: String(p.docKey),
      revision: Number(p.revision) >>> 0,
      query: String(p.query ?? ''),
      caseSensitive: Boolean(p.caseSensitive),
    });
  }

  async function ocrRgbaNative(params) {
    const p = params || {};
    let rgba;
    if (p.rgba instanceof Uint8Array) {
      rgba = p.rgba;
    } else if (p.rgba instanceof Uint8ClampedArray) {
      rgba = new Uint8Array(p.rgba.buffer, p.rgba.byteOffset, p.rgba.byteLength);
    } else if (p.rgba instanceof ArrayBuffer) {
      rgba = new Uint8Array(p.rgba);
    } else {
      rgba = new Uint8Array(p.rgba || []);
    }
    const meta = {
      width: Number(p.width) >>> 0,
      height: Number(p.height) >>> 0,
      languageTag: typeof p.languageTag === 'string' && p.languageTag.trim() ? p.languageTag.trim() : null,
      padPx: p.padPx != null && Number.isFinite(Number(p.padPx)) ? (Number(p.padPx) >>> 0) : null,
      upscaleFactor: p.upscaleFactor != null && Number.isFinite(Number(p.upscaleFactor)) ? Number(p.upscaleFactor) : null,
    };
    return await tauriInvoke('desktop_ocr_rgba', rgba, {
      headers: {
        'x-ocr-payload': encodeURIComponent(JSON.stringify(meta)),
      },
    });
  }

  function unpackCompressResponse(buf) {
    let bytes;
    if (buf instanceof Uint8Array) {
      bytes = buf;
    } else if (buf instanceof ArrayBuffer) {
      bytes = new Uint8Array(buf);
    } else {
      bytes = new Uint8Array(buf || []);
    }
    if (bytes.byteLength < 4) {
      throw new Error('Compressed PDF response too short');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const jsonLen = view.getUint32(0, true);
    if (4 + jsonLen > bytes.byteLength) {
      throw new Error('Compressed PDF metadata length exceeds response size');
    }
    const jsonBytes = bytes.subarray(4, 4 + jsonLen);
    const meta = JSON.parse(new TextDecoder('utf-8').decode(jsonBytes));
    const compressedBytes = bytes.slice(4 + jsonLen);
    return Object.assign({}, meta, { compressedBytes });
  }

  async function compressPdfDocNative(params) {
    const p = params || {};
    const buf = await tauriInvoke('desktop_compress_pdf_doc', {
      docKey: String(p.docKey),
      level: String(p.level || 'basic'),
      grayscale: Boolean(p.grayscale),
      removeAttachments: Boolean(p.removeAttachments),
      originalSize:
        p.originalSize != null && Number.isFinite(Number(p.originalSize))
          ? Math.trunc(Number(p.originalSize))
          : null,
    });
    return unpackCompressResponse(buf);
  }

  async function compressPdfBytesNative(bytes, params) {
    const p = params || {};
    let payload;
    if (bytes instanceof Uint8Array) {
      payload = bytes;
    } else if (bytes instanceof ArrayBuffer) {
      payload = new Uint8Array(bytes);
    } else {
      payload = new Uint8Array(bytes || []);
    }
    const headers = {
      'x-compress-level': String(p.level || 'basic'),
      'x-grayscale': p.grayscale ? 'true' : 'false',
      'x-remove-attachments': p.removeAttachments ? 'true' : 'false',
    };
    if (p.originalSize != null && Number.isFinite(Number(p.originalSize))) {
      headers['x-original-size'] = String(Math.trunc(Number(p.originalSize)));
    }
    const buf = await tauriInvoke('desktop_compress_pdf_bytes', payload, {
      headers,
    });
    return unpackCompressResponse(buf);
  }

  function onSearchIndexProgress(cb) {
    if (typeof cb !== 'function') {
      return function () {};
    }
    let disposed = false;
    let unlistenFn = null;
    const tauriEvent = window.__TAURI__ && window.__TAURI__.event;
    if (tauriEvent && typeof tauriEvent.listen === 'function') {
      Promise.resolve(
        tauriEvent.listen('search-index-progress', function (e) {
          if (disposed || !e) return;
          try {
            cb(e.payload);
          } catch (err) {
            console.error('Error in onSearchIndexProgress listener:', err);
          }
        })
      )
        .then(function (fn) {
          if (disposed) {
            if (typeof fn === 'function') fn();
          } else {
            unlistenFn = fn;
          }
        })
        .catch(function (err) {
          console.error('Failed to attach search-index-progress listener:', err);
        });
    } else if (
      window.__TAURI_INTERNALS__ &&
      typeof window.__TAURI_INTERNALS__.invoke === 'function' &&
      typeof window.__TAURI_INTERNALS__.transformCallback === 'function'
    ) {
      const handlerId = window.__TAURI_INTERNALS__.transformCallback(function (e) {
        if (disposed || !e) return;
        try {
          cb(e.payload);
        } catch (err) {
          console.error('Error in onSearchIndexProgress listener:', err);
        }
      });
      window.__TAURI_INTERNALS__
        .invoke('plugin:event|listen', {
          event: 'search-index-progress',
          target: { kind: 'Any' },
          handler: handlerId,
        })
        .then(function (eventId) {
          const fn = function () {
            window.__TAURI_INTERNALS__
              .invoke('plugin:event|unlisten', {
                event: 'search-index-progress',
                eventId: eventId,
              })
              .catch(function () {});
          };
          if (disposed) {
            fn();
          } else {
            unlistenFn = fn;
          }
        })
        .catch(function (err) {
          console.error('Failed to attach search-index-progress listener:', err);
        });
    }
    return function unlisten() {
      if (disposed) return;
      disposed = true;
      if (typeof unlistenFn === 'function') {
        const fn = unlistenFn;
        unlistenFn = null;
        fn();
      }
    };
  }

  const currentLabel = window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label;

  window.__HEZPDF_DESKTOP__ = Object.assign(window.__HEZPDF_DESKTOP__ || {}, {
    __fsWired: true,
    isDesktop: true,
    platform: 'windows',
    isSecondaryWindow: Boolean(currentLabel && currentLabel !== 'main'),
    openFileDialog,
    readFileFromPath,
    saveFileInPlace,
    incrementalSavePdf,
    rotatePdfPagesNative,
    deletePdfPagesNative,
    reorderPdfPagesNative,
    structuralRotateDoc,
    structuralDeleteDoc,
    structuralReorderDoc,
    structuralRestoreSnapshot,
    structuralGetDocBytes,
    structuralDeleteSnapshots,
    structuralExtractDoc,
    structuralInsertBlankDoc,
    structuralInsertDoc,
    structuralBatchExportToDir,
    saveFileAsDialog,
    pickSavePathDialog,
    pickFolderDialog,
    writeFilesToFolder,
    revealInExplorer,
    openExternalUrl,
    renameFile,
    listPrinters,
    openPrinterProperties,
    printPdfNative,
    cancelPrintPdfNative,
    flattenNativeAnnotsForPrint,
    flatEditExtractEmbeddedFont,
    inspectPrintScanPages,
    onPrintProgress,
    setHasUnsavedChanges,
    setWindowCloseDisabled,
    hideWindow: () => tauriInvoke('desktop_hide_window'),
    setExitUpdatePhase: (phase, version) =>
      tauriInvoke('desktop_set_exit_update_phase', { phase, version: version ?? null }),
    consumeExitUpdateWake: () => tauriInvoke('desktop_consume_exit_update_wake'),
    prepareExitUpdateInstall: () => tauriInvoke('desktop_prepare_exit_update_install'),
    forceCloseWindow,
    onCloseRequested,
    openNewBlankWindow,
    openFilesInNewWindow,
    onOpenFileRequest,
    onNativeFileDrag,
    onDesktopRawDrop,
    writeTempEmailFile,
    clearTempEmailDir,
    copyFilesToClipboard,
    startFileDrag,
    pickAnyFilesDialog,
    reportOpenFiles,
    onOpenFilesElsewhereChanged,
    getHardwareInfo: () => tauriInvoke('desktop_get_hardware_info'),
    getSystemHardwareInfo: () => tauriInvoke('desktop_get_hardware_info'),
    getWindowCount: () => tauriInvoke('desktop_get_window_count'),
    getRenderEngineStatus,
    registerPdfDocPath: renderRegisterDocPath,
    registerPdfDocBytes: renderRegisterDocBytes,
    unregisterPdfDoc: renderUnregisterDoc,
    renderRegisterDocPath,
    renderRegisterDocBytes,
    renderUnregisterDoc,
    openPdfDiskFast,
    extractHezProjectFast,
    renderPageRgba,
    renderPagePreviewJpeg,
    renderPageWebp,
    setRenderCacheBudgetMb,
    prefetchPageRegion,
    cancelRenderPrefetch,
    extractPageText,
    extractPageVectorLines,
    extractPageLinks,
    extractTitleBlockTextBatch,
    getDocOutlineAndLabels,
    prewarmSearchIndex,
    searchDocument,
    onSearchIndexProgress,
    ocrRgbaNative,
    compressPdfDocNative,
    compressPdfBytesNative,
  });
})();
"#;

#[tauri::command]
fn desktop_open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.len() > 4096 {
        return Err("Invalid URL length".into());
    }
    if trimmed.chars().any(|c| {
        let code = c as u32;
        code < 0x20 || code == 0x7F
    }) {
        return Err("URL contains invalid control characters".into());
    }

    let lower = trimmed.to_ascii_lowercase();
    let is_allowed_scheme = lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("mailto:");
    if !is_allowed_scheme {
        return Err("Blocked URL scheme".into());
    }

    #[cfg(target_os = "windows")]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let verb: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
        let target: Vec<u16> = trimmed.encode_utf16().chain(std::iter::once(0)).collect();
        let hinst = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(verb.as_ptr()),
                PCWSTR(target.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        let code = hinst.0 as isize;
        if code <= 32 {
            return Err(format!("ShellExecuteW failed with code {code}"));
        }
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = trimmed;
        Err("External URL opening is not supported on this platform".into())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let window_controls_plugin = tauri::plugin::Builder::<tauri::Wry, ()>::new("window-controls")
        .js_init_script(TITLEBAR_SCRIPT)
        .build();

    let desktop_bridge_plugin = tauri::plugin::Builder::<tauri::Wry, ()>::new("desktop-bridge")
        .js_init_script(DESKTOP_BRIDGE_SCRIPT)
        .build();

    tauri::Builder::default()
        .manage(DesktopAppState::default())
        .on_window_event(|window, event| {
            match event {
                tauri::WindowEvent::Focused(true) => {
                    let state = window.app_handle().state::<DesktopAppState>();
                    if let Ok(mut last_focused) = state.last_focused_window.lock() {
                        *last_focused = Some(window.label().to_string());
                    };
                }
                tauri::WindowEvent::Destroyed => {
                    cleanup_window_state(window.app_handle(), window.label());
                }
                tauri::WindowEvent::DragDrop(drag_event) => {
                    let webview = window.app_handle().get_webview_window(window.label());
                    match drag_event {
                        tauri::DragDropEvent::Enter { paths, position } => {
                            let dp = make_drop_position(window, *position);
                            let has_pdf = paths.iter().any(|p| is_supported_pdf_path(p));
                            if let Some(wv) = webview {
                                let _ = wv.eval(format!(
                                    "window.__HEZPDF_NATIVE_DRAG_EVENT__?.({{ type: 'enter', x: {}, y: {}, physW: {}, physH: {}, scale: {}, hasPdf: {} }});",
                                    dp.x, dp.y, dp.phys_w, dp.phys_h, dp.scale, has_pdf
                                ));
                            }
                        }
                        tauri::DragDropEvent::Over { position } => {
                            let dp = make_drop_position(window, *position);
                            if let Some(wv) = webview {
                                let _ = wv.eval(format!(
                                    "window.__HEZPDF_NATIVE_DRAG_EVENT__?.({{ type: 'over', x: {}, y: {}, physW: {}, physH: {}, scale: {} }});",
                                    dp.x, dp.y, dp.phys_w, dp.phys_h, dp.scale
                                ));
                            }
                        }
                        tauri::DragDropEvent::Leave => {
                            if let Some(wv) = webview {
                                let _ = wv.eval(
                                    "window.__HEZPDF_NATIVE_DRAG_EVENT__?.({ type: 'leave' });",
                                );
                            }
                        }
                        tauri::DragDropEvent::Drop { paths, position } => {
                            let dp = make_drop_position(window, *position);
                            let raw_items: Vec<RawDropItemDto> = paths
                                .iter()
                                .map(|p| {
                                    let path_str = p.to_string_lossy().into_owned();
                                    let name = p
                                        .file_name()
                                        .and_then(|n| n.to_str())
                                        .map(|s| s.to_string())
                                        .unwrap_or_else(|| path_str.clone());
                                    RawDropItemDto {
                                        path: path_str,
                                        is_dir: p.is_dir(),
                                        name,
                                    }
                                })
                                .collect();

                            let valid_paths: Vec<String> = paths
                                .iter()
                                .filter(|p| is_supported_pdf_path(p))
                                .filter_map(|p| p.to_str().map(|s| s.to_string()))
                                .collect();

                            let dispatched_via_js = if let Some(wv) = webview {
                                let raw_items_json = serde_json::to_string(&raw_items)
                                    .unwrap_or_else(|_| "[]".to_string());
                                let fallback_snippet = if !valid_paths.is_empty() {
                                    match (
                                        serde_json::to_string(&valid_paths),
                                        serde_json::to_string(&dp),
                                    ) {
                                        (Ok(paths_json), Ok(dp_json)) => format!(
                                            "if (!consumed) {{ window.__TAURI_INTERNALS__?.invoke('desktop_queue_dropped_pdfs', {{ paths: {paths_json}, dropPosition: {dp_json} }}); }}"
                                        ),
                                        _ => String::new(),
                                    }
                                } else {
                                    String::new()
                                };

                                let script = format!(
                                    r#"(function () {{
                                        window.__HEZPDF_NATIVE_DRAG_EVENT__?.({{ type: 'leave' }});
                                        let consumed = false;
                                        try {{
                                            consumed = window.__HEZPDF_RAW_DROP_EVENT__?.({raw_items_json}) === true;
                                        }} catch (err) {{
                                            console.error('Error in raw drop dispatcher:', err);
                                        }}
                                        {fallback_snippet}
                                    }})();"#,
                                );
                                wv.eval(script).is_ok()
                            } else {
                                false
                            };

                            if !dispatched_via_js && !valid_paths.is_empty() {
                                queue_and_notify_window(
                                    window.app_handle(),
                                    window.label(),
                                    valid_paths,
                                    false,
                                    "drag-drop",
                                    Some(dp),
                                );
                            }
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
        })
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let intercepted = {
                let state = app.state::<DesktopAppState>();
                let lock_res = state.exit_update.lock();
                if let Ok(mut guard) = lock_res {
                    if guard.phase != ExitUpdatePhase::Idle {
                        let incoming_paths = extract_pdf_paths_from_args(&argv);
                        guard.reopen_requested = true;
                        append_deduped_paths(&mut guard.queued_paths, incoming_paths);
                        Some((guard.phase.clone(), guard.queued_paths.clone()))
                    } else {
                        None
                    }
                } else {
                    None
                }
            };

            if let Some((phase_snapshot, paths_snapshot)) = intercepted {
                if matches!(phase_snapshot, ExitUpdatePhase::Installing { .. })
                    && !paths_snapshot.is_empty()
                {
                    write_pending_update_open_file(app, &paths_snapshot);
                }
                let (title, subtitle) =
                    splash_copy_for_exit_update(&phase_snapshot, !paths_snapshot.is_empty());
                update_splash::show_or_update(&title, &subtitle);
                return;
            }

            let paths = extract_pdf_paths_from_args(&argv);
            let last_focused = app
                .state::<DesktopAppState>()
                .last_focused_window
                .lock()
                .ok()
                .and_then(|g| g.clone());

            let target_window = last_focused
                .and_then(|label| app.get_webview_window(&label))
                .or_else(|| app.get_webview_window("main"))
                .or_else(|| app.webview_windows().into_values().next());

            if let Some(window) = target_window {
                let _ = window.unminimize();
                let _ = window.set_focus();
                if !paths.is_empty() {
                    queue_and_notify_window(app, window.label(), paths, false, "os", None);
                }
            }
        }))
        .plugin(window_controls_plugin)
        .plugin(desktop_bridge_plugin)
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_filter(|label| label == "main")
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            app_minimize,
            app_toggle_maximize,
            app_is_maximized,
            app_close,
            app_start_dragging,
            get_clipboard_sequence_number,
            desktop_set_has_unsaved_changes,
            desktop_hide_window,
            desktop_set_exit_update_phase,
            desktop_consume_exit_update_wake,
            desktop_prepare_exit_update_install,
            desktop_force_close,
            desktop_report_open_files,
            desktop_prompt_native_close_fallback,
            desktop_open_new_blank_window,
            desktop_queue_dropped_pdfs,
            desktop_open_files_in_new_window,
            desktop_stage_transfer_file,
            desktop_delete_transfer_file,
            desktop_get_window_count,
            desktop_get_window_snapshot_info,
            desktop_record_closed_window,
            desktop_get_closed_window_count,
            desktop_restore_last_closed_window,
            desktop_restore_window_at_bounds,
            desktop_restore_tab_to_window,
            desktop_take_pending_open_files,
            desktop_open_external_url,
            desktop_fs::desktop_open_file_dialog,
            desktop_fs::desktop_read_file_bytes,
            desktop_fs::desktop_write_file_bytes,
            desktop_incremental_save::desktop_incremental_save_pdf,
            desktop_structural::desktop_rotate_pdf_pages,
            desktop_structural::desktop_delete_pdf_pages,
            desktop_structural::desktop_reorder_pdf_pages,
            desktop_structural::desktop_structural_rotate_doc,
            desktop_structural::desktop_structural_delete_doc,
            desktop_structural::desktop_structural_reorder_doc,
            desktop_structural::desktop_structural_restore_snapshot,
            desktop_structural::desktop_structural_get_doc_bytes,
            desktop_structural::desktop_save_doc_source_to_path,
            desktop_structural::desktop_structural_delete_snapshots,
            desktop_structural::desktop_structural_extract_doc,
            desktop_structural::desktop_structural_insert_blank_doc,
            desktop_structural::desktop_structural_insert_doc,
            desktop_structural::desktop_structural_batch_export_to_dir,
            desktop_flat_edit::desktop_flat_edit_inspect_page,
            desktop_flat_edit::desktop_flat_edit_transform_objects,
            desktop_flat_edit::desktop_flat_edit_delete_objects,
            desktop_flat_edit::desktop_flat_edit_update_text_line,
            desktop_flat_edit::desktop_flat_edit_join_paragraph,
            desktop_flat_edit::desktop_flat_edit_update_path_style,
            desktop_flat_edit::desktop_flat_edit_replace_image,
            desktop_flat_edit::desktop_flat_edit_reorder_objects,
            desktop_flat_edit_fonts::desktop_list_system_fonts,
            desktop_flat_edit_fonts::desktop_flat_edit_load_font_file,
            desktop_flat_edit_fonts::desktop_flat_edit_check_glyphs,
            desktop_flat_edit_fonts::desktop_flat_edit_get_subset_font_bytes,
            desktop_flat_edit_fonts::desktop_flat_edit_extract_embedded_font,
            desktop_flat_edit_fonts::desktop_resolve_annotation_font_subset,
            desktop_fs::desktop_save_file_as_dialog,
            desktop_fs::desktop_pick_save_path_dialog,
            desktop_fs::desktop_pick_folder_dialog,
            desktop_fs::desktop_reveal_in_explorer,
            desktop_fs::desktop_rename_file,
            desktop_print::desktop_list_printers,
            desktop_print::desktop_open_printer_properties,
            desktop_print::desktop_print_pdf_native,
            desktop_print::desktop_cancel_print_native,
            desktop_print::desktop_flatten_native_annots_for_print,
            desktop_print_scan::desktop_inspect_print_scan_pages,
            desktop_email::desktop_write_temp_email_file,
            desktop_email::desktop_clear_temp_email_dir,
            desktop_email::desktop_copy_files_to_clipboard,
            desktop_email::desktop_start_file_drag,
            desktop_email::desktop_pick_any_files_dialog,
            desktop_hw::desktop_get_hardware_info,
            desktop_hw::get_system_hardware_info,
            desktop_ocr::desktop_ocr_rgba,
            desktop_compress::desktop_compress_pdf_doc,
            desktop_compress::desktop_compress_pdf_bytes,
            desktop_render::desktop_get_render_engine_status,
            desktop_render::desktop_render_register_doc_path,
            desktop_render::desktop_render_register_doc_bytes,
            desktop_render::desktop_render_unregister_doc,
            desktop_render::desktop_open_pdf_fast,
            desktop_render::desktop_extract_hez_project_fast,
            desktop_render::desktop_render_page_rgba,
            desktop_render::desktop_render_page_preview_jpeg,
            desktop_render::desktop_render_page_webp,
            desktop_render::desktop_render_set_cache_budget_mb,
            desktop_render::desktop_render_prefetch_region,
            desktop_render::desktop_render_cancel_prefetch,
            desktop_render::desktop_extract_page_text,
            desktop_render::desktop_extract_page_vector_lines,
            desktop_render::desktop_extract_page_links,
            desktop_render::desktop_extract_title_block_text_batch,
            desktop_render::desktop_get_doc_outline_and_labels,
            desktop_render::desktop_prewarm_search_index,
            desktop_render::desktop_search_document,
            show_tab_detach_ghost,
            show_tab_detach_ghost_bitmap,
            hide_tab_detach_ghost,
            desktop_get_hovered_tab_target,
            desktop_drop_tab_into_window,
            desktop_move_window_to_cursor,
            show_tab_drag_context_menu,
        ])
        .setup(|app| {
            desktop_email::clear_temp_email_dir_internal();
            clear_temp_transfer_dir_internal();
            let render_engine = desktop_render::RenderEngineState::initialize(
                app.path().resource_dir().ok().as_deref(),
            );
            app.manage(render_engine);

            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            if let Some(window) = app.get_webview_window("main") {
                let state_exists = app
                    .path()
                    .app_data_dir()
                    .map(|dir| dir.join(".window-state.json").exists())
                    .unwrap_or(false);

                if !state_exists {
                    let monitor = window
                        .current_monitor()
                        .ok()
                        .flatten()
                        .or_else(|| window.primary_monitor().ok().flatten());

                    if let Some(m) = monitor {
                        let scale = m.scale_factor();
                        let work = m.work_area();
                        let work_w = work.size.width as f64 / scale;
                        let work_h = work.size.height as f64 / scale;
                        let work_x = work.position.x as f64 / scale;
                        let work_y = work.position.y as f64 / scale;

                        let target_w = (work_w * 0.80).round();
                        let target_h = work_h.round();
                        let target_x = (work_x + (work_w - target_w) / 2.0).round();
                        let target_y = work_y.round();

                        let _ = window.set_size(LogicalSize::new(target_w, target_h));
                        let _ = window.set_position(LogicalPosition::new(target_x, target_y));
                    }
                }

                let args: Vec<String> = std::env::args().collect();
                let mut startup_paths = extract_pdf_paths_from_args(&args);
                let handoff_paths = consume_pending_update_open_file(app.handle());
                append_deduped_paths(&mut startup_paths, handoff_paths);
                if !startup_paths.is_empty() {
                    queue_and_notify_window(
                        app.handle(),
                        "main",
                        startup_paths,
                        false,
                        "os",
                        None,
                    );
                }

                attach_close_guard(&window);
                let _ = window.show();
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "hezpdf_lib_test_{label}_{}_{nanos}",
            std::process::id()
        ));
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn append_deduped_paths_preserves_order_and_dedupes() {
        let mut target = vec![r"C:\Docs\Alpha.pdf".to_string()];
        append_deduped_paths(
            &mut target,
            vec![
                #[cfg(target_os = "windows")]
                r"c:\docs\alpha.pdf".to_string(),
                #[cfg(not(target_os = "windows"))]
                r"C:\Docs\Alpha.pdf".to_string(),
                r"C:\Docs\Beta.hez".to_string(),
                r"C:\Docs\Beta.hez".to_string(),
            ],
        );
        assert_eq!(
            target,
            vec![
                r"C:\Docs\Alpha.pdf".to_string(),
                r"C:\Docs\Beta.hez".to_string()
            ]
        );
    }

    #[test]
    fn parse_exit_update_phase_and_splash_copy() {
        assert_eq!(parse_exit_update_phase("idle", None).unwrap(), ExitUpdatePhase::Idle);
        assert_eq!(
            parse_exit_update_phase("Checking", None).unwrap(),
            ExitUpdatePhase::Checking
        );
        assert_eq!(
            parse_exit_update_phase("downloading", Some(" v1.8.0 ".to_string())).unwrap(),
            ExitUpdatePhase::Downloading {
                version: Some("1.8.0".to_string())
            }
        );
        assert_eq!(
            parse_exit_update_phase("INSTALLING", Some("   ".to_string())).unwrap(),
            ExitUpdatePhase::Installing { version: None }
        );
        assert!(parse_exit_update_phase("unknown", None).is_err());

        let (dl_title, dl_sub) = splash_copy_for_exit_update(
            &ExitUpdatePhase::Downloading {
                version: Some("1.8.0".to_string()),
            },
            true,
        );
        assert_eq!(dl_title, "Updating HezPDF to v1.8.0...");
        assert_eq!(dl_sub, "Your PDF will open automatically...");

        let (chk_title, chk_sub) = splash_copy_for_exit_update(&ExitUpdatePhase::Checking, false);
        assert_eq!(chk_title, "Checking for updates...");
        assert_eq!(chk_sub, "HezPDF will open automatically...");

        let (inst_title, inst_sub) = splash_copy_for_exit_update(
            &ExitUpdatePhase::Installing {
                version: Some("1.8.0".to_string()),
            },
            true,
        );
        assert_eq!(inst_title, "Installing update v1.8.0...");
        assert_eq!(inst_sub, "Opening your PDF when done...");
    }

    #[test]
    fn pending_update_open_file_filters_and_removes() {
        let dir = unique_temp_dir("fresh");
        let pdf_path = dir.join("sample.pdf");
        let hez_path = dir.join("project.hez");
        let txt_path = dir.join("notes.txt");
        let missing_pdf = dir.join("missing.pdf");
        std::fs::write(&pdf_path, b"stub").unwrap();
        std::fs::write(&hez_path, b"stub").unwrap();
        std::fs::write(&txt_path, b"stub").unwrap();

        let handoff = dir.join(PENDING_UPDATE_OPEN_FILE_NAME);
        let paths = vec![
            pdf_path.to_string_lossy().into_owned(),
            pdf_path.to_string_lossy().into_owned(),
            hez_path.to_string_lossy().into_owned(),
            txt_path.to_string_lossy().into_owned(),
            missing_pdf.to_string_lossy().into_owned(),
        ];

        write_pending_update_open_file_to_path(&handoff, &paths, 1_000_000);
        assert!(handoff.is_file());

        let result = consume_pending_update_open_file_at_path(&handoff, 1_000_500);
        assert!(!handoff.exists());
        assert_eq!(
            result,
            vec![
                pdf_path.to_string_lossy().into_owned(),
                hez_path.to_string_lossy().into_owned()
            ]
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pending_update_open_file_discards_stale_and_malformed() {
        let dir = unique_temp_dir("stale");
        let pdf_path = dir.join("sample.pdf");
        std::fs::write(&pdf_path, b"stub").unwrap();
        let handoff = dir.join(PENDING_UPDATE_OPEN_FILE_NAME);

        write_pending_update_open_file_to_path(
            &handoff,
            &[pdf_path.to_string_lossy().into_owned()],
            1_000_000,
        );
        let stale = consume_pending_update_open_file_at_path(
            &handoff,
            1_000_000 + PENDING_UPDATE_OPEN_MAX_AGE_MS + 1,
        );
        assert!(!handoff.exists());
        assert!(stale.is_empty());

        std::fs::write(&handoff, "{not valid json").unwrap();
        let malformed = consume_pending_update_open_file_at_path(&handoff, 2_000_000);
        assert!(!handoff.exists());
        assert!(malformed.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
