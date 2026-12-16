use serde::Serialize;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};

/// Result returned by `desktop_pick_save_path_dialog`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedSavePath {
    pub file_path: String,
    pub file_name: String,
}

#[cfg(target_os = "windows")]
fn normalize_windows_explorer_path(raw: &str) -> String {
    let normalized = raw.trim().replace('/', r"\");
    if let Some(rest) = normalized.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = normalized.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        normalized
    }
}

/// Converts a Tauri dialog `FilePath` into a UTF-8 `String`.
fn file_path_to_string(fp: FilePath) -> Result<String, String> {
    fp.into_path()
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(|e| format!("Failed to resolve selected path: {e}"))
}

/// Applies `default_dir` to a `FileDialogBuilder` when it points to an existing directory.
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
    String::from_utf8(out).map_err(|e| format!("Decoded path is not valid UTF-8: {e}"))
}

/// Opens a native file picker filtered to PDF and HezPDF files.
#[tauri::command]
pub async fn desktop_open_file_dialog(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    multiple: bool,
    default_dir: Option<String>,
) -> Result<Vec<String>, String> {
    let builder = apply_default_dir(app.dialog().file(), default_dir)
        .set_parent(&window)
        .add_filter("PDF & HezPDF Files", &["pdf", "hez"]);

    if multiple {
        let (tx, rx) = tokio::sync::oneshot::channel();
        builder.pick_files(move |paths| {
            let _ = tx.send(paths);
        });
        let paths = rx
            .await
            .map_err(|_| "Open file dialog closed unexpectedly".to_string())?;
        match paths {
            Some(paths) => paths.into_iter().map(file_path_to_string).collect(),
            None => Ok(Vec::new()),
        }
    } else {
        let (tx, rx) = tokio::sync::oneshot::channel();
        builder.pick_file(move |path| {
            let _ = tx.send(path);
        });
        let path = rx
            .await
            .map_err(|_| "Open file dialog closed unexpectedly".to_string())?;
        match path {
            Some(path) => Ok(vec![file_path_to_string(path)?]),
            None => Ok(Vec::new()),
        }
    }
}

/// Reads raw file bytes and returns them as a binary IPC response (`ArrayBuffer` in JS).
#[tauri::command]
pub async fn desktop_read_file_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        std::fs::read(&path).map_err(|e| format!("Failed to read file '{path}': {e}"))
    })
    .await
    .map_err(|e| format!("Failed to join read task: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Writes raw binary request body bytes to the percent-decoded `x-file-path` header target.
#[tauri::command]
pub async fn desktop_write_file_bytes(
    render_state: tauri::State<'_, crate::desktop_render::RenderEngineState>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let raw_header = request
        .headers()
        .get("x-file-path")
        .ok_or_else(|| "Missing x-file-path header".to_string())?
        .to_str()
        .map_err(|e| format!("Invalid x-file-path header: {e}"))?;

    let path_str = percent_decode(raw_header)?;
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(data) => data.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("Expected raw binary body for desktop_write_file_bytes".to_string());
        }
    };

    render_state.detach_path_snapshots_before_overwrite(Path::new(&path_str));

    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&path_str);
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() && !parent.exists() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to create parent directory: {e}"))?;
            }
        }

        std::fs::write(path, &bytes)
            .map_err(|e| format!("Failed to write file '{path_str}': {e}"))
    })
    .await
    .map_err(|e| format!("Failed to join write task: {e}"))?
}

/// Opens a native Save As dialog for PDF documents.
#[tauri::command]
pub async fn desktop_save_file_as_dialog(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    default_name: String,
    default_dir: Option<String>,
) -> Result<Option<String>, String> {
    let builder = apply_default_dir(app.dialog().file(), default_dir)
        .set_parent(&window)
        .add_filter("PDF Document", &["pdf"])
        .set_file_name(&default_name);

    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.save_file(move |path| {
        let _ = tx.send(path);
    });

    let path = rx
        .await
        .map_err(|_| "Save file dialog closed unexpectedly".to_string())?;

    match path {
        Some(path) => Ok(Some(file_path_to_string(path)?)),
        None => Ok(None),
    }
}

/// Opens a lightweight native Save As dialog for PDF documents and returns only the chosen path and file name.
#[tauri::command]
pub async fn desktop_pick_save_path_dialog(
    window: tauri::WebviewWindow,
    default_name: String,
    default_dir: Option<String>,
) -> Result<Option<PickedSavePath>, String> {
    #[cfg(debug_assertions)]
    let start = std::time::Instant::now();

    let builder = apply_default_dir(window.dialog().file(), default_dir)
        .set_parent(&window)
        .add_filter("PDF Document", &["pdf"])
        .set_file_name(&default_name);

    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.save_file(move |path| {
        let _ = tx.send(path);
    });

    let path = rx
        .await
        .map_err(|_| "Save file dialog closed unexpectedly".to_string())?;

    #[cfg(debug_assertions)]
    eprintln!(
        "[HezPDF][SaveAsDialog] elapsed={:.1}ms",
        start.elapsed().as_secs_f64() * 1000.0
    );

    match path {
        Some(path) => {
            let file_path = file_path_to_string(path)?;
            let file_name = Path::new(&file_path)
                .file_name()
                .and_then(|n| n.to_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| file_path.clone());
            Ok(Some(PickedSavePath {
                file_path,
                file_name,
            }))
        }
        None => Ok(None),
    }
}

/// Opens a native folder picker dialog.
#[tauri::command]
pub async fn desktop_pick_folder_dialog(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    default_dir: Option<String>,
    title: Option<String>,
) -> Result<Option<String>, String> {
    let mut builder = apply_default_dir(app.dialog().file(), default_dir).set_parent(&window);
    if let Some(t) = title {
        builder = builder.set_title(&t);
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.pick_folder(move |path| {
        let _ = tx.send(path);
    });

    let path = rx
        .await
        .map_err(|_| "Folder picker dialog closed unexpectedly".to_string())?;

    match path {
        Some(path) => Ok(Some(file_path_to_string(path)?)),
        None => Ok(None),
    }
}

/// Reveals a file or directory in the OS file manager.
#[tauri::command]
pub fn desktop_reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let clean_path = normalize_windows_explorer_path(&path);
        let target = Path::new(&clean_path);

        if target.is_dir() {
            Command::new("explorer")
                .arg(&clean_path)
                .spawn()
                .map_err(|e| format!("Failed to launch explorer: {e}"))?;
        } else if target.is_file() || target.exists() {
            Command::new("explorer")
                .raw_arg(format!("/select,\"{clean_path}\""))
                .spawn()
                .map_err(|e| format!("Failed to launch explorer: {e}"))?;
        } else if let Some(parent) = target.parent().filter(|p| p.exists()) {
            let clean_parent = normalize_windows_explorer_path(&parent.to_string_lossy());
            Command::new("explorer")
                .arg(&clean_parent)
                .spawn()
                .map_err(|e| format!("Failed to open parent directory in explorer: {e}"))?;
        } else {
            return Err(format!("Path does not exist: {path}"));
        }
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let target = Path::new(&path);
        if target.exists() {
            Command::new("open")
                .arg("-R")
                .arg(&path)
                .spawn()
                .map_err(|e| format!("Failed to launch Finder: {e}"))?;
        } else if let Some(parent) = target.parent().filter(|p| p.exists()) {
            Command::new("open")
                .arg(parent)
                .spawn()
                .map_err(|e| format!("Failed to open parent directory in Finder: {e}"))?;
        } else {
            return Err(format!("Path does not exist: {path}"));
        }
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let target = Path::new(&path);
        let open_target = if target.is_dir() {
            target
        } else {
            target
                .parent()
                .filter(|p| p.exists())
                .ok_or_else(|| format!("Path does not exist: {path}"))?
        };
        Command::new("xdg-open")
            .arg(open_target)
            .spawn()
            .map_err(|e| format!("Failed to launch file manager: {e}"))?;
        return Ok(());
    }
}

/// Renames a file on disk using `std::fs::rename`, refusing to overwrite an existing destination.
#[tauri::command]
pub fn desktop_rename_file(old_path: String, new_path: String) -> Result<(), String> {
    let src = Path::new(&old_path);
    let dst = Path::new(&new_path);

    if !src.exists() {
        return Err(format!("Source file does not exist: {old_path}"));
    }

    if old_path == new_path {
        return Ok(());
    }

    let is_case_only_rename = cfg!(target_os = "windows")
        && old_path.eq_ignore_ascii_case(&new_path)
        && old_path != new_path;

    if dst.exists() && !is_case_only_rename {
        return Err(format!("Destination file already exists: {new_path}"));
    }

    std::fs::rename(src, dst)
        .map_err(|e| format!("Failed to rename '{old_path}' to '{new_path}': {e}"))
}
