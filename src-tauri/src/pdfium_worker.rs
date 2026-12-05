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

struct CachedDoc<'a> {
    revision: u32,
    doc: PdfDocument<'a>,
    last_used: u64,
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

fn render_region(
    doc: &PdfDocument<'_>,
    page_index: u32,
    width_px: u32,
    height_px: u32,
    clip_x: Option<i32>,
    clip_y: Option<i32>,
    clip_w: Option<u32>,
    clip_h: Option<u32>,
) -> Result<Vec<u8>, String> {
    if width_px == 0 || height_px == 0 {
        return Err("Render widthPx and heightPx must be > 0".to_string());
    }

    let page_idx_u16 = u16::try_from(page_index)
        .map_err(|_| format!("Page index {page_index} out of range"))?;
    let page = doc
        .pages()
        .get(page_idx_u16)
        .map_err(|e| format!("Failed to load page {page_index}: {e}"))?;

    let mut config = PdfRenderConfig::new()
        .set_target_width(width_px.min(MAX_RENDER_DIM) as i32)
        .set_target_height(height_px.min(MAX_RENDER_DIM) as i32)
        .set_clear_color(PdfColor::WHITE)
        .render_annotations(true)
        .render_form_data(true)
        .use_lcd_text_rendering(true);

    if let (Some(cx), Some(cy), Some(cw), Some(ch)) = (clip_x, clip_y, clip_w, clip_h) {
        if cw == 0 || ch == 0 {
            return Err("Clip width and height must be > 0".to_string());
        }
        let clamped_w = cw.min(MAX_RENDER_DIM) as i32;
        let clamped_h = ch.min(MAX_RENDER_DIM) as i32;
        let left = cx.max(0);
        let top = cy.max(0);
        let right = left.saturating_add(clamped_w);
        let bottom = top.saturating_add(clamped_h);
        config = config.clip(left, top, right, bottom);
    }

    let bitmap = page
        .render_with_config(&config)
        .map_err(|e| format!("PDFium render failed on page {page_index}: {e}"))?;

    let out_w = bitmap.width() as u32;
    let out_h = bitmap.height() as u32;
    let rgba = bitmap.as_rgba_bytes();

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
            WorkerRequest::OpenBytes { doc_key, revision } => {
                open_docs.remove(&doc_key);
                evict_lru_if_needed(&mut open_docs);
                match pdfium.load_pdf_from_byte_vec(payload_bytes, None) {
                    Ok(doc) => {
                        access_counter = access_counter.wrapping_add(1);
                        open_docs.insert(
                            doc_key,
                            CachedDoc {
                                revision,
                                doc,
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
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    match render_region(
                        &entry.doc,
                        page_index,
                        width_px,
                        height_px,
                        clip_x,
                        clip_y,
                        clip_w,
                        clip_h,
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
