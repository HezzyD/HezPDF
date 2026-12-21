use pdfium_render::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::ffi::c_void;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::os::raw::{c_double, c_int, c_uint, c_ulong, c_ushort};
use std::path::PathBuf;

const MAX_HEADER_BYTES: usize = 16 * 1024 * 1024;
const MAX_PAYLOAD_BYTES: usize = 512 * 1024 * 1024;
const MAX_OPEN_DOCS: usize = 6;
const MAX_RENDER_DIM: u32 = 16384;

#[derive(Debug, Clone, Serialize, Deserialize)]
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
    #[serde(rename = "ExtractPageText", rename_all = "camelCase")]
    ExtractPageText {
        doc_key: String,
        revision: u32,
        page_index: u32,
    },
    #[serde(rename = "ExtractPageVectorLines", rename_all = "camelCase")]
    ExtractPageVectorLines {
        doc_key: String,
        revision: u32,
        page_index: u32,
    },
    #[serde(rename = "ExtractPageLinks", rename_all = "camelCase")]
    ExtractPageLinks {
        doc_key: String,
        revision: u32,
        page_index: u32,
    },
    #[serde(rename = "ExtractTitleBlockTextBatch", rename_all = "camelCase")]
    ExtractTitleBlockTextBatch {
        doc_key: String,
        revision: u32,
        page_indices: Vec<u32>,
    },
    #[serde(rename = "GetDocOutlineAndLabels", rename_all = "camelCase")]
    GetDocOutlineAndLabels {
        doc_key: String,
        revision: u32,
    },
    #[serde(rename = "SearchDocument", rename_all = "camelCase")]
    SearchDocument {
        doc_key: String,
        revision: u32,
        query: String,
        #[serde(default)]
        case_sensitive: bool,
    },
    #[serde(rename = "BuildSearchPageIndexBatch", rename_all = "camelCase")]
    BuildSearchPageIndexBatch {
        doc_key: String,
        revision: u32,
        page_indices: Vec<u32>,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopTextItem {
    pub str: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub font_size_pt: f32,
    pub angle_deg: f32,
    pub font_name: String,
    #[serde(rename = "hasEOL")]
    pub has_eol: bool,
    pub raw_width: f32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_family: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_bold: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_italic: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip, default)]
    pub char_bounds: Vec<(f32, f32)>,
    #[serde(skip, default)]
    pub prevent_merge_after: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPageTextResult {
    pub page_number: u32,
    pub width: f32,
    pub height: f32,
    pub rotation: i32,
    pub native_char_count: u32,
    pub has_native_text: bool,
    pub colors_hydrated: bool,
    pub text_items: Vec<DesktopTextItem>,
}

struct VectorOrientationTag(&'static str);

impl<'de> Deserialize<'de> for VectorOrientationTag {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        struct OrientationVisitor;
        impl<'de> serde::de::Visitor<'de> for OrientationVisitor {
            type Value = VectorOrientationTag;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("\"h\" or \"v\"")
            }
            fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
                match v {
                    "h" => Ok(VectorOrientationTag("h")),
                    "v" => Ok(VectorOrientationTag("v")),
                    other => Err(E::unknown_variant(other, &["h", "v"])),
                }
            }
        }
        deserializer.deserialize_str(OrientationVisitor)
    }
}

struct VectorTag(&'static str);

impl<'de> Deserialize<'de> for VectorTag {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        struct VectorTagVisitor;
        impl<'de> serde::de::Visitor<'de> for VectorTagVisitor {
            type Value = VectorTag;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("\"vector\"")
            }
            fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
                match v {
                    "vector" => Ok(VectorTag("vector")),
                    other => Err(E::unknown_variant(other, &["vector"])),
                }
            }
        }
        deserializer.deserialize_str(VectorTagVisitor)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopVectorLine {
    pub orientation: &'static str,
    pub pos_pt: f32,
    pub start_pt: f32,
    pub end_pt: f32,
    pub source: &'static str,
    pub origin: &'static str,
    pub thickness_pt: f32,
}

impl<'de> Deserialize<'de> for DesktopVectorLine {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct RawDesktopVectorLine {
            orientation: VectorOrientationTag,
            pos_pt: f32,
            start_pt: f32,
            end_pt: f32,
            source: VectorTag,
            origin: VectorTag,
            thickness_pt: f32,
        }
        let raw = RawDesktopVectorLine::deserialize(deserializer)?;
        Ok(Self {
            orientation: raw.orientation.0,
            pos_pt: raw.pos_pt,
            start_pt: raw.start_pt,
            end_pt: raw.end_pt,
            source: raw.source.0,
            origin: raw.origin.0,
            thickness_pt: raw.thickness_pt,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPageVectorLinesResult {
    pub page_number: u32,
    pub width: f32,
    pub height: f32,
    pub has_images: bool,
    pub vector_lines: Vec<DesktopVectorLine>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPageLink {
    pub kind: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_page: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_y_norm: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uri: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPageLinksResult {
    pub page_index: u32,
    pub links: Vec<DesktopPageLink>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopOutlineEntry {
    pub title: String,
    pub page_number: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopDocOutlineAndLabelsResult {
    pub outlines: Vec<DesktopOutlineEntry>,
    pub page_labels: Vec<Option<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSearchMatch {
    pub page_number: u32,
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSearchDocumentResult {
    pub matches: Vec<DesktopSearchMatch>,
    pub low_text_pages: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactSearchRun {
    pub text: String,
    pub x0: u16,
    pub y0: u16,
    pub x1: u16,
    pub y1: u16,
    pub angle_deg: i16,
    pub font_size_q: u16,
    pub has_eol: bool,
    pub gap_from_prev_is_large: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub char_starts_q: Vec<u16>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub char_ends_q: Vec<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSearchIndex {
    pub page_number: u32,
    pub non_whitespace_chars: u32,
    pub runs: Vec<CompactSearchRun>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPageIndexBatchResult {
    pub page_count: u32,
    pub pages: Vec<PageSearchIndex>,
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

struct RawPdfTextPageGuard<'a> {
    bindings: &'a dyn PdfiumLibraryBindings,
    handle: FPDF_TEXTPAGE,
}

impl Drop for RawPdfTextPageGuard<'_> {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            self.bindings.FPDFText_ClosePage(self.handle);
        }
    }
}

struct RawPdfSearchGuard<'a> {
    bindings: &'a dyn PdfiumLibraryBindings,
    handle: FPDF_SCHHANDLE,
}

impl Drop for RawPdfSearchGuard<'_> {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            self.bindings.FPDFText_FindClose(self.handle);
        }
    }
}

struct RawPdfWebLinksGuard<'a> {
    bindings: &'a dyn PdfiumLibraryBindings,
    handle: FPDF_PAGELINK,
}

impl Drop for RawPdfWebLinksGuard<'_> {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            self.bindings.FPDFLink_CloseWebLinks(self.handle);
        }
    }
}

enum RawDocSource {
    Path(String),
    Bytes(Box<[u8]>),
}

struct CachedDoc<'a> {
    revision: u32,
    _doc: PdfDocument<'a>,
    // `raw_doc` must be declared before `raw_source` so FPDF_CloseDocument runs
    // before any backing `Bytes` buffer is dropped.
    raw_doc: Option<RawPdfDocGuard<'a>>,
    raw_source: RawDocSource,
    // Per-page `(lowercase_normalized_page_text, non_whitespace_char_count)` cache
    // cleared automatically when this CachedDoc is replaced or closed.
    page_text_cache: Vec<Option<(String, u32)>>,
    last_used: u64,
}

impl<'a> CachedDoc<'a> {
    fn ensure_raw_doc_and_form(
        &mut self,
        bindings: &'a dyn PdfiumLibraryBindings,
    ) -> Result<(FPDF_DOCUMENT, FPDF_FORMHANDLE), String> {
        if let Some(ref guard) = self.raw_doc {
            return Ok((guard.handle, guard.form_handle));
        }
        let handle = match &self.raw_source {
            RawDocSource::Path(path) => bindings.FPDF_LoadDocument(path, None),
            RawDocSource::Bytes(bytes) => bindings.FPDF_LoadMemDocument(bytes, None),
        };
        if handle.is_null() {
            return Err("Failed to open raw FPDF_DOCUMENT for clipped tile render".to_string());
        }
        let mut form_fill_info: Box<FPDF_FORMFILLINFO> = Box::new(unsafe { std::mem::zeroed() });
        form_fill_info.version = 1;
        let form_handle = bindings.FPDFDOC_InitFormFillEnvironment(
            handle,
            form_fill_info.as_mut() as *mut FPDF_FORMFILLINFO,
        );
        self.raw_doc = Some(RawPdfDocGuard {
            bindings,
            handle,
            form_handle,
            _form_fill_info: form_fill_info,
        });
        Ok((handle, form_handle))
    }

    fn ensure_raw_doc(&mut self, bindings: &'a dyn PdfiumLibraryBindings) -> Result<FPDF_DOCUMENT, String> {
        self.ensure_raw_doc_and_form(bindings).map(|(doc, _)| doc)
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

struct RenderedRawBitmap<'a> {
    _bmp_guard: RawBitmapGuard<'a>,
    _form_page_guard: Option<RawFormPageGuard<'a>>,
    _page_guard: RawPdfPageGuard<'a>,
    buf_ptr: *const u8,
    stride_usize: usize,
}

fn render_page_bitmap_with_form<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    entry: &mut CachedDoc<'a>,
    page_index: u32,
    out_w: u32,
    out_h: u32,
    start_x: i32,
    start_y: i32,
    full_w: i32,
    full_h: i32,
    render_flags: i32,
) -> Result<RenderedRawBitmap<'a>, String> {
    let page_idx_i32 = i32::try_from(page_index)
        .map_err(|_| format!("Page index {page_index} out of range"))?;
    let (raw_doc, form_handle) = entry.ensure_raw_doc_and_form(bindings)?;
    let page_handle = bindings.FPDF_LoadPage(raw_doc, page_idx_i32);
    if page_handle.is_null() {
        return Err(format!("Failed to load page {page_index} for render"));
    }
    let page_guard = RawPdfPageGuard {
        bindings,
        handle: page_handle,
    };
    let form_page_guard = if !form_handle.is_null() {
        bindings.FORM_OnAfterLoadPage(page_handle, form_handle);
        Some(RawFormPageGuard {
            bindings,
            page_handle,
            form_handle,
        })
    } else {
        None
    };

    let bmp = bindings.FPDFBitmap_Create(out_w as i32, out_h as i32, 0);
    if bmp.is_null() {
        return Err(format!(
            "FPDFBitmap_Create failed for {out_w}x{out_h} on page {page_index}"
        ));
    }
    let bmp_guard = RawBitmapGuard {
        bindings,
        handle: bmp,
    };

    bindings.FPDFBitmap_FillRect(bmp, 0, 0, out_w as i32, out_h as i32, 0xFFFF_FFFF);
    bindings.FPDF_RenderPageBitmap(
        bmp,
        page_handle,
        start_x,
        start_y,
        full_w,
        full_h,
        0,
        render_flags,
    );
    if !form_handle.is_null() {
        bindings.FPDF_FFLDraw(
            form_handle,
            bmp,
            page_handle,
            start_x,
            start_y,
            full_w,
            full_h,
            0,
            render_flags,
        );
    }

    let buf_ptr = bindings.FPDFBitmap_GetBuffer(bmp) as *const u8;
    let stride = bindings.FPDFBitmap_GetStride(bmp);
    let row_bytes = (out_w as usize) * 4;
    if buf_ptr.is_null() || stride < 0 || (stride as usize) < row_bytes {
        return Err("PDFium returned invalid bitmap buffer or stride".to_string());
    }

    Ok(RenderedRawBitmap {
        _bmp_guard: bmp_guard,
        _form_page_guard: form_page_guard,
        _page_guard: page_guard,
        buf_ptr,
        stride_usize: stride as usize,
    })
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

    const FPDF_ANNOT_FLAG: i32 = 0x01;
    const FPDF_LCD_TEXT_FLAG: i32 = 0x02;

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

        let rendered = render_page_bitmap_with_form(
            bindings,
            entry,
            page_index,
            out_w,
            out_h,
            -left,
            -top,
            full_w,
            full_h,
            FPDF_ANNOT_FLAG | FPDF_LCD_TEXT_FLAG,
        )?;
        let buf_ptr = rendered.buf_ptr;
        let stride_usize = rendered.stride_usize;
        let row_bytes = (out_w as usize) * 4;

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

    let out_w = width_px.min(MAX_RENDER_DIM);
    let out_h = height_px.min(MAX_RENDER_DIM);
    let is_jpeg = matches!(
        format,
        Some(f) if f.eq_ignore_ascii_case("jpeg") || f.eq_ignore_ascii_case("webp")
    );
    let render_flags = FPDF_ANNOT_FLAG | if is_jpeg { 0 } else { FPDF_LCD_TEXT_FLAG };

    let rendered = render_page_bitmap_with_form(
        bindings,
        entry,
        page_index,
        out_w,
        out_h,
        0,
        0,
        out_w as i32,
        out_h as i32,
        render_flags,
    )?;
    let buf_ptr = rendered.buf_ptr;
    let stride_usize = rendered.stride_usize;
    let row_bytes = (out_w as usize) * 4;

    if is_jpeg {
        let w_u16 = u16::try_from(out_w)
            .map_err(|_| format!("JPEG width {out_w} exceeds u16::MAX"))?;
        let h_u16 = u16::try_from(out_h)
            .map_err(|_| format!("JPEG height {out_h} exceeds u16::MAX"))?;

        let pixel_count = (out_w as usize).saturating_mul(out_h as usize);
        let mut rgb = Vec::with_capacity(pixel_count * 3);
        for y in 0..(out_h as usize) {
            let row = unsafe {
                std::slice::from_raw_parts(buf_ptr.add(y * stride_usize), row_bytes)
            };
            for bgra in row.chunks_exact(4) {
                rgb.push(bgra[2]); // R
                rgb.push(bgra[1]); // G
                rgb.push(bgra[0]); // B
            }
        }

        let mut out = Vec::with_capacity(pixel_count / 4);
        let encoder = jpeg_encoder::Encoder::new(&mut out, 92);
        encoder
            .encode(&rgb, w_u16, h_u16, jpeg_encoder::ColorType::Rgb)
            .map_err(|e| format!("JPEG encoding failed on page {page_index}: {e}"))?;
        return Ok(out);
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
    Ok(out)
}

const MAX_OUTLINE_DEPTH: usize = 16;
const MAX_OUTLINE_ITEMS: usize = 5000;
const MAX_OUTLINE_VISITED: usize = 25000;
const MAX_SEARCH_MATCHES: usize = 5000;
const MAX_VECTOR_FORM_DEPTH: usize = 16;
const MAX_PAGE_LINKS: usize = 4096;
const MAX_LINK_URI_BYTES: usize = 4096;
const MAX_WEBLINK_UTF16_UNITS: usize = 2048;
const PDFACTION_GOTO_TYPE: c_ulong = 1;
const PDFACTION_URI_TYPE: c_ulong = 3;
const FPDF_MATCHCASE_FLAG: c_ulong = 0x0000_0001;
const FPDF_PAGEOBJ_PATH_TYPE: c_int = 2;
const FPDF_PAGEOBJ_IMAGE_TYPE: c_int = 3;
const FPDF_PAGEOBJ_FORM_TYPE: c_int = 5;
const FPDF_SEGMENT_LINETO_TYPE: c_int = 0;
const FPDF_SEGMENT_BEZIERTO_TYPE: c_int = 1;
const FPDF_SEGMENT_MOVETO_TYPE: c_int = 2;

#[derive(Clone, Copy, Debug)]
struct PageDisplayTransform {
    m_xx: f64,
    m_xy: f64,
    m_yx: f64,
    m_yy: f64,
    tx: f64,
    ty: f64,
}

#[inline]
fn snap_matrix_component(v: f64) -> f64 {
    if v.abs() < 1e-3 {
        0.0
    } else if (v - 1.0).abs() < 1e-3 {
        1.0
    } else if (v + 1.0).abs() < 1e-3 {
        -1.0
    } else {
        v
    }
}

impl PageDisplayTransform {
    fn from_page(
        bindings: &dyn PdfiumLibraryBindings,
        page_handle: FPDF_PAGE,
        page_w: f32,
        page_h: f32,
    ) -> Self {
        let safe_w = (page_w as f64).max(1.0);
        let safe_h = (page_h as f64).max(1.0);

        let mut bbox = FS_RECTF {
            left: 0.0,
            top: 0.0,
            right: 0.0,
            bottom: 0.0,
        };
        let (cx, cy) = if bindings.is_true(bindings.FPDF_GetPageBoundingBox(page_handle, &mut bbox))
            && bbox.left.is_finite()
            && bbox.right.is_finite()
            && bbox.top.is_finite()
            && bbox.bottom.is_finite()
        {
            (
                ((bbox.left + bbox.right) * 0.5) as f64,
                ((bbox.bottom + bbox.top) * 0.5) as f64,
            )
        } else {
            (safe_w * 0.5, safe_h * 0.5)
        };

        let max_dim = safe_w.max(safe_h);
        let scale = (32768.0_f64).min(500_000_000.0 / max_dim).max(1.0);
        let size_x = (safe_w * scale).round().max(1.0) as c_int;
        let size_y = (safe_h * scale).round().max(1.0) as c_int;
        let sx = (size_x as f64) / safe_w;
        let sy = (size_y as f64) / safe_h;

        let probe = |px: f64, py: f64| -> Option<(f64, f64)> {
            let mut dx: c_int = 0;
            let mut dy: c_int = 0;
            if bindings.is_true(bindings.FPDF_PageToDevice(
                page_handle,
                0,
                0,
                size_x,
                size_y,
                0,
                px,
                py,
                &mut dx,
                &mut dy,
            )) {
                Some(((dx as f64) / sx, (dy as f64) / sy))
            } else {
                None
            }
        };

        let step = 256.0_f64;
        if let (Some(v0), Some(v1), Some(v2)) = (
            probe(cx, cy),
            probe(cx + step, cy),
            probe(cx, cy + step),
        ) {
            let m_xx = snap_matrix_component((v1.0 - v0.0) / step);
            let m_xy = snap_matrix_component((v1.1 - v0.1) / step);
            let m_yx = snap_matrix_component((v2.0 - v0.0) / step);
            let m_yy = snap_matrix_component((v2.1 - v0.1) / step);
            let tx = v0.0 - (m_xx * cx + m_yx * cy);
            let ty = v0.1 - (m_xy * cx + m_yy * cy);
            return Self {
                m_xx,
                m_xy,
                m_yx,
                m_yy,
                tx,
                ty,
            };
        }

        // Fallback: unrotated standard Y-up PDF user space -> top-left Y-down visual space
        Self {
            m_xx: 1.0,
            m_xy: 0.0,
            m_yx: 0.0,
            m_yy: -1.0,
            tx: 0.0,
            ty: safe_h,
        }
    }

    #[inline]
    fn transform_point(&self, px: f64, py: f64) -> (f64, f64) {
        (
            self.tx + self.m_xx * px + self.m_yx * py,
            self.ty + self.m_xy * px + self.m_yy * py,
        )
    }

    #[inline]
    fn transform_vector(&self, vx: f64, vy: f64) -> (f64, f64) {
        (
            self.m_xx * vx + self.m_yx * vy,
            self.m_xy * vx + self.m_yy * vy,
        )
    }

    #[inline]
    fn transform_rect_corners(
        &self,
        left: f64,
        bottom: f64,
        right: f64,
        top: f64,
    ) -> [(f64, f64); 4] {
        [
            self.transform_point(left, bottom),
            self.transform_point(right, bottom),
            self.transform_point(left, top),
            self.transform_point(right, top),
        ]
    }
}

#[inline]
fn strip_font_subset_prefix(name: &str) -> &str {
    let bytes = name.as_bytes();
    if bytes.len() > 7
        && bytes[6] == b'+'
        && bytes[..6].iter().all(|b| b.is_ascii_uppercase())
    {
        &name[7..]
    } else {
        name
    }
}

fn has_delimited_style_token(lower: &str, tokens: &[&str]) -> bool {
    let parts = lower.split(['-', '_', ',', ' ', '+']);
    for (idx, part) in parts.enumerate() {
        if idx == 0 {
            continue;
        }
        if tokens.contains(&part) {
            return true;
        }
    }
    false
}

fn clean_custom_font_family(without_subset: &str) -> Option<String> {
    let base = without_subset
        .split(',')
        .next()
        .unwrap_or(without_subset)
        .trim();
    if base.is_empty() {
        return None;
    }

    // Strip trailing style suffix after '-' or '_' if a non-empty family base remains
    let stripped = if let Some((prefix, suffix)) = base.rsplit_once(['-', '_']) {
        let s_low = suffix.to_ascii_lowercase();
        let is_style_suffix = matches!(
            s_low.as_str(),
            "bold"
                | "boldmt"
                | "boldpsmt"
                | "bolditalic"
                | "bolditalicmt"
                | "boldoblique"
                | "italic"
                | "italicmt"
                | "oblique"
                | "regular"
                | "roman"
                | "medium"
                | "light"
                | "semibold"
                | "demibold"
                | "demi"
                | "heavy"
                | "black"
                | "bd"
                | "it"
                | "bi"
                | "mt"
                | "psmt"
        );
        if is_style_suffix && !prefix.trim().is_empty() {
            prefix.trim()
        } else {
            base
        }
    } else {
        base
    };

    if stripped.is_empty() {
        None
    } else {
        Some(stripped.to_string())
    }
}

#[derive(Clone, Debug)]
struct ParsedFontMeta {
    font_name: String,
    font_family: Option<String>,
    is_bold: bool,
    is_italic: bool,
    is_fixed_pitch: bool,
}

fn parse_pdfium_font_metadata(
    raw_font_name: &str,
    font_flags: c_int,
    font_weight: c_int,
) -> ParsedFontMeta {
    const FIXED_PITCH_FLAG: c_int = 1 << 0; // Bit 1 in PDF 1.7 Table 123
    const ITALIC_FLAG: c_int = 1 << 6; // Bit 7 in PDF 1.7 Table 123
    const FORCE_BOLD_FLAG: c_int = 1 << 18; // Bit 19 in PDF 1.7 Table 123

    let trimmed = raw_font_name.trim();
    let without_subset = strip_font_subset_prefix(trimmed).trim();
    let lower = without_subset.to_ascii_lowercase();

    let is_bold = font_weight >= 600
        || (font_flags & FORCE_BOLD_FLAG) != 0
        || lower.contains("bold")
        || lower.contains("black")
        || lower.contains("heavy")
        || lower.contains("demi")
        || lower.contains("semibold")
        || lower.contains("semi-bold")
        || has_delimited_style_token(&lower, &["bd", "b", "bi", "w700", "700"]);

    let is_italic = (font_flags & ITALIC_FLAG) != 0
        || lower.contains("italic")
        || lower.contains("oblique")
        || has_delimited_style_token(&lower, &["it", "i", "bi"]);

    let is_fixed_pitch = (font_flags & FIXED_PITCH_FLAG) != 0
        || lower.contains("mono")
        || lower.contains("courier")
        || lower.contains("consolas")
        || lower.contains("menlo")
        || lower.contains("monaco");

    let font_family = if without_subset.is_empty() {
        None
    } else if lower.contains("consolas") {
        Some("Consolas, monospace".to_string())
    } else if lower.contains("courier") {
        Some("\"Courier New\", Courier, monospace".to_string())
    } else if lower.contains("monaco")
        || lower.contains("menlo")
        || lower.contains("lucida console")
        || lower.contains("dejavu sans mono")
        || lower.contains("mono")
    {
        Some("monospace".to_string())
    } else if lower.contains("times new roman")
        || lower.contains("timesnewroman")
        || lower == "times"
        || lower.starts_with("times-")
        || lower.starts_with("times,")
    {
        Some("\"Times New Roman\", Times, serif".to_string())
    } else if lower.contains("cambria") {
        Some("Cambria, Georgia, serif".to_string())
    } else if lower.contains("georgia") {
        Some("Georgia, serif".to_string())
    } else if lower.contains("garamond") {
        Some("Garamond, serif".to_string())
    } else if lower.contains("calibri") {
        Some("Calibri, Arial, sans-serif".to_string())
    } else if lower.contains("arial") {
        Some("Arial, Helvetica, sans-serif".to_string())
    } else if lower.contains("helvetica") {
        Some("Helvetica, Arial, sans-serif".to_string())
    } else if lower.contains("verdana") {
        Some("Verdana, sans-serif".to_string())
    } else if lower.contains("tahoma") {
        Some("Tahoma, sans-serif".to_string())
    } else if lower.contains("segoe ui") || lower.contains("segoeui") {
        Some("\"Segoe UI\", Arial, sans-serif".to_string())
    } else if lower.contains("trebuchet") {
        Some("\"Trebuchet MS\", sans-serif".to_string())
    } else if lower.contains("roboto") {
        Some("Roboto, Arial, sans-serif".to_string())
    } else if lower == "inter"
        || lower.starts_with("inter-")
        || lower.starts_with("inter_")
        || lower.starts_with("inter,")
        || lower.starts_with("inter ")
    {
        Some("Inter, Arial, sans-serif".to_string())
    } else {
        clean_custom_font_family(without_subset)
    };

    ParsedFontMeta {
        font_name: trimmed.to_string(),
        font_family,
        is_bold,
        is_italic,
        is_fixed_pitch,
    }
}

#[inline]
fn format_fill_color_hex(r: c_uint, g: c_uint, b: c_uint) -> Option<String> {
    if r > 12 || g > 12 || b > 12 {
        Some(format!(
            "#{:02X}{:02X}{:02X}",
            r.min(255),
            g.min(255),
            b.min(255)
        ))
    } else {
        None
    }
}

#[inline]
fn normalize_angle_deg(raw_deg: f32) -> f32 {
    if !raw_deg.is_finite() {
        return 0.0;
    }
    let mut deg = raw_deg % 360.0;
    if deg <= -180.0 {
        deg += 360.0;
    } else if deg > 180.0 {
        deg -= 360.0;
    }
    for cardinal in [0.0_f32, 90.0, -90.0, 180.0] {
        if (deg - cardinal).abs() < 0.05 {
            return cardinal;
        }
    }
    if (deg + 180.0).abs() < 0.05 {
        return 180.0;
    }
    deg
}

#[inline]
fn angle_diff_deg(a: f32, b: f32) -> f32 {
    let mut d = (a - b) % 360.0;
    if d > 180.0 {
        d -= 360.0;
    } else if d < -180.0 {
        d += 360.0;
    }
    d.abs()
}

#[inline]
fn reading_axis_from_angle_deg(angle_deg: f32) -> (f64, f64) {
    if angle_deg == 0.0 {
        (1.0, 0.0)
    } else if angle_deg == -90.0 {
        (0.0, -1.0)
    } else if angle_deg == 90.0 {
        (0.0, 1.0)
    } else if angle_deg == 180.0 || angle_deg == -180.0 {
        (-1.0, 0.0)
    } else {
        let rad = (angle_deg as f64).to_radians();
        (rad.cos(), rad.sin())
    }
}

struct GlyphSample {
    ch: char,
    vis_x: f64,
    vis_y: f64,
    box_corners_vis: Option<[(f64, f64); 4]>,
    loose_box_corners_vis: Option<[(f64, f64); 4]>,
    angle_deg: f32,
    dir_x: f64,
    dir_y: f64,
    font_size_pt: f32,
    font_name: String,
    font_family: Option<String>,
    is_bold: bool,
    is_italic: bool,
    is_fixed_pitch: bool,
    color: Option<String>,
}

struct ActiveRun {
    text: String,
    explicit_spaces: usize,
    saw_generated_space: bool,
    saw_generated_newline: bool,
    saw_tab: bool,
    x: f64,
    y: f64,
    dir_x: f64,
    dir_y: f64,
    angle_deg: f32,
    font_size_pt: f32,
    font_name: String,
    font_family: Option<String>,
    is_bold: bool,
    is_italic: bool,
    is_fixed_pitch: bool,
    color: Option<String>,
    min_start_proj: f64,
    max_end_proj: f64,
    max_advance_end_proj: f64,
    min_perp_proj: f64,
    max_perp_proj: f64,
    has_ink_box: bool,
    last_origin_proj: f64,
    space_width: f32,
    char_bounds: Vec<(f64, f64)>,
}

#[inline]
fn loose_advance_end_proj(
    g: &GlyphSample,
    anchor_x: f64,
    anchor_y: f64,
    end_proj: f64,
) -> f64 {
    if g.angle_deg == 0.0 || g.angle_deg.abs() == 180.0 {
        if let Some(loose_corners) = g.loose_box_corners_vis {
            let mut loose_max_c = f64::NEG_INFINITY;
            for (cx, cy) in loose_corners {
                let p = (cx - anchor_x) * g.dir_x + (cy - anchor_y) * g.dir_y;
                loose_max_c = loose_max_c.max(p);
            }
            if loose_max_c.is_finite() {
                return loose_max_c.clamp(end_proj, end_proj + (g.font_size_pt as f64) * 0.35);
            }
        }
    }
    end_proj
}

struct TextRunBuilder {
    active: Option<ActiveRun>,
    items: Vec<DesktopTextItem>,
}

impl TextRunBuilder {
    fn new() -> Self {
        Self {
            active: None,
            items: Vec::new(),
        }
    }

    fn flush_active(&mut self, has_eol: bool) {
        self.flush_active_with_flags(has_eol, false);
    }

    fn flush_active_with_flags(&mut self, has_eol: bool, prevent_merge_after: bool) {
        if let Some(mut run) = self.active.take() {
            if run.text.is_empty() {
                return;
            }
            let mut applied_start_shift = 0.0_f64;
            let has_alnum = run.text.chars().any(|c| c.is_alphanumeric());
            if has_alnum
                && run.has_ink_box
                && run.min_perp_proj.is_finite()
                && run.max_perp_proj.is_finite()
            {
                let fs = (run.font_size_pt as f64).max(0.5);
                let perp_x = -run.dir_y;
                let perp_y = run.dir_x;
                if run.max_perp_proj < -0.15 * fs
                    || run.min_perp_proj > 0.05 * fs
                    || run.max_perp_proj > 0.40 * fs
                {
                    let descender_pad = if run.text.chars().any(|c| {
                        matches!(c, 'g' | 'j' | 'p' | 'q' | 'y' | ',' | ';')
                    }) {
                        0.18 * fs
                    } else {
                        0.0
                    };
                    let perp_shift = run.max_perp_proj - descender_pad;
                    run.x += perp_shift * perp_x;
                    run.y += perp_shift * perp_y;
                }
                if run.min_start_proj.abs() > 0.25 * fs {
                    run.x += run.min_start_proj * run.dir_x;
                    run.y += run.min_start_proj * run.dir_y;
                    applied_start_shift = run.min_start_proj;
                }
            }
            let final_end_proj = run.max_advance_end_proj.max(run.max_end_proj);
            let advance = (final_end_proj - applied_start_shift) as f32;
            let width = advance.max(0.5);
            let height = run.font_size_pt.max(4.0);
            let char_bounds: Vec<(f32, f32)> = run
                .char_bounds
                .into_iter()
                .map(|(s, e)| {
                    let s_rel = ((s - applied_start_shift) as f32).clamp(0.0, width);
                    let e_rel = ((e - applied_start_shift) as f32).clamp(s_rel, width);
                    (s_rel, e_rel)
                })
                .collect();
            self.items.push(DesktopTextItem {
                str: run.text,
                x: run.x as f32,
                y: run.y as f32,
                width,
                height,
                font_size_pt: run.font_size_pt,
                angle_deg: run.angle_deg,
                font_name: run.font_name,
                has_eol: has_eol || run.saw_generated_newline,
                raw_width: width,
                font_family: run.font_family,
                is_bold: if run.is_bold { Some(true) } else { None },
                is_italic: if run.is_italic { Some(true) } else { None },
                color: run.color,
                char_bounds,
                prevent_merge_after,
            });
        }
    }

    fn push_newline(&mut self, is_generated: bool) {
        if is_generated {
            // PDFium frequently injects synthetic \r\n between consecutive vertical CAD
            // glyphs positioned with per-character Tm matrices because their Y coordinates
            // differ. Defer breaking until we project the next glyph onto the reading axis.
            if let Some(ref mut run) = self.active {
                run.saw_generated_newline = true;
            }
        } else {
            self.flush_active(true);
        }
    }

    fn push_space(&mut self, is_generated: bool, is_tab: bool, measured_space_w: Option<f32>) {
        if let Some(ref mut run) = self.active {
            if is_tab {
                run.saw_tab = true;
                return;
            }
            let max_space_w = if run.is_fixed_pitch {
                0.75 * run.font_size_pt
            } else {
                0.65 * run.font_size_pt
            };
            if let Some(sw) = measured_space_w {
                if sw.is_finite()
                    && sw >= 0.15 * run.font_size_pt
                    && sw <= max_space_w
                {
                    run.space_width = sw;
                }
            }
            if is_generated {
                run.saw_generated_space = true;
            } else {
                run.explicit_spaces = run.explicit_spaces.saturating_add(1);
            }
        }
    }

    fn push_glyph(&mut self, g: GlyphSample) {
        if let Some(ref mut run) = self.active {
            let same_rotation = angle_diff_deg(g.angle_deg, run.angle_deg) <= 5.0;
            let same_font = g.font_family == run.font_family
                && g.is_bold == run.is_bold
                && g.is_italic == run.is_italic;
            let same_size = (g.font_size_pt - run.font_size_pt).abs() <= 0.5;
            let same_color = g.color == run.color;

            if same_rotation && same_font && same_size && same_color {
                let dx = g.vis_x - run.x;
                let dy = g.vis_y - run.y;
                // Perpendicular drift relative to the run's reading axis `(run.dir_x, run.dir_y)`
                let perp_dist = (-dx * run.dir_y + dy * run.dir_x).abs() as f32;

                if perp_dist <= 0.5 * run.font_size_pt {
                    // Reading-axis and perpendicular projections relative to `(run.x, run.y)`
                    let origin_proj = dx * run.dir_x + dy * run.dir_y;
                    let perp_x = -run.dir_y;
                    let perp_y = run.dir_x;
                    let (start_proj, end_proj, glyph_perp_bounds) =
                        if let Some(corners) = g.box_corners_vis {
                            let mut min_c = f64::INFINITY;
                            let mut max_c = f64::NEG_INFINITY;
                            let mut min_perp = f64::INFINITY;
                            let mut max_perp = f64::NEG_INFINITY;
                            for (cx, cy) in corners {
                                let p = (cx - run.x) * run.dir_x + (cy - run.y) * run.dir_y;
                                min_c = min_c.min(p);
                                max_c = max_c.max(p);
                                let pp = (cx - run.x) * perp_x + (cy - run.y) * perp_y;
                                min_perp = min_perp.min(pp);
                                max_perp = max_perp.max(pp);
                            }
                            (
                                origin_proj.min(min_c),
                                max_c.max(origin_proj + (g.font_size_pt as f64) * 0.25),
                                Some((min_perp, max_perp)),
                            )
                        } else {
                            (
                                origin_proj,
                                origin_proj + (g.font_size_pt as f64) * 0.52,
                                None,
                            )
                        };
                    let advance_end_proj = loose_advance_end_proj(&g, run.x, run.y, end_proj);

                    let gap = (start_proj - run.max_end_proj) as f32;
                    let gap_limit = (1.45 * run.space_width).max(0.55 * run.font_size_pt);
                    let is_backward =
                        origin_proj < run.last_origin_proj - (run.font_size_pt as f64) * 0.15;

                    if !run.saw_tab && run.explicit_spaces < 2 && !is_backward && gap <= gap_limit {
                        if run.explicit_spaces > 0 {
                            let sp0 = run.max_end_proj.min(start_proj);
                            let sp1 = start_proj.max(run.max_end_proj);
                            for _ in 0..run.explicit_spaces {
                                run.text.push(' ');
                                run.char_bounds.push((sp0, sp1));
                            }
                        } else {
                            // Only emit a synthetic word space along the reading axis when
                            // consecutive glyph boxes actually have a real word-space gap;
                            // rejects spurious PDFium generated spaces inside rotated words (e.g. "VOLVO").
                            let min_word_gap =
                                (0.65 * run.space_width).max(0.26 * run.font_size_pt);
                            if (run.saw_generated_space || run.saw_generated_newline)
                                && gap >= min_word_gap
                            {
                                run.text.push(' ');
                                let sp0 = run.max_end_proj.min(start_proj);
                                let sp1 = start_proj.max(run.max_end_proj);
                                run.char_bounds.push((sp0, sp1));
                            } else if gap >= (0.85 * run.space_width).max(0.32 * run.font_size_pt) {
                                run.text.push(' ');
                                let sp0 = run.max_end_proj.min(start_proj);
                                let sp1 = start_proj.max(run.max_end_proj);
                                run.char_bounds.push((sp0, sp1));
                            }
                        }

                        run.explicit_spaces = 0;
                        run.saw_generated_space = false;
                        run.saw_generated_newline = false;
                        run.saw_tab = false;
                        run.text.push(g.ch);
                        run.char_bounds.push((start_proj, end_proj));
                        run.min_start_proj = run.min_start_proj.min(start_proj);
                        run.max_end_proj = run.max_end_proj.max(end_proj);
                        run.max_advance_end_proj = run.max_advance_end_proj.max(advance_end_proj);
                        if let Some((min_perp, max_perp)) = glyph_perp_bounds {
                            run.min_perp_proj = run.min_perp_proj.min(min_perp);
                            run.max_perp_proj = run.max_perp_proj.max(max_perp);
                            run.has_ink_box = true;
                        }
                        run.last_origin_proj = origin_proj;
                        return;
                    }
                }
            }

            let had_gen_eol = run.saw_generated_newline;
            let explicit_break = run.saw_tab || run.explicit_spaces >= 2;
            self.flush_active_with_flags(had_gen_eol, explicit_break);
        }

        let perp_x = -g.dir_y;
        let perp_y = g.dir_x;
        let (initial_min_proj, initial_max_proj, initial_min_perp, initial_max_perp, has_ink_box) =
            if let Some(corners) = g.box_corners_vis {
                let mut min_c = f64::INFINITY;
                let mut max_c = f64::NEG_INFINITY;
                let mut min_perp = f64::INFINITY;
                let mut max_perp = f64::NEG_INFINITY;
                for (cx, cy) in corners {
                    let p = (cx - g.vis_x) * g.dir_x + (cy - g.vis_y) * g.dir_y;
                    min_c = min_c.min(p);
                    max_c = max_c.max(p);
                    let pp = (cx - g.vis_x) * perp_x + (cy - g.vis_y) * perp_y;
                    min_perp = min_perp.min(pp);
                    max_perp = max_perp.max(pp);
                }
                (
                    0.0_f64.min(min_c),
                    max_c.max((g.font_size_pt as f64) * 0.25),
                    min_perp,
                    max_perp,
                    true,
                )
            } else {
                (
                    0.0,
                    (g.font_size_pt as f64) * 0.52,
                    f64::INFINITY,
                    f64::NEG_INFINITY,
                    false,
                )
            };
        let initial_advance_end_proj =
            loose_advance_end_proj(&g, g.vis_x, g.vis_y, initial_max_proj);

        let space_width = if g.is_fixed_pitch {
            g.font_size_pt * 0.6
        } else {
            g.font_size_pt * 0.35
        };

        let mut text = String::with_capacity(16);
        text.push(g.ch);

        self.active = Some(ActiveRun {
            text,
            explicit_spaces: 0,
            saw_generated_space: false,
            saw_generated_newline: false,
            saw_tab: false,
            x: g.vis_x,
            y: g.vis_y,
            dir_x: g.dir_x,
            dir_y: g.dir_y,
            angle_deg: g.angle_deg,
            font_size_pt: g.font_size_pt,
            font_name: g.font_name,
            font_family: g.font_family,
            is_bold: g.is_bold,
            is_italic: g.is_italic,
            is_fixed_pitch: g.is_fixed_pitch,
            color: g.color,
            min_start_proj: initial_min_proj,
            max_end_proj: initial_max_proj,
            max_advance_end_proj: initial_advance_end_proj,
            min_perp_proj: initial_min_perp,
            max_perp_proj: initial_max_perp,
            has_ink_box,
            last_origin_proj: 0.0,
            space_width,
            char_bounds: vec![(initial_min_proj, initial_max_proj)],
        });
    }

    fn finish(mut self) -> Vec<DesktopTextItem> {
        self.flush_active(false);
        self.items
    }
}

fn sort_text_items_reading_order(items: Vec<DesktopTextItem>) -> Vec<DesktopTextItem> {
    if items.len() <= 1 {
        return items;
    }

    let mut horiz: Vec<DesktopTextItem> = Vec::new();
    let mut vert_b2t: Vec<DesktopTextItem> = Vec::new();
    let mut vert_t2b: Vec<DesktopTextItem> = Vec::new();
    let mut horiz_180: Vec<DesktopTextItem> = Vec::new();

    for item in items {
        if item.angle_deg.abs() <= 45.0 {
            horiz.push(item);
        } else if item.angle_deg.abs() > 135.0 {
            horiz_180.push(item);
        } else if item.angle_deg < -45.0 {
            vert_b2t.push(item);
        } else {
            vert_t2b.push(item);
        }
    }

    // 1. Horizontal runs: top-to-bottom by baseline y (clustering within 0.5 * fontSizePt),
    //    then left-to-right by x within each row cluster.
    if horiz.len() > 1 {
        horiz.sort_by(|a, b| a.y.total_cmp(&b.y).then_with(|| a.x.total_cmp(&b.x)));
        let mut start = 0usize;
        while start < horiz.len() {
            let anchor_y = horiz[start].y;
            let mut cluster_fs = horiz[start].font_size_pt.max(1.0);
            let mut end = start + 1;
            while end < horiz.len() {
                let cand_fs = cluster_fs.max(horiz[end].font_size_pt);
                if (horiz[end].y - anchor_y).abs() <= 0.5 * cand_fs {
                    cluster_fs = cand_fs;
                    end += 1;
                } else {
                    break;
                }
            }
            if end - start > 1 {
                let row_has_eol = horiz[start..end].iter().any(|it| it.has_eol);
                horiz[start..end]
                    .sort_by(|a, b| a.x.total_cmp(&b.x).then_with(|| a.y.total_cmp(&b.y)));
                if row_has_eol {
                    for it in &mut horiz[start..end - 1] {
                        it.has_eol = false;
                    }
                    horiz[end - 1].has_eol = true;
                }
            }
            start = end;
        }
    }

    // 2. -90 deg vertical runs (angleDeg < -45): left-to-right columns by baseline x
    //    (clustering within 0.5 * fontSizePt), and bottom-to-top (descending y) within each column.
    if vert_b2t.len() > 1 {
        vert_b2t.sort_by(|a, b| a.x.total_cmp(&b.x).then_with(|| b.y.total_cmp(&a.y)));
        let mut start = 0usize;
        while start < vert_b2t.len() {
            let anchor_x = vert_b2t[start].x;
            let mut cluster_fs = vert_b2t[start].font_size_pt.max(1.0);
            let mut end = start + 1;
            while end < vert_b2t.len() {
                let cand_fs = cluster_fs.max(vert_b2t[end].font_size_pt);
                if (vert_b2t[end].x - anchor_x).abs() <= 0.5 * cand_fs {
                    cluster_fs = cand_fs;
                    end += 1;
                } else {
                    break;
                }
            }
            if end - start > 1 {
                let col_has_eol = vert_b2t[start..end].iter().any(|it| it.has_eol);
                vert_b2t[start..end]
                    .sort_by(|a, b| b.y.total_cmp(&a.y).then_with(|| a.x.total_cmp(&b.x)));
                if col_has_eol {
                    for it in &mut vert_b2t[start..end - 1] {
                        it.has_eol = false;
                    }
                    vert_b2t[end - 1].has_eol = true;
                }
            }
            start = end;
        }
    }

    // 3. +90 deg vertical runs (angleDeg > 45): right-to-left columns by baseline x
    //    (clustering within 0.5 * fontSizePt), and top-to-bottom (ascending y) within each column.
    if vert_t2b.len() > 1 {
        vert_t2b.sort_by(|a, b| b.x.total_cmp(&a.x).then_with(|| a.y.total_cmp(&b.y)));
        let mut start = 0usize;
        while start < vert_t2b.len() {
            let anchor_x = vert_t2b[start].x;
            let mut cluster_fs = vert_t2b[start].font_size_pt.max(1.0);
            let mut end = start + 1;
            while end < vert_t2b.len() {
                let cand_fs = cluster_fs.max(vert_t2b[end].font_size_pt);
                if (anchor_x - vert_t2b[end].x).abs() <= 0.5 * cand_fs {
                    cluster_fs = cand_fs;
                    end += 1;
                } else {
                    break;
                }
            }
            if end - start > 1 {
                let col_has_eol = vert_t2b[start..end].iter().any(|it| it.has_eol);
                vert_t2b[start..end]
                    .sort_by(|a, b| a.y.total_cmp(&b.y).then_with(|| b.x.total_cmp(&a.x)));
                if col_has_eol {
                    for it in &mut vert_t2b[start..end - 1] {
                        it.has_eol = false;
                    }
                    vert_t2b[end - 1].has_eol = true;
                }
            }
            start = end;
        }
    }

let mut out = Vec::with_capacity(horiz.len() + vert_b2t.len() + vert_t2b.len() + horiz_180.len(),);
    out.extend(horiz);
    out.extend(vert_b2t);
    out.extend(vert_t2b);
    merge_adjacent_sorted_runs(out)
}

fn merge_adjacent_sorted_runs(items: Vec<DesktopTextItem>) -> Vec<DesktopTextItem> {
    if items.len() <= 1 {
        return items;
    }

    let mut merged: Vec<DesktopTextItem> = Vec::with_capacity(items.len());
    for cur in items {
        if let Some(prev) = merged.last_mut() {
            let same_angle = angle_diff_deg(prev.angle_deg, cur.angle_deg) <= 5.0;
            let max_fs = prev.font_size_pt.max(cur.font_size_pt).max(1.0);
            let prev_is_tiny = prev.str.chars().count() <= 2;
            let cur_is_tiny = cur.str.chars().count() <= 2;
            let size_tol = if prev_is_tiny || cur_is_tiny {
                (max_fs * 0.45).max(1.5)
            } else {
                0.5_f32.max(max_fs * 0.08)
            };
            let same_size = (prev.font_size_pt - cur.font_size_pt).abs() <= size_tol;
            let same_style = prev.is_bold == cur.is_bold
                && prev.is_italic == cur.is_italic
                && prev.color == cur.color
                && (prev.font_family == cur.font_family || prev_is_tiny || cur_is_tiny);

            if same_angle && same_size && same_style {
                let (dir_x, dir_y) = reading_axis_from_angle_deg(prev.angle_deg);
                let dx = (cur.x - prev.x) as f64;
                let dy = (cur.y - prev.y) as f64;
                let perp_dist = (-dx * dir_y + dy * dir_x).abs() as f32;
                let proj = (dx * dir_x + dy * dir_y) as f32;
                let gap = proj - prev.width;

                if !prev.prevent_merge_after
                    && perp_dist <= 0.55 * max_fs
                    && proj >= -0.25 * max_fs
                    && gap <= 0.45 * max_fs
                {
                    let track_bounds = prev.char_bounds.len() == prev.str.chars().count()
                        && cur.char_bounds.len() == cur.str.chars().count();
                    let insert_space = gap >= 0.28 * max_fs
                        && !prev.str.ends_with(' ')
                        && !cur.str.starts_with(' ');
                    if insert_space {
                        prev.str.push(' ');
                    }
                    prev.str.push_str(&cur.str);
                    let new_width = prev.width.max(proj + cur.width);
                    if track_bounds {
                        if insert_space {
                            let sp0 = prev.width.min(proj);
                            let sp1 = proj.max(prev.width);
                            prev.char_bounds.push((sp0, sp1));
                        }
                        prev.char_bounds
                            .extend(cur.char_bounds.iter().map(|&(s, e)| (proj + s, proj + e)));
                        for (s, e) in &mut prev.char_bounds {
                            *s = s.clamp(0.0, new_width);
                            *e = e.clamp(*s, new_width);
                        }
                    } else {
                        prev.char_bounds.clear();
                    }
                    prev.width = new_width;
                    prev.raw_width = new_width;
                    if cur.font_size_pt > prev.font_size_pt {
                        prev.font_size_pt = cur.font_size_pt;
                        prev.height = cur.font_size_pt.max(4.0);
                    }
                    prev.has_eol = cur.has_eol;
                    prev.prevent_merge_after = cur.prevent_merge_after;
                    continue;
                }
            }
        }
        merged.push(cur);
    }

    merged
}

#[inline]
fn is_title_block_text_item(item: &DesktopTextItem, page_w: f32, page_h: f32) -> bool {
    let (dx, dy) = reading_axis_from_angle_deg(item.angle_deg);
    let end_x = item.x + (dx as f32) * item.width;
    let end_y = item.y + (dy as f32) * item.width;
    let perp_x_pad = (dy.abs() as f32) * item.height;
    let right_edge = item.x.max(end_x) + perp_x_pad;
    let bottom_edge = item.y.max(end_y);
    (right_edge >= page_w * 0.78) || (bottom_edge >= page_h - 200.0 && right_edge >= page_w - 400.0)
}

#[derive(Clone)]
struct CachedTextObjectStyle {
    ptr: FPDF_PAGEOBJECT,
    font_meta: ParsedFontMeta,
    unscaled_font_size: f32,
    color: Option<String>,
}

fn read_char_font_and_color(
    bindings: &dyn PdfiumLibraryBindings,
    text_page: FPDF_TEXTPAGE,
    char_idx: c_int,
    font_buf: &mut Vec<u8>,
) -> (ParsedFontMeta, f32, Option<String>) {
    let mut flags: c_int = 0;
    let needed = bindings.FPDFText_GetFontInfo(
        text_page,
        char_idx,
        std::ptr::null_mut(),
        0,
        &mut flags,
    );
    let raw_name = if needed > 0 && needed < 4096 {
        let len = needed as usize;
        font_buf.resize(len, 0);
        let written = bindings.FPDFText_GetFontInfo(
            text_page,
            char_idx,
            font_buf.as_mut_ptr() as *mut c_void,
            needed,
            &mut flags,
        );
        if written > 0 {
            let slice_len = (written as usize).min(font_buf.len());
            let end = font_buf[..slice_len]
                .iter()
                .position(|&b| b == 0)
                .unwrap_or(slice_len);
            std::str::from_utf8(&font_buf[..end]).unwrap_or("").to_string()
        } else {
            String::new()
        }
    } else {
        String::new()
    };

    let weight = bindings.FPDFText_GetFontWeight(text_page, char_idx);
    let font_meta = parse_pdfium_font_metadata(&raw_name, flags, weight);

    let unscaled_fs = bindings.FPDFText_GetFontSize(text_page, char_idx) as f32;

    let mut r: c_uint = 0;
    let mut g: c_uint = 0;
    let mut b: c_uint = 0;
    let mut a: c_uint = 0;
    let color = if bindings.is_true(bindings.FPDFText_GetFillColor(
        text_page,
        char_idx,
        &mut r,
        &mut g,
        &mut b,
        &mut a,
    )) {
        format_fill_color_hex(r, g, b)
    } else {
        None
    };

    (font_meta, unscaled_fs, color)
}

fn read_char_pdf_box(
    bindings: &dyn PdfiumLibraryBindings,
    text_page: FPDF_TEXTPAGE,
    char_idx: c_int,
) -> Option<(f64, f64, f64, f64)> {
    // Use `FPDFText_GetCharBox` (transformed tight glyph outline bbox) rather than
    // `FPDFText_GetLooseCharBox`, whose unrotated bounds collapse/skew on +/-90 deg rotated CAD text.
    let mut tl: c_double = 0.0;
    let mut tr: c_double = 0.0;
    let mut tb: c_double = 0.0;
    let mut tt: c_double = 0.0;
    if bindings.is_true(bindings.FPDFText_GetCharBox(
        text_page,
        char_idx,
        &mut tl,
        &mut tr,
        &mut tb,
        &mut tt,
    )) && tl.is_finite()
        && tr.is_finite()
        && tb.is_finite()
        && tt.is_finite()
        && ((tr - tl).abs() > 1e-4 || (tt - tb).abs() > 1e-4)
    {
        let l = tl.min(tr);
        let r = tl.max(tr);
        let b = tb.min(tt);
        let t = tb.max(tt);
        return Some((l, b, r, t));
    }

    None
}

fn read_char_loose_pdf_box(
    bindings: &dyn PdfiumLibraryBindings,
    text_page: FPDF_TEXTPAGE,
    char_idx: c_int,
) -> Option<(f64, f64, f64, f64)> {
    let mut rect = FS_RECTF {
        left: 0.0,
        top: 0.0,
        right: 0.0,
        bottom: 0.0,
    };
    if bindings.is_true(bindings.FPDFText_GetLooseCharBox(text_page, char_idx, &mut rect))
        && rect.left.is_finite()
        && rect.right.is_finite()
        && rect.bottom.is_finite()
        && rect.top.is_finite()
        && ((rect.right - rect.left).abs() > 1e-4 || (rect.top - rect.bottom).abs() > 1e-4)
    {
        let l = (rect.left.min(rect.right)) as f64;
        let r = (rect.left.max(rect.right)) as f64;
        let b = (rect.bottom.min(rect.top)) as f64;
        let t = (rect.bottom.max(rect.top)) as f64;
        return Some((l, b, r, t));
    }

    None
}

#[inline]
fn push_normalized_search_char(out: &mut String, last_was_space: &mut bool, ch: char) {
    let mapped = match ch {
        '\u{2018}' | '\u{2019}' => '\'',
        '\u{201C}' | '\u{201D}' => '"',
        '\0' | '\u{0002}' | '\u{00AD}' | '\u{FFFE}' | '\u{FFFF}' => return,
        c => c,
    };
    if mapped.is_whitespace() {
        if !*last_was_space {
            out.push(' ');
            *last_was_space = true;
        }
        return;
    }
    if (mapped as u32) < 0x20 {
        return;
    }
    *last_was_space = false;
    if mapped.is_ascii() {
        out.push(mapped.to_ascii_lowercase());
    } else {
        for lc in mapped.to_lowercase() {
            out.push(lc);
        }
    }
}

fn normalize_query_for_search_cache(query: &str) -> String {
    let mut out = String::with_capacity(query.len());
    let mut last_was_space = false;
    for ch in query.chars() {
        push_normalized_search_char(&mut out, &mut last_was_space, ch);
    }
    out
}

fn build_page_search_cache_entry(
    bindings: &dyn PdfiumLibraryBindings,
    text_page: FPDF_TEXTPAGE,
    char_count: c_int,
) -> (String, u32) {
    if char_count <= 0 {
        return (String::new(), 0);
    }
    let mut lower_text = String::with_capacity(char_count as usize);
    let mut last_was_space = false;
    let mut non_ws_count: u32 = 0;

    let mut idx: c_int = 0;
    while idx < char_count {
        let code = bindings.FPDFText_GetUnicode(text_page, idx);
        idx += 1;

        if code == 0 || code == 0xFFFE || code == 0xFFFF {
            continue;
        }

        let ch = if (0xD800..=0xDBFF).contains(&code) {
            if idx < char_count {
                let low = bindings.FPDFText_GetUnicode(text_page, idx);
                if (0xDC00..=0xDFFF).contains(&low) {
                    idx += 1;
                    let scalar = 0x10000 + (((code - 0xD800) << 10) | (low - 0xDC00));
                    match char::from_u32(scalar) {
                        Some(c) => c,
                        None => continue,
                    }
                } else {
                    continue;
                }
            } else {
                continue;
            }
        } else if (0xDC00..=0xDFFF).contains(&code) {
            continue;
        } else {
            match char::from_u32(code) {
                Some(c) => c,
                None => continue,
            }
        };

        if (ch as u32) >= 0x20 && !ch.is_whitespace() {
            non_ws_count = non_ws_count.saturating_add(1);
        }
        push_normalized_search_char(&mut lower_text, &mut last_was_space, ch);
    }

    (lower_text, non_ws_count)
}

fn extract_page_text_internal<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    raw_doc: FPDF_DOCUMENT,
    mut page_text_cache: Option<&mut Vec<Option<(String, u32)>>>,
    page_index: u32,
    title_block_only: bool,
    include_styles: bool,
) -> Result<DesktopPageTextResult, String> {
    let page_idx_i32 =
        i32::try_from(page_index).map_err(|_| format!("Page index {page_index} out of range"))?;
    let page_handle = bindings.FPDF_LoadPage(raw_doc, page_idx_i32);
    if page_handle.is_null() {
        return Err(format!("Failed to load page {page_index} for text extraction"));
    }
    let _page_guard = RawPdfPageGuard {
        bindings,
        handle: page_handle,
    };

    let page_w = bindings.FPDF_GetPageWidthF(page_handle);
    let page_h = bindings.FPDF_GetPageHeightF(page_handle);
    let rotation = match bindings.FPDFPage_GetRotation(page_handle) {
        1 => 90,
        2 => 180,
        3 => 270,
        _ => 0,
    };

    let text_page = bindings.FPDFText_LoadPage(page_handle);
    if text_page.is_null() {
        return Err(format!(
            "FPDFText_LoadPage failed on page {page_index}"
        ));
    }
    let _text_guard = RawPdfTextPageGuard {
        bindings,
        handle: text_page,
    };

    let cache_slot_idx = page_index as usize;
    let should_populate_cache = match page_text_cache.as_deref() {
        Some(cache) => cache.get(cache_slot_idx).and_then(|s| s.as_ref()).is_none(),
        None => false,
    };

    let char_count = bindings.FPDFText_CountChars(text_page);
    if char_count <= 0 {
        if should_populate_cache {
            if let Some(cache) = page_text_cache.as_deref_mut() {
                if cache.len() <= cache_slot_idx {
                    cache.resize(cache_slot_idx + 1, None);
                }
                cache[cache_slot_idx] = Some((String::new(), 0));
            }
        }
        return Ok(DesktopPageTextResult {
            page_number: page_index + 1,
            width: page_w,
            height: page_h,
            rotation,
            native_char_count: 0,
            has_native_text: false,
            colors_hydrated: include_styles,
            text_items: Vec::new(),
        });
    }

    let display = PageDisplayTransform::from_page(bindings, page_handle, page_w, page_h);
    let mut builder = TextRunBuilder::new();
    let mut native_char_count: u32 = 0;
    let mut cached_obj_style: Option<CachedTextObjectStyle> = None;
    let mut font_buf: Vec<u8> = if include_styles {
        Vec::with_capacity(128)
    } else {
        Vec::new()
    };
    let mut cache_lower_buf = if should_populate_cache {
        String::with_capacity(char_count as usize)
    } else {
        String::new()
    };
    let mut cache_last_was_space = false;

    let mut idx: c_int = 0;
    while idx < char_count {
        let code = bindings.FPDFText_GetUnicode(text_page, idx);
        let cur_idx = idx;
        idx += 1;

        if code == 0 || code == 0xFFFE || code == 0xFFFF {
            continue;
        }

        let ch = if (0xD800..=0xDBFF).contains(&code) {
            if idx < char_count {
                let low = bindings.FPDFText_GetUnicode(text_page, idx);
                if (0xDC00..=0xDFFF).contains(&low) {
                    idx += 1;
                    let scalar = 0x10000 + (((code - 0xD800) << 10) | (low - 0xDC00));
                    match char::from_u32(scalar) {
                        Some(c) => c,
                        None => continue,
                    }
                } else {
                    continue;
                }
            } else {
                continue;
            }
        } else if (0xDC00..=0xDFFF).contains(&code) {
            continue;
        } else {
            match char::from_u32(code) {
                Some(c) => c,
                None => continue,
            }
        };

        if should_populate_cache {
            push_normalized_search_char(&mut cache_lower_buf, &mut cache_last_was_space, ch);
        }

        if ch == '\r' || ch == '\n' {
            let is_gen = bindings.FPDFText_IsGenerated(text_page, cur_idx) != 0;
            builder.push_newline(is_gen);
            continue;
        }

        // Skip non-whitespace C0 control markers (e.g. PDFium internal 0x02 soft-hyphen marker)
        if (ch as u32) < 0x20 && ch != '\t' {
            continue;
        }

        if ch.is_whitespace() {
            let is_gen = bindings.FPDFText_IsGenerated(text_page, cur_idx) != 0;
            let is_tab = ch == '\t';
            let measured_sw = if !is_gen && !is_tab {
                if let (Some((l, b, r, t)), Some(ref active_run)) =
                    (read_char_pdf_box(bindings, text_page, cur_idx), &builder.active)
                {
                    let corners = display.transform_rect_corners(l, b, r, t);
                    let mut min_p = f64::INFINITY;
                    let mut max_p = f64::NEG_INFINITY;
                    for (cx, cy) in corners {
                        let p = cx * active_run.dir_x + cy * active_run.dir_y;
                        min_p = min_p.min(p);
                        max_p = max_p.max(p);
                    }
                    let span = (max_p - min_p) as f32;
                    if span > 0.1 {
                        Some(span)
                    } else {
                        None
                    }
                } else {
                    None
                }
            } else {
                None
            };
            builder.push_space(is_gen, is_tab, measured_sw);
            continue;
        }

        native_char_count = native_char_count.saturating_add(1);

        let mut mat = FS_MATRIX {
            a: 0.0,
            b: 0.0,
            c: 0.0,
            d: 0.0,
            e: 0.0,
            f: 0.0,
        };
        let has_mat = bindings.is_true(bindings.FPDFText_GetMatrix(text_page, cur_idx, &mut mat));

let (ux_pdf, uy_pdf) = if has_mat && mat.a.hypot(mat.b) > 1e-4 {
            (mat.a as f64, mat.b as f64)
        } else {
            let raw_angle = bindings.FPDFText_GetCharAngle(text_page, cur_idx);
            if raw_angle >= 0.0 && raw_angle.is_finite() {
                let a = -(raw_angle as f64);
                (a.cos(), a.sin())
            } else {
                (1.0, 0.0)
            }
        };
        let (dvx, dvy) = display.transform_vector(ux_pdf, uy_pdf);
        let angle_rad_vis = dvy.atan2(dvx);
        let angle_deg = normalize_angle_deg(angle_rad_vis.to_degrees() as f32);
        let (dir_x, dir_y) = reading_axis_from_angle_deg(angle_deg);

        let pdf_box = read_char_pdf_box(bindings, text_page, cur_idx);
        let box_corners_vis = pdf_box.map(|(l, b, r, t)| display.transform_rect_corners(l, b, r, t));
        let loose_box_corners_vis = if angle_deg == 0.0 || angle_deg.abs() == 180.0 {
            read_char_loose_pdf_box(bindings, text_page, cur_idx)
                .map(|(l, b, r, t)| display.transform_rect_corners(l, b, r, t))
        } else {
            None
        };

        let mut ox: c_double = 0.0;
        let mut oy: c_double = 0.0;
        let has_origin = bindings.is_true(bindings.FPDFText_GetCharOrigin(
            text_page,
            cur_idx,
            &mut ox,
            &mut oy,
        )) && ox.is_finite()
            && oy.is_finite();

        let (vis_x, vis_y) = if has_origin {
            display.transform_point(ox, oy)
        } else if let Some(corners) = box_corners_vis {
            // Pick corner earliest along the reading axis as fallback baseline origin
            corners
                .into_iter()
                .min_by(|a, b| {
                    let pa = a.0 * dir_x + a.1 * dir_y;
                    let pb = b.0 * dir_x + b.1 * dir_y;
                    pa.total_cmp(&pb)
                })
                .unwrap_or(corners[0])
        } else {
            continue;
        };

        if !vis_x.is_finite() || !vis_y.is_finite() {
            continue;
        }

        let (font_name, font_family, is_bold, is_italic, is_fixed_pitch, unscaled_fs, color) =
            if include_styles {
                let text_obj = bindings.FPDFText_GetTextObject(text_page, cur_idx);
                let (font_meta, unscaled_fs, color) = match &cached_obj_style {
                    Some(cached) if !text_obj.is_null() && cached.ptr == text_obj => (
                        cached.font_meta.clone(),
                        cached.unscaled_font_size,
                        cached.color.clone(),
                    ),
                    _ => {
                        let parsed =
                            read_char_font_and_color(bindings, text_page, cur_idx, &mut font_buf);
                        if !text_obj.is_null() {
                            cached_obj_style = Some(CachedTextObjectStyle {
                                ptr: text_obj,
                                font_meta: parsed.0.clone(),
                                unscaled_font_size: parsed.1,
                                color: parsed.2.clone(),
                            });
                        }
                        parsed
                    }
                };
                (
                    font_meta.font_name,
                    font_meta.font_family,
                    font_meta.is_bold,
                    font_meta.is_italic,
                    font_meta.is_fixed_pitch,
                    unscaled_fs,
                    color,
                )
            } else {
                // Lean search-only fast path: skip FPDFText_GetFontInfo, FPDFText_GetFontWeight,
                // FPDFText_GetFillColor, FPDFText_GetTextObject, and font-name parsing/caching.
                let unscaled_fs = bindings.FPDFText_GetFontSize(text_page, cur_idx) as f32;
                (String::new(), None, false, false, false, unscaled_fs, None)
            };

        let mat_scale = if has_mat {
            let sy = mat.c.hypot(mat.d);
            let sx = mat.a.hypot(mat.b);
            if sy > 1e-4 && sy.is_finite() {
                sy
            } else if sx > 1e-4 && sx.is_finite() {
                sx
            } else {
                1.0
            }
        } else {
            1.0
        };

        let mut font_size_pt = unscaled_fs * mat_scale;
        if !font_size_pt.is_finite() || font_size_pt <= 0.1 {
            font_size_pt = if let Some((l, b, r, t)) = pdf_box {
                ((t - b).max(r - l) as f32).clamp(4.0, 400.0)
            } else {
                10.0
            };
        }

        builder.push_glyph(GlyphSample {
            ch,
            vis_x,
            vis_y,
            box_corners_vis,
            loose_box_corners_vis,
            angle_deg,
            dir_x,
            dir_y,
            font_size_pt,
            font_name,
            font_family,
            is_bold,
            is_italic,
            is_fixed_pitch,
            color,
        });
    }

    if should_populate_cache {
        if let Some(cache) = page_text_cache {
            if cache.len() <= cache_slot_idx {
                cache.resize(cache_slot_idx + 1, None);
            }
            cache[cache_slot_idx] = Some((cache_lower_buf, native_char_count));
        }
    }

    let mut text_items = sort_text_items_reading_order(builder.finish());
    if title_block_only {
        text_items.retain(|item| is_title_block_text_item(item, page_w, page_h));
    }

    Ok(DesktopPageTextResult {
        page_number: page_index + 1,
        width: page_w,
        height: page_h,
        rotation,
        native_char_count,
        has_native_text: native_char_count >= 12,
        colors_hydrated: include_styles,
        text_items,
    })
}

#[inline]
fn push_normalized_search_item_char(out: &mut String, ch: char) {
    match ch {
        // Ligatures
        '\u{FB00}' => out.push_str("ff"),
        '\u{FB01}' => out.push_str("fi"),
        '\u{FB02}' => out.push_str("fl"),
        '\u{FB03}' => out.push_str("ffi"),
        '\u{FB04}' => out.push_str("ffl"),
        // Curly single quotes & feet prime
        '\u{2032}' | '\u{2019}' | '\u{2018}' | '\u{201B}' => out.push('\''),
        // Curly double quotes & inch double-prime
        '\u{2033}' | '\u{201D}' | '\u{201C}' | '\u{201F}' => out.push('"'),
        // Unicode vulgar fractions
        '\u{00BC}' => out.push_str("1/4"),
        '\u{00BD}' => out.push_str("1/2"),
        '\u{00BE}' => out.push_str("3/4"),
        '\u{215B}' => out.push_str("1/8"),
        '\u{215C}' => out.push_str("3/8"),
        '\u{215D}' => out.push_str("5/8"),
        '\u{215E}' => out.push_str("7/8"),
        // NBSP -> regular space
        '\u{00A0}' => out.push(' '),
        // Zero-width & soft-hyphen markers
        '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{FEFF}' | '\u{00AD}' | '\0'
        | '\u{0002}' | '\u{FFFE}' | '\u{FFFF}' => {}
        // Dash / minus variants
        '\u{2013}' | '\u{2014}' | '\u{2212}' | '\u{2010}' | '\u{2011}' | '\u{2012}' => {
            out.push('-')
        }
        c if c.is_whitespace() => out.push(' '),
        c if (c as u32) < 0x20 => {}
        c if c.is_ascii() => out.push(c.to_ascii_lowercase()),
        c => {
            for lc in c.to_lowercase() {
                out.push(lc);
            }
        }
    }
}

pub fn normalize_search_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        push_normalized_search_item_char(&mut out, ch);
    }
    out
}

fn normalize_search_text_with_bounds(
    input: &str,
    raw_bounds: &[(f32, f32)],
    run_width: f32,
) -> (String, Vec<u16>, Vec<u16>) {
    if raw_bounds.len() != input.chars().count() || !run_width.is_finite() || run_width <= 0.0 {
        return (normalize_search_text(input), Vec::new(), Vec::new());
    }

    let safe_w = run_width as f64;
    let mut out = String::with_capacity(input.len());
    let mut starts_q = Vec::with_capacity(raw_bounds.len());
    let mut ends_q = Vec::with_capacity(raw_bounds.len());

    for (ch, &(raw_s, raw_e)) in input.chars().zip(raw_bounds.iter()) {
        let before_bytes = out.len();
        push_normalized_search_item_char(&mut out, ch);
        let emitted = out[before_bytes..].chars().count();
        if emitted == 0 {
            continue;
        }
        let s = (raw_s as f64).clamp(0.0, safe_w);
        let e = (raw_e as f64).clamp(s, safe_w);
        if emitted == 1 {
            let sq = quantize_norm_u16(s, safe_w);
            let eq = quantize_norm_u16(e, safe_w).max(sq);
            starts_q.push(sq);
            ends_q.push(eq);
        } else {
            let denom = emitted as f64;
            for j in 0..emitted {
                let sub_s = s + (e - s) * (j as f64 / denom);
                let sub_e = s + (e - s) * ((j + 1) as f64 / denom);
                let sq = quantize_norm_u16(sub_s, safe_w);
                let eq = quantize_norm_u16(sub_e, safe_w).max(sq);
                starts_q.push(sq);
                ends_q.push(eq);
            }
        }
    }

    (out, starts_q, ends_q)
}

#[inline]
fn run_orientation_group(angle_deg: f32) -> u8 {
    if angle_deg.abs() <= 45.0 {
        0
    } else if angle_deg < -45.0 && angle_deg > -135.0 {
        1
    } else if angle_deg > 45.0 && angle_deg < 135.0 {
        2
    } else {
        3
    }
}

#[inline]
fn quantize_norm_u16(val: f64, denom: f64) -> u16 {
    ((val / denom).clamp(0.0, 1.0) * 65535.0).round() as u16
}

fn classify_run_transition(prev: &DesktopTextItem, curr: &DesktopTextItem) -> (bool, bool) {
    if run_orientation_group(prev.angle_deg) != run_orientation_group(curr.angle_deg)
        || angle_diff_deg(prev.angle_deg, curr.angle_deg) > 15.0
    {
        return (true, false);
    }

    let (dir_x64, dir_y64) = reading_axis_from_angle_deg(prev.angle_deg);
    let (dx_r, dy_r) = (dir_x64 as f32, dir_y64 as f32);
    // Line-advance unit vector: +Y for 0 deg, +X for -90 deg columns, -X for +90 deg columns
    let (lx, ly) = (-dy_r, dx_r);

    let dx = curr.x - prev.x;
    let dy = curr.y - prev.y;
    let curr_s0 = dx * dx_r + dy * dy_r;
    let curr_s1 = curr_s0 + curr.width;
    let line_delta = dx * lx + dy * ly;
    let fs = prev.font_size_pt.max(curr.font_size_pt).max(1.0);

    if line_delta.abs() <= 0.6 * fs {
        let inline_gap = curr_s0 - prev.width;
        let is_large = inline_gap > 3.0 * fs || curr_s0 < -0.5 * fs;
        (is_large, false)
    } else {
        let span_gap = (curr_s0 - prev.width).max(-curr_s1);
        let is_large = line_delta <= 0.0 || line_delta > 2.2 * fs || span_gap > 3.0 * fs;
        (is_large, !is_large)
    }
}

pub fn build_page_search_index_from_text_result(page_res: &DesktopPageTextResult) -> PageSearchIndex {
    let safe_w = (page_res.width as f64).max(1.0);
    let safe_h = (page_res.height as f64).max(1.0);

    let mut runs: Vec<CompactSearchRun> = Vec::with_capacity(page_res.text_items.len());
    let mut prev_kept: Option<&DesktopTextItem> = None;

    for item in &page_res.text_items {
        let (norm_text, char_starts_q, char_ends_q) = normalize_search_text_with_bounds(
            &item.str,
            &item.char_bounds,
            item.width.max(0.5),
        );
        if norm_text.is_empty() {
            if item.has_eol {
                if let Some(last) = runs.last_mut() {
                    last.has_eol = true;
                }
            }
            continue;
        }

        let (gap_from_prev_is_large, wrapped_line) = match prev_kept {
            None => (true, false),
            Some(prev) => classify_run_transition(prev, item),
        };
        if wrapped_line {
            if let Some(last) = runs.last_mut() {
                last.has_eol = true;
            }
        }

        let (dir_x, dir_y) = reading_axis_from_angle_deg(item.angle_deg);
        let span = (item.width.max(0.5)) as f64;
        let h = (item.font_size_pt.max(4.0)) as f64;

        let bx0 = item.x as f64;
        let by0 = item.y as f64;
        let bx1 = bx0 + dir_x * span;
        let by1 = by0 + dir_y * span;

        // Ascent unit vector in visual top-left Y-down space is (dir_y, -dir_x)
        let p_min = -0.18 * h;
        let p_max = 0.82 * h;
        let perp_x0 = (dir_y * p_min).min(dir_y * p_max);
        let perp_x1 = (dir_y * p_min).max(dir_y * p_max);
        let perp_y0 = (-dir_x * p_min).min(-dir_x * p_max);
        let perp_y1 = (-dir_x * p_min).max(-dir_x * p_max);

        let vis_x0 = bx0.min(bx1) + perp_x0;
        let vis_x1 = bx0.max(bx1) + perp_x1;
        let vis_y0 = by0.min(by1) + perp_y0;
        let vis_y1 = by0.max(by1) + perp_y1;

        let x0 = quantize_norm_u16(vis_x0, safe_w);
        let y0 = quantize_norm_u16(vis_y0, safe_h);
        let x1 = quantize_norm_u16(vis_x1, safe_w).max(x0);
        let y1 = quantize_norm_u16(vis_y1, safe_h).max(y0);

        let reading_denom = if dir_x.abs() >= dir_y.abs() {
            safe_w
        } else {
            safe_h
        };
        let font_size_q = quantize_norm_u16(item.font_size_pt.max(1.0) as f64, reading_denom).max(1);
        let angle_deg = item.angle_deg.round().clamp(-180.0, 180.0) as i16;

        runs.push(CompactSearchRun {
            text: norm_text,
            x0,
            y0,
            x1,
            y1,
            angle_deg,
            font_size_q,
            has_eol: item.has_eol,
            gap_from_prev_is_large,
            char_starts_q,
            char_ends_q,
        });
        prev_kept = Some(item);
    }

    PageSearchIndex {
        page_number: page_res.page_number,
        non_whitespace_chars: page_res.native_char_count,
        runs,
    }
}

fn build_search_page_index_batch_internal<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    entry: &mut CachedDoc<'a>,
    page_indices: &[u32],
) -> Result<SearchPageIndexBatchResult, String> {
    let raw_doc = entry.ensure_raw_doc(bindings)?;
    let raw_count = bindings.FPDF_GetPageCount(raw_doc);
    let page_count = if raw_count > 0 { raw_count as u32 } else { 0 };

    let mut pages = Vec::with_capacity(page_indices.len());
    for &page_idx in page_indices {
        if page_idx >= page_count {
            continue;
        }
        match extract_page_text_internal(
            bindings,
            raw_doc,
            None,
            page_idx,
            false,
            false,
        ) {
            Ok(text_res) => {
                pages.push(build_page_search_index_from_text_result(&text_res));
            }
            Err(_) => {
                pages.push(PageSearchIndex {
                    page_number: page_idx + 1,
                    non_whitespace_chars: 0,
                    runs: Vec::new(),
                });
            }
        }
    }

    Ok(SearchPageIndexBatchResult { page_count, pages })
}

fn decode_utf16le_bytes(buf: &[u8]) -> String {
    let mut u16_units = Vec::with_capacity(buf.len() / 2);
    for pair in buf.chunks_exact(2) {
        let unit = u16::from_le_bytes([pair[0], pair[1]]);
        if unit == 0 {
            break;
        }
        u16_units.push(unit);
    }
    String::from_utf16_lossy(&u16_units)
}

fn read_bookmark_title(bindings: &dyn PdfiumLibraryBindings, bookmark: FPDF_BOOKMARK) -> String {
    let byte_len = bindings.FPDFBookmark_GetTitle(bookmark, std::ptr::null_mut(), 0);
    if byte_len <= 2 || byte_len > 65536 {
        return String::new();
    }
    let mut buf = vec![0u8; byte_len as usize];
    let written =
        bindings.FPDFBookmark_GetTitle(bookmark, buf.as_mut_ptr() as *mut c_void, byte_len);
    if written <= 2 {
        return String::new();
    }
    let slice_len = (written as usize).min(buf.len());
    decode_utf16le_bytes(&buf[..slice_len]).trim().to_string()
}

fn resolve_bookmark_page_number(
    bindings: &dyn PdfiumLibraryBindings,
    raw_doc: FPDF_DOCUMENT,
    bookmark: FPDF_BOOKMARK,
    page_count: u32,
) -> Option<u32> {
    let mut dest = bindings.FPDFBookmark_GetDest(raw_doc, bookmark);
    if dest.is_null() {
        let action = bindings.FPDFBookmark_GetAction(bookmark);
        if !action.is_null() && bindings.FPDFAction_GetType(action) == PDFACTION_GOTO_TYPE {
            dest = bindings.FPDFAction_GetDest(raw_doc, action);
        }
    }
    if dest.is_null() {
        return None;
    }
    let page_idx = bindings.FPDFDest_GetDestPageIndex(raw_doc, dest);
    if page_idx >= 0 && (page_idx as u32) < page_count {
        Some((page_idx as u32) + 1)
    } else {
        None
    }
}

fn walk_bookmarks(
    bindings: &dyn PdfiumLibraryBindings,
    raw_doc: FPDF_DOCUMENT,
    parent: FPDF_BOOKMARK,
    depth: usize,
    page_count: u32,
    visited: &mut HashSet<usize>,
    outlines: &mut Vec<DesktopOutlineEntry>,
) {
    if depth >= MAX_OUTLINE_DEPTH
        || outlines.len() >= MAX_OUTLINE_ITEMS
        || visited.len() >= MAX_OUTLINE_VISITED
    {
        return;
    }

    let mut cur = bindings.FPDFBookmark_GetFirstChild(raw_doc, parent);
    while !cur.is_null() {
        if outlines.len() >= MAX_OUTLINE_ITEMS || visited.len() >= MAX_OUTLINE_VISITED {
            break;
        }
        if !visited.insert(cur as usize) {
            break; // Guard against circular sibling/child references in malformed PDFs
        }

        if let Some(page_number) = resolve_bookmark_page_number(bindings, raw_doc, cur, page_count)
        {
            let title = read_bookmark_title(bindings, cur);
            outlines.push(DesktopOutlineEntry { title, page_number });
        }

        if depth + 1 < MAX_OUTLINE_DEPTH && outlines.len() < MAX_OUTLINE_ITEMS {
            walk_bookmarks(
                bindings,
                raw_doc,
                cur,
                depth + 1,
                page_count,
                visited,
                outlines,
            );
        }

        cur = bindings.FPDFBookmark_GetNextSibling(raw_doc, cur);
    }
}

fn get_doc_outline_and_labels_internal<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    entry: &mut CachedDoc<'a>,
) -> Result<DesktopDocOutlineAndLabelsResult, String> {
    let raw_doc = entry.ensure_raw_doc(bindings)?;
    let raw_count = bindings.FPDF_GetPageCount(raw_doc);
    let page_count = if raw_count > 0 { raw_count as u32 } else { 0 };

    let mut outlines = Vec::new();
    let mut visited = HashSet::new();
    walk_bookmarks(
        bindings,
        raw_doc,
        std::ptr::null_mut(),
        0,
        page_count,
        &mut visited,
        &mut outlines,
    );

    let mut page_labels = Vec::with_capacity(page_count as usize);
    let mut label_buf: Vec<u8> = Vec::new();
    for page_idx in 0..page_count {
        let byte_len =
            bindings.FPDF_GetPageLabel(raw_doc, page_idx as c_int, std::ptr::null_mut(), 0);
        if byte_len <= 2 || byte_len > 16384 {
            page_labels.push(None);
            continue;
        }
        label_buf.resize(byte_len as usize, 0);
        let written = bindings.FPDF_GetPageLabel(
            raw_doc,
            page_idx as c_int,
            label_buf.as_mut_ptr() as *mut c_void,
            byte_len,
        );
        if written <= 2 {
            page_labels.push(None);
            continue;
        }
        let slice_len = (written as usize).min(label_buf.len());
        let decoded = decode_utf16le_bytes(&label_buf[..slice_len]);
        let trimmed = decoded.trim();
        if trimmed.is_empty() {
            page_labels.push(None);
        } else {
            page_labels.push(Some(trimmed.to_string()));
        }
    }

    Ok(DesktopDocOutlineAndLabelsResult {
        outlines,
        page_labels,
    })
}

fn search_document_internal<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    entry: &mut CachedDoc<'a>,
    query: &str,
    case_sensitive: bool,
) -> Result<DesktopSearchDocumentResult, String> {
    let raw_doc = entry.ensure_raw_doc(bindings)?;
    let raw_count = bindings.FPDF_GetPageCount(raw_doc);
    let page_count = if raw_count > 0 { raw_count as u32 } else { 0 };

    if query.is_empty() || page_count == 0 {
        return Ok(DesktopSearchDocumentResult {
            matches: Vec::new(),
            low_text_pages: Vec::new(),
        });
    }

    let total_pages_usize = page_count as usize;
    if entry.page_text_cache.len() < total_pages_usize {
        entry.page_text_cache.resize(total_pages_usize, None);
    }

    let query_lower = normalize_query_for_search_cache(query);
    let query_utf16: Vec<u16> = query.encode_utf16().chain(std::iter::once(0)).collect();
    let flags: c_ulong = if case_sensitive {
        FPDF_MATCHCASE_FLAG
    } else {
        0
    };

    let mut matches = Vec::new();
    let mut low_text_pages = Vec::new();
    let mut text_buf: Vec<c_ushort> = Vec::new();

    for page_idx in 0..page_count {
        let slot_idx = page_idx as usize;

        // Fast cached-text prefilter: skip FPDF_LoadPage / FPDFText_LoadPage completely
        // whenever page_text_cache[slot_idx] is already populated and cannot match `query_lower`.
        if let Some((ref cached_lower, cached_non_ws)) = entry.page_text_cache[slot_idx] {
            if cached_non_ws < 8 {
                low_text_pages.push(page_idx + 1);
            }
            if matches.len() >= MAX_SEARCH_MATCHES {
                continue;
            }
            if !query_lower.is_empty() && !cached_lower.contains(&query_lower) {
                continue;
            }
        }

        let page_handle = bindings.FPDF_LoadPage(raw_doc, page_idx as c_int);
        if page_handle.is_null() {
            if entry.page_text_cache[slot_idx].is_none() {
                entry.page_text_cache[slot_idx] = Some((String::new(), 0));
                low_text_pages.push(page_idx + 1);
            }
            continue;
        }
        let _page_guard = RawPdfPageGuard {
            bindings,
            handle: page_handle,
        };

        let text_page = bindings.FPDFText_LoadPage(page_handle);
        if text_page.is_null() {
            if entry.page_text_cache[slot_idx].is_none() {
                entry.page_text_cache[slot_idx] = Some((String::new(), 0));
                low_text_pages.push(page_idx + 1);
            }
            continue;
        }
        let _text_guard = RawPdfTextPageGuard {
            bindings,
            handle: text_page,
        };

        let char_count = bindings.FPDFText_CountChars(text_page);

        if entry.page_text_cache[slot_idx].is_none() {
            let (lower_text, non_ws_count) =
                build_page_search_cache_entry(bindings, text_page, char_count);
            if non_ws_count < 8 {
                low_text_pages.push(page_idx + 1);
            }
            let candidate_hit = query_lower.is_empty() || lower_text.contains(&query_lower);
            entry.page_text_cache[slot_idx] = Some((lower_text, non_ws_count));
            if !candidate_hit {
                continue;
            }
        }

        if matches.len() >= MAX_SEARCH_MATCHES || char_count <= 0 {
            continue;
        }

        let sch_handle = bindings.FPDFText_FindStart(text_page, query_utf16.as_ptr(), flags, 0);
        if sch_handle.is_null() {
            continue;
        }
        let _sch_guard = RawPdfSearchGuard {
            bindings,
            handle: sch_handle,
        };

        let page_w = bindings.FPDF_GetPageWidthF(page_handle);
        let page_h = bindings.FPDF_GetPageHeightF(page_handle);
        let safe_w = (page_w as f64).max(1.0);
        let safe_h = (page_h as f64).max(1.0);
        let mut display_opt: Option<PageDisplayTransform> = None;

        while matches.len() < MAX_SEARCH_MATCHES
            && bindings.is_true(bindings.FPDFText_FindNext(sch_handle))
        {
            let start_idx = bindings.FPDFText_GetSchResultIndex(sch_handle);
            let match_len = bindings.FPDFText_GetSchCount(sch_handle);
            if start_idx < 0 || match_len <= 0 {
                continue;
            }

            let display = *display_opt.get_or_insert_with(|| {
                PageDisplayTransform::from_page(bindings, page_handle, page_w, page_h)
            });

            let matched_text = {
                let cap = (match_len as usize).saturating_add(1);
                text_buf.resize(cap, 0);
                let written = bindings.FPDFText_GetText(
                    text_page,
                    start_idx,
                    match_len,
                    text_buf.as_mut_ptr(),
                );
                if written > 1 {
                    let valid = ((written as usize) - 1).min(text_buf.len());
                    let raw = String::from_utf16_lossy(&text_buf[..valid]);
                    let cleaned: String = raw
                        .chars()
                        .map(|c| if c == '\r' || c == '\n' { ' ' } else { c })
                        .filter(|&c| (c as u32) >= 0x20 || c == '\t')
                        .collect();
                    let trimmed = cleaned.trim();
                    if trimmed.is_empty() {
                        query.to_string()
                    } else {
                        trimmed.to_string()
                    }
                } else {
                    query.to_string()
                }
            };

            let rect_count = bindings.FPDFText_CountRects(text_page, start_idx, match_len);
            let mut merged_vis_rects: Vec<(f64, f64, f64, f64)> = Vec::new();

            if rect_count > 0 {
                for r_idx in 0..rect_count {
                    let mut left: c_double = 0.0;
                    let mut top: c_double = 0.0;
                    let mut right: c_double = 0.0;
                    let mut bottom: c_double = 0.0;
                    if !bindings.is_true(bindings.FPDFText_GetRect(
                        text_page,
                        r_idx,
                        &mut left,
                        &mut top,
                        &mut right,
                        &mut bottom,
                    )) {
                        continue;
                    }
                    let corners = display.transform_rect_corners(left, bottom, right, top);
                    let mut min_x = f64::INFINITY;
                    let mut max_x = f64::NEG_INFINITY;
                    let mut min_y = f64::INFINITY;
                    let mut max_y = f64::NEG_INFINITY;
                    for (cx, cy) in corners {
                        min_x = min_x.min(cx);
                        max_x = max_x.max(cx);
                        min_y = min_y.min(cy);
                        max_y = max_y.max(cy);
                    }
                    if !min_x.is_finite() || !min_y.is_finite() {
                        continue;
                    }

                    // Merge adjacent sub-rects on the exact same line (e.g. mixed bold/regular inside one hit)
                    if let Some(prev) = merged_vis_rects.last_mut() {
                        let prev_h = (prev.3 - prev.1).max(1.0);
                        let cur_h = (max_y - min_y).max(1.0);
                        let overlap_y = prev.3.min(max_y) - prev.1.max(min_y);
                        if overlap_y > 0.35 * prev_h.min(cur_h) {
                            prev.0 = prev.0.min(min_x);
                            prev.1 = prev.1.min(min_y);
                            prev.2 = prev.2.max(max_x);
                            prev.3 = prev.3.max(max_y);
                            continue;
                        }
                    }
                    merged_vis_rects.push((min_x, min_y, max_x, max_y));
                }
            } else if let Some((l, b, r, t)) = read_char_pdf_box(bindings, text_page, start_idx) {
                let corners = display.transform_rect_corners(l, b, r, t);
                let min_x = corners.iter().map(|c| c.0).fold(f64::INFINITY, f64::min);
                let max_x = corners
                    .iter()
                    .map(|c| c.0)
                    .fold(f64::NEG_INFINITY, f64::max);
                let min_y = corners.iter().map(|c| c.1).fold(f64::INFINITY, f64::min);
                let max_y = corners
                    .iter()
                    .map(|c| c.1)
                    .fold(f64::NEG_INFINITY, f64::max);
                if min_x.is_finite() && min_y.is_finite() {
                    merged_vis_rects.push((min_x, min_y, max_x, max_y));
                }
            }

            for (min_x, min_y, max_x, max_y) in merged_vis_rects {
                if matches.len() >= MAX_SEARCH_MATCHES {
                    break;
                }
                let x = (min_x / safe_w).clamp(0.0, 1.0) as f32;
                let y = (min_y / safe_h).clamp(0.0, 1.0) as f32;
                let r_norm = (max_x / safe_w).clamp(0.0, 1.0) as f32;
                let b_norm = (max_y / safe_h).clamp(0.0, 1.0) as f32;
                let width = (r_norm - x).max(0.002).min(1.0 - x);
                let height = (b_norm - y).max(0.002).min(1.0 - y);

                matches.push(DesktopSearchMatch {
                    page_number: page_idx + 1,
                    text: matched_text.clone(),
                    x,
                    y,
                    width,
                    height,
                });
            }
        }
    }

    Ok(DesktopSearchDocumentResult {
        matches,
        low_text_pages,
    })
}

#[derive(Clone, Copy, Debug)]
struct Affine2D {
    m_xx: f64,
    m_xy: f64,
    m_yx: f64,
    m_yy: f64,
    tx: f64,
    ty: f64,
}

impl Affine2D {
    const IDENTITY: Self = Self {
        m_xx: 1.0,
        m_xy: 0.0,
        m_yx: 0.0,
        m_yy: 1.0,
        tx: 0.0,
        ty: 0.0,
    };

    #[inline]
    fn from_fs_matrix(m: &FS_MATRIX) -> Self {
        if m.a.is_finite()
            && m.b.is_finite()
            && m.c.is_finite()
            && m.d.is_finite()
            && m.e.is_finite()
            && m.f.is_finite()
        {
            Self {
                m_xx: m.a as f64,
                m_xy: m.b as f64,
                m_yx: m.c as f64,
                m_yy: m.d as f64,
                tx: m.e as f64,
                ty: m.f as f64,
            }
        } else {
            Self::IDENTITY
        }
    }

    #[inline]
    fn from_display(d: &PageDisplayTransform) -> Self {
        Self {
            m_xx: d.m_xx,
            m_xy: d.m_xy,
            m_yx: d.m_yx,
            m_yy: d.m_yy,
            tx: d.tx,
            ty: d.ty,
        }
    }

    #[inline]
    fn transform_point(&self, px: f64, py: f64) -> (f64, f64) {
        (
            self.tx + self.m_xx * px + self.m_yx * py,
            self.ty + self.m_xy * px + self.m_yy * py,
        )
    }
}

#[inline]
fn mul_matrix(outer: Affine2D, inner: Affine2D) -> Affine2D {
    Affine2D {
        m_xx: outer.m_xx * inner.m_xx + outer.m_yx * inner.m_xy,
        m_xy: outer.m_xy * inner.m_xx + outer.m_yy * inner.m_xy,
        m_yx: outer.m_xx * inner.m_yx + outer.m_yx * inner.m_yy,
        m_yy: outer.m_xy * inner.m_yx + outer.m_yy * inner.m_yy,
        tx: outer.m_xx * inner.tx + outer.m_yx * inner.ty + outer.tx,
        ty: outer.m_xy * inner.tx + outer.m_yy * inner.ty + outer.ty,
    }
}

#[derive(Clone, Copy, Debug)]
struct RawPathSeg {
    seg_type: c_int,
    x: f32,
    y: f32,
    close: bool,
}

#[inline]
fn add_axis_segment(
    out: &mut Vec<DesktopVectorLine>,
    page_w: f64,
    page_h: f64,
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    thickness_pt: f32,
) {
    if !(x1 + y1 + x2 + y2).is_finite() || !thickness_pt.is_finite() {
        return;
    }
    let dx = (x2 - x1).abs();
    let dy = (y2 - y1).abs();
    if dy <= 1.0 && dx >= 6.0_f64.max(dy * 6.0) {
        let pos_pt = (y1 + y2) * 0.5;
        let s = x1.min(x2).max(0.0);
        let e = x1.max(x2).min(page_w);
        if pos_pt >= 2.0 && pos_pt <= page_h - 2.0 && e - s >= 6.0 {
            out.push(DesktopVectorLine {
                orientation: "h",
                pos_pt: pos_pt as f32,
                start_pt: s as f32,
                end_pt: e as f32,
                source: "vector",
                origin: "vector",
                thickness_pt,
            });
        }
    } else if dx <= 1.0 && dy >= 6.0_f64.max(dx * 6.0) {
        let pos_pt = (x1 + x2) * 0.5;
        let s = y1.min(y2).max(0.0);
        let e = y1.max(y2).min(page_h);
        if pos_pt >= 2.0 && pos_pt <= page_w - 2.0 && e - s >= 6.0 {
            out.push(DesktopVectorLine {
                orientation: "v",
                pos_pt: pos_pt as f32,
                start_pt: s as f32,
                end_pt: e as f32,
                source: "vector",
                origin: "vector",
                thickness_pt,
            });
        }
    }
}

fn extract_vector_lines_from_path_segments<I>(
    segments: I,
    combined: Affine2D,
    raw_stroke_width: f32,
    has_stroke: bool,
    has_fill: bool,
    page_w: f64,
    page_h: f64,
    out: &mut Vec<DesktopVectorLine>,
) where
    I: IntoIterator<Item = RawPathSeg>,
{
    if !has_stroke && !has_fill {
        return;
    }

    let sw = if raw_stroke_width.is_finite() && raw_stroke_width > 0.0 {
        raw_stroke_width as f64
    } else {
        1.0
    };
    let h_scale = combined.m_yx.hypot(combined.m_yy);
    let v_scale = combined.m_xx.hypot(combined.m_xy);
    let stroke_thick_h = (if h_scale.is_finite() { sw * h_scale } else { sw }).max(0.5) as f32;
    let stroke_thick_v = (if v_scale.is_finite() { sw * v_scale } else { sw }).max(0.5) as f32;

    let mut subpaths: Vec<Vec<(f64, f64, f64, f64)>> = Vec::new();
    let mut current_subpath: Vec<(f64, f64, f64, f64)> = Vec::new();
    let mut sx = 0.0_f64;
    let mut sy = 0.0_f64;
    let mut lx = 0.0_f64;
    let mut ly = 0.0_f64;
    let mut has_cursor = false;
    let mut bezier_count: u8 = 0;

    for seg in segments {
        if !seg.x.is_finite() || !seg.y.is_finite() {
            continue;
        }
        let (px, py) = combined.transform_point(seg.x as f64, seg.y as f64);
        if !px.is_finite() || !py.is_finite() {
            continue;
        }

        match seg.seg_type {
            FPDF_SEGMENT_MOVETO_TYPE => {
                if !current_subpath.is_empty() {
                    subpaths.push(std::mem::take(&mut current_subpath));
                }
                bezier_count = 0;
                sx = px;
                sy = py;
                lx = px;
                ly = py;
                has_cursor = true;
            }
            FPDF_SEGMENT_LINETO_TYPE => {
                bezier_count = 0;
                if has_cursor {
                    current_subpath.push((lx, ly, px, py));
                    lx = px;
                    ly = py;
                } else {
                    sx = px;
                    sy = py;
                    lx = px;
                    ly = py;
                    has_cursor = true;
                }
            }
            FPDF_SEGMENT_BEZIERTO_TYPE => {
                bezier_count += 1;
                if bezier_count == 3 {
                    if !has_cursor {
                        sx = px;
                        sy = py;
                        has_cursor = true;
                    }
                    lx = px;
                    ly = py;
                    bezier_count = 0;
                }
            }
            _ => {}
        }

        if seg.close && has_cursor && bezier_count == 0 {
            if (lx - sx).hypot(ly - sy) > 0.01 {
                current_subpath.push((lx, ly, sx, sy));
            }
            lx = sx;
            ly = sy;
        }
    }

    if !current_subpath.is_empty() {
        subpaths.push(current_subpath);
    }

    if subpaths.is_empty() {
        return;
    }

    if has_stroke {
        for sp in &subpaths {
            for &(x1, y1, x2, y2) in sp {
                let dx = (x2 - x1).abs();
                let dy = (y2 - y1).abs();
                let thick = if dx >= dy {
                    stroke_thick_h
                } else {
                    stroke_thick_v
                };
                add_axis_segment(out, page_w, page_h, x1, y1, x2, y2, thick);
            }
        }
    } else if has_fill {
        for sp in &subpaths {
            if sp.is_empty() {
                continue;
            }
            let mut min_x = f64::INFINITY;
            let mut min_y = f64::INFINITY;
            let mut max_x = f64::NEG_INFINITY;
            let mut max_y = f64::NEG_INFINITY;
            for &(x1, y1, x2, y2) in sp {
                min_x = min_x.min(x1).min(x2);
                max_x = max_x.max(x1).max(x2);
                min_y = min_y.min(y1).min(y2);
                max_y = max_y.max(y1).max(y2);
            }
            if !min_x.is_finite() || !min_y.is_finite() || !max_x.is_finite() || !max_y.is_finite()
            {
                continue;
            }
            let w = max_x - min_x;
            let h = max_y - min_y;
            if w > page_w * 0.94 && h > page_h * 0.94 {
                continue;
            }
            if h > 0.0 && h <= 4.0 && w >= 6.0 {
                let cy = (min_y + max_y) * 0.5;
                add_axis_segment(out, page_w, page_h, min_x, cy, max_x, cy, h as f32);
            } else if w > 0.0 && w <= 4.0 && h >= 6.0 {
                let cx = (min_x + max_x) * 0.5;
                add_axis_segment(out, page_w, page_h, cx, min_y, cx, max_y, w as f32);
            }
        }
    }
}

fn read_page_obj_matrix(
    bindings: &dyn PdfiumLibraryBindings,
    obj: FPDF_PAGEOBJECT,
) -> Affine2D {
    let mut mat = FS_MATRIX {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 1.0,
        e: 0.0,
        f: 0.0,
    };
    if bindings.is_true(bindings.FPDFPageObj_GetMatrix(obj, &mut mat)) {
        Affine2D::from_fs_matrix(&mat)
    } else {
        Affine2D::IDENTITY
    }
}

fn walk_page_object_for_vectors(
    bindings: &dyn PdfiumLibraryBindings,
    obj: FPDF_PAGEOBJECT,
    ctm: Affine2D,
    display_affine: Affine2D,
    page_w: f64,
    page_h: f64,
    depth: usize,
    has_images: &mut bool,
    vector_lines: &mut Vec<DesktopVectorLine>,
) {
    if obj.is_null() {
        return;
    }

    match bindings.FPDFPageObj_GetType(obj) {
        FPDF_PAGEOBJ_IMAGE_TYPE => {
            *has_images = true;
        }
        FPDF_PAGEOBJ_FORM_TYPE => {
            if depth >= MAX_VECTOR_FORM_DEPTH {
                return;
            }
            let form_mat = read_page_obj_matrix(bindings, obj);
            let child_ctm = mul_matrix(ctm, form_mat);
            let child_count = bindings.FPDFFormObj_CountObjects(obj);
            if child_count > 0 {
                for i in 0..(child_count as c_ulong) {
                    let child = bindings.FPDFFormObj_GetObject(obj, i);
                    walk_page_object_for_vectors(
                        bindings,
                        child,
                        child_ctm,
                        display_affine,
                        page_w,
                        page_h,
                        depth + 1,
                        has_images,
                        vector_lines,
                    );
                }
            }
        }
        FPDF_PAGEOBJ_PATH_TYPE => {
            let mut fillmode: c_int = 0;
            let mut stroke: FPDF_BOOL = 0;
            if !bindings.is_true(bindings.FPDFPath_GetDrawMode(obj, &mut fillmode, &mut stroke)) {
                return;
            }
            if fillmode == 0 && stroke == 0 {
                return;
            }

            let has_stroke = if stroke != 0 {
                let mut r: c_uint = 0;
                let mut g: c_uint = 0;
                let mut b: c_uint = 0;
                let mut stroke_a: c_uint = 0;
                if bindings.is_true(bindings.FPDFPageObj_GetStrokeColor(
                    obj,
                    &mut r,
                    &mut g,
                    &mut b,
                    &mut stroke_a,
                )) {
                    stroke_a > 0
                } else {
                    true
                }
            } else {
                false
            };

            let has_fill = if fillmode != 0 {
                let mut r: c_uint = 0;
                let mut g: c_uint = 0;
                let mut b: c_uint = 0;
                let mut fill_a: c_uint = 0;
                if bindings.is_true(bindings.FPDFPageObj_GetFillColor(
                    obj,
                    &mut r,
                    &mut g,
                    &mut b,
                    &mut fill_a,
                )) {
                    fill_a > 0
                } else {
                    true
                }
            } else {
                false
            };

            if !has_stroke && !has_fill {
                return;
            }

            let path_mat = read_page_obj_matrix(bindings, obj);
            let obj_ctm = mul_matrix(ctm, path_mat);
            let combined = mul_matrix(display_affine, obj_ctm);

            let mut sw: f32 = 1.0;
            if !bindings.is_true(bindings.FPDFPageObj_GetStrokeWidth(obj, &mut sw))
                || !sw.is_finite()
                || sw <= 0.0
            {
                sw = 1.0;
            }

            let seg_count = bindings.FPDFPath_CountSegments(obj);
            if seg_count <= 0 {
                return;
            }

            let seg_iter = (0..seg_count).filter_map(|seg_idx| {
                let seg = bindings.FPDFPath_GetPathSegment(obj, seg_idx);
                if seg.is_null() {
                    return None;
                }
                let seg_type = bindings.FPDFPathSegment_GetType(seg);
                let mut x: f32 = 0.0;
                let mut y: f32 = 0.0;
                if !bindings.is_true(bindings.FPDFPathSegment_GetPoint(seg, &mut x, &mut y)) {
                    return None;
                }
                let close = bindings.is_true(bindings.FPDFPathSegment_GetClose(seg));
                Some(RawPathSeg {
                    seg_type,
                    x,
                    y,
                    close,
                })
            });

            extract_vector_lines_from_path_segments(
                seg_iter,
                combined,
                sw,
                has_stroke,
                has_fill,
                page_w,
                page_h,
                vector_lines,
            );
        }
        _ => {}
    }
}

const SAFE_WEB_TLDS: &[&str] = &[
    "com", "org", "net", "edu", "gov", "mil", "io", "co", "ai", "app", "dev", "us", "uk", "ca",
    "de", "fr", "au", "jp", "info", "biz", "me", "tv", "xyz", "site", "online", "store", "tech",
    "cloud", "gg", "ly", "news", "page", "link",
];

fn has_explicit_uri_scheme(raw: &str) -> bool {
    let Some(colon_idx) = raw.find(':') else {
        return false;
    };
    if colon_idx == 0 {
        return false;
    }
    let bytes = raw.as_bytes();
    if !bytes[0].is_ascii_alphabetic() {
        return false;
    }
    if !bytes[1..colon_idx]
        .iter()
        .all(|&b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
    {
        return false;
    }
    // Distinguish bare `host.tld:port` (e.g. `example.com:8080/path`) from an explicit URI scheme.
    let prefix = &raw[..colon_idx];
    if prefix.contains('.') {
        let after_colon = &raw[colon_idx + 1..];
        let port_end = after_colon
            .find(['/', '?', '#'])
            .unwrap_or(after_colon.len());
        let port = &after_colon[..port_end];
        if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
    }
    true
}

fn is_valid_ascii_hostname(host: &str) -> bool {
    if host.is_empty()
        || host.starts_with('.')
        || host.ends_with('.')
        || host.contains("..")
        || !host.contains('.')
    {
        return false;
    }
    host.split('.').all(|label| {
        !label.is_empty()
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    })
}

fn extract_host_stripping_port(authority: &str) -> Option<&str> {
    if let Some((host, port)) = authority.split_once(':') {
        if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        Some(host)
    } else {
        Some(authority)
    }
}

fn normalize_web_uri(raw: &str) -> String {
    if raw.is_empty()
        || has_explicit_uri_scheme(raw)
        || raw.starts_with('/')
        || raw.starts_with('\\')
        || raw.starts_with('.')
        || raw.chars().any(char::is_whitespace)
    {
        return raw.to_string();
    }

    let authority_end = raw.find(['/', '?', '#']).unwrap_or(raw.len());
    let authority = &raw[..authority_end];

    // Bare `www.` host (case-insensitive) with at least one more `.` in the host portion.
    if raw.len() > 4 && raw[..4].eq_ignore_ascii_case("www.") {
        if let Some(host) = extract_host_stripping_port(authority) {
            if host.len() > 4 && host[4..].contains('.') && is_valid_ascii_hostname(host) {
                return format!("https://{raw}");
            }
        }
    }

    // Bare email address (`local@domain.tld`) with no `/`, `?`, or `#`.
    if !raw.contains('/') && !raw.contains('?') && !raw.contains('#') {
        if let Some((local, domain)) = raw.split_once('@') {
            if !local.is_empty() && !domain.contains('@') && is_valid_ascii_hostname(domain) {
                return format!("mailto:{raw}");
            }
        }
    }

    // Bare domain with a safe web-TLD allowlist (avoids file extensions like .pdf, .exe, .dwg).
    if let Some(host) = extract_host_stripping_port(authority) {
        if is_valid_ascii_hostname(host) {
            if let Some(tld) = host.rsplit('.').next() {
                let tld_lower = tld.to_ascii_lowercase();
                if SAFE_WEB_TLDS.contains(&tld_lower.as_str()) {
                    return format!("https://{raw}");
                }
            }
        }
    }

    raw.to_string()
}

fn is_allowed_auto_web_uri(uri: &str) -> bool {
    let lower = uri.to_ascii_lowercase();
    if lower.starts_with("https://") {
        uri.len() > "https://".len()
    } else if lower.starts_with("http://") {
        uri.len() > "http://".len()
    } else if lower.starts_with("mailto:") {
        uri.len() > "mailto:".len()
    } else {
        false
    }
}

fn normalize_page_rect(
    source_display: &PageDisplayTransform,
    page_w_f64: f64,
    page_h_f64: f64,
    left: f64,
    bottom: f64,
    right: f64,
    top: f64,
) -> Option<(f64, f64, f64, f64)> {
    if !left.is_finite() || !bottom.is_finite() || !right.is_finite() || !top.is_finite() {
        return None;
    }
    let corners = source_display.transform_rect_corners(left, bottom, right, top);
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for (cx, cy) in corners {
        if cx < min_x {
            min_x = cx;
        }
        if cx > max_x {
            max_x = cx;
        }
        if cy < min_y {
            min_y = cy;
        }
        if cy > max_y {
            max_y = cy;
        }
    }
    if !min_x.is_finite() || !max_x.is_finite() || !min_y.is_finite() || !max_y.is_finite() {
        return None;
    }
    let nx0 = (min_x / page_w_f64).clamp(0.0, 1.0);
    let nx1 = (max_x / page_w_f64).clamp(0.0, 1.0);
    let ny0 = (min_y / page_h_f64).clamp(0.0, 1.0);
    let ny1 = (max_y / page_h_f64).clamp(0.0, 1.0);
    let nw = nx1 - nx0;
    let nh = ny1 - ny0;
    if !nw.is_finite() || !nh.is_finite() || nw <= 0.0 || nh <= 0.0 {
        return None;
    }
    Some((nx0, ny0, nw, nh))
}

fn overlaps_any_rect_half(
    rect: (f64, f64, f64, f64),
    existing: &[(f64, f64, f64, f64)],
) -> bool {
    let (ax, ay, aw, ah) = rect;
    let a_area = aw * ah;
    if a_area <= 0.0 {
        return true;
    }
    for &(bx, by, bw, bh) in existing {
        let ix0 = ax.max(bx);
        let iy0 = ay.max(by);
        let ix1 = (ax + aw).min(bx + bw);
        let iy1 = (ay + ah).min(by + bh);
        if ix1 > ix0 && iy1 > iy0 {
            let inter_area = (ix1 - ix0) * (iy1 - iy0);
            let min_area = a_area.min(bw * bh);
            if min_area > 0.0 && inter_area >= 0.5 * min_area {
                return true;
            }
        }
    }
    false
}

fn sanitize_link_uri(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .filter(|&c| {
            let code = c as u32;
            if code < 0x20 || code == 0x7F {
                return false;
            }
            if matches!(
                c,
                '\u{200E}'
                    | '\u{200F}'
                    | '\u{202A}'..='\u{202E}'
                    | '\u{2066}'..='\u{2069}'
            ) {
                return false;
            }
            true
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn extract_page_links_internal(
    bindings: &dyn PdfiumLibraryBindings,
    raw_doc: FPDF_DOCUMENT,
    page_index: u32,
) -> Result<DesktopPageLinksResult, String> {
    let page_idx_i32 =
        i32::try_from(page_index).map_err(|_| format!("Page index {page_index} out of range"))?;
    let raw_count = bindings.FPDF_GetPageCount(raw_doc);
    let page_count = if raw_count > 0 { raw_count as u32 } else { 0 };
    if page_index >= page_count {
        return Ok(DesktopPageLinksResult {
            page_index,
            links: Vec::new(),
        });
    }

    let page_handle = bindings.FPDF_LoadPage(raw_doc, page_idx_i32);
    if page_handle.is_null() {
        return Err(format!("Failed to load page {page_index} for link extraction"));
    }
    let _page_guard = RawPdfPageGuard {
        bindings,
        handle: page_handle,
    };

    let page_w = bindings.FPDF_GetPageWidthF(page_handle);
    let page_h = bindings.FPDF_GetPageHeightF(page_handle);
    if !page_w.is_finite() || !page_h.is_finite() || page_w <= 0.0 || page_h <= 0.0 {
        return Ok(DesktopPageLinksResult {
            page_index,
            links: Vec::new(),
        });
    }

    let page_w_f64 = page_w as f64;
    let page_h_f64 = page_h as f64;
    let source_display = PageDisplayTransform::from_page(bindings, page_handle, page_w, page_h);

    let mut target_transforms: HashMap<i32, Option<(PageDisplayTransform, f64)>> = HashMap::new();
    target_transforms.insert(page_idx_i32, Some((source_display, page_h_f64)));

    let mut links = Vec::new();
    let mut explicit_link_rects: Vec<(f64, f64, f64, f64)> = Vec::new();
    let mut start_pos: c_int = 0;

    while links.len() < MAX_PAGE_LINKS {
        let prev_pos = start_pos;
        let mut link: FPDF_LINK = std::ptr::null_mut();
        if !bindings.is_true(bindings.FPDFLink_Enumerate(
            page_handle,
            &mut start_pos,
            &mut link,
        )) {
            break;
        }
        if start_pos <= prev_pos {
            break;
        }
        if link.is_null() {
            continue;
        }

        enum ResolvedLinkTarget {
            Goto {
                dest: FPDF_DEST,
                target_idx: i32,
            },
            Uri(String),
        }

        // Resolve internal /GoTo destination or external /URI action; skip all other action types silently.
        let mut dest = bindings.FPDFLink_GetDest(raw_doc, link);
        let resolved_target = if !dest.is_null() {
            let target_idx = bindings.FPDFDest_GetDestPageIndex(raw_doc, dest);
            if target_idx < 0 || (target_idx as u32) >= page_count {
                continue;
            }
            ResolvedLinkTarget::Goto { dest, target_idx }
        } else {
            let action = bindings.FPDFLink_GetAction(link);
            if action.is_null() {
                continue;
            }
            match bindings.FPDFAction_GetType(action) {
                PDFACTION_GOTO_TYPE => {
                    dest = bindings.FPDFAction_GetDest(raw_doc, action);
                    if dest.is_null() {
                        continue;
                    }
                    let target_idx = bindings.FPDFDest_GetDestPageIndex(raw_doc, dest);
                    if target_idx < 0 || (target_idx as u32) >= page_count {
                        continue;
                    }
                    ResolvedLinkTarget::Goto { dest, target_idx }
                }
                PDFACTION_URI_TYPE => {
                    let required_len = bindings.FPDFAction_GetURIPath(
                        raw_doc,
                        action,
                        std::ptr::null_mut(),
                        0,
                    ) as usize;
                    if required_len == 0 || required_len > MAX_LINK_URI_BYTES {
                        continue;
                    }
                    let mut buf = vec![0u8; required_len];
                    let written = bindings.FPDFAction_GetURIPath(
                        raw_doc,
                        action,
                        buf.as_mut_ptr() as *mut c_void,
                        buf.len() as c_ulong,
                    ) as usize;
                    if written == 0 {
                        continue;
                    }
                    let mut end = written.min(buf.len());
                    while end > 0 && buf[end - 1] == 0 {
                        end -= 1;
                    }
                    if end == 0 {
                        continue;
                    }
                    let decoded = String::from_utf8_lossy(&buf[..end]);
                    let Some(sanitized_uri) = sanitize_link_uri(&decoded) else {
                        continue;
                    };
                    ResolvedLinkTarget::Uri(normalize_web_uri(&sanitized_uri))
                }
                _ => continue,
            }
        };

        let mut rect = FS_RECTF {
            left: 0.0,
            top: 0.0,
            right: 0.0,
            bottom: 0.0,
        };
        if !bindings.is_true(bindings.FPDFLink_GetAnnotRect(link, &mut rect)) {
            continue;
        }
        if !rect.left.is_finite()
            || !rect.top.is_finite()
            || !rect.right.is_finite()
            || !rect.bottom.is_finite()
        {
            continue;
        }

        let corners = source_display.transform_rect_corners(
            rect.left as f64,
            rect.bottom as f64,
            rect.right as f64,
            rect.top as f64,
        );
        let mut min_x = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for (cx, cy) in corners {
            if cx < min_x {
                min_x = cx;
            }
            if cx > max_x {
                max_x = cx;
            }
            if cy < min_y {
                min_y = cy;
            }
            if cy > max_y {
                max_y = cy;
            }
        }
        if !min_x.is_finite() || !max_x.is_finite() || !min_y.is_finite() || !max_y.is_finite() {
            continue;
        }

        let nx0 = (min_x / page_w_f64).clamp(0.0, 1.0);
        let nx1 = (max_x / page_w_f64).clamp(0.0, 1.0);
        let ny0 = (min_y / page_h_f64).clamp(0.0, 1.0);
        let ny1 = (max_y / page_h_f64).clamp(0.0, 1.0);
        let nw = nx1 - nx0;
        let nh = ny1 - ny0;
        if !nw.is_finite() || !nh.is_finite() || nw <= 0.0 || nh <= 0.0 {
            continue;
        }

        match resolved_target {
            ResolvedLinkTarget::Goto { dest, target_idx } => {
                let mut has_x: FPDF_BOOL = 0;
                let mut has_y: FPDF_BOOL = 0;
                let mut has_zoom: FPDF_BOOL = 0;
                let mut dest_x: FS_FLOAT = 0.0;
                let mut dest_y: FS_FLOAT = 0.0;
                let mut dest_zoom: FS_FLOAT = 0.0;
                let mut target_y_norm: Option<f32> = None;

                if bindings.is_true(bindings.FPDFDest_GetLocationInPage(
                    dest,
                    &mut has_x,
                    &mut has_y,
                    &mut has_zoom,
                    &mut dest_x,
                    &mut dest_y,
                    &mut dest_zoom,
                )) {
                    let has_x_val = bindings.is_true(has_x) && dest_x.is_finite();
                    let has_y_val = bindings.is_true(has_y) && dest_y.is_finite();
                    if has_x_val || has_y_val {
                        let cached = *target_transforms.entry(target_idx).or_insert_with(|| {
                            let target_handle = bindings.FPDF_LoadPage(raw_doc, target_idx);
                            if target_handle.is_null() {
                                return None;
                            }
                            let _target_guard = RawPdfPageGuard {
                                bindings,
                                handle: target_handle,
                            };
                            let tw = bindings.FPDF_GetPageWidthF(target_handle);
                            let th = bindings.FPDF_GetPageHeightF(target_handle);
                            if !tw.is_finite() || !th.is_finite() || tw <= 0.0 || th <= 0.0 {
                                return None;
                            }
                            let td =
                                PageDisplayTransform::from_page(bindings, target_handle, tw, th);
                            Some((td, th as f64))
                        });

                        if let Some((target_display, target_h_f64)) = cached {
                            // Only emit target_y_norm when the PDF axis contributing to upright vertical
                            // position was actually specified (has_y on 0°/180°, has_x on 90°/270°).
                            let needs_x = target_display.m_xy.abs() > 1e-3;
                            let needs_y = target_display.m_yy.abs() > 1e-3;
                            if (needs_x || needs_y)
                                && (!needs_x || has_x_val)
                                && (!needs_y || has_y_val)
                            {
                                let px = if has_x_val { dest_x as f64 } else { 0.0 };
                                let py = if has_y_val { dest_y as f64 } else { 0.0 };
                                let (_, vis_y) = target_display.transform_point(px, py);
                                if vis_y.is_finite() && target_h_f64 > 0.0 {
                                    target_y_norm =
                                        Some((vis_y / target_h_f64).clamp(0.0, 1.0) as f32);
                                }
                            }
                        }
                    }
                }

                explicit_link_rects.push((nx0, ny0, nw, nh));
                links.push(DesktopPageLink {
                    kind: "goto".to_string(),
                    x: nx0 as f32,
                    y: ny0 as f32,
                    width: nw as f32,
                    height: nh as f32,
                    target_page: Some((target_idx as u32) + 1),
                    target_y_norm,
                    uri: None,
                });
            }
            ResolvedLinkTarget::Uri(sanitized_uri) => {
                explicit_link_rects.push((nx0, ny0, nw, nh));
                links.push(DesktopPageLink {
                    kind: "uri".to_string(),
                    x: nx0 as f32,
                    y: ny0 as f32,
                    width: nw as f32,
                    height: nh as f32,
                    target_page: None,
                    target_y_norm: None,
                    uri: Some(sanitized_uri),
                });
            }
        }
    }

    // Auto-detect plain-text web links via PDFium's FPDFLink_LoadWebLinks and deduplicate
    // against explicit /Link annotations on this page.
    if links.len() < MAX_PAGE_LINKS {
        let text_page = bindings.FPDFText_LoadPage(page_handle);
        if !text_page.is_null() {
            let _text_guard = RawPdfTextPageGuard {
                bindings,
                handle: text_page,
            };
            let web_links = bindings.FPDFLink_LoadWebLinks(text_page);
            if !web_links.is_null() {
                let _web_links_guard = RawPdfWebLinksGuard {
                    bindings,
                    handle: web_links,
                };
                let web_link_count = bindings.FPDFLink_CountWebLinks(web_links);
                for link_idx in 0..web_link_count {
                    if links.len() >= MAX_PAGE_LINKS {
                        break;
                    }
                    let req_units = bindings.FPDFLink_GetURL(
                        web_links,
                        link_idx,
                        std::ptr::null_mut(),
                        0,
                    );
                    if req_units <= 0 || (req_units as usize) > MAX_WEBLINK_UTF16_UNITS {
                        continue;
                    }
                    let mut utf16_buf = vec![0u16; req_units as usize];
                    let written = bindings.FPDFLink_GetURL(
                        web_links,
                        link_idx,
                        utf16_buf.as_mut_ptr() as *mut c_ushort,
                        utf16_buf.len() as c_int,
                    );
                    if written <= 0 {
                        continue;
                    }
                    let mut end = (written as usize).min(utf16_buf.len());
                    while end > 0 && utf16_buf[end - 1] == 0 {
                        end -= 1;
                    }
                    if end == 0 {
                        continue;
                    }
                    let decoded = String::from_utf16_lossy(&utf16_buf[..end]);
                    let Some(sanitized) = sanitize_link_uri(&decoded) else {
                        continue;
                    };
                    let normalized = normalize_web_uri(&sanitized);
                    if !is_allowed_auto_web_uri(&normalized) {
                        continue;
                    }

                    let rect_count = bindings.FPDFLink_CountRects(web_links, link_idx);
                    for rect_idx in 0..rect_count {
                        if links.len() >= MAX_PAGE_LINKS {
                            break;
                        }
                        let mut left: c_double = 0.0;
                        let mut top: c_double = 0.0;
                        let mut right: c_double = 0.0;
                        let mut bottom: c_double = 0.0;
                        if !bindings.is_true(bindings.FPDFLink_GetRect(
                            web_links,
                            link_idx,
                            rect_idx,
                            &mut left,
                            &mut top,
                            &mut right,
                            &mut bottom,
                        )) {
                            continue;
                        }
                        let Some((nx0, ny0, nw, nh)) = normalize_page_rect(
                            &source_display,
                            page_w_f64,
                            page_h_f64,
                            left,
                            bottom,
                            right,
                            top,
                        ) else {
                            continue;
                        };
                        if overlaps_any_rect_half((nx0, ny0, nw, nh), &explicit_link_rects) {
                            continue;
                        }
                        links.push(DesktopPageLink {
                            kind: "uri".to_string(),
                            x: nx0 as f32,
                            y: ny0 as f32,
                            width: nw as f32,
                            height: nh as f32,
                            target_page: None,
                            target_y_norm: None,
                            uri: Some(normalized.clone()),
                        });
                    }
                }
            }
        }
    }

    Ok(DesktopPageLinksResult { page_index, links })
}

fn extract_page_vector_lines_internal(
    bindings: &dyn PdfiumLibraryBindings,
    raw_doc: FPDF_DOCUMENT,
    page_index: u32,
) -> Result<DesktopPageVectorLinesResult, String> {
    let page_idx_i32 =
        i32::try_from(page_index).map_err(|_| format!("Page index {page_index} out of range"))?;
    let page_handle = bindings.FPDF_LoadPage(raw_doc, page_idx_i32);
    if page_handle.is_null() {
        return Err(format!(
            "Failed to load page {page_index} for vector line extraction"
        ));
    }
    let _page_guard = RawPdfPageGuard {
        bindings,
        handle: page_handle,
    };

    let page_w = bindings.FPDF_GetPageWidthF(page_handle);
    let page_h = bindings.FPDF_GetPageHeightF(page_handle);
    let display = PageDisplayTransform::from_page(bindings, page_handle, page_w, page_h);
    let display_affine = Affine2D::from_display(&display);
    let page_w_f64 = (page_w as f64).max(0.0);
    let page_h_f64 = (page_h as f64).max(0.0);

    let mut has_images = false;
    let mut vector_lines = Vec::new();

    let obj_count = bindings.FPDFPage_CountObjects(page_handle);
    if obj_count > 0 {
        for obj_idx in 0..obj_count {
            let obj = bindings.FPDFPage_GetObject(page_handle, obj_idx);
            walk_page_object_for_vectors(
                bindings,
                obj,
                Affine2D::IDENTITY,
                display_affine,
                page_w_f64,
                page_h_f64,
                0,
                &mut has_images,
                &mut vector_lines,
            );
        }
    }

    Ok(DesktopPageVectorLinesResult {
        page_number: page_index + 1,
        width: page_w,
        height: page_h,
        has_images,
        vector_lines,
    })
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
                                _doc: doc,
                                raw_doc: None,
                                raw_source: RawDocSource::Path(path),
                                page_text_cache: Vec::new(),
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
                                            _doc: doc,
                                            raw_doc: None,
                                            raw_source: RawDocSource::Path(path),
                                            page_text_cache: Vec::new(),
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
                                _doc: doc,
                                raw_doc: None,
                                raw_source: RawDocSource::Bytes(raw_bytes),
                                page_text_cache: Vec::new(),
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
            WorkerRequest::ExtractPageText {
                doc_key,
                revision,
                page_index,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    let res = entry
                        .ensure_raw_doc(pdfium.bindings())
                        .and_then(|raw_doc| {
                            extract_page_text_internal(
                                pdfium.bindings(),
                                raw_doc,
                                Some(&mut entry.page_text_cache),
                                page_index,
                                false,
                                true,
                            )
                        })
                        .and_then(|payload| {
                            serde_json::to_vec(&payload).map_err(|e| {
                                format!("Failed to serialize ExtractPageText payload: {e}")
                            })
                        });
                    match res {
                        Ok(json_bytes) => (WorkerResponse::ok(), json_bytes),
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
            WorkerRequest::ExtractPageVectorLines {
                doc_key,
                revision,
                page_index,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    let res = entry
                        .ensure_raw_doc(pdfium.bindings())
                        .and_then(|raw_doc| {
                            extract_page_vector_lines_internal(
                                pdfium.bindings(),
                                raw_doc,
                                page_index,
                            )
                        })
                        .and_then(|payload| {
                            serde_json::to_vec(&payload).map_err(|e| {
                                format!("Failed to serialize ExtractPageVectorLines payload: {e}")
                            })
                        });
                    match res {
                        Ok(json_bytes) => (WorkerResponse::ok(), json_bytes),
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
            WorkerRequest::ExtractPageLinks {
                doc_key,
                revision,
                page_index,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    let res = entry
                        .ensure_raw_doc(pdfium.bindings())
                        .and_then(|raw_doc| {
                            extract_page_links_internal(pdfium.bindings(), raw_doc, page_index)
                        })
                        .and_then(|payload| {
                            serde_json::to_vec(&payload).map_err(|e| {
                                format!("Failed to serialize ExtractPageLinks payload: {e}")
                            })
                        });
                    match res {
                        Ok(json_bytes) => (WorkerResponse::ok(), json_bytes),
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
            WorkerRequest::ExtractTitleBlockTextBatch {
                doc_key,
                revision,
                page_indices,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    let res = entry
                        .ensure_raw_doc(pdfium.bindings())
                        .and_then(|raw_doc| {
                            let mut batch = Vec::with_capacity(page_indices.len());
                            for page_idx in page_indices {
                                batch.push(extract_page_text_internal(
                                    pdfium.bindings(),
                                    raw_doc,
                                    Some(&mut entry.page_text_cache),
                                    page_idx,
                                    true,
                                    true,
                                )?);
                            }
                            Ok(batch)
                        })
                        .and_then(|payload| {
                            serde_json::to_vec(&payload).map_err(|e| {
                                format!(
                                    "Failed to serialize ExtractTitleBlockTextBatch payload: {e}"
                                )
                            })
                        });
                    match res {
                        Ok(json_bytes) => (WorkerResponse::ok(), json_bytes),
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
            WorkerRequest::GetDocOutlineAndLabels { doc_key, revision } => {
                match open_docs.get_mut(&doc_key) {
                    Some(entry) if entry.revision == revision => {
                        access_counter = access_counter.wrapping_add(1);
                        entry.last_used = access_counter;
                        let res = get_doc_outline_and_labels_internal(pdfium.bindings(), entry)
                            .and_then(|payload| {
                                serde_json::to_vec(&payload).map_err(|e| {
                                    format!(
                                        "Failed to serialize GetDocOutlineAndLabels payload: {e}"
                                    )
                                })
                            });
                        match res {
                            Ok(json_bytes) => (WorkerResponse::ok(), json_bytes),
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
                }
            }
            WorkerRequest::SearchDocument {
                doc_key,
                revision,
                query,
                case_sensitive,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    let res =
                        search_document_internal(pdfium.bindings(), entry, &query, case_sensitive)
                            .and_then(|payload| {
                                serde_json::to_vec(&payload).map_err(|e| {
                                    format!("Failed to serialize SearchDocument payload: {e}")
                                })
                            });
                    match res {
                        Ok(json_bytes) => (WorkerResponse::ok(), json_bytes),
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
            WorkerRequest::BuildSearchPageIndexBatch {
                doc_key,
                revision,
                page_indices,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    let res = build_search_page_index_batch_internal(
                        pdfium.bindings(),
                        entry,
                        &page_indices,
                    )
                    .and_then(|payload| {
                        serde_json::to_vec(&payload).map_err(|e| {
                            format!("Failed to serialize BuildSearchPageIndexBatch payload: {e}")
                        })
                    });
                    match res {
                        Ok(json_bytes) => (WorkerResponse::ok(), json_bytes),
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

#[cfg(test)]
mod tests {
    use super::*;

    fn make_glyph(
        ch: char,
        x: f64,
        y: f64,
        w: f64,
        fs: f32,
        angle_deg: f32,
        font_name: &str,
        color: Option<&str>,
    ) -> GlyphSample {
        let meta = parse_pdfium_font_metadata(font_name, 0, 400);
        let (dx, dy) = reading_axis_from_angle_deg(angle_deg);
        // Ascent unit vector in visual top-left Y-down space is (dy, -dx)
        let corners = [
            (x, y),
            (x + dx * w, y + dy * w),
            (x + dy * (fs as f64) * 0.75, y - dx * (fs as f64) * 0.75),
            (
                x + dx * w + dy * (fs as f64) * 0.75,
                y + dy * w - dx * (fs as f64) * 0.75,
            ),
        ];
        GlyphSample {
            ch,
            vis_x: x,
            vis_y: y,
            box_corners_vis: Some(corners),
            loose_box_corners_vis: None,
            angle_deg,
            dir_x: dx,
            dir_y: dy,
            font_size_pt: fs,
            font_name: font_name.to_string(),
            font_family: meta.font_family,
            is_bold: meta.is_bold,
            is_italic: meta.is_italic,
            is_fixed_pitch: meta.is_fixed_pitch,
            color: color.map(|s| s.to_string()),
        }
    }

    #[test]
    fn font_metadata_strips_subset_and_detects_styles() {
        let meta = parse_pdfium_font_metadata("ABCDEE+Arial-BoldItalicMT", 0, 700);
        assert_eq!(
            meta.font_family.as_deref(),
            Some("Arial, Helvetica, sans-serif")
        );
        assert!(meta.is_bold);
        assert!(meta.is_italic);

        let custom = parse_pdfium_font_metadata("XYZUVW+ISOCPEUR-Bold", 1 << 6, 400);
        assert_eq!(custom.font_family.as_deref(), Some("ISOCPEUR"));
        assert!(custom.is_bold);
        assert!(custom.is_italic);

        assert_eq!(format_fill_color_hex(0, 0, 0), None);
        assert_eq!(format_fill_color_hex(12, 12, 12), None);
        assert_eq!(
            format_fill_color_hex(220, 38, 38).as_deref(),
            Some("#DC2626")
        );
    }

    #[test]
    fn run_builder_groups_words_and_breaks_on_eol_gaps_and_styles() {
        let mut b = TextRunBuilder::new();
        // "A1" + space + "PLAN" on same line
        b.push_glyph(make_glyph('A', 100.0, 50.0, 6.0, 10.0, 0.0, "ABCDEE+ArialMT", None));
        b.push_glyph(make_glyph('1', 106.0, 50.0, 6.0, 10.0, 0.0, "WWWWWW+ArialMT", None));
        b.push_space(true, false, None);
        b.push_glyph(make_glyph('P', 115.5, 50.0, 6.0, 10.0, 0.0, "ABCDEE+ArialMT", None));
        b.push_glyph(make_glyph('L', 121.5, 50.0, 5.5, 10.0, 0.0, "ABCDEE+ArialMT", None));
        b.push_newline(false);
        b.push_newline(false); // \r\n pair must not produce empty run

        // Wide horizontal gap -> two separate runs
        b.push_glyph(make_glyph('C', 100.0, 70.0, 6.0, 10.0, 0.0, "ArialMT", None));
        b.push_space(false, false, Some(3.0));
        b.push_glyph(make_glyph('D', 150.0, 70.0, 6.0, 10.0, 0.0, "ArialMT", None));

        // Color change -> separate run
        b.push_glyph(make_glyph(
            'R',
            156.0,
            70.0,
            6.0,
            10.0,
            0.0,
            "ArialMT",
            Some("#FF0000"),
        ));

        let items = b.finish();
        assert_eq!(items.len(), 4);
        assert_eq!(items[0].str, "A1 PL");
        assert!(items[0].has_eol);
        assert!((items[0].width - 27.0).abs() < 0.01);
        assert_eq!(items[0].raw_width, items[0].width);

        assert_eq!(items[1].str, "C");
        assert!(!items[1].has_eol);
        assert_eq!(items[2].str, "D");
        assert_eq!(items[3].str, "R");
        assert_eq!(items[3].color.as_deref(), Some("#FF0000"));

        // Verify exact camelCase + hasEOL serialization
        let json_val = serde_json::to_value(&items[0]).unwrap();
        assert_eq!(json_val.get("hasEOL").and_then(|v| v.as_bool()), Some(true));
        assert!(json_val.get("hasEol").is_none());
    }

    #[test]
    fn title_block_filter_matches_right_strip_and_bottom_right_corner() {
        let page_w = 2592.0_f32; // 36"
        let page_h = 1728.0_f32; // 24"
        let mk = |x: f32, y: f32, w: f32| DesktopTextItem {
            str: "A1.01".into(),
            x,
            y,
            width: w,
            height: 12.0,
            font_size_pt: 12.0,
            angle_deg: 0.0,
            font_name: "Arial".into(),
            has_eol: false,
            raw_width: w,
            font_family: None,
            is_bold: None,
            is_italic: None,
            color: None,
            char_bounds: Vec::new(),
            prevent_merge_after: false,
        };

        // Center of drawing -> excluded
        assert!(!is_title_block_text_item(&mk(800.0, 900.0, 50.0), page_w, page_h));
        // Right 22% sidebar (2592 * 0.78 = 2021.76) -> included
        assert!(is_title_block_text_item(&mk(2000.0, 400.0, 30.0), page_w, page_h));
        // Bottom-right corner outside right 22% (x+w >= 2192, y >= 1528)
        let wide_w = 1000.0_f32; // 0.78 * 1000 = 780, 1000 - 400 = 600
        assert!(is_title_block_text_item(&mk(620.0, 1550.0, 20.0), wide_w, page_h));
    }

    #[test]
    fn vertical_cad_runs_preserve_words_and_reading_axis_width() {
        let mut b = TextRunBuilder::new();
        // Simulate vertical -90 deg (bottom-to-top) CAD word "VOLVO" at x=2400, y=500..474
        // with spurious PDFium generated spaces and generated newlines between per-glyph Tm objects.
        let letters = [
            ('V', 500.0),
            ('O', 493.5),
            ('L', 487.0),
            ('V', 480.5),
            ('O', 474.0),
        ];
        for (idx, (ch, y)) in letters.iter().enumerate() {
            if idx > 0 {
                b.push_space(true, false, None); // spurious generated space (gap = 0.5pt < word threshold)
                b.push_newline(true); // spurious generated \r\n on vertical per-glyph Tm
            }
            b.push_glyph(make_glyph(*ch, 2400.0, *y, 6.0, 10.0, -90.0, "ISOCPEUR", None));
        }

        // Now add a real word space along the vertical reading axis ("GROUP" starting at y=464.0 -> gap = 4.0pt)
        b.push_newline(true);
        for (ch, y) in [('G', 464.0), ('R', 457.5), ('P', 451.0)] {
            b.push_glyph(make_glyph(ch, 2400.0, y, 6.0, 10.0, -90.0, "ISOCPEUR", None));
        }

        let items = b.finish();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].str, "VOLVO GRP");
        assert!((items[0].x - 2400.0).abs() < 0.01);
        assert!((items[0].y - 500.0).abs() < 0.01);
        // Reading-axis span from y=500 up to y=451 - 6 = 445 is 55pt (NOT font height 10pt!)
        assert!((items[0].width - 55.0).abs() < 0.05);
        assert_eq!(items[0].raw_width, items[0].width);
        assert_eq!(items[0].height, 10.0);
    }

    #[test]
    fn spatial_reading_order_sorts_horizontal_then_vertical_columns() {
        let mk_run = |s: &str, x: f32, y: f32, angle_deg: f32| DesktopTextItem {
            str: s.into(),
            x,
            y,
            width: 30.0,
            height: 10.0,
            font_size_pt: 10.0,
            angle_deg,
            font_name: "Arial".into(),
            has_eol: false,
            raw_width: 30.0,
            font_family: None,
            is_bold: None,
            is_italic: None,
            color: None,
            char_bounds: Vec::new(),
            prevent_merge_after: false,
        };

        // Feed out-of-order mix of vertical (-90 and +90) and horizontal runs
        let unsorted = vec![
            mk_run("V_COL2_TOP", 2450.0, 900.0, -90.0),
            mk_run("H_ROW2_LEFT", 100.0, 220.0, 0.0),
            mk_run("V_POS_LEFT", 2500.0, 300.0, 90.0),
            mk_run("H_ROW1_RIGHT", 300.0, 102.0, 0.0), // within 0.5 * 10pt of y=100
            mk_run("V_COL1_BOT", 2398.0, 1400.0, -90.0),
            mk_run("H_ROW1_LEFT", 100.0, 100.0, 0.0),
            mk_run("V_COL2_BOT", 2451.0, 1400.0, -90.0), // within 0.5 * 10pt of x=2450
            mk_run("V_COL1_TOP", 2400.0, 900.0, -90.0),
            mk_run("V_POS_RIGHT_BOT", 2560.0, 500.0, 90.0),
            mk_run("V_POS_RIGHT_TOP", 2561.0, 200.0, 90.0),
        ];

        let sorted = sort_text_items_reading_order(unsorted);
        let names: Vec<&str> = sorted.iter().map(|i| i.str.as_str()).collect();
        assert_eq!(
            names,
            vec![
                // Horizontal first: top-to-bottom rows, left-to-right within row
                "H_ROW1_LEFT",
                "H_ROW1_RIGHT",
                "H_ROW2_LEFT",
                // -90 deg vertical: left-to-right columns (2398/2400 then 2450/2451), bottom-to-top (descending y)
                "V_COL1_BOT",
                "V_COL1_TOP",
                "V_COL2_BOT",
                "V_COL2_TOP",
                // +90 deg vertical: right-to-left columns (2561/2560 then 2500), top-to-bottom (ascending y)
                "V_POS_RIGHT_TOP",
                "V_POS_RIGHT_BOT",
                "V_POS_LEFT",
            ]
        );
    }

    #[test]
    fn search_cache_normalization_handles_case_whitespace_and_quotes() {
        let mut page_lower = String::new();
        let mut ws = false;
        for ch in "FLOOR\r\nPLAN — Contractor’s  Pre\u{00AD}Filter".chars() {
            push_normalized_search_char(&mut page_lower, &mut ws, ch);
        }
        assert!(page_lower.contains(&normalize_query_for_search_cache("floor plan")));
        assert!(page_lower.contains(&normalize_query_for_search_cache("contractor's prefilter")));
        assert!(!page_lower.contains(&normalize_query_for_search_cache("structural")));
    }

    #[test]
    fn normalize_search_text_expands_ligatures_fractions_primes_dashes_and_keeps_0_o_1_l_exact() {
        let raw = "ﬁreprooﬁng ﬂashing eﬀect oﬃce baﬄe 12′–6½″ ‘A’ “B” ¼ ¾ ⅛ ⅜ ⅝ ⅞ NB\u{00A0}SP Z\u{200B}W\u{FEFF}S\u{00AD}H — − ‐ A101 O0 l1I";
        let norm = normalize_search_text(raw);
        assert_eq!(
            norm,
            "fireproofing flashing effect office baffle 12'-61/2\" 'a' \"b\" 1/4 3/4 1/8 3/8 5/8 7/8 nb sp zwsh - - - a101 o0 l1i"
        );
    }

    #[test]
    fn page_search_index_flags_large_column_vertical_and_orientation_gaps() {
        let mk_item = |s: &str, x: f32, y: f32, w: f32, angle_deg: f32, has_eol: bool| DesktopTextItem {
            str: s.into(),
            x,
            y,
            width: w,
            height: 10.0,
            font_size_pt: 10.0,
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
        };

        let page_res = DesktopPageTextResult {
            page_number: 3,
            width: 2592.0,
            height: 1728.0,
            rotation: 0,
            native_char_count: 42,
            has_native_text: true,
            colors_hydrated: true,
            text_items: vec![
                // Contiguous 2-line note block at x=100
                mk_item("ONE", 100.0, 200.0, 24.0, 0.0, false),
                mk_item("BUILDING", 100.0, 214.0, 56.0, 0.0, false), // dy = 14pt <= 22pt -> contiguous line wrap
                // Unrelated CAD callout far right on nearly same Y (wide column gap > 30pt)
                mk_item("FIRE", 900.0, 214.0, 28.0, 0.0, false),
                // Same-line adjacent word (gap = 4pt <= 30pt)
                mk_item("WALL", 932.0, 214.0, 30.0, 0.0, true),
                // Non-adjacent vertical jump (dy = 60pt > 22pt)
                mk_item("ROOF", 900.0, 274.0, 30.0, 0.0, false),
                // Orientation jump to -90 deg vertical title block
                mk_item("FIRST FLOOR", 2450.0, 1200.0, 80.0, -90.0, false),
            ],
        };

        let idx = build_page_search_index_from_text_result(&page_res);
        assert_eq!(idx.page_number, 3);
        assert_eq!(idx.non_whitespace_chars, 42);
        assert_eq!(idx.runs.len(), 6);

        assert!(idx.runs[0].gap_from_prev_is_large);
        assert!(idx.runs[0].has_eol); // promoted to EOL by wrapped next line
        assert!(!idx.runs[1].gap_from_prev_is_large);
        assert!(idx.runs[2].gap_from_prev_is_large); // wide horizontal column gap
        assert!(!idx.runs[3].gap_from_prev_is_large); // adjacent word on same row
        assert!(idx.runs[4].gap_from_prev_is_large); // vertical jump > 2.2 * fs
        assert!(idx.runs[5].gap_from_prev_is_large); // orientation jump 0 -> -90
    }

    #[test]
    fn lean_search_only_extractor_preserves_geometry_run_breaks_and_bboxes() {
        let make_search_only_glyph =
            |ch: char, x: f64, y: f64, w: f64, fs: f32, angle_deg: f32| -> GlyphSample {
                let (dx, dy) = reading_axis_from_angle_deg(angle_deg);
                let corners = [
                    (x, y),
                    (x + dx * w, y + dy * w),
                    (x + dy * (fs as f64) * 0.75, y - dx * (fs as f64) * 0.75),
                    (
                        x + dx * w + dy * (fs as f64) * 0.75,
                        y + dy * w - dx * (fs as f64) * 0.75,
                    ),
                ];
                GlyphSample {
                    ch,
                    vis_x: x,
                    vis_y: y,
                    box_corners_vis: Some(corners),
                    loose_box_corners_vis: None,
                    angle_deg,
                    dir_x: dx,
                    dir_y: dy,
                    font_size_pt: fs,
                    font_name: String::new(),
                    font_family: None,
                    is_bold: false,
                    is_italic: false,
                    is_fixed_pitch: false,
                    color: None,
                }
            };

        // Compare search-only glyphs vs styled glyphs across all break conditions:
        // 1. Same-line word run ("AB CD")
        // 2. Explicit newline
        // 3. Baseline drift (> 0.5 * fs)
        // 4. Wide inline gap
        // 5. Font size delta > 0.5pt (10.0 -> 12.0)
        // 6. Rotation change (0 -> -90)
        let mut lean = TextRunBuilder::new();
        let mut styled = TextRunBuilder::new();

        for (is_lean_pass, b) in [(true, &mut lean), (false, &mut styled)] {
            let g = |ch, x, y, w, fs, ang| {
                if is_lean_pass {
                    make_search_only_glyph(ch, x, y, w, fs, ang)
                } else {
                    make_glyph(ch, x, y, w, fs, ang, "ArialMT", None)
                }
            };
            b.push_glyph(g('A', 100.0, 50.0, 6.0, 10.0, 0.0));
            b.push_glyph(g('B', 106.0, 50.0, 6.0, 10.0, 0.0));
            b.push_space(true, false, None);
            b.push_glyph(g('C', 115.5, 50.0, 6.0, 10.0, 0.0));
            b.push_newline(false);

            // Baseline drift: y=60 -> y=66 (perp_dist = 6.0 > 5.0)
            b.push_glyph(g('D', 100.0, 60.0, 6.0, 10.0, 0.0));
            b.push_glyph(g('E', 106.0, 66.0, 6.0, 10.0, 0.0));

            // Wide horizontal gap: x=106+6=112 -> x=160
            b.push_glyph(g('F', 160.0, 66.0, 6.0, 10.0, 0.0));

            // Font size delta > 0.5pt: 10.0 -> 11.0
            b.push_glyph(g('G', 166.0, 66.0, 7.0, 11.0, 0.0));

            // Rotation jump: 0 -> -90
            b.push_glyph(g('V', 500.0, 300.0, 6.0, 10.0, -90.0));
            b.push_glyph(g('W', 500.0, 294.0, 6.0, 10.0, -90.0));
        }

        let lean_sorted = sort_text_items_reading_order(lean.finish());
        let styled_sorted = sort_text_items_reading_order(styled.finish());
        assert_eq!(lean_sorted.len(), styled_sorted.len());

        let lean_idx = build_page_search_index_from_text_result(&DesktopPageTextResult {
            page_number: 1,
            width: 1000.0,
            height: 1000.0,
            rotation: 0,
            native_char_count: 9,
            has_native_text: false,
            colors_hydrated: false,
            text_items: lean_sorted,
        });
        let styled_idx = build_page_search_index_from_text_result(&DesktopPageTextResult {
            page_number: 1,
            width: 1000.0,
            height: 1000.0,
            rotation: 0,
            native_char_count: 9,
            has_native_text: false,
            colors_hydrated: true,
            text_items: styled_sorted,
        });

        assert_eq!(lean_idx.runs.len(), styled_idx.runs.len());
        for (lr, sr) in lean_idx.runs.iter().zip(styled_idx.runs.iter()) {
            assert_eq!(lr.text, sr.text);
            assert_eq!((lr.x0, lr.y0, lr.x1, lr.y1), (sr.x0, sr.y0, sr.x1, sr.y1));
            assert_eq!(lr.angle_deg, sr.angle_deg);
            assert_eq!(lr.font_size_q, sr.font_size_q);
            assert_eq!(lr.has_eol, sr.has_eol);
            assert_eq!(lr.gap_from_prev_is_large, sr.gap_from_prev_is_large);
            assert_eq!(lr.char_starts_q, sr.char_starts_q);
            assert_eq!(lr.char_ends_q, sr.char_ends_q);
        }
    }

    #[test]
    fn vector_extractor_emits_stroked_hv_lines_with_ctm_thickness_and_json_roundtrip() {
        // Page: 612 x 792, standard unrotated PDF Y-up -> visual top-left Y-down
        let page_w = 612.0;
        let page_h = 792.0;
        let display = Affine2D {
            m_xx: 1.0,
            m_xy: 0.0,
            m_yx: 0.0,
            m_yy: -1.0,
            tx: 0.0,
            ty: page_h,
        };
        // Form XObject translated by (50, 100), Path scaled (2x in X, 3x in Y)
        let form_mat = Affine2D {
            m_xx: 1.0,
            m_xy: 0.0,
            m_yx: 0.0,
            m_yy: 1.0,
            tx: 50.0,
            ty: 100.0,
        };
        let path_mat = Affine2D {
            m_xx: 2.0,
            m_xy: 0.0,
            m_yx: 0.0,
            m_yy: 3.0,
            tx: 0.0,
            ty: 0.0,
        };
        let combined = mul_matrix(display, mul_matrix(form_mat, path_mat));

        // Rectangle in local path space: (10, 20) -> (110, 20) -> (110, 60) -> (10, 60) closed on 4th seg
        // Transformed X: 50 + 2*10 = 70 .. 50 + 2*110 = 270
        // Transformed Y_pdf: 100 + 3*20 = 160 -> Y_vis = 792 - 160 = 632
        //                    100 + 3*60 = 280 -> Y_vis = 792 - 280 = 512
        let segs = vec![
            RawPathSeg {
                seg_type: FPDF_SEGMENT_MOVETO_TYPE,
                x: 10.0,
                y: 20.0,
                close: false,
            },
            RawPathSeg {
                seg_type: FPDF_SEGMENT_LINETO_TYPE,
                x: 110.0,
                y: 20.0,
                close: false,
            },
            RawPathSeg {
                seg_type: FPDF_SEGMENT_LINETO_TYPE,
                x: 110.0,
                y: 60.0,
                close: false,
            },
            RawPathSeg {
                seg_type: FPDF_SEGMENT_LINETO_TYPE,
                x: 10.0,
                y: 60.0,
                close: true, // closes back to (10, 20), emitting 4th vertical side
            },
        ];

        let mut lines = Vec::new();
        extract_vector_lines_from_path_segments(
            segs,
            combined,
            1.5, // stroke_thick_h = 1.5 * 3 = 4.5, stroke_thick_v = 1.5 * 2 = 3.0
            true,
            false,
            page_w,
            page_h,
            &mut lines,
        );

        assert_eq!(lines.len(), 4);
        // Bottom H edge (y_vis = 632)
        assert_eq!(lines[0].orientation, "h");
        assert!((lines[0].pos_pt - 632.0).abs() < 1e-4);
        assert!((lines[0].start_pt - 70.0).abs() < 1e-4);
        assert!((lines[0].end_pt - 270.0).abs() < 1e-4);
        assert!((lines[0].thickness_pt - 4.5).abs() < 1e-4);
        assert_eq!(lines[0].source, "vector");
        assert_eq!(lines[0].origin, "vector");

        // Right V edge (x_vis = 270, y_vis = 512..632)
        assert_eq!(lines[1].orientation, "v");
        assert!((lines[1].pos_pt - 270.0).abs() < 1e-4);
        assert!((lines[1].start_pt - 512.0).abs() < 1e-4);
        assert!((lines[1].end_pt - 632.0).abs() < 1e-4);
        assert!((lines[1].thickness_pt - 3.0).abs() < 1e-4);

        // Top H edge (y_vis = 512)
        assert_eq!(lines[2].orientation, "h");
        assert!((lines[2].pos_pt - 512.0).abs() < 1e-4);

        // Closing Left V edge (x_vis = 70)
        assert_eq!(lines[3].orientation, "v");
        assert!((lines[3].pos_pt - 70.0).abs() < 1e-4);
        assert!((lines[3].start_pt - 512.0).abs() < 1e-4);
        assert!((lines[3].end_pt - 632.0).abs() < 1e-4);

        // Verify camelCase JSON serialization + borrowed slice deserialization round-trip
        let res = DesktopPageVectorLinesResult {
            page_number: 1,
            width: page_w as f32,
            height: page_h as f32,
            has_images: true,
            vector_lines: lines,
        };
        let bytes = serde_json::to_vec(&res).unwrap();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val.get("pageNumber").and_then(|v| v.as_u64()), Some(1));
        assert_eq!(val.get("hasImages").and_then(|v| v.as_bool()), Some(true));
        assert!(val.get("vectorLines").and_then(|v| v.as_array()).is_some());
        let first_line = &val["vectorLines"][0];
        assert!(first_line.get("posPt").is_some());
        assert!(first_line.get("startPt").is_some());
        assert!(first_line.get("endPt").is_some());
        assert!(first_line.get("thicknessPt").is_some());

        let decoded: DesktopPageVectorLinesResult = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(decoded, res);
    }

    #[test]
    fn vector_extractor_handles_thin_filled_rectangles_and_skips_page_background() {
        let page_w = 600.0;
        let page_h = 800.0;

        let rect_subpath = |x0: f32, y0: f32, x1: f32, y1: f32| -> Vec<RawPathSeg> {
            vec![
                RawPathSeg {
                    seg_type: FPDF_SEGMENT_MOVETO_TYPE,
                    x: x0,
                    y: y0,
                    close: false,
                },
                RawPathSeg {
                    seg_type: FPDF_SEGMENT_LINETO_TYPE,
                    x: x1,
                    y: y0,
                    close: false,
                },
                RawPathSeg {
                    seg_type: FPDF_SEGMENT_LINETO_TYPE,
                    x: x1,
                    y: y1,
                    close: false,
                },
                RawPathSeg {
                    seg_type: FPDF_SEGMENT_LINETO_TYPE,
                    x: x0,
                    y: y1,
                    close: true,
                },
            ]
        };

        // Batched fill-only path with 4 subpaths:
        // 1. Full-page background (580 x 780 > 94% of 600 x 800) -> skipped
        // 2. Thin horizontal form underline (w = 190, h = 1.5 at y = 200..201.5) -> H line at cy = 200.75, thickness = 1.5
        // 3. Thin vertical column divider (w = 2.5, h = 300 at x = 120..122.5) -> V line at cx = 121.25, thickness = 2.5
        // 4. Thick shaded box (w = 120, h = 40) -> skipped (neither h <= 4 nor w <= 4)
        let mut segs = Vec::new();
        segs.extend(rect_subpath(10.0, 10.0, 590.0, 790.0));
        segs.extend(rect_subpath(60.0, 200.0, 250.0, 201.5));
        segs.extend(rect_subpath(120.0, 100.0, 122.5, 400.0));
        segs.extend(rect_subpath(300.0, 300.0, 420.0, 340.0));

        let mut lines = Vec::new();
        extract_vector_lines_from_path_segments(
            segs,
            Affine2D::IDENTITY,
            1.0,
            false,
            true,
            page_w,
            page_h,
            &mut lines,
        );

        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].orientation, "h");
        assert!((lines[0].pos_pt - 200.75).abs() < 1e-4);
        assert!((lines[0].start_pt - 60.0).abs() < 1e-4);
        assert!((lines[0].end_pt - 250.0).abs() < 1e-4);
        assert!((lines[0].thickness_pt - 1.5).abs() < 1e-4);

        assert_eq!(lines[1].orientation, "v");
        assert!((lines[1].pos_pt - 121.25).abs() < 1e-4);
        assert!((lines[1].start_pt - 100.0).abs() < 1e-4);
        assert!((lines[1].end_pt - 400.0).abs() < 1e-4);
        assert!((lines[1].thickness_pt - 2.5).abs() < 1e-4);
    }

    #[test]
    fn vector_extractor_advances_3_point_bezier_cursor_without_phantom_segments() {
        // Control points deliberately lie horizontally aligned with start/each other so that
        // if BEZIERTO mistakenly emitted straight segments between cp1/cp2, phantom H lines would appear!
        let segs = vec![
            RawPathSeg {
                seg_type: FPDF_SEGMENT_MOVETO_TYPE,
                x: 50.0,
                y: 100.0,
                close: false,
            },
            // cp1 horizontally aligned with (50, 100) -> (150, 100): MUST NOT emit H segment at y=100!
            RawPathSeg {
                seg_type: FPDF_SEGMENT_BEZIERTO_TYPE,
                x: 150.0,
                y: 100.0,
                close: false,
            },
            // cp2 horizontally aligned with cp1 -> (250, 100): MUST NOT emit H segment at y=100!
            RawPathSeg {
                seg_type: FPDF_SEGMENT_BEZIERTO_TYPE,
                x: 250.0,
                y: 100.0,
                close: false,
            },
            // 3rd BEZIERTO endpoint advances cursor (lx, ly) to (50, 260)
            RawPathSeg {
                seg_type: FPDF_SEGMENT_BEZIERTO_TYPE,
                x: 50.0,
                y: 260.0,
                close: false,
            },
            // Subsequent LINETO from (50, 260) -> (200, 260), plus close back to (50, 100)
            RawPathSeg {
                seg_type: FPDF_SEGMENT_LINETO_TYPE,
                x: 200.0,
                y: 260.0,
                close: false,
            },
            // Second curve ending at (50, 220) with close=true -> emits vertical closing segment (50, 220) -> (50, 100)
            RawPathSeg {
                seg_type: FPDF_SEGMENT_BEZIERTO_TYPE,
                x: 200.0,
                y: 240.0,
                close: false,
            },
            RawPathSeg {
                seg_type: FPDF_SEGMENT_BEZIERTO_TYPE,
                x: 120.0,
                y: 220.0,
                close: false,
            },
            RawPathSeg {
                seg_type: FPDF_SEGMENT_BEZIERTO_TYPE,
                x: 50.0,
                y: 220.0,
                close: true,
            },
        ];

        let mut lines = Vec::new();
        extract_vector_lines_from_path_segments(
            segs,
            Affine2D::IDENTITY,
            1.0,
            true,
            false,
            500.0,
            500.0,
            &mut lines,
        );

        // Exactly 2 segments: the real LINETO at y=260 and the closing vertical segment at x=50
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].orientation, "h");
        assert!((lines[0].pos_pt - 260.0).abs() < 1e-4);
        assert!((lines[0].start_pt - 50.0).abs() < 1e-4);
        assert!((lines[0].end_pt - 200.0).abs() < 1e-4);

        assert_eq!(lines[1].orientation, "v");
        assert!((lines[1].pos_pt - 50.0).abs() < 1e-4);
        assert!((lines[1].start_pt - 100.0).abs() < 1e-4);
        assert!((lines[1].end_pt - 220.0).abs() < 1e-4);
    }

    #[test]
    fn vector_extractor_enforces_axis_tolerance_min_length_and_page_margins() {
        let page_w = 400.0;
        let page_h = 300.0;
        let mut lines = Vec::new();

        // 1. Slight drift within tolerance: dy = 0.8 <= 1.0, dx = 10.0 >= max(6.0, 4.8) -> accepted H at y = 50.4
        add_axis_segment(&mut lines, page_w, page_h, 20.0, 50.0, 30.0, 50.8, 1.0);
        // 2. Drift dy = 0.9, but dx = 5.2 < max(6.0, 5.4) -> rejected (too short / too steep)
        add_axis_segment(&mut lines, page_w, page_h, 20.0, 60.0, 25.2, 60.9, 1.0);
        // 3. Drift dy = 1.2 > 1.0 -> rejected even for long span
        add_axis_segment(&mut lines, page_w, page_h, 20.0, 80.0, 220.0, 81.2, 1.0);
        // 4. Within 2pt of top/bottom page edges (pos_pt = 1.5 < 2.0 and pos_pt = 298.5 > 298.0) -> rejected
        add_axis_segment(&mut lines, page_w, page_h, 20.0, 1.5, 200.0, 1.5, 1.0);
        add_axis_segment(&mut lines, page_w, page_h, 20.0, 298.5, 200.0, 298.5, 1.0);
        // 5. Out-of-bounds endpoints (-25..450) get clamped to 0..400
        add_axis_segment(&mut lines, page_w, page_h, -25.0, 120.0, 450.0, 120.0, 1.2);
        // 6. Vertical drift within tolerance: dx = 1.0, dy = 6.0 >= max(6.0, 6.0) -> accepted V at x = 150.5
        add_axis_segment(&mut lines, page_w, page_h, 150.0, 40.0, 151.0, 46.0, 0.8);
        // 7. Vertical drift dx = 1.0, dy = 5.9 < 6.0 -> rejected
        add_axis_segment(&mut lines, page_w, page_h, 160.0, 40.0, 161.0, 45.9, 0.8);

        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0].orientation, "h");
        assert!((lines[0].pos_pt - 50.4).abs() < 1e-4);

        assert_eq!(lines[1].orientation, "h");
        assert!((lines[1].pos_pt - 120.0).abs() < 1e-4);
        assert_eq!(lines[1].start_pt, 0.0);
        assert_eq!(lines[1].end_pt, 400.0);

        assert_eq!(lines[2].orientation, "v");
        assert!((lines[2].pos_pt - 150.5).abs() < 1e-4);
        assert!((lines[2].start_pt - 40.0).abs() < 1e-4);
        assert!((lines[2].end_pt - 46.0).abs() < 1e-4);
    }

    #[test]
    fn vertical_cad_run_with_drifted_vis_x_origin_snaps_to_ink_baseline() {
        let mut b = TextRunBuilder::new();
        let fs = 10.0_f32;
        let (dir_x, dir_y) = reading_axis_from_angle_deg(-90.0); // (0.0, -1.0)
        // True ink box sits at x = 2384.5..2392.0 (right/baseline edge = 2392.0),
        // while nominal CharOrigin vis_x drifted 8pt right to 2400.0.
        for (ch, y) in [('S', 500.0), ('E', 493.5), ('C', 487.0)] {
            let corners = [
                (2384.5, y),
                (2392.0, y),
                (2384.5, y - 6.0),
                (2392.0, y - 6.0),
            ];
            b.push_glyph(GlyphSample {
                ch,
                vis_x: 2400.0,
                vis_y: y,
                box_corners_vis: Some(corners),
                loose_box_corners_vis: None,
                angle_deg: -90.0,
                dir_x,
                dir_y,
                font_size_pt: fs,
                font_name: "ISOCPEUR".to_string(),
                font_family: Some("ISOCPEUR".to_string()),
                is_bold: false,
                is_italic: false,
                is_fixed_pitch: false,
                color: None,
            });
        }

        let items = b.finish();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].str, "SEC");
        assert!((items[0].x - 2392.0).abs() < 0.01);
        assert!((items[0].y - 500.0).abs() < 0.01);
    }

    #[test]
    fn horizontal_cad_run_with_drifted_vis_y_origin_snaps_to_ink_bottom_edge() {
        let mut b = TextRunBuilder::new();
        let fs = 10.0_f32;
        let (dir_x, dir_y) = reading_axis_from_angle_deg(0.0); // (1.0, 0.0)
        // True ink box sits at y = 192.5..200.0 (bottom/baseline edge = 200.0),
        // while nominal CharOrigin vis_y drifted 8pt below to 208.0.
        for (ch, x) in [('P', 100.0), ('L', 106.5), ('A', 113.0), ('N', 119.5)] {
            let corners = [
                (x, 192.5),
                (x + 6.0, 192.5),
                (x, 200.0),
                (x + 6.0, 200.0),
            ];
            b.push_glyph(GlyphSample {
                ch,
                vis_x: x,
                vis_y: 208.0,
                box_corners_vis: Some(corners),
                loose_box_corners_vis: None,
                angle_deg: 0.0,
                dir_x,
                dir_y,
                font_size_pt: fs,
                font_name: "ISOCPEUR".to_string(),
                font_family: Some("ISOCPEUR".to_string()),
                is_bold: false,
                is_italic: false,
                is_fixed_pitch: false,
                color: None,
            });
        }

        let items = b.finish();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].str, "PLAN");
        assert!((items[0].x - 100.0).abs() < 0.01);
        assert!((items[0].y - 200.0).abs() < 0.01);
    }

    #[test]
    fn normal_runs_with_origin_on_ink_baseline_remain_unchanged() {
        let mut b = TextRunBuilder::new();
        let fs = 10.0_f32;
        let (h_dx, h_dy) = reading_axis_from_angle_deg(0.0);

        // Normal horizontal run with descenders ("gyp"): baseline at y = 300.0,
        // ink spans from y = 292.8 (-0.72 * fs) down to y = 302.2 (+0.22 * fs, within [-0.15*fs, +0.40*fs]).
        for (ch, x, top_y, bot_y) in [
            ('g', 150.0, 294.5, 302.2),
            ('y', 156.0, 294.5, 302.2),
            ('p', 162.0, 294.5, 302.2),
        ] {
            let corners = [(x, top_y), (x + 5.5, top_y), (x, bot_y), (x + 5.5, bot_y)];
            b.push_glyph(GlyphSample {
                ch,
                vis_x: x,
                vis_y: 300.0,
                box_corners_vis: Some(corners),
                loose_box_corners_vis: None,
                angle_deg: 0.0,
                dir_x: h_dx,
                dir_y: h_dy,
                font_size_pt: fs,
                font_name: "ArialMT".to_string(),
                font_family: Some("Arial, Helvetica, sans-serif".to_string()),
                is_bold: false,
                is_italic: false,
                is_fixed_pitch: false,
                color: None,
            });
        }
        b.push_newline(false);

        // Normal -90 deg vertical run on baseline x = 1800.0, ink spans x = 1792.5..1800.0
        for (ch, y) in [('A', 400.0), ('1', 393.5)] {
            b.push_glyph(make_glyph(ch, 1800.0, y, 6.0, fs, -90.0, "ArialMT", None));
        }

        let items = b.finish();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].str, "gyp");
        assert!((items[0].x - 150.0).abs() < 1e-4);
        assert!((items[0].y - 300.0).abs() < 1e-4);

        assert_eq!(items[1].str, "A1");
        assert!((items[1].x - 1800.0).abs() < 1e-4);
        assert!((items[1].y - 400.0).abs() < 1e-4);
    }

    #[test]
    fn wide_gaps_tabs_and_inflated_spaces_split_runs_without_remerging() {
        let fs = 10.0_f32;
        let mut b = TextRunBuilder::new();

        // 1. Normal single-space words (0.35 * fs gap) stay in one run
        b.push_glyph(make_glyph('A', 100.0, 50.0, 6.0, fs, 0.0, "ArialMT", None));
        b.push_space(false, false, Some(3.5));
        b.push_glyph(make_glyph('B', 109.5, 50.0, 6.0, fs, 0.0, "ArialMT", None));
        b.push_newline(false);

        // 2. Post-colon positioned gap (0.70 * fs) splits and is NOT re-merged by merge_adjacent_sorted_runs
        b.push_glyph(make_glyph(':', 100.0, 70.0, 3.0, fs, 0.0, "ArialMT", None));
        b.push_space(true, false, None);
        b.push_glyph(make_glyph('K', 110.0, 70.0, 6.0, fs, 0.0, "ArialMT", None));
        b.push_newline(false);

        // 3. Explicit tab splits even when physical gap is small
        b.push_glyph(make_glyph('L', 100.0, 90.0, 5.0, fs, 0.0, "ArialMT", None));
        b.push_space(false, true, Some(12.0));
        b.push_glyph(make_glyph('M', 109.0, 90.0, 6.0, fs, 0.0, "ArialMT", None));
        b.push_newline(false);

        // 4. Two explicit spaces split even on modest gap
        b.push_glyph(make_glyph('N', 100.0, 110.0, 6.0, fs, 0.0, "ArialMT", None));
        b.push_space(false, false, Some(3.0));
        b.push_space(false, false, Some(3.0));
        b.push_glyph(make_glyph('P', 111.0, 110.0, 6.0, fs, 0.0, "ArialMT", None));
        b.push_newline(false);

        // 5. Wide explicit space box (1.1 * fs = 11.0 > 0.65 * fs cap) must NOT inflate space_width
        b.push_glyph(make_glyph('Q', 100.0, 130.0, 6.0, fs, 0.0, "ArialMT", None));
        b.push_space(false, false, Some(11.0));
        b.push_glyph(make_glyph('R', 117.0, 130.0, 6.0, fs, 0.0, "ArialMT", None));

        let sorted = sort_text_items_reading_order(b.finish());
        let strs: Vec<&str> = sorted.iter().map(|it| it.str.as_str()).collect();
        assert_eq!(strs, vec!["A B", ":", "K", "L", "M", "N", "P", "Q", "R"]);
        assert!((sorted[2].x - 110.0).abs() < 1e-4);
        assert!((sorted[4].x - 109.0).abs() < 1e-4);
        assert!((sorted[6].x - 111.0).abs() < 1e-4);
        assert!((sorted[8].x - 117.0).abs() < 1e-4);
    }

    #[test]
    fn horizontal_loose_box_adds_clamped_rsb_and_unapplied_min_start_does_not_pad_width() {
        let fs = 10.0_f32;
        let (h_dx, h_dy) = reading_axis_from_angle_deg(0.0);
        let (v_dx, v_dy) = reading_axis_from_angle_deg(-90.0);

        let mut b = TextRunBuilder::new();
        // Horizontal glyph with small negative left overhang (-1.0pt = -0.10*fs, NOT shifted)
        // and tight ink right at 106.0, loose advance right at 108.0 (+2.0pt RSB).
        b.push_glyph(GlyphSample {
            ch: 'A',
            vis_x: 100.0,
            vis_y: 50.0,
            box_corners_vis: Some([(99.0, 50.0), (106.0, 50.0), (99.0, 42.5), (106.0, 42.5)]),
            loose_box_corners_vis: Some([(99.0, 50.0), (108.0, 50.0), (99.0, 42.0), (108.0, 42.0)]),
            angle_deg: 0.0,
            dir_x: h_dx,
            dir_y: h_dy,
            font_size_pt: fs,
            font_name: "ArialMT".to_string(),
            font_family: Some("Arial, Helvetica, sans-serif".to_string()),
            is_bold: false,
            is_italic: false,
            is_fixed_pitch: false,
            color: None,
        });
        // Exploding loose box (+20pt) must be clamped to +0.35 * fs (+3.5pt -> 119.5)
        b.push_glyph(GlyphSample {
            ch: 'B',
            vis_x: 108.0,
            vis_y: 50.0,
            box_corners_vis: Some([(108.0, 50.0), (114.0, 50.0), (108.0, 42.5), (114.0, 42.5)]),
            loose_box_corners_vis: Some([(108.0, 50.0), (134.0, 50.0), (108.0, 42.0), (134.0, 42.0)]),
            angle_deg: 0.0,
            dir_x: h_dx,
            dir_y: h_dy,
            font_size_pt: fs,
            font_name: "ArialMT".to_string(),
            font_family: Some("Arial, Helvetica, sans-serif".to_string()),
            is_bold: false,
            is_italic: false,
            is_fixed_pitch: false,
            color: None,
        });
        b.push_newline(false);

        // -90 deg vertical glyph must ignore loose box completely
        b.push_glyph(GlyphSample {
            ch: 'V',
            vis_x: 300.0,
            vis_y: 200.0,
            box_corners_vis: Some([(292.5, 200.0), (300.0, 200.0), (292.5, 194.0), (300.0, 194.0)]),
            loose_box_corners_vis: Some([(292.5, 200.0), (300.0, 200.0), (292.5, 180.0), (300.0, 180.0)]),
            angle_deg: -90.0,
            dir_x: v_dx,
            dir_y: v_dy,
            font_size_pt: fs,
            font_name: "ArialMT".to_string(),
            font_family: Some("Arial, Helvetica, sans-serif".to_string()),
            is_bold: false,
            is_italic: false,
            is_fixed_pitch: false,
            color: None,
        });

        let items = b.finish();
        assert_eq!(items.len(), 2);
        // run.x stays 100.0 (unapplied -1.0 overhang), width = (114.0 + 3.5) - 100.0 = 17.5 (NOT 18.5!)
        assert!((items[0].x - 100.0).abs() < 1e-4);
        assert!((items[0].width - 17.5).abs() < 1e-4);
        // Vertical glyph uses tight ink span 6.0, ignoring loose box 20.0
        assert!((items[1].width - 6.0).abs() < 1e-4);
    }
}
