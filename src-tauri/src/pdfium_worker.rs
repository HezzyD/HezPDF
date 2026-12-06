use pdfium_render::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::PathBuf;

const MAX_HEADER_BYTES: usize = 16 * 1024 * 1024;
const MAX_PAYLOAD_BYTES: usize = 512 * 1024 * 1024;
const MAX_OPEN_DOCS: usize = 6;
const MAX_RENDER_DIM: u32 = 16384;

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "cmd")]
pub enum WorkerRequest {
    #[serde(rename = "OpenPath", rename_all = "camelCase")]
    OpenPath {
        doc_key: String,
        revision: u32,
        path: String,
    },
    #[serde(rename = "InspectPath", rename_all = "camelCase")]
    InspectPath {
        doc_key: String,
        revision: u32,
        path: String,
    },
    #[serde(rename = "OpenBytes", rename_all = "camelCase")]
    OpenBytes {
        doc_key: String,
        revision: u32,
    },
    #[serde(rename = "CloseDoc", rename_all = "camelCase")]
    CloseDoc {
        doc_key: String,
    },
    #[serde(rename = "RenderRegion", rename_all = "camelCase")]
    RenderRegion {
        doc_key: String,
        revision: u32,
        page_index: u32,
        width_px: u32,
        height_px: u32,
        #[serde(default)]
        clip_x: Option<i32>,
        #[serde(default)]
        clip_y: Option<i32>,
        #[serde(default)]
        clip_w: Option<u32>,
        #[serde(default)]
        clip_h: Option<u32>,
        #[serde(default)]
        format: Option<String>,
    },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

impl WorkerResponse {
    pub fn ok() -> Self {
        Self {
            ok: true,
            error: None,
            code: None,
        }
    }

    pub fn err(msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            error: Some(msg.into()),
            code: None,
        }
    }

    pub fn err_with_code(code: impl Into<String>, msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            error: Some(msg.into()),
            code: Some(code.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FastOpenPageDim {
    pub page_number: u32,
    pub width_pt: f32,
    pub height_pt: f32,
    pub rotation: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerInspectResult {
    pub page_count: u32,
    #[serde(rename = "page1WidthPt")]
    pub page1_width_pt: f32,
    #[serde(rename = "page1HeightPt")]
    pub page1_height_pt: f32,
    #[serde(rename = "page1Rotation")]
    pub page1_rotation: i32,
    #[serde(default)]
    pub pages: Vec<FastOpenPageDim>,
}

pub fn write_frame<W: Write>(
    writer: &mut W,
    header_json: &[u8],
    payload: &[u8],
) -> io::Result<()> {
    let header_len = u32::try_from(header_json.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "Header exceeds u32::MAX"))?;
    let payload_len = u32::try_from(payload.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "Payload exceeds u32::MAX"))?;

    writer.write_all(&header_len.to_le_bytes())?;
    writer.write_all(header_json)?;
    writer.write_all(&payload_len.to_le_bytes())?;
    if !payload.is_empty() {
        writer.write_all(payload)?;
    }
    writer.flush()
}

pub fn read_frame<R: Read>(reader: &mut R) -> io::Result<Option<(Vec<u8>, Vec<u8>)>> {
    let mut len_buf = [0u8; 4];
    match reader.read_exact(&mut len_buf) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }

    let header_len = u32::from_le_bytes(len_buf) as usize;
    if header_len == 0 || header_len > MAX_HEADER_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Invalid frame header length: {header_len}"),
        ));
    }

    let mut header = vec![0u8; header_len];
    reader.read_exact(&mut header)?;

    let mut payload_len_buf = [0u8; 4];
    reader.read_exact(&mut payload_len_buf)?;
    let payload_len = u32::from_le_bytes(payload_len_buf) as usize;
    if payload_len > MAX_PAYLOAD_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Invalid frame payload length: {payload_len}"),
        ));
    }

    let mut payload = vec![0u8; payload_len];
    if payload_len > 0 {
        reader.read_exact(&mut payload)?;
    }

    Ok(Some((header, payload)))
}

struct RawPdfDocGuard<'a> {
    bindings: &'a dyn PdfiumLibraryBindings,
    handle: FPDF_DOCUMENT,
}

impl Drop for RawPdfDocGuard<'_> {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            self.bindings.FPDF_CloseDocument(self.handle);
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

enum RawDocSource {
    Path(String),
    Bytes(Box<[u8]>),
}

struct CachedDoc<'a> {
    revision: u32,
    doc: PdfDocument<'a>,
    // `raw_doc` must be declared before `raw_source` so FPDF_CloseDocument runs
    // before any backing `Bytes` buffer is dropped.
    raw_doc: Option<RawPdfDocGuard<'a>>,
    raw_source: RawDocSource,
    last_used: u64,
}

impl<'a> CachedDoc<'a> {
    fn ensure_raw_doc(&mut self, bindings: &'a dyn PdfiumLibraryBindings) -> Result<FPDF_DOCUMENT, String> {
        if let Some(ref guard) = self.raw_doc {
            return Ok(guard.handle);
        }
        let handle = match &self.raw_source {
            RawDocSource::Path(path) => bindings.FPDF_LoadDocument(path, None),
            RawDocSource::Bytes(bytes) => bindings.FPDF_LoadMemDocument(bytes, None),
        };
        if handle.is_null() {
            return Err("Failed to open raw FPDF_DOCUMENT for clipped tile render".to_string());
        }
        self.raw_doc = Some(RawPdfDocGuard { bindings, handle });
        Ok(handle)
    }
}

fn parse_pdfium_path_arg() -> Option<PathBuf> {
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--pdfium-path" {
            if let Some(val) = args.next() {
                if !val.trim().is_empty() {
                    return Some(PathBuf::from(val));
                }
            }
        }
    }
    None
}

fn bind_worker_pdfium() -> Result<Pdfium, String> {
    if let Some(explicit_path) = parse_pdfium_path_arg() {
        if explicit_path.is_file() {
            return Pdfium::bind_to_library(&explicit_path)
                .map(Pdfium::new)
                .map_err(|e| format!("Failed to bind pdfium at '{}': {e}", explicit_path.display()));
        }
    }

    match crate::desktop_render::locate_pdfium_dll(None) {
        Ok(path) => Pdfium::bind_to_library(&path)
            .map(Pdfium::new)
            .map_err(|e| format!("Failed to bind pdfium at '{}': {e}", path.display())),
        Err(loc_err) => Pdfium::bind_to_system_library()
            .map(Pdfium::new)
            .map_err(|sys_err| format!("{loc_err}; system fallback: {sys_err}")),
    }
}

fn evict_lru_if_needed<'a>(open_docs: &mut HashMap<String, CachedDoc<'a>>) {
    while open_docs.len() >= MAX_OPEN_DOCS {
        let oldest_key = open_docs
            .iter()
            .min_by_key(|(_, entry)| entry.last_used)
            .map(|(k, _)| k.clone());
        if let Some(key) = oldest_key {
            open_docs.remove(&key);
        } else {
            break;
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

fn render_region<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    entry: &mut CachedDoc<'a>,
    page_index: u32,
    width_px: u32,
    height_px: u32,
    clip_x: Option<i32>,
    clip_y: Option<i32>,
    clip_w: Option<u32>,
    clip_h: Option<u32>,
    format: Option<&str>,
) -> Result<Vec<u8>, String> {
    if width_px == 0 || height_px == 0 {
        return Err("Render widthPx and heightPx must be > 0".to_string());
    }

    if let (Some(cx), Some(cy), Some(cw), Some(ch)) = (clip_x, clip_y, clip_w, clip_h) {
        if cw == 0 || ch == 0 {
            return Err("Clip width and height must be > 0".to_string());
        }

        let full_w = width_px.min(i32::MAX as u32) as i32;
        let full_h = height_px.min(i32::MAX as u32) as i32;
        let left = cx.max(0);
        let top = cy.max(0);
        if left >= full_w || top >= full_h {
            return Err("Clip origin is outside page bounds".to_string());
        }

        // Clamp edge tiles to remaining page bounds and MAX_RENDER_DIM
        let avail_w = (full_w - left) as u32;
        let avail_h = (full_h - top) as u32;
        let out_w = cw.min(avail_w).min(MAX_RENDER_DIM);
        let out_h = ch.min(avail_h).min(MAX_RENDER_DIM);
        if out_w == 0 || out_h == 0 {
            return Err("Clip width and height must be > 0".to_string());
        }

        let page_idx_i32 = i32::try_from(page_index)
            .map_err(|_| format!("Page index {page_index} out of range"))?;
        let raw_doc = entry.ensure_raw_doc(bindings)?;
        let page_handle = bindings.FPDF_LoadPage(raw_doc, page_idx_i32);
        if page_handle.is_null() {
            return Err(format!("Failed to load page {page_index} for tile render"));
        }
        let _page_guard = RawPdfPageGuard {
            bindings,
            handle: page_handle,
        };

        let bmp = bindings.FPDFBitmap_Create(out_w as i32, out_h as i32, 0);
        if bmp.is_null() {
            return Err(format!(
                "FPDFBitmap_Create failed for tile {out_w}x{out_h} on page {page_index}"
            ));
        }
        let _bmp_guard = RawBitmapGuard {
            bindings,
            handle: bmp,
        };

        bindings.FPDFBitmap_FillRect(bmp, 0, 0, out_w as i32, out_h as i32, 0xFFFF_FFFF);

        const FPDF_ANNOT_FLAG: i32 = 0x01;
        const FPDF_LCD_TEXT_FLAG: i32 = 0x02;
        bindings.FPDF_RenderPageBitmap(
            bmp,
            page_handle,
            -left,
            -top,
            full_w,
            full_h,
            0,
            FPDF_ANNOT_FLAG | FPDF_LCD_TEXT_FLAG,
        );

        let buf_ptr = bindings.FPDFBitmap_GetBuffer(bmp) as *const u8;
        let stride = bindings.FPDFBitmap_GetStride(bmp);
        let row_bytes = (out_w as usize) * 4;
        if buf_ptr.is_null() || stride < 0 || (stride as usize) < row_bytes {
            return Err("PDFium returned invalid bitmap buffer or stride".to_string());
        }
        let stride_usize = stride as usize;

        let is_raw_rgba = match format {
            None => true,
            Some(f) => f.eq_ignore_ascii_case("rgba"),
        };
        if is_raw_rgba {
            let mut all_white = true;
            'white_scan: for y in 0..(out_h as usize) {
                let row = unsafe {
                    std::slice::from_raw_parts(buf_ptr.add(y * stride_usize), row_bytes)
                };
                for px in row.chunks_exact(4) {
                    // `bmp` is FPDFBitmap_BGRx (opaque alpha = 0xFF in RGBA output);
                    // ORing 0xFF00_0000 checks R == 0xFF, G == 0xFF, B == 0xFF (RGBA 0xFFFF_FFFF)
                    // in u32 chunks without allocating the full RGBA tile buffer first.
                    let word = u32::from_le_bytes([px[0], px[1], px[2], px[3]]) | 0xFF00_0000;
                    if word != 0xFFFF_FFFF {
                        all_white = false;
                        break 'white_scan;
                    }
                }
            }
            if all_white {
                let mut white_out = Vec::with_capacity(12);
                white_out.extend_from_slice(&out_w.to_le_bytes());
                white_out.extend_from_slice(&out_h.to_le_bytes());
                white_out.extend_from_slice(b"WHIT");
                return Ok(white_out);
            }
        }

        let mut out = Vec::with_capacity(8 + row_bytes * (out_h as usize));
        out.extend_from_slice(&out_w.to_le_bytes());
        out.extend_from_slice(&out_h.to_le_bytes());

        for y in 0..(out_h as usize) {
            let row = unsafe {
                std::slice::from_raw_parts(buf_ptr.add(y * stride_usize), row_bytes)
            };
            for bgra in row.chunks_exact(4) {
                out.push(bgra[2]); // R
                out.push(bgra[1]); // G
                out.push(bgra[0]); // B
                out.push(255); // A (BGRx opaque)
            }
        }

        return Ok(out);
    }

    let page_idx_u16 = u16::try_from(page_index)
        .map_err(|_| format!("Page index {page_index} out of range"))?;
    let page = entry
        .doc
        .pages()
        .get(page_idx_u16)
        .map_err(|e| format!("Failed to load page {page_index}: {e}"))?;

    let is_jpeg = matches!(
        format,
        Some(f) if f.eq_ignore_ascii_case("jpeg") || f.eq_ignore_ascii_case("webp")
    );

    let config = PdfRenderConfig::new()
        .set_target_width(width_px.min(MAX_RENDER_DIM) as i32)
        .set_target_height(height_px.min(MAX_RENDER_DIM) as i32)
        .set_clear_color(PdfColor::WHITE)
        .render_annotations(true)
        .render_form_data(true)
        .use_lcd_text_rendering(!is_jpeg);

    let bitmap = page
        .render_with_config(&config)
        .map_err(|e| format!("PDFium render failed on page {page_index}: {e}"))?;

    let out_w = bitmap.width() as u32;
    let out_h = bitmap.height() as u32;
    let rgba = bitmap.as_rgba_bytes();

    if is_jpeg {
        let w_u16 = u16::try_from(out_w)
            .map_err(|_| format!("JPEG width {out_w} exceeds u16::MAX"))?;
        let h_u16 = u16::try_from(out_h)
            .map_err(|_| format!("JPEG height {out_h} exceeds u16::MAX"))?;

        let pixel_count = (out_w as usize).saturating_mul(out_h as usize);
        if rgba.len() < pixel_count.saturating_mul(4) {
            return Err(format!("Unexpected RGBA buffer length on page {page_index}"));
        }

        let mut rgb = vec![0u8; pixel_count * 3];
        let mut src_idx = 0usize;
        let mut dst_idx = 0usize;
        let src_end = pixel_count * 4;
        while src_idx < src_end {
            rgb[dst_idx] = rgba[src_idx];
            rgb[dst_idx + 1] = rgba[src_idx + 1];
            rgb[dst_idx + 2] = rgba[src_idx + 2];
            src_idx += 4;
            dst_idx += 3;
        }

        let mut out = Vec::with_capacity(pixel_count / 4);
        let encoder = jpeg_encoder::Encoder::new(&mut out, 92);
        encoder
            .encode(&rgb, w_u16, h_u16, jpeg_encoder::ColorType::Rgb)
            .map_err(|e| format!("JPEG encoding failed on page {page_index}: {e}"))?;
        return Ok(out);
    }

    let mut out = Vec::with_capacity(8 + rgba.len());
    out.extend_from_slice(&out_w.to_le_bytes());
    out.extend_from_slice(&out_h.to_le_bytes());
    out.extend_from_slice(&rgba);
    Ok(out)
}

pub fn run_pdfium_worker() -> i32 {
    let pdfium = match bind_worker_pdfium() {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[pdfium-worker] startup error: {e}");
            return 2;
        }
    };

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = BufWriter::new(stdout.lock());

    let mut open_docs: HashMap<String, CachedDoc<'_>> = HashMap::new();
    let mut access_counter: u64 = 0;

    loop {
        let frame = match read_frame(&mut reader) {
            Ok(Some(f)) => f,
            Ok(None) => break, // Clean EOF from parent
            Err(e) => {
                eprintln!("[pdfium-worker] frame read error: {e}");
                return 1;
            }
        };

        let (header_bytes, payload_bytes) = frame;
        let req: WorkerRequest = match serde_json::from_slice(&header_bytes) {
            Ok(r) => r,
            Err(e) => {
                let resp = WorkerResponse::err(format!("Invalid request JSON: {e}"));
                let resp_json = serde_json::to_vec(&resp).unwrap_or_default();
                if write_frame(&mut writer, &resp_json, &[]).is_err() {
                    return 1;
                }
                continue;
            }
        };

        let (resp, out_payload) = match req {
            WorkerRequest::OpenPath {
                doc_key,
                revision,
                path,
            } => {
                // Close any existing revision for this docKey first
                open_docs.remove(&doc_key);
                evict_lru_if_needed(&mut open_docs);
                match pdfium.load_pdf_from_file(&path, None) {
                    Ok(doc) => {
                        access_counter = access_counter.wrapping_add(1);
                        open_docs.insert(
                            doc_key,
                            CachedDoc {
                                revision,
                                doc,
                                raw_doc: None,
                                raw_source: RawDocSource::Path(path),
                                last_used: access_counter,
                            },
                        );
                        (WorkerResponse::ok(), Vec::new())
                    }
                    Err(e) => (
                        WorkerResponse::err(format!("Failed to open PDF file '{path}': {e}")),
                        Vec::new(),
                    ),
                }
            }
            WorkerRequest::InspectPath {
                doc_key,
                revision,
                path,
            } => {
                open_docs.remove(&doc_key);
                evict_lru_if_needed(&mut open_docs);
                match pdfium.load_pdf_from_file(&path, None) {
                    Ok(doc) => {
                        let inspect_res = (|| -> Result<WorkerInspectResult, String> {
                            let doc_pages = doc.pages();
                            let page_count_u16 = doc_pages.len();
                            let page_count = page_count_u16 as u32;
                            if page_count == 0 {
                                return Err(format!("PDF file '{path}' contains no pages"));
                            }

                            let page1 = doc_pages
                                .get(0)
                                .map_err(|e| format!("Failed to inspect page 1 of '{path}': {e}"))?;
                            // FPDF_GetPageWidthF / FPDF_GetPageHeightF return post-rotation
                            // displayed dimensions in points (matching PDF.js getViewport({ scale: 1 })).
                            let page1_width_pt = page1.width().value;
                            let page1_height_pt = page1.height().value;
                            let page1_rotation = match page1.rotation() {
                                Ok(PdfPageRenderRotation::Degrees90) => 90,
                                Ok(PdfPageRenderRotation::Degrees180) => 180,
                                Ok(PdfPageRenderRotation::Degrees270) => 270,
                                _ => 0,
                            };
                            drop(page1);

                            let mut pages = Vec::with_capacity(page_count as usize);
                            pages.push(FastOpenPageDim {
                                page_number: 1,
                                width_pt: page1_width_pt,
                                height_pt: page1_height_pt,
                                rotation: page1_rotation,
                            });

                            // Query remaining pages via PdfPages::page_size (FPDF_GetPageSizeByIndexF)
                            // so PDFium returns rotated visual dimensions without calling FPDF_LoadPage.
                            for idx in 1..page_count_u16 {
                                let (width_pt, height_pt) = match doc_pages.page_size(idx) {
                                    Ok(rect) => {
                                        let w = rect.width().value;
                                        let h = rect.height().value;
                                        if w > 0.0 && h > 0.0 && w.is_finite() && h.is_finite() {
                                            (w, h)
                                        } else {
                                            (page1_width_pt, page1_height_pt)
                                        }
                                    }
                                    Err(_) => (page1_width_pt, page1_height_pt),
                                };
                                pages.push(FastOpenPageDim {
                                    page_number: (idx as u32) + 1,
                                    width_pt,
                                    height_pt,
                                    rotation: 0,
                                });
                            }

                            Ok(WorkerInspectResult {
                                page_count,
                                page1_width_pt,
                                page1_height_pt,
                                page1_rotation,
                                pages,
                            })
                        })();

                        match inspect_res {
                            Ok(info) => match serde_json::to_vec(&info) {
                                Ok(json_bytes) => {
                                    access_counter = access_counter.wrapping_add(1);
                                    open_docs.insert(
                                        doc_key,
                                        CachedDoc {
                                            revision,
                                            doc,
                                            raw_doc: None,
                                            raw_source: RawDocSource::Path(path),
                                            last_used: access_counter,
                                        },
                                    );
                                    (WorkerResponse::ok(), json_bytes)
                                }
                                Err(e) => (
                                    WorkerResponse::err(format!(
                                        "Failed to serialize inspect payload: {e}"
                                    )),
                                    Vec::new(),
                                ),
                            },
                            Err(msg) => (WorkerResponse::err(msg), Vec::new()),
                        }
                    }
                    Err(e) => (
                        WorkerResponse::err(format!("Failed to open PDF file '{path}': {e}")),
                        Vec::new(),
                    ),
                }
            }
            WorkerRequest::OpenBytes { doc_key, revision } => {
                open_docs.remove(&doc_key);
                evict_lru_if_needed(&mut open_docs);
                let raw_bytes = payload_bytes.clone().into_boxed_slice();
                match pdfium.load_pdf_from_byte_vec(payload_bytes, None) {
                    Ok(doc) => {
                        access_counter = access_counter.wrapping_add(1);
                        open_docs.insert(
                            doc_key,
                            CachedDoc {
                                revision,
                                doc,
                                raw_doc: None,
                                raw_source: RawDocSource::Bytes(raw_bytes),
                                last_used: access_counter,
                            },
                        );
                        (WorkerResponse::ok(), Vec::new())
                    }
                    Err(e) => (
                        WorkerResponse::err(format!("Failed to open PDF from bytes: {e}")),
                        Vec::new(),
                    ),
                }
            }
            WorkerRequest::CloseDoc { doc_key } => {
                open_docs.remove(&doc_key);
                (WorkerResponse::ok(), Vec::new())
            }
            WorkerRequest::RenderRegion {
                doc_key,
                revision,
                page_index,
                width_px,
                height_px,
                clip_x,
                clip_y,
                clip_w,
                clip_h,
                format,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    match render_region(
                        pdfium.bindings(),
                        entry,
                        page_index,
                        width_px,
                        height_px,
                        clip_x,
                        clip_y,
                        clip_w,
                        clip_h,
                        format.as_deref(),
                    ) {
                        Ok(bytes) => (WorkerResponse::ok(), bytes),
                        Err(e) => (WorkerResponse::err(e), Vec::new()),
                    }
                }
                _ => (
                    WorkerResponse::err_with_code(
                        "DOC_NOT_OPEN",
                        format!("Document '{doc_key}' rev {revision} is not open in worker"),
                    ),
                    Vec::new(),
                ),
            },
        };

        let resp_json = serde_json::to_vec(&resp).unwrap_or_default();
        if let Err(e) = write_frame(&mut writer, &resp_json, &out_payload) {
            eprintln!("[pdfium-worker] frame write error: {e}");
            return 1;
        }
    }

    0
}
