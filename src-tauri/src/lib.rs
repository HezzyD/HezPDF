mod desktop_fs;
mod desktop_print;

use tauri::{LogicalPosition, LogicalSize, Manager, WebviewWindow};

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
fn app_close(window: WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn app_start_dragging(window: WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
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

  function mountCaptionButtons() {
    if (!document.body || document.getElementById('hezpdf-win-controls')) return;

    const style = document.createElement('style');
    style.textContent = `
      #hezpdf-win-controls {
        position: fixed;
        top: 0;
        right: 0;
        height: 44px;
        display: flex;
        align-items: stretch;
        z-index: 2147483647;
        user-select: none;
        -webkit-app-region: no-drag;
      }
      .hezpdf-win-btn {
        width: 46px;
        height: 44px;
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
    maxBtn.className = 'hezpdf-win-btn';
    maxBtn.title = 'Maximize / Restore';
    maxBtn.innerHTML = '<svg width="11" height="11" viewBox="0 0 11 11"><rect x="1.5" y="1.5" width="8" height="8" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
    maxBtn.onclick = () => invokeCmd('app_toggle_maximize');

    const closeBtn = document.createElement('button');
    closeBtn.className = 'hezpdf-win-btn hezpdf-win-btn-close';
    closeBtn.title = 'Close';
    closeBtn.innerHTML = '<svg width="11" height="11" viewBox="0 0 11 11"><path d="M1.5 1.5l8 8M9.5 1.5l-8 8" stroke="currentColor" stroke-width="1.25"/></svg>';
    closeBtn.onclick = () => invokeCmd('app_close');

    bar.appendChild(minBtn);
    bar.appendChild(maxBtn);
    bar.appendChild(closeBtn);
    document.body.appendChild(bar);
  }

  function enhanceTopHeader() {
    const buttons = Array.from(document.querySelectorAll('button'));
    const exportBtn = buttons.find((b) => (b.textContent || '').includes('Export PDF'));
    if (!exportBtn) return;

    let headerEl = exportBtn.parentElement;
    while (headerEl && headerEl !== document.body) {
      const rect = headerEl.getBoundingClientRect();
      if (rect.top <= 10 && rect.width >= window.innerWidth * 0.8 && rect.height >= 36 && rect.height <= 70) {
        break;
      }
      headerEl = headerEl.parentElement;
    }

    if (!headerEl || headerEl === document.body) return;

    headerEl.style.paddingRight = '146px';
    headerEl.setAttribute('data-tauri-drag-region', '');

    headerEl.querySelectorAll('button, input, a, [role="tab"]').forEach((el) => {
      el.setAttribute('data-tauri-drag-region', 'false');
      el.style.webkitAppRegion = 'no-drag';
    });

    if (!headerEl.__hezpdfDragWired) {
      headerEl.__hezpdfDragWired = true;
      headerEl.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        const interactive = e.target.closest('button, input, a, [role="tab"], [data-tauri-drag-region="false"]');
        if (!interactive) {
          invokeCmd('app_start_dragging');
        }
      });
      headerEl.addEventListener('dblclick', (e) => {
        const interactive = e.target.closest('button, input, a, [role="tab"], [data-tauri-drag-region="false"]');
        if (!interactive) {
          invokeCmd('app_toggle_maximize');
        }
      });
    }
  }

  function tick() {
    mountCaptionButtons();
    enhanceTopHeader();
  }

  const observer = new MutationObserver(tick);
  if (document.documentElement) {
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }
  window.addEventListener('DOMContentLoaded', tick);
  setInterval(tick, 500);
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

    const files = [];
    for (const p of paths) {
      const file = await readFileFromPath(p);
      if (file) files.push(file);
    }
    return files.length > 0 ? files : null;
  }

  async function saveFileInPlace(path, bytes) {
    const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    await tauriInvoke('desktop_write_file_bytes', payload, {
      headers: {
        'x-file-path': encodeURIComponent(path),
      },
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
    };
    return await tauriInvoke('desktop_print_pdf_native', pdfBytes, {
      headers: {
        'x-print-payload': encodeURIComponent(JSON.stringify(meta)),
      },
    });
  }

  window.__HEZPDF_DESKTOP__ = Object.assign(window.__HEZPDF_DESKTOP__ || {}, {
    __fsWired: true,
    isDesktop: true,
    platform: 'windows',
    openFileDialog,
    readFileFromPath,
    saveFileInPlace,
    saveFileAsDialog,
    pickFolderDialog,
    writeFilesToFolder,
    revealInExplorer,
    listPrinters,
    openPrinterProperties,
    printPdfNative,
  });
})();
"#;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let window_controls_plugin = tauri::plugin::Builder::<tauri::Wry, ()>::new("window-controls")
        .js_init_script(TITLEBAR_SCRIPT)
        .build();

    let desktop_bridge_plugin = tauri::plugin::Builder::<tauri::Wry, ()>::new("desktop-bridge")
        .js_init_script(DESKTOP_BRIDGE_SCRIPT)
        .build();

    tauri::Builder::default()
        .plugin(window_controls_plugin)
        .plugin(desktop_bridge_plugin)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            app_minimize,
            app_toggle_maximize,
            app_close,
            app_start_dragging,
            desktop_fs::desktop_open_file_dialog,
            desktop_fs::desktop_read_file_bytes,
            desktop_fs::desktop_write_file_bytes,
            desktop_fs::desktop_save_file_as_dialog,
            desktop_fs::desktop_pick_folder_dialog,
            desktop_fs::desktop_reveal_in_explorer,
            desktop_print::desktop_list_printers,
            desktop_print::desktop_open_printer_properties,
            desktop_print::desktop_print_pdf_native
        ])
        .setup(|app| {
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

                let _ = window.show();
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
