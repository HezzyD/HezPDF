use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, Manager, WebviewWindow};

const PRINT_PROGRESS_EVENT: &str = "hezpdf://print-progress";
static PRINT_CANCEL_REQUESTED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintProgressPayload {
    pub current: i32,
    pub total: i32,
    pub stage: &'static str,
}

fn emit_print_progress(app: &tauri::AppHandle, current: i32, total: i32, stage: &'static str) {
    let _ = app.emit(
        PRINT_PROGRESS_EVENT,
        PrintProgressPayload {
            current,
            total,
            stage,
        },
    );
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPrinterPaperSize {
    pub id: String,
    pub label: String,
    pub width_in: f64,
    pub height_in: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareMarginIn {
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPrinterInfo {
    pub name: String,
    pub is_default: bool,
    pub hardware_margin_in: Option<HardwareMarginIn>,
    pub supports_duplex: Option<bool>,
    pub trays: Option<Vec<String>>,
    pub paper_sizes: Option<Vec<DesktopPrinterPaperSize>>,
}

fn default_auto_rotate() -> bool {
    true
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct PrintPagePlacement {
    pub pdfium_rotate: i32,
    pub eff_page_w_in: f64,
    pub eff_page_h_in: f64,
    pub dest_w_in: f64,
    pub dest_h_in: f64,
    pub dest_w_px: i32,
    pub dest_h_px: i32,
    pub dc_start_x: i32,
    pub dc_start_y: i32,
}

pub(crate) fn compute_print_page_placement(
    page_w_in: f64,
    page_h_in: f64,
    phys_w: i32,
    phys_h: i32,
    off_x: i32,
    off_y: i32,
    dpi_x: i32,
    dpi_y: i32,
    auto_rotate: bool,
) -> PrintPagePlacement {
    let safe_page_w = if page_w_in.is_finite() {
        page_w_in.max(0.1)
    } else {
        8.5
    };
    let safe_page_h = if page_h_in.is_finite() {
        page_h_in.max(0.1)
    } else {
        11.0
    };
    let safe_phys_w = phys_w.max(1);
    let safe_phys_h = phys_h.max(1);
    let safe_off_x = off_x.max(0);
    let safe_off_y = off_y.max(0);
    let safe_dpi_x = if dpi_x > 0 { dpi_x } else { 300 };
    let safe_dpi_y = if dpi_y > 0 { dpi_y } else { 300 };

    let phys_w_in = safe_phys_w as f64 / safe_dpi_x as f64;
    let phys_h_in = safe_phys_h as f64 / safe_dpi_y as f64;

    let page_is_landscape = safe_page_w > safe_page_h + 1e-3;
    let page_is_portrait = safe_page_h > safe_page_w + 1e-3;
    let sheet_is_landscape = phys_w_in > phys_h_in + 1e-3;
    let sheet_is_portrait = phys_h_in > phys_w_in + 1e-3;
    let orientations_disagree =
        (page_is_landscape && sheet_is_portrait) || (page_is_portrait && sheet_is_landscape);
    let rotate_90_cw = auto_rotate && orientations_disagree;
    let pdfium_rotate = if rotate_90_cw { 1 } else { 0 };

    let (eff_page_w_in, eff_page_h_in) = if rotate_90_cw {
        (safe_page_h, safe_page_w)
    } else {
        (safe_page_w, safe_page_h)
    };

    let scale = (phys_w_in / eff_page_w_in).min(phys_h_in / eff_page_h_in);
    let dest_w_in = eff_page_w_in * scale;
    let dest_h_in = eff_page_h_in * scale;

    let dest_w_px = (dest_w_in * safe_dpi_x as f64)
        .round()
        .clamp(1.0, safe_phys_w as f64) as i32;
    let dest_h_px = (dest_h_in * safe_dpi_y as f64)
        .round()
        .clamp(1.0, safe_phys_h as f64) as i32;

    let sheet_margin_x_px = ((safe_phys_w - dest_w_px) as f64 / 2.0).round() as i32;
    let sheet_margin_y_px = ((safe_phys_h - dest_h_px) as f64 / 2.0).round() as i32;
    let dc_start_x = sheet_margin_x_px - safe_off_x;
    let dc_start_y = sheet_margin_y_px - safe_off_y;

    PrintPagePlacement {
        pdfium_rotate,
        eff_page_w_in,
        eff_page_h_in,
        dest_w_in,
        dest_h_in,
        dest_w_px,
        dest_h_px,
        dc_start_x,
        dc_start_y,
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativePrintMetadata {
    pub job_name: String,
    pub printer_name: String,
    pub copies: u32,
    pub collate: bool,
    pub duplex: String,
    #[serde(default)]
    pub paper_tray: Option<String>,
    pub paper_width_in: f64,
    pub paper_height_in: f64,
    pub landscape: bool,
    pub print_as_image: bool,
    pub print_as_image_dpi: u32,
    #[serde(default)]
    pub choose_paper_source_by_pdf_size: bool,
    #[serde(default = "default_auto_rotate")]
    pub auto_rotate: bool,
    #[serde(default)]
    pub true_black_scanned_text: bool,
    #[serde(default)]
    pub true_black_include_blueprints: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNativePrintResult {
    pub dispatched: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn percent_decode(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("Incomplete percent-encoding in x-print-payload header".to_string());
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
    String::from_utf8(out).map_err(|e| format!("Decoded x-print-payload is not valid UTF-8: {e}"))
}

#[tauri::command]
pub async fn desktop_list_printers() -> Result<Vec<DesktopPrinterInfo>, String> {
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(windows_impl::list_printers)
            .await
            .map_err(|e| format!("Printer enumeration task failed: {e}"))?
    }

    #[cfg(not(target_os = "windows"))]
    {
        Ok(Vec::new())
    }
}

#[tauri::command]
pub async fn desktop_open_printer_properties(
    window: WebviewWindow,
    printer_name: String,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let hwnd_raw = window
            .hwnd()
            .map(|h| h.0 as isize)
            .unwrap_or(0);

        tauri::async_runtime::spawn_blocking(move || {
            windows_impl::open_printer_properties(hwnd_raw, &printer_name)
        })
        .await
        .map_err(|e| format!("Printer properties task failed: {e}"))?
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, printer_name);
        Err("Printer properties dialog is only supported on Windows".into())
    }
}

#[tauri::command]
pub fn desktop_cancel_print_native() -> Result<(), String> {
    PRINT_CANCEL_REQUESTED.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn desktop_flatten_native_annots_for_print(
    state: tauri::State<'_, crate::desktop_render::RenderEngineState>,
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let pdf_bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(data) => data.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err(
                "Expected raw binary PDF body for desktop_flatten_native_annots_for_print"
                    .to_string(),
            );
        }
    };
    if pdf_bytes.is_empty() {
        return Err("PDF payload is empty".to_string());
    }

    let rx = state.enqueue_standalone_query(
        0,
        crate::pdfium_worker::WorkerRequest::FlattenNativeAnnotsForPrint,
        pdf_bytes,
    )?;
    let out_bytes = rx
        .await
        .map_err(|_| "Render worker dropped FlattenNativeAnnotsForPrint channel".to_string())??;
    Ok(tauri::ipc::Response::new(out_bytes))
}

#[tauri::command]
pub async fn desktop_print_pdf_native(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<DesktopNativePrintResult, String> {
    PRINT_CANCEL_REQUESTED.store(false, Ordering::SeqCst);

    let raw_header = request
        .headers()
        .get("x-print-payload")
        .ok_or_else(|| "Missing x-print-payload header".to_string())?
        .to_str()
        .map_err(|e| format!("Invalid x-print-payload header: {e}"))?;

    let json_str = percent_decode(raw_header)?;
    let meta: NativePrintMetadata = serde_json::from_str(&json_str)
        .map_err(|e| format!("Failed to parse x-print-payload JSON: {e}"))?;

    let pdf_bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(data) => data.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("Expected raw binary PDF body for desktop_print_pdf_native".to_string());
        }
    };

    if pdf_bytes.is_empty() {
        return Err("PDF payload is empty".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let resource_dir = app.path().resource_dir().ok();
        let app_handle = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            windows_impl::print_pdf_native(
                resource_dir.as_deref(),
                &meta,
                &pdf_bytes,
                &app_handle,
            )
        })
        .await
        .map_err(|e| format!("Native print task failed: {e}"))?
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        tauri::async_runtime::spawn_blocking(move || {
            unix_impl::print_pdf_native(&meta, &pdf_bytes)
        })
        .await
        .map_err(|e| format!("Native print task failed: {e}"))?
    }
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::{
        emit_print_progress, DesktopNativePrintResult, DesktopPrinterInfo,
        DesktopPrinterPaperSize, HardwareMarginIn, NativePrintMetadata, PRINT_CANCEL_REQUESTED,
    };
    use crate::desktop_print_scan::{
        apply_true_black_scan_pass_bgra, inspect_print_scan_pages_from_bytes,
        plan_true_black_routes, rewrite_option_b_xobjects_in_memory, TrueBlackPageRoute,
    };
    use pdfium_render::prelude::*;
    use std::borrow::Cow;
    use std::ffi::c_void;
    use std::path::Path;
    use std::sync::atomic::Ordering;
    #[cfg(debug_assertions)]
    use std::time::Instant;
    use windows::core::{s, w, PCWSTR, PWSTR};
    use windows::Win32::Foundation::{HWND, POINT};
    use windows::Win32::Graphics::Gdi::{
        CreateDCW, DeleteDC, GetDeviceCaps, ResetDCW, RestoreDC, SaveDC, SetBrushOrgEx, SetMapMode,
        SetStretchBltMode, SetViewportExtEx, SetWindowExtEx, StretchDIBits, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, COLORONCOLOR, DEVMODEW, DIB_RGB_COLORS, DMCOLLATE_FALSE,
        DMCOLLATE_TRUE, DMDUP_HORIZONTAL, DMDUP_SIMPLEX, DMDUP_VERTICAL, DMORIENT_LANDSCAPE,
        DMORIENT_PORTRAIT, DM_COLLATE, DM_COPIES, DM_DEFAULTSOURCE, DM_DUPLEX, DM_IN_BUFFER,
        DM_IN_PROMPT, DM_ORIENTATION, DM_OUT_BUFFER, DM_PAPERLENGTH, DM_PAPERSIZE, DM_PAPERWIDTH,
        HALFTONE, HDC, HORZRES, LOGPIXELSX, LOGPIXELSY, MM_ANISOTROPIC, PHYSICALHEIGHT,
        PHYSICALOFFSETX, PHYSICALOFFSETY, PHYSICALWIDTH, SRCCOPY, VERTRES,
    };
    use windows::Win32::Graphics::Printing::{
        ClosePrinter, DocumentPropertiesW, EnumPrintersW, GetDefaultPrinterW, OpenPrinterW,
        PRINTER_ENUM_CONNECTIONS, PRINTER_ENUM_LOCAL, PRINTER_HANDLE, PRINTER_INFO_2W,
    };
    use windows::Win32::Storage::Xps::{
        AbortDoc, DeviceCapabilitiesW, EndDoc, EndPage, StartDocW, StartPage, DC_BINNAMES, DC_BINS,
        DC_DUPLEX, DC_PAPERNAMES, DC_PAPERS, DC_PAPERSIZE, DOCINFOW,
    };
    use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};

    struct PrinterHandleGuard(PRINTER_HANDLE);

    impl Drop for PrinterHandleGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = ClosePrinter(self.0);
            }
        }
    }

    struct DcGuard(HDC);

    impl Drop for DcGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = DeleteDC(self.0);
            }
        }
    }

    struct PrintDocGuard {
        hdc: HDC,
        active: bool,
    }

    impl Drop for PrintDocGuard {
        fn drop(&mut self) {
            if self.active {
                unsafe {
                    let _ = AbortDoc(self.hdc);
                }
            }
        }
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn decode_fixed_wide(slice: &[u16]) -> String {
        let len = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
        String::from_utf16_lossy(&slice[..len]).trim().to_string()
    }

    fn round_decimals(value: f64, places: u32) -> f64 {
        let factor = 10_f64.powi(places as i32);
        (value * factor).round() / factor
    }

    fn get_default_printer_name() -> Option<String> {
        unsafe {
            let mut needed: u32 = 0;
            let _ = GetDefaultPrinterW(None, &mut needed);
            if needed == 0 {
                return None;
            }

            let mut buf = vec![0u16; needed as usize];
            if GetDefaultPrinterW(Some(PWSTR(buf.as_mut_ptr())), &mut needed).as_bool() {
                let name = decode_fixed_wide(&buf);
                if !name.is_empty() {
                    return Some(name);
                }
            }
            None
        }
    }

    fn query_hardware_margins(name_wide: &[u16]) -> Option<HardwareMarginIn> {
        unsafe {
            let hdc = CreateDCW(
                w!("WINSPOOL"),
                PCWSTR(name_wide.as_ptr()),
                PCWSTR::null(),
                None,
            );
            if hdc.is_invalid() {
                return None;
            }

            let dpi_x = GetDeviceCaps(Some(hdc), LOGPIXELSX);
            let dpi_y = GetDeviceCaps(Some(hdc), LOGPIXELSY);
            let phys_w = GetDeviceCaps(Some(hdc), PHYSICALWIDTH);
            let phys_h = GetDeviceCaps(Some(hdc), PHYSICALHEIGHT);
            let horz_res = GetDeviceCaps(Some(hdc), HORZRES);
            let vert_res = GetDeviceCaps(Some(hdc), VERTRES);
            let off_x = GetDeviceCaps(Some(hdc), PHYSICALOFFSETX);
            let off_y = GetDeviceCaps(Some(hdc), PHYSICALOFFSETY);

            let _ = DeleteDC(hdc);

            if dpi_x <= 0 || dpi_y <= 0 {
                return None;
            }

            let left = round_decimals(off_x.max(0) as f64 / dpi_x as f64, 4);
            let top = round_decimals(off_y.max(0) as f64 / dpi_y as f64, 4);
            let right = round_decimals((phys_w - off_x - horz_res).max(0) as f64 / dpi_x as f64, 4);
            let bottom =
                round_decimals((phys_h - off_y - vert_res).max(0) as f64 / dpi_y as f64, 4);

            Some(HardwareMarginIn {
                top,
                right,
                bottom,
                left,
            })
        }
    }

    fn query_supports_duplex(name_wide: &[u16], port_pcwstr: PCWSTR) -> Option<bool> {
        unsafe {
            let res = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                port_pcwstr,
                DC_DUPLEX,
                None,
                None,
            );
            if res < 0 {
                None
            } else {
                Some(res == 1)
            }
        }
    }

    fn query_trays(name_wide: &[u16], port_pcwstr: PCWSTR) -> Option<Vec<String>> {
        unsafe {
            let count = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                port_pcwstr,
                DC_BINNAMES,
                None,
                None,
            );
            if count <= 0 {
                return None;
            }

            let count_usize = count as usize;
            let mut buf = vec![0u16; count_usize * 24];
            let filled = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                port_pcwstr,
                DC_BINNAMES,
                Some(PWSTR(buf.as_mut_ptr())),
                None,
            );
            if filled <= 0 {
                return None;
            }

            let actual = (filled as usize).min(count_usize);
            let mut trays = Vec::with_capacity(actual);
            for chunk in buf.chunks_exact(24).take(actual) {
                let name = decode_fixed_wide(chunk);
                if !name.is_empty() && !trays.contains(&name) {
                    trays.push(name);
                }
            }

            if trays.is_empty() {
                None
            } else {
                Some(trays)
            }
        }
    }

    fn query_paper_sizes(
        name_wide: &[u16],
        port_pcwstr: PCWSTR,
    ) -> Option<Vec<DesktopPrinterPaperSize>> {
        unsafe {
            let paper_id_count = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                port_pcwstr,
                DC_PAPERS,
                None,
                None,
            );
            let paper_name_count = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                port_pcwstr,
                DC_PAPERNAMES,
                None,
                None,
            );
            let paper_size_count = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                port_pcwstr,
                DC_PAPERSIZE,
                None,
                None,
            );

            if paper_id_count <= 0 || paper_name_count <= 0 || paper_size_count <= 0 {
                return None;
            }

            let mut paper_ids = vec![0u16; paper_id_count as usize];
            let filled_ids = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                port_pcwstr,
                DC_PAPERS,
                Some(PWSTR(paper_ids.as_mut_ptr())),
                None,
            );

            let mut paper_names = vec![0u16; paper_name_count as usize * 64];
            let filled_names = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                port_pcwstr,
                DC_PAPERNAMES,
                Some(PWSTR(paper_names.as_mut_ptr())),
                None,
            );

            let mut paper_dims = vec![POINT::default(); paper_size_count as usize];
            let filled_dims = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                port_pcwstr,
                DC_PAPERSIZE,
                Some(PWSTR(paper_dims.as_mut_ptr() as *mut u16)),
                None,
            );

            if filled_ids <= 0 || filled_names <= 0 || filled_dims <= 0 {
                return None;
            }

            let count = (filled_ids as usize)
                .min(filled_names as usize)
                .min(filled_dims as usize);

            let mut result = Vec::with_capacity(count);
            for i in 0..count {
                let label = decode_fixed_wide(&paper_names[i * 64..(i + 1) * 64]);
                let width_in = round_decimals(paper_dims[i].x as f64 / 254.0, 3);
                let height_in = round_decimals(paper_dims[i].y as f64 / 254.0, 3);

                if label.is_empty() || width_in <= 0.0 || height_in <= 0.0 {
                    continue;
                }

                result.push(DesktopPrinterPaperSize {
                    id: paper_ids[i].to_string(),
                    label,
                    width_in,
                    height_in,
                });
            }

            if result.is_empty() {
                None
            } else {
                Some(result)
            }
        }
    }

    pub fn list_printers() -> Result<Vec<DesktopPrinterInfo>, String> {
        let default_printer = get_default_printer_name();

        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        let mut needed: u32 = 0;
        let mut returned: u32 = 0;

        unsafe {
            let _ = EnumPrintersW(flags, PCWSTR::null(), 2, None, &mut needed, &mut returned);
        }

        if needed == 0 {
            return Ok(Vec::new());
        }

        let mut buf = vec![0u8; needed as usize];
        unsafe {
            EnumPrintersW(
                flags,
                PCWSTR::null(),
                2,
                Some(&mut buf),
                &mut needed,
                &mut returned,
            )
            .map_err(|e| format!("EnumPrintersW failed: {e}"))?;
        }

        let info_slice = unsafe {
            std::slice::from_raw_parts(buf.as_ptr() as *const PRINTER_INFO_2W, returned as usize)
        };

        let mut printers = Vec::with_capacity(info_slice.len());
        for info in info_slice {
            if info.pPrinterName.is_null() {
                continue;
            }

            let name = unsafe { info.pPrinterName.to_string() }
                .unwrap_or_default()
                .trim()
                .to_string();
            if name.is_empty() {
                continue;
            }

            let name_wide = to_wide_null(&name);
            let port_wide = if !info.pPortName.is_null() {
                unsafe { info.pPortName.to_string() }
                    .ok()
                    .map(|p| p.trim().to_string())
                    .filter(|p| !p.is_empty())
                    .map(|p| to_wide_null(&p))
            } else {
                None
            };
            let port_pcwstr = port_wide
                .as_ref()
                .map(|w| PCWSTR(w.as_ptr()))
                .unwrap_or_else(PCWSTR::null);

            let is_default = default_printer
                .as_deref()
                .map(|def| def.eq_ignore_ascii_case(&name))
                .unwrap_or(false);

            let hardware_margin_in = query_hardware_margins(&name_wide);
            let supports_duplex = query_supports_duplex(&name_wide, port_pcwstr);
            let trays = query_trays(&name_wide, port_pcwstr);
            let paper_sizes = query_paper_sizes(&name_wide, port_pcwstr);

            printers.push(DesktopPrinterInfo {
                name,
                is_default,
                hardware_margin_in,
                supports_duplex,
                trays,
                paper_sizes,
            });
        }

        printers.sort_by(|a, b| {
            b.is_default
                .cmp(&a.is_default)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        Ok(printers)
    }

    pub fn open_printer_properties(hwnd_raw: isize, printer_name: &str) -> Result<(), String> {
        let trimmed = printer_name.trim();
        if trimmed.is_empty() {
            return Err("Printer name cannot be empty".into());
        }

        let name_wide = to_wide_null(trimmed);
        let hwnd = HWND(hwnd_raw as *mut c_void);

        unsafe {
            let mut hprinter = PRINTER_HANDLE::default();
            OpenPrinterW(PCWSTR(name_wide.as_ptr()), &mut hprinter, None)
                .map_err(|e| format!("Failed to open printer '{trimmed}': {e}"))?;
            let _guard = PrinterHandleGuard(hprinter);

            let needed = DocumentPropertiesW(
                Some(hwnd),
                hprinter,
                PCWSTR(name_wide.as_ptr()),
                None,
                None,
                0,
            );
            if needed <= 0 {
                return Err(format!(
                    "Failed to query DEVMODE size for printer '{trimmed}'"
                ));
            }

            let mut devmode_buf = vec![0u64; (needed as usize).div_ceil(8)];
            let devmode_ptr = devmode_buf.as_mut_ptr() as *mut DEVMODEW;

            let init_res = DocumentPropertiesW(
                Some(hwnd),
                hprinter,
                PCWSTR(name_wide.as_ptr()),
                Some(devmode_ptr),
                None,
                DM_OUT_BUFFER.0,
            );
            if init_res < 0 {
                return Err(format!(
                    "Failed to read default printer settings for '{trimmed}'"
                ));
            }

            let prompt_res = DocumentPropertiesW(
                Some(hwnd),
                hprinter,
                PCWSTR(name_wide.as_ptr()),
                Some(devmode_ptr),
                Some(devmode_ptr as *const DEVMODEW),
                (DM_IN_BUFFER | DM_IN_PROMPT | DM_OUT_BUFFER).0,
            );
            if prompt_res < 0 {
                return Err(format!(
                    "Failed to open printer properties dialog for '{trimmed}'"
                ));
            }
        }

        Ok(())
    }

    fn bind_pdfium(resource_dir: Option<&Path>) -> Result<Pdfium, String> {
        match crate::desktop_render::locate_pdfium_dll(resource_dir) {
            Ok(path) => match Pdfium::bind_to_library(&path) {
                Ok(bindings) => Ok(Pdfium::new(bindings)),
                Err(bind_err) => match Pdfium::bind_to_system_library() {
                    Ok(bindings) => Ok(Pdfium::new(bindings)),
                    Err(sys_err) => Err(format!(
                        "Could not load pdfium.dll from '{}': {bind_err}; system PATH fallback failed: {sys_err}",
                        path.display()
                    )),
                },
            },
            Err(locate_err) => match Pdfium::bind_to_system_library() {
                Ok(bindings) => Ok(Pdfium::new(bindings)),
                Err(sys_err) => Err(format!("{locate_err}; system PATH: {sys_err}")),
            },
        }
    }

    fn find_bin_id_for_tray(name_wide: &[u16], tray_name: &str) -> Option<i16> {
        let target = tray_name.trim();
        if target.is_empty() {
            return None;
        }

        unsafe {
            let bin_name_count = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                PCWSTR::null(),
                DC_BINNAMES,
                None,
                None,
            );
            let bin_id_count = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                PCWSTR::null(),
                DC_BINS,
                None,
                None,
            );
            if bin_name_count <= 0 || bin_id_count <= 0 {
                return None;
            }

            let mut names_buf = vec![0u16; bin_name_count as usize * 24];
            let filled_names = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                PCWSTR::null(),
                DC_BINNAMES,
                Some(PWSTR(names_buf.as_mut_ptr())),
                None,
            );

            let mut bins_buf = vec![0u16; bin_id_count as usize];
            let filled_bins = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                PCWSTR::null(),
                DC_BINS,
                Some(PWSTR(bins_buf.as_mut_ptr())),
                None,
            );

            if filled_names <= 0 || filled_bins <= 0 {
                return None;
            }

            let count = (filled_names as usize).min(filled_bins as usize);
            for i in 0..count {
                let name = decode_fixed_wide(&names_buf[i * 24..(i + 1) * 24]);
                if name.eq_ignore_ascii_case(target) {
                    return Some(bins_buf[i] as i16);
                }
            }
        }

        None
    }

    const DMPAPER_USER_ID: i16 = 256;
    const PAPER_MATCH_TOLERANCE_IN: f64 = 0.12;

    fn query_printer_paper_table(name_wide: &[u16]) -> Vec<(i16, f64, f64)> {
        unsafe {
            let paper_id_count = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                PCWSTR::null(),
                DC_PAPERS,
                None,
                None,
            );
            let paper_size_count = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                PCWSTR::null(),
                DC_PAPERSIZE,
                None,
                None,
            );
            if paper_id_count <= 0 || paper_size_count <= 0 {
                return Vec::new();
            }

            let mut paper_ids = vec![0u16; paper_id_count as usize];
            let filled_ids = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                PCWSTR::null(),
                DC_PAPERS,
                Some(PWSTR(paper_ids.as_mut_ptr())),
                None,
            );

            let mut paper_dims = vec![POINT::default(); paper_size_count as usize];
            let filled_dims = DeviceCapabilitiesW(
                PCWSTR(name_wide.as_ptr()),
                PCWSTR::null(),
                DC_PAPERSIZE,
                Some(PWSTR(paper_dims.as_mut_ptr() as *mut u16)),
                None,
            );

            if filled_ids <= 0 || filled_dims <= 0 {
                return Vec::new();
            }

            let count = (filled_ids as usize).min(filled_dims as usize);
            let mut result = Vec::with_capacity(count);
            for i in 0..count {
                let id = paper_ids[i] as i16;
                let w_in = paper_dims[i].x as f64 / 254.0;
                let h_in = paper_dims[i].y as f64 / 254.0;
                if id > 0 && w_in > 0.0 && h_in > 0.0 {
                    result.push((id, w_in, h_in));
                }
            }
            result
        }
    }

    fn match_standard_paper_id(
        papers: &[(i16, f64, f64)],
        short_edge_in: f64,
        long_edge_in: f64,
    ) -> Option<i16> {
        let mut best: Option<(i16, f64)> = None;
        for &(id, w_in, h_in) in papers {
            let direct_ok = (w_in - short_edge_in).abs() <= PAPER_MATCH_TOLERANCE_IN
                && (h_in - long_edge_in).abs() <= PAPER_MATCH_TOLERANCE_IN;
            let swapped_ok = (h_in - short_edge_in).abs() <= PAPER_MATCH_TOLERANCE_IN
                && (w_in - long_edge_in).abs() <= PAPER_MATCH_TOLERANCE_IN;

            let err = match (direct_ok, swapped_ok) {
                (true, true) => {
                    let e1 = (w_in - short_edge_in).abs() + (h_in - long_edge_in).abs();
                    let e2 = (h_in - short_edge_in).abs() + (w_in - long_edge_in).abs();
                    Some(e1.min(e2))
                }
                (true, false) => Some((w_in - short_edge_in).abs() + (h_in - long_edge_in).abs()),
                (false, true) => Some((h_in - short_edge_in).abs() + (w_in - long_edge_in).abs()),
                (false, false) => None,
            };

            if let Some(err) = err {
                if best.map(|(_, best_err)| err < best_err).unwrap_or(true) {
                    best = Some((id, err));
                }
            }
        }
        best.map(|(id, _)| id)
    }

    unsafe fn apply_paper_to_devmode(
        dm: &mut DEVMODEW,
        papers: &[(i16, f64, f64)],
        width_in: f64,
        height_in: f64,
        landscape: bool,
    ) {
        dm.Anonymous1.Anonymous1.dmOrientation = if landscape {
            DMORIENT_LANDSCAPE as i16
        } else {
            DMORIENT_PORTRAIT as i16
        };
        dm.dmFields |= DM_ORIENTATION;

        if width_in > 0.0 && height_in > 0.0 {
            let short_edge_in = width_in.min(height_in);
            let long_edge_in = width_in.max(height_in);

            if let Some(matched_id) = match_standard_paper_id(papers, short_edge_in, long_edge_in) {
                dm.Anonymous1.Anonymous1.dmPaperSize = matched_id;
                dm.dmFields |= DM_PAPERSIZE;
                dm.dmFields &= !(DM_PAPERWIDTH | DM_PAPERLENGTH);
            } else {
                dm.Anonymous1.Anonymous1.dmPaperSize = DMPAPER_USER_ID;
                dm.Anonymous1.Anonymous1.dmPaperWidth = (short_edge_in * 254.0)
                    .round()
                    .clamp(1.0, i16::MAX as f64)
                    as i16;
                dm.Anonymous1.Anonymous1.dmPaperLength = (long_edge_in * 254.0)
                    .round()
                    .clamp(1.0, i16::MAX as f64)
                    as i16;
                dm.dmFields |= DM_PAPERSIZE | DM_PAPERWIDTH | DM_PAPERLENGTH;
            }
        }
    }

    unsafe fn maybe_switch_page_devmode(
        hprinter: PRINTER_HANDLE,
        name_wide: &[u16],
        hdc: HDC,
        devmode_ptr: *mut DEVMODEW,
        papers: &[(i16, f64, f64)],
        page_w_in: f64,
        page_h_in: f64,
        current_page_spec: &mut Option<(f64, f64, bool)>,
    ) -> Result<(), String> {
        let short_edge_in = page_w_in.min(page_h_in);
        let long_edge_in = page_w_in.max(page_h_in);
        let is_landscape = page_w_in > page_h_in;

        let changed = match *current_page_spec {
            Some((prev_short, prev_long, prev_land)) => {
                prev_land != is_landscape
                    || (prev_short - short_edge_in).abs() > 0.05
                    || (prev_long - long_edge_in).abs() > 0.05
            }
            None => true,
        };

        if !changed {
            return Ok(());
        }

        apply_paper_to_devmode(&mut *devmode_ptr, papers, page_w_in, page_h_in, is_landscape);

        let merge_res = DocumentPropertiesW(
            None,
            hprinter,
            PCWSTR(name_wide.as_ptr()),
            Some(devmode_ptr),
            Some(devmode_ptr as *const DEVMODEW),
            (DM_IN_BUFFER | DM_OUT_BUFFER).0,
        );
        if merge_res < 0 {
            return Err("Failed to update DEVMODE for per-page paper size".into());
        }

        let reset_hdc = ResetDCW(hdc, devmode_ptr as *const DEVMODEW);
        if reset_hdc.is_invalid() {
            return Err("ResetDCW failed while switching per-page paper size".into());
        }

        *current_page_spec = Some((short_edge_in, long_edge_in, is_landscape));
        Ok(())
    }

    type FpdfRenderPageFn = unsafe extern "system" fn(
        dc: *mut c_void,
        page: FPDF_PAGE,
        start_x: i32,
        start_y: i32,
        size_x: i32,
        size_y: i32,
        rotate: i32,
        flags: i32,
    );

    type FpdfSetPrintModeFn = unsafe extern "system" fn(mode: i32);

    fn resolve_fpdf_render_page() -> Result<FpdfRenderPageFn, String> {
        unsafe {
            let hmod = GetModuleHandleW(w!("pdfium.dll"))
                .map_err(|e| format!("Failed to locate loaded pdfium.dll module: {e}"))?;
            let proc = GetProcAddress(hmod, s!("FPDF_RenderPage")).ok_or_else(|| {
                "pdfium.dll does not export FPDF_RenderPage (Windows GDI vector rendering symbol)"
                    .to_string()
            })?;
            Ok(std::mem::transmute::<
                unsafe extern "system" fn() -> isize,
                FpdfRenderPageFn,
            >(proc))
        }
    }

    fn resolve_fpdf_set_print_mode() -> Option<FpdfSetPrintModeFn> {
        unsafe {
            let hmod = GetModuleHandleW(w!("pdfium.dll")).ok()?;
            let proc = GetProcAddress(hmod, s!("FPDF_SetPrintMode"))?;
            Some(std::mem::transmute::<
                unsafe extern "system" fn() -> isize,
                FpdfSetPrintModeFn,
            >(proc))
        }
    }

    struct RawPdfDocGuard<'a> {
        bindings: &'a dyn PdfiumLibraryBindings,
        handle: FPDF_DOCUMENT,
        form_handle: FPDF_FORMHANDLE,
        // Declared after `form_handle` so `FPDFDOC_ExitFormFillEnvironment` runs
        // before this heap-pinned `FPDF_FORMFILLINFO` is dropped.
        _form_fill_info: Box<FPDF_FORMFILLINFO>,
    }

    impl Drop for RawPdfDocGuard<'_> {
        fn drop(&mut self) {
            if !self.form_handle.is_null() {
                self.bindings.FPDFDOC_ExitFormFillEnvironment(self.form_handle);
                self.form_handle = std::ptr::null_mut();
            }
            if !self.handle.is_null() {
                self.bindings.FPDF_CloseDocument(self.handle);
                self.handle = std::ptr::null_mut();
            }
        }
    }

    struct RawPdfPageGuard<'a> {
        bindings: &'a dyn PdfiumLibraryBindings,
        handle: FPDF_PAGE,
    }

    impl Drop for RawPdfPageGuard<'_> {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                self.bindings.FPDF_ClosePage(self.handle);
            }
        }
    }

    struct RawFormPageGuard<'a> {
        bindings: &'a dyn PdfiumLibraryBindings,
        page_handle: FPDF_PAGE,
        form_handle: FPDF_FORMHANDLE,
    }

    impl Drop for RawFormPageGuard<'_> {
        fn drop(&mut self) {
            if !self.page_handle.is_null() && !self.form_handle.is_null() {
                self.bindings
                    .FORM_OnBeforeClosePage(self.page_handle, self.form_handle);
            }
        }
    }

    struct RawBitmapGuard<'a> {
        bindings: &'a dyn PdfiumLibraryBindings,
        handle: FPDF_BITMAP,
    }

    impl Drop for RawBitmapGuard<'_> {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                self.bindings.FPDFBitmap_Destroy(self.handle);
            }
        }
    }

    fn init_raw_doc_with_form<'a>(
        bindings: &'a dyn PdfiumLibraryBindings,
        pdf_bytes: &[u8],
    ) -> Result<(RawPdfDocGuard<'a>, FPDF_DOCUMENT, FPDF_FORMHANDLE), String> {
        let doc_handle = bindings.FPDF_LoadMemDocument(pdf_bytes, None);
        if doc_handle.is_null() {
            return Err("Failed to load PDF document with PDFium".into());
        }
        let mut form_fill_info: Box<FPDF_FORMFILLINFO> = Box::new(unsafe { std::mem::zeroed() });
        form_fill_info.version = 1;
        let form_handle = bindings.FPDFDOC_InitFormFillEnvironment(
            doc_handle,
            form_fill_info.as_mut() as *mut FPDF_FORMFILLINFO,
        );
        Ok((
            RawPdfDocGuard {
                bindings,
                handle: doc_handle,
                form_handle,
                _form_fill_info: form_fill_info,
            },
            doc_handle,
            form_handle,
        ))
    }

    pub fn print_pdf_native(
        resource_dir: Option<&Path>,
        meta: &NativePrintMetadata,
        pdf_bytes: &[u8],
        app: &tauri::AppHandle,
    ) -> Result<DesktopNativePrintResult, String> {
        let printer_name = meta.printer_name.trim();
        if printer_name.is_empty() {
            return Err("Printer name cannot be empty".into());
        }

        let (effective_pdf_bytes, true_black_routes): (Cow<'_, [u8]>, Vec<TrueBlackPageRoute>) =
            if meta.true_black_scanned_text {
                let classes = inspect_print_scan_pages_from_bytes(pdf_bytes, resource_dir);
                let planned = plan_true_black_routes(
                    &classes,
                    meta.print_as_image,
                    meta.true_black_scanned_text,
                    meta.true_black_include_blueprints,
                );
                if planned
                    .iter()
                    .any(|&r| r == TrueBlackPageRoute::OptionBXObject)
                {
                    match rewrite_option_b_xobjects_in_memory(pdf_bytes, &planned) {
                        Ok((rewritten, next_routes)) => (Cow::Owned(rewritten), next_routes),
                        Err(_) => {
                            let downgraded = planned
                                .into_iter()
                                .map(|r| {
                                    if r == TrueBlackPageRoute::OptionBXObject {
                                        TrueBlackPageRoute::OptionABgraDib
                                    } else {
                                        r
                                    }
                                })
                                .collect();
                            (Cow::Borrowed(pdf_bytes), downgraded)
                        }
                    }
                } else {
                    (Cow::Borrowed(pdf_bytes), planned)
                }
            } else {
                (Cow::Borrowed(pdf_bytes), Vec::new())
            };

        let pdfium = bind_pdfium(resource_dir)?;
        let (render_page_fn, set_print_mode_fn) = if !meta.print_as_image {
            (
                Some(resolve_fpdf_render_page()?),
                resolve_fpdf_set_print_mode(),
            )
        } else {
            (None, None)
        };

        let name_wide = to_wide_null(printer_name);
        let job_title = if meta.job_name.trim().is_empty() {
            "HezPDF Document"
        } else {
            meta.job_name.trim()
        };
        let job_name_wide = to_wide_null(job_title);

        unsafe {
            let mut hprinter = PRINTER_HANDLE::default();
            OpenPrinterW(PCWSTR(name_wide.as_ptr()), &mut hprinter, None)
                .map_err(|e| format!("Failed to open printer '{printer_name}': {e}"))?;
            let _printer_guard = PrinterHandleGuard(hprinter);

            let needed = DocumentPropertiesW(
                None,
                hprinter,
                PCWSTR(name_wide.as_ptr()),
                None,
                None,
                0,
            );
            if needed <= 0 {
                return Err(format!(
                    "Failed to query DEVMODE size for printer '{printer_name}'"
                ));
            }

            let mut devmode_buf = vec![0u64; (needed as usize).div_ceil(8)];
            let devmode_ptr = devmode_buf.as_mut_ptr() as *mut DEVMODEW;

            let init_res = DocumentPropertiesW(
                None,
                hprinter,
                PCWSTR(name_wide.as_ptr()),
                Some(devmode_ptr),
                None,
                DM_OUT_BUFFER.0,
            );
            if init_res < 0 {
                return Err(format!(
                    "Failed to read default DEVMODE for printer '{printer_name}'"
                ));
            }

            let printer_papers = query_printer_paper_table(&name_wide);

            {
                let dm = &mut *devmode_ptr;
                let copies = meta.copies.max(1).min(i16::MAX as u32) as i16;
                dm.Anonymous1.Anonymous1.dmCopies = copies;
                dm.dmFields |= DM_COPIES;

                dm.dmCollate = if meta.collate {
                    DMCOLLATE_TRUE
                } else {
                    DMCOLLATE_FALSE
                };
                dm.dmFields |= DM_COLLATE;

                dm.dmDuplex = match meta.duplex.as_str() {
                    "long-edge" => DMDUP_VERTICAL,
                    "short-edge" => DMDUP_HORIZONTAL,
                    _ => DMDUP_SIMPLEX,
                };
                dm.dmFields |= DM_DUPLEX;

                apply_paper_to_devmode(
                    dm,
                    &printer_papers,
                    meta.paper_width_in,
                    meta.paper_height_in,
                    meta.landscape,
                );

                if let Some(ref tray) = meta.paper_tray {
                    if let Some(bin_id) = find_bin_id_for_tray(&name_wide, tray) {
                        dm.Anonymous1.Anonymous1.dmDefaultSource = bin_id;
                        dm.dmFields |= DM_DEFAULTSOURCE;
                    }
                }
            }

            let mut current_page_spec = if meta.paper_width_in > 0.0 && meta.paper_height_in > 0.0 {
                Some((
                    meta.paper_width_in.min(meta.paper_height_in),
                    meta.paper_width_in.max(meta.paper_height_in),
                    meta.landscape,
                ))
            } else {
                None
            };

            let merge_res = DocumentPropertiesW(
                None,
                hprinter,
                PCWSTR(name_wide.as_ptr()),
                Some(devmode_ptr),
                Some(devmode_ptr as *const DEVMODEW),
                (DM_IN_BUFFER | DM_OUT_BUFFER).0,
            );
            if merge_res < 0 {
                return Err(format!(
                    "Failed to apply print settings to DEVMODE for printer '{printer_name}'"
                ));
            }

            let hdc = CreateDCW(
                w!("WINSPOOL"),
                PCWSTR(name_wide.as_ptr()),
                PCWSTR::null(),
                Some(devmode_ptr as *const DEVMODEW),
            );
            if hdc.is_invalid() {
                return Err(format!(
                    "Failed to create printer device context for '{printer_name}'"
                ));
            }
            let _dc_guard = DcGuard(hdc);

            let doc_info = DOCINFOW {
                cbSize: std::mem::size_of::<DOCINFOW>() as i32,
                lpszDocName: PCWSTR(job_name_wide.as_ptr()),
                lpszOutput: PCWSTR::null(),
                lpszDatatype: PCWSTR::null(),
                fwType: 0,
            };

            emit_print_progress(app, 0, 0, "waiting-printer");

            let doc_id = StartDocW(hdc, &doc_info);
            if doc_id <= 0 {
                return Err(format!(
                    "StartDocW failed for printer '{printer_name}' (code {doc_id})"
                ));
            }
            let mut doc_guard = PrintDocGuard { hdc, active: true };

            #[cfg(debug_assertions)]
            let job_start = Instant::now();
            #[cfg(debug_assertions)]
            let mut total_render_ms: u128 = 0;
            #[cfg(debug_assertions)]
            let mut total_endpage_ms: u128 = 0;
            #[cfg(debug_assertions)]
            let mut pages_printed: i32 = 0;

            let bindings = pdfium.bindings();
            let (_raw_doc, doc_handle, form_handle) =
                init_raw_doc_with_form(bindings, effective_pdf_bytes.as_ref())?;

            let page_count = bindings.FPDF_GetPageCount(doc_handle);
            if page_count <= 0 {
                return Err("PDF document contains no pages".into());
            }

            let any_vector_page = render_page_fn.is_some()
                && (0..page_count).any(|idx| {
                    let route = true_black_routes
                        .get(idx as usize)
                        .copied()
                        .unwrap_or(TrueBlackPageRoute::SkipVector);
                    route != TrueBlackPageRoute::OptionABgraDib
                });
            if any_vector_page {
                if let Some(fpdf_set_print_mode) = set_print_mode_fn {
                    // FPDF_PRINTMODE_EMF (0): standard GDI vector output that honors MM_ANISOTROPIC
                    // subsampling on both PCL and PostScript drivers.
                    fpdf_set_print_mode(0);
                }
            }

            const MAX_RASTER_DIM: i32 = 14400;
            const FPDF_PRINTING_FLAG: i32 = 0x0800;
            const FPDF_ANNOT_FLAG: i32 = 0x0001;

            for page_idx in 0..page_count {
                if PRINT_CANCEL_REQUESTED.load(Ordering::SeqCst) {
                    return Err("print-cancelled".to_string());
                }
                emit_print_progress(app, page_idx + 1, page_count, "spooling");

                #[cfg(debug_assertions)]
                let page_start = Instant::now();
                #[cfg(debug_assertions)]
                let load_start = Instant::now();
                let page_handle = bindings.FPDF_LoadPage(doc_handle, page_idx);
                #[cfg(debug_assertions)]
                let load_ms = load_start.elapsed().as_millis();
                if page_handle.is_null() {
                    return Err(format!("Failed to load PDF page {}", page_idx + 1));
                }
                let _raw_page = RawPdfPageGuard {
                    bindings,
                    handle: page_handle,
                };
                let _form_page = if !form_handle.is_null() {
                    bindings.FORM_OnAfterLoadPage(page_handle, form_handle);
                    Some(RawFormPageGuard {
                        bindings,
                        page_handle,
                        form_handle,
                    })
                } else {
                    None
                };

                let page_w_in =
                    (bindings.FPDF_GetPageWidthF(page_handle) as f64 / 72.0).max(0.1);
                let page_h_in =
                    (bindings.FPDF_GetPageHeightF(page_handle) as f64 / 72.0).max(0.1);

                if meta.choose_paper_source_by_pdf_size {
                    maybe_switch_page_devmode(
                        hprinter,
                        &name_wide,
                        hdc,
                        devmode_ptr,
                        &printer_papers,
                        page_w_in,
                        page_h_in,
                        &mut current_page_spec,
                    )?;
                }

                let start_page_res = StartPage(hdc);
                if start_page_res <= 0 {
                    return Err(format!(
                        "StartPage failed on page {} (code {start_page_res})",
                        page_idx + 1
                    ));
                }

                let horz_res = GetDeviceCaps(Some(hdc), HORZRES).max(1);
                let vert_res = GetDeviceCaps(Some(hdc), VERTRES).max(1);
                let phys_w = GetDeviceCaps(Some(hdc), PHYSICALWIDTH).max(horz_res);
                let phys_h = GetDeviceCaps(Some(hdc), PHYSICALHEIGHT).max(vert_res);
                let off_x = GetDeviceCaps(Some(hdc), PHYSICALOFFSETX).max(0);
                let off_y = GetDeviceCaps(Some(hdc), PHYSICALOFFSETY).max(0);
                let raw_dpi_x = GetDeviceCaps(Some(hdc), LOGPIXELSX);
                let raw_dpi_y = GetDeviceCaps(Some(hdc), LOGPIXELSY);
                let dpi_x = if raw_dpi_x > 0 { raw_dpi_x } else { 300 };
                let dpi_y = if raw_dpi_y > 0 { raw_dpi_y } else { 300 };
                let placement = super::compute_print_page_placement(
                    page_w_in,
                    page_h_in,
                    phys_w,
                    phys_h,
                    off_x,
                    off_y,
                    dpi_x,
                    dpi_y,
                    meta.auto_rotate,
                );

                let route = true_black_routes
                    .get(page_idx as usize)
                    .copied()
                    .unwrap_or(TrueBlackPageRoute::SkipVector);
                let use_raster_for_page =
                    meta.print_as_image || route == TrueBlackPageRoute::OptionABgraDib;
                let apply_true_black_dib =
                    meta.true_black_scanned_text && route == TrueBlackPageRoute::OptionABgraDib;

                #[cfg(debug_assertions)]
                let render_ms: u128;

                if !use_raster_for_page {
                    let fpdf_render_page = render_page_fn
                        .ok_or_else(|| "Vector print function unavailable".to_string())?;
                    let max_dim = phys_w.max(phys_h);
                    let min_dpi = dpi_x.min(dpi_y);
                    let max_allowed = (24000 / max_dim.max(1)).max(1);
                    let subsample: i32 = if min_dpi >= 600 || max_dim >= 12000 {
                        1
                    } else if max_dim <= 6000 {
                        4.min(max_allowed)
                    } else {
                        2.min(max_allowed)
                    };

                    #[cfg(debug_assertions)]
                    if page_idx == 0 {
                        eprintln!(
                            "[HezPDF][Print] start pages={} dpi={}x{} phys={}x{} subsample={}",
                            page_count, dpi_x, dpi_y, phys_w, phys_h, subsample
                        );
                    }

                    let saved_dc = SaveDC(hdc);
                    let (log_start_x, log_start_y, log_dest_w, log_dest_h) = if subsample > 1 {
                        match (
                            phys_w.checked_mul(subsample),
                            phys_h.checked_mul(subsample),
                            placement.dc_start_x.checked_mul(subsample),
                            placement.dc_start_y.checked_mul(subsample),
                            placement.dest_w_px.checked_mul(subsample),
                            placement.dest_h_px.checked_mul(subsample),
                        ) {
                            (Some(sw), Some(sh), Some(sx), Some(sy), Some(dw), Some(dh)) => {
                                let _ = SetMapMode(hdc, MM_ANISOTROPIC);
                                let _ = SetWindowExtEx(hdc, sw, sh, None);
                                let _ = SetViewportExtEx(hdc, phys_w, phys_h, None);
                                (sx, sy, dw, dh)
                            }
                            _ => (
                                placement.dc_start_x,
                                placement.dc_start_y,
                                placement.dest_w_px,
                                placement.dest_h_px,
                            ),
                        }
                    } else {
                        (
                            placement.dc_start_x,
                            placement.dc_start_y,
                            placement.dest_w_px,
                            placement.dest_h_px,
                        )
                    };

                    #[cfg(debug_assertions)]
                    let render_start = Instant::now();
                    fpdf_render_page(
                        hdc.0 as *mut c_void,
                        page_handle,
                        log_start_x,
                        log_start_y,
                        log_dest_w,
                        log_dest_h,
                        placement.pdfium_rotate,
                        FPDF_PRINTING_FLAG | FPDF_ANNOT_FLAG,
                    );
                    #[cfg(debug_assertions)]
                    {
                        render_ms = render_start.elapsed().as_millis();
                    }

                    if saved_dc != 0 {
                        let _ = RestoreDC(hdc, saved_dc);
                    }

                    if PRINT_CANCEL_REQUESTED.load(Ordering::SeqCst) {
                        return Err("print-cancelled".to_string());
                    }
                } else {
                    let (raw_target_w, raw_target_h) = if apply_true_black_dib {
                        // Render 1:1 at printer physical destination resolution so GDI does not resample #000000.
                        (placement.dest_w_px.max(1), placement.dest_h_px.max(1))
                    } else {
                        let dpi = meta.print_as_image_dpi.clamp(72, 1200) as f64;
                        let target_w_from_dpi =
                            (placement.dest_w_in * dpi).round().max(1.0) as i32;
                        let target_h_from_dpi =
                            (placement.dest_h_in * dpi).round().max(1.0) as i32;
                        (
                            target_w_from_dpi.min(placement.dest_w_px).max(1),
                            target_h_from_dpi.min(placement.dest_h_px).max(1),
                        )
                    };
                    let max_dim = raw_target_w.max(raw_target_h);
                    let (target_w, target_h) = if max_dim > MAX_RASTER_DIM {
                        let scale = MAX_RASTER_DIM as f32 / max_dim as f32;
                        (
                            ((raw_target_w as f32 * scale).round() as i32).max(1),
                            ((raw_target_h as f32 * scale).round() as i32).max(1),
                        )
                    } else {
                        (raw_target_w, raw_target_h)
                    };

                    let bmp = bindings.FPDFBitmap_Create(target_w, target_h, 0);
                    if bmp.is_null() {
                        return Err(format!(
                            "FPDFBitmap_Create failed on page {} ({target_w}x{target_h})",
                            page_idx + 1
                        ));
                    }
                    let _bmp_guard = RawBitmapGuard {
                        bindings,
                        handle: bmp,
                    };

                    bindings.FPDFBitmap_FillRect(bmp, 0, 0, target_w, target_h, 0xFFFF_FFFF);

                    let render_flags = FPDF_PRINTING_FLAG | FPDF_ANNOT_FLAG;
                    #[cfg(debug_assertions)]
                    let render_start = Instant::now();
                    bindings.FPDF_RenderPageBitmap(
                        bmp,
                        page_handle,
                        0,
                        0,
                        target_w,
                        target_h,
                        placement.pdfium_rotate,
                        render_flags,
                    );
                    if !form_handle.is_null() {
                        bindings.FPDF_FFLDraw(
                            form_handle,
                            bmp,
                            page_handle,
                            0,
                            0,
                            target_w,
                            target_h,
                            placement.pdfium_rotate,
                            render_flags,
                        );
                    }
                    #[cfg(debug_assertions)]
                    {
                        render_ms = render_start.elapsed().as_millis();
                    }

                    if PRINT_CANCEL_REQUESTED.load(Ordering::SeqCst) {
                        return Err("print-cancelled".to_string());
                    }

                    let buf_ptr = bindings.FPDFBitmap_GetBuffer(bmp) as *mut u8;
                    let stride = bindings.FPDFBitmap_GetStride(bmp);
                    let row_bytes = (target_w as usize) * 4;
                    if buf_ptr.is_null() || stride < 0 || (stride as usize) < row_bytes {
                        return Err(format!(
                            "PDFium returned invalid bitmap buffer or stride on page {}",
                            page_idx + 1
                        ));
                    }
                    let stride_usize = stride as usize;
                    let mut tight_bgra: Option<Vec<u8>> = if stride_usize == row_bytes {
                        None
                    } else {
                        let mut packed = Vec::with_capacity(row_bytes * (target_h as usize));
                        for y in 0..(target_h as usize) {
                            let row = std::slice::from_raw_parts(
                                buf_ptr.add(y * stride_usize),
                                row_bytes,
                            );
                            packed.extend_from_slice(row);
                        }
                        Some(packed)
                    };

                    if apply_true_black_dib {
                        match tight_bgra {
                            Some(ref mut packed) => {
                                apply_true_black_scan_pass_bgra(
                                    packed,
                                    target_w as u32,
                                    target_h as u32,
                                    row_bytes,
                                );
                            }
                            None => {
                                let in_place = std::slice::from_raw_parts_mut(
                                    buf_ptr,
                                    stride_usize * (target_h as usize),
                                );
                                apply_true_black_scan_pass_bgra(
                                    in_place,
                                    target_w as u32,
                                    target_h as u32,
                                    stride_usize,
                                );
                            }
                        }
                    }

                    let dib_ptr = match tight_bgra {
                        Some(ref packed) => packed.as_ptr() as *const c_void,
                        None => buf_ptr as *const c_void,
                    };

                    let bmi = BITMAPINFO {
                        bmiHeader: BITMAPINFOHEADER {
                            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                            biWidth: target_w,
                            biHeight: -target_h, // top-down DIB
                            biPlanes: 1,
                            biBitCount: 32,
                            biCompression: BI_RGB.0,
                            biSizeImage: 0,
                            biXPelsPerMeter: 0,
                            biYPelsPerMeter: 0,
                            biClrUsed: 0,
                            biClrImportant: 0,
                        },
                        bmiColors: [Default::default()],
                    };

                    if apply_true_black_dib
                        && target_w == placement.dest_w_px
                        && target_h == placement.dest_h_px
                    {
                        let _ = SetStretchBltMode(hdc, COLORONCOLOR);
                    } else {
                        let _ = SetStretchBltMode(hdc, HALFTONE);
                        let _ = SetBrushOrgEx(hdc, 0, 0, None);
                    }

                    let lines = StretchDIBits(
                        hdc,
                        placement.dc_start_x,
                        placement.dc_start_y,
                        placement.dest_w_px,
                        placement.dest_h_px,
                        0,
                        0,
                        target_w,
                        target_h,
                        Some(dib_ptr),
                        &bmi,
                        DIB_RGB_COLORS,
                        SRCCOPY,
                    );
                    if lines == 0 {
                        return Err(format!("StretchDIBits failed on page {}", page_idx + 1));
                    }
                }

                #[cfg(debug_assertions)]
                let endpage_start = Instant::now();
                let end_page_res = EndPage(hdc);
                #[cfg(debug_assertions)]
                let endpage_ms = endpage_start.elapsed().as_millis();
                if end_page_res <= 0 {
                    return Err(format!(
                        "EndPage failed on page {} (code {end_page_res})",
                        page_idx + 1
                    ));
                }

                #[cfg(debug_assertions)]
                {
                    total_render_ms += render_ms;
                    total_endpage_ms += endpage_ms;
                    pages_printed += 1;
                    let page_ms = page_start.elapsed().as_millis();
                    if page_ms > 300 {
                        eprintln!(
                            "[HezPDF][Print] slow page {}/{}: {}ms (load={}ms render={}ms endpage={}ms)",
                            page_idx + 1,
                            page_count,
                            page_ms,
                            load_ms,
                            render_ms,
                            endpage_ms
                        );
                    }
                }
            }

            let end_doc_res = EndDoc(hdc);
            doc_guard.active = false;
            if end_doc_res <= 0 {
                return Err(format!(
                    "EndDoc failed for printer '{printer_name}' (code {end_doc_res})"
                ));
            }

            #[cfg(debug_assertions)]
            eprintln!(
                "[HezPDF][Print] done pages={} total={}ms (render={}ms endpage={}ms)",
                pages_printed,
                job_start.elapsed().as_millis(),
                total_render_ms,
                total_endpage_ms
            );
        }

        Ok(DesktopNativePrintResult {
            dispatched: true,
            cancelled: None,
            error: None,
        })
    }
}

#[cfg(not(target_os = "windows"))]
mod unix_impl {
    use super::{DesktopNativePrintResult, NativePrintMetadata};
    use std::process::Command;
    use std::time::{SystemTime, UNIX_EPOCH};

    pub fn print_pdf_native(
        meta: &NativePrintMetadata,
        pdf_bytes: &[u8],
    ) -> Result<DesktopNativePrintResult, String> {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_path = std::env::temp_dir().join(format!(
            "hezpdf_print_{}_{}.pdf",
            std::process::id(),
            stamp
        ));

        std::fs::write(&temp_path, pdf_bytes)
            .map_err(|e| format!("Failed to write temporary print PDF: {e}"))?;

        let mut cmd = Command::new("lp");

        let printer = meta.printer_name.trim();
        if !printer.is_empty() {
            cmd.arg("-d").arg(printer);
        }

        let job_name = meta.job_name.trim();
        if !job_name.is_empty() {
            cmd.arg("-t").arg(job_name);
        }

        cmd.arg("-n").arg(meta.copies.max(1).to_string());

        let sides = match meta.duplex.as_str() {
            "long-edge" => "two-sided-long-edge",
            "short-edge" => "two-sided-short-edge",
            _ => "one-sided",
        };
        cmd.arg("-o").arg(format!("sides={sides}"));

        if meta.paper_width_in > 0.0 && meta.paper_height_in > 0.0 {
            cmd.arg("-o").arg(format!(
                "media=Custom.{:.3}x{:.3}in",
                meta.paper_width_in, meta.paper_height_in
            ));
        }

        if meta.landscape {
            cmd.arg("-o").arg("landscape");
        }

        cmd.arg("-o")
            .arg(if meta.collate { "collate=true" } else { "collate=false" });

        cmd.arg(&temp_path);

        let output_res = cmd.output();
        let _ = std::fs::remove_file(&temp_path);

        let output = output_res.map_err(|e| format!("Failed to execute 'lp': {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(format!("lp exited with status {}: {stderr}", output.status));
        }

        Ok(DesktopNativePrintResult {
            dispatched: true,
            cancelled: None,
            error: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixed_orientation_auto_rotate_rotates_landscape_onto_portrait_sheet() {
        let p = compute_print_page_placement(11.0, 8.5, 5100, 6600, 150, 150, 600, 600, true);
        assert_eq!(p.pdfium_rotate, 1);
        assert_eq!(p.dest_w_px, 5100);
        assert_eq!(p.dest_h_px, 6600);
        assert_eq!(p.dc_start_x, -150);
        assert_eq!(p.dc_start_y, -150);
        let phys_aspect = (p.dest_w_px as f64 / 600.0) / (p.dest_h_px as f64 / 600.0);
        assert!((phys_aspect - (8.5 / 11.0)).abs() < 0.002);
    }

    #[test]
    fn mixed_orientation_auto_rotate_rotates_portrait_onto_landscape_sheet() {
        let p = compute_print_page_placement(8.5, 11.0, 6600, 5100, 150, 150, 600, 600, true);
        assert_eq!(p.pdfium_rotate, 1);
        assert_eq!(p.dest_w_px, 6600);
        assert_eq!(p.dest_h_px, 5100);
        assert_eq!(p.dc_start_x, -150);
        assert_eq!(p.dc_start_y, -150);
        let phys_aspect = (p.dest_w_px as f64 / 600.0) / (p.dest_h_px as f64 / 600.0);
        assert!((phys_aspect - (11.0 / 8.5)).abs() < 0.002);
    }

    #[test]
    fn mixed_orientation_auto_rotate_disabled_preserves_aspect_without_squash() {
        let p = compute_print_page_placement(11.0, 8.5, 5100, 6600, 150, 150, 600, 600, false);
        assert_eq!(p.pdfium_rotate, 0);
        assert_eq!(p.dest_w_px, 5100);
        assert!(p.dest_h_px < 6600);
        assert!(p.dc_start_y > -150);
        let phys_aspect = (p.dest_w_px as f64 / 600.0) / (p.dest_h_px as f64 / 600.0);
        assert!(
            (phys_aspect - (11.0 / 8.5)).abs() < 0.002,
            "expected aspect {}, got {}",
            11.0 / 8.5,
            phys_aspect
        );
    }

    #[test]
    fn non_square_dpi_and_mismatched_sheet_preserve_exact_physical_aspect() {
        let dpi_x = 600;
        let dpi_y = 300;
        let phys_w = 5100; // 8.5 in at 600 dpi
        let phys_h = 3300; // 11.0 in at 300 dpi

        // A4 portrait on Letter portrait with non-square DPI
        let a4 = compute_print_page_placement(8.27, 11.69, phys_w, phys_h, 100, 50, dpi_x, dpi_y, true);
        assert_eq!(a4.pdfium_rotate, 0);
        assert!(a4.dest_w_px <= phys_w && a4.dest_h_px <= phys_h);
        let a4_phys_aspect =
            (a4.dest_w_px as f64 / dpi_x as f64) / (a4.dest_h_px as f64 / dpi_y as f64);
        assert!(
            (a4_phys_aspect - (a4.eff_page_w_in / a4.eff_page_h_in)).abs() < 0.002,
            "A4 aspect mismatch: expected {}, got {}",
            a4.eff_page_w_in / a4.eff_page_h_in,
            a4_phys_aspect
        );

        // Landscape 11x8.5 on Letter portrait with non-square DPI and auto-rotate enabled
        let land =
            compute_print_page_placement(11.0, 8.5, phys_w, phys_h, 100, 50, dpi_x, dpi_y, true);
        assert_eq!(land.pdfium_rotate, 1);
        assert!(land.dest_w_px <= phys_w && land.dest_h_px <= phys_h);
        let land_phys_aspect =
            (land.dest_w_px as f64 / dpi_x as f64) / (land.dest_h_px as f64 / dpi_y as f64);
        assert!(
            (land_phys_aspect - (land.eff_page_w_in / land.eff_page_h_in)).abs() < 0.002,
            "Landscape aspect mismatch: expected {}, got {}",
            land.eff_page_w_in / land.eff_page_h_in,
            land_phys_aspect
        );
    }
}
