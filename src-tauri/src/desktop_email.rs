use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};

const TEMP_EMAIL_DIR_NAME: &str = "HezPDF-Email";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedFileInfo {
    pub path: String,
    pub name: String,
    pub size_bytes: u64,
}

fn temp_email_dir() -> PathBuf {
    std::env::temp_dir().join(TEMP_EMAIL_DIR_NAME)
}

/// Removes `%TEMP%\HezPDF-Email\` cleanly if it exists.
pub fn clear_temp_email_dir_internal() {
    let dir = temp_email_dir();
    if dir.exists() {
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Decodes a percent-encoded UTF-8 string (e.g. from `encodeURIComponent`).
fn percent_decode(input: &str) -> Result<String, String> {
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

/// Sanitizes an incoming filename for safe use inside `%TEMP%\HezPDF-Email\`.
fn sanitize_file_name(raw: &str) -> String {
    // Strip any directory components first.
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

    // Avoid Windows reserved device names (e.g. CON, PRN, AUX, NUL, COM1-9, LPT1-9).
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

fn file_path_to_pathbuf(fp: FilePath) -> Result<PathBuf, String> {
    fp.into_path()
        .map_err(|e| format!("Failed to resolve selected path: {e}"))
}

fn apply_default_dir<R: tauri::Runtime>(
    builder: FileDialogBuilder<R>,
    default_dir: Option<String>,
) -> FileDialogBuilder<R> {
    if let Some(dir) = default_dir {
        let path = Path::new(&dir);
        if path.is_dir() {
            return builder.set_directory(path);
        }
    }
    builder
}

/// Validates and normalizes existing file paths for Windows Shell/Clipboard APIs.
fn collect_existing_paths(paths: Vec<String>) -> Result<Vec<String>, String> {
    let mut valid = Vec::with_capacity(paths.len());
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let normalized = if cfg!(target_os = "windows") {
            trimmed.replace('/', "\\")
        } else {
            trimmed.to_string()
        };
        let p = Path::new(&normalized);
        if !p.exists() {
            return Err(format!("File does not exist: {normalized}"));
        }
        valid.push(normalized);
    }
    if valid.is_empty() {
        return Err("No valid file paths provided".to_string());
    }
    Ok(valid)
}

/// Writes raw binary request body bytes to `%TEMP%\HezPDF-Email\<sanitized_name>`
/// using the percent-decoded `x-file-name` header, and returns the full file path.
#[tauri::command]
pub async fn desktop_write_temp_email_file(
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let raw_name = request
        .headers()
        .get("x-file-name")
        .ok_or_else(|| "Missing x-file-name header".to_string())?
        .to_str()
        .map_err(|e| format!("Invalid x-file-name header: {e}"))?;

    let decoded_name = percent_decode(raw_name)?;
    let safe_name = sanitize_file_name(&decoded_name);

    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(data) => data.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("Expected raw binary body for desktop_write_temp_email_file".to_string());
        }
    };

    tauri::async_runtime::spawn_blocking(move || {
        let dir = temp_email_dir();
        if !dir.exists() {
            std::fs::create_dir_all(&dir)
                .map_err(|e| format!("Failed to create temp email directory: {e}"))?;
        }
        let target_path = dir.join(&safe_name);
        std::fs::write(&target_path, &bytes)
            .map_err(|e| format!("Failed to write temp email file '{}': {e}", target_path.display()))?;
        Ok(target_path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| format!("Failed to join temp email write task: {e}"))?
}

/// Removes `%TEMP%\HezPDF-Email\` cleanly.
#[tauri::command]
pub fn desktop_clear_temp_email_dir() -> Result<(), String> {
    let dir = temp_email_dir();
    if dir.exists() {
        std::fs::remove_dir_all(&dir)
            .map_err(|e| format!("Failed to clear temp email directory: {e}"))?;
    }
    Ok(())
}

/// Places one or more existing file paths onto the Windows clipboard as `CF_HDROP`
/// so `Ctrl+V` attaches them in Gmail, Outlook, Slack, or Explorer.
#[tauri::command]
pub fn desktop_copy_files_to_clipboard(paths: Vec<String>) -> Result<(), String> {
    let valid_paths = collect_existing_paths(paths)?;

    #[cfg(target_os = "windows")]
    {
        copy_files_to_clipboard_windows(&valid_paths)
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = valid_paths;
        Err("Copying files to clipboard is only supported on Windows".to_string())
    }
}

/// Triggers a native Windows OLE file drag (`SHCreateShellItemArrayFromIDLists` +
/// `BHID_DataObject` + `SHDoDragDrop` with `DROPEFFECT_COPY`) for one or more existing file paths.
#[tauri::command]
pub async fn desktop_start_file_drag(
    window: tauri::WebviewWindow,
    paths: Vec<String>,
) -> Result<(), String> {
    let valid_paths = collect_existing_paths(paths)?;

    #[cfg(target_os = "windows")]
    {
        let hwnd_raw = window.hwnd().ok().map(|h| h.0 as isize);
        let (tx, rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);

        window
            .run_on_main_thread(move || {
                let res = start_file_drag_windows(hwnd_raw, &valid_paths);
                let _ = tx.send(res);
            })
            .map_err(|e| format!("Failed to dispatch file drag to main thread: {e}"))?;

        tauri::async_runtime::spawn_blocking(move || {
            rx.recv()
                .map_err(|_| "File drag operation was cancelled unexpectedly".to_string())?
        })
        .await
        .map_err(|e| format!("Failed to join file drag task: {e}"))?
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, valid_paths);
        Err("Native file drag is only supported on Windows".to_string())
    }
}

/// Opens a native multi-select file dialog with no PDF-only filter and returns
/// `{ path, name, sizeBytes }` entries for all chosen files.
#[tauri::command]
pub async fn desktop_pick_any_files_dialog(
    app: tauri::AppHandle,
    default_dir: Option<String>,
) -> Result<Vec<PickedFileInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let builder = apply_default_dir(app.dialog().file(), default_dir);

        match builder.blocking_pick_files() {
            Some(paths) => {
                let mut results = Vec::with_capacity(paths.len());
                for fp in paths {
                    let pb = file_path_to_pathbuf(fp)?;
                    let path_str = pb.to_string_lossy().into_owned();
                    let name = pb
                        .file_name()
                        .and_then(|n| n.to_str())
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| path_str.clone());
                    let size_bytes = std::fs::metadata(&pb).map(|m| m.len()).unwrap_or(0);
                    results.push(PickedFileInfo {
                        path: path_str,
                        name,
                        size_bytes,
                    });
                }
                Ok(results)
            }
            None => Ok(Vec::new()),
        }
    })
    .await
    .map_err(|e| format!("Failed to join pick files dialog task: {e}"))?
}

#[cfg(target_os = "windows")]
fn copy_files_to_clipboard_windows(paths: &[String]) -> Result<(), String> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{GlobalFree, HANDLE, POINT};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT,
    };
    use windows::Win32::System::Ole::CF_HDROP;
    use windows::Win32::UI::Shell::DROPFILES;

    // Build UTF-16 double-null-terminated file list.
    let mut wide_chars: Vec<u16> = Vec::new();
    for p in paths {
        wide_chars.extend(p.encode_utf16());
        wide_chars.push(0);
    }
    wide_chars.push(0);

    let header_size = std::mem::size_of::<DROPFILES>();
    let payload_bytes = wide_chars.len() * std::mem::size_of::<u16>();
    let total_size = header_size + payload_bytes;

    unsafe {
        let hmem = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, total_size)
            .map_err(|e| format!("GlobalAlloc failed: {e}"))?;

        let locked = GlobalLock(hmem);
        if locked.is_null() {
            let _ = GlobalFree(Some(hmem));
            return Err("GlobalLock returned null".to_string());
        }

        let drop_files = DROPFILES {
            pFiles: header_size as u32,
            pt: POINT { x: 0, y: 0 },
            fNC: BOOL(0),
            fWide: BOOL(1),
        };
        std::ptr::copy_nonoverlapping(
            &drop_files as *const DROPFILES as *const u8,
            locked as *mut u8,
            header_size,
        );
        std::ptr::copy_nonoverlapping(
            wide_chars.as_ptr() as *const u8,
            (locked as *mut u8).add(header_size),
            payload_bytes,
        );

        let _ = GlobalUnlock(hmem);

        // Retry OpenClipboard briefly in case another application holds the clipboard lock.
        let mut opened = false;
        let mut last_err = String::new();
        for _ in 0..5 {
            match OpenClipboard(None) {
                Ok(()) => {
                    opened = true;
                    break;
                }
                Err(e) => {
                    last_err = e.to_string();
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
            }
        }
        if !opened {
            let _ = GlobalFree(Some(hmem));
            return Err(format!("OpenClipboard failed: {last_err}"));
        }

        if let Err(e) = EmptyClipboard() {
            let _ = CloseClipboard();
            let _ = GlobalFree(Some(hmem));
            return Err(format!("EmptyClipboard failed: {e}"));
        }

        match SetClipboardData(CF_HDROP.0 as u32, Some(HANDLE(hmem.0))) {
            Ok(_) => {
                // Ownership of `hmem` has transferred to the system; do NOT free it.
                let _ = CloseClipboard();
                Ok(())
            }
            Err(e) => {
                let _ = CloseClipboard();
                let _ = GlobalFree(Some(hmem));
                Err(format!("SetClipboardData(CF_HDROP) failed: {e}"))
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn start_file_drag_windows(hwnd_raw: Option<isize>, paths: &[String]) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::IDataObject;
    use windows::Win32::System::Ole::{DROPEFFECT_COPY, OleInitialize, OleUninitialize};
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        BHID_DataObject, ILCreateFromPathW, ILFree, SHCreateShellItemArrayFromIDLists, SHDoDragDrop,
    };

    struct OleGuard(bool);
    impl Drop for OleGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe {
                    OleUninitialize();
                }
            }
        }
    }

    struct PidlList(Vec<*mut ITEMIDLIST>);
    impl Drop for PidlList {
        fn drop(&mut self) {
            for pidl in self.0.drain(..) {
                if !pidl.is_null() {
                    unsafe {
                        ILFree(Some(pidl as *const ITEMIDLIST));
                    }
                }
            }
        }
    }

    unsafe {
        let ole_init_ok = OleInitialize(None).is_ok();
        let _ole_guard = OleGuard(ole_init_ok);

        let mut pidls = PidlList(Vec::with_capacity(paths.len()));
        for p in paths {
            let wide: Vec<u16> = p.encode_utf16().chain(std::iter::once(0)).collect();
            let pidl = ILCreateFromPathW(PCWSTR(wide.as_ptr()));
            if pidl.is_null() {
                return Err(format!("ILCreateFromPathW failed for '{p}'"));
            }
            pidls.0.push(pidl);
        }

        let const_ptrs: Vec<*const ITEMIDLIST> =
            pidls.0.iter().map(|&p| p as *const ITEMIDLIST).collect();

        let item_array = SHCreateShellItemArrayFromIDLists(&const_ptrs)
            .map_err(|e| format!("SHCreateShellItemArrayFromIDLists failed: {e}"))?;
        let data_object: IDataObject = item_array
            .BindToHandler::<_, IDataObject>(None, &BHID_DataObject)
            .map_err(|e| format!("IShellItemArray::BindToHandler(BHID_DataObject) failed: {e}"))?;

        let hwnd = hwnd_raw.map(|raw| HWND(raw as *mut std::ffi::c_void));
        let _effect = SHDoDragDrop(hwnd, Some(&data_object), None, DROPEFFECT_COPY)
            .map_err(|e| format!("SHDoDragDrop failed: {e}"))?;

        Ok(())
    }
}
