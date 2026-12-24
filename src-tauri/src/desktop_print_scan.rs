use crate::desktop_render::{DocSource, RenderEngineState};
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use image::ImageFormat;
use lopdf::content::Content;
use lopdf::{Dictionary, Document, LoadOptions, Object, ObjectId};
use pdfium_render::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::io::Write;
use std::os::raw::{c_float, c_int, c_uint, c_ulong};
use std::path::Path;
use tauri::{Manager, State};

pub const LARGE_FORMAT_LONG_PT: f32 = 17.5 * 72.0; // 1260.0 pt
pub const LARGE_FORMAT_SHORT_PT: f32 = 11.5 * 72.0; // 828.0 pt
pub const SCAN_MIN_COVERAGE_RATIO: f64 = 0.45;
pub const SCAN_MIN_SCALED_COVERAGE_RATIO: f64 = 0.25;
pub const SCAN_MIN_SCALED_PIXEL_SIDE: u32 = 600;
pub const SCAN_MIN_PIXEL_SIDE: u32 = 450;
pub const MAX_OPTION_B_STANDARD_PAGES: usize = 15;
pub const MAX_OPTION_B_BLUEPRINT_PAGES: usize = 3;
pub const MAX_OPTION_B_SCAN_PIXELS: u64 = 100_000_000;

const MAX_FORM_DEPTH: usize = 16;
const MAX_GSTATE_DEPTH: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PrintScanPageKind {
    #[serde(rename = "vector")]
    Vector,
    #[serde(rename = "monochrome1bit")]
    Monochrome1bit,
    #[serde(rename = "cleanableScan")]
    CleanableScan,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrintScanPageClass {
    pub page_number: u32,
    pub width_pt: f32,
    pub height_pt: f32,
    pub is_large_format: bool,
    pub kind: PrintScanPageKind,
    pub xobject_cleanup_supported: bool,
    pub has_visible_vector_overlay: bool,
    pub max_scan_pixels: u64,
    #[serde(default)]
    pub has_invisible_ocr_text: bool,
    #[serde(default)]
    pub has_interactive_annots: bool,
    #[serde(default)]
    pub max_scan_dpi: f32,
    #[serde(default)]
    pub visible_text_ops: u32,
    #[serde(default)]
    pub visible_text_chars: u32,
    #[serde(default)]
    pub vector_paint_ops: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrueBlackPageRoute {
    SkipVector,
    OptionBXObject,
    OptionABgraDib,
}

#[inline]
pub fn is_large_format_pt(width_pt: f32, height_pt: f32) -> bool {
    let long_pt = width_pt.max(height_pt);
    let short_pt = width_pt.min(height_pt);
    long_pt > LARGE_FORMAT_LONG_PT || short_pt > LARGE_FORMAT_SHORT_PT
}

// =========================================================================
// HEADER-ONLY LOPDF LOADER & PAGE CLASSIFIER
// =========================================================================

fn filter_scan_object(id: ObjectId, obj: &mut Object) -> Option<(ObjectId, Object)> {
    if let Object::Stream(stream) = obj {
        let is_image = stream
            .dict
            .get(b"Subtype")
            .ok()
            .and_then(|o| o.as_name().ok())
            == Some(b"Image");
        let is_embedded_file = stream
            .dict
            .get(b"Type")
            .ok()
            .and_then(|o| o.as_name().ok())
            == Some(b"EmbeddedFile");
        let is_font_file = matches!(
            stream
                .dict
                .get(b"Subtype")
                .ok()
                .and_then(|o| o.as_name().ok()),
            Some(b"Type1C") | Some(b"CIDFontType0C") | Some(b"OpenType")
        );
        let is_icc_profile = stream.dict.has(b"N")
            && !stream.dict.has(b"Subtype")
            && !matches!(
                stream.dict.get(b"Type").ok().and_then(|o| o.as_name().ok()),
                Some(b"ObjStm") | Some(b"XRef")
            );
        if is_image || is_embedded_file || is_font_file || is_icc_profile {
            // Clear pixel/payload bytes in-place while retaining stream.dict intact.
            stream.content.clear();
            stream.content.shrink_to_fit();
        }
    }
    // IMPORTANT: lopdf's top-level XrefEntry::Normal path keeps `&mut obj` (for /ObjStm
    // unpacking) while its inner-object path keeps the returned Object. Always return
    // `Some((id, obj.clone()))` and never drop /ObjStm or /XRef.
    Some((id, obj.clone()))
}

fn header_load_options() -> LoadOptions {
    LoadOptions {
        filter: Some(filter_scan_object),
        ..Default::default()
    }
}

fn load_lopdf_headers_from_source(source: &DocSource) -> Result<Document, String> {
    let opts = header_load_options();
    match source {
        DocSource::Path(path) | DocSource::TempFile(path) => {
            Document::load_with_options(path, opts)
                .map_err(|e| format!("Failed to load PDF headers from '{}': {e}", path.display()))
        }
        DocSource::InlineBytes(bytes) => Document::load_mem_with_options(bytes.as_slice(), opts)
            .map_err(|e| format!("Failed to load PDF headers from memory: {e}")),
    }
}

fn load_lopdf_headers_from_bytes(bytes: &[u8]) -> Result<Document, String> {
    Document::load_mem_with_options(bytes, header_load_options())
        .map_err(|e| format!("Failed to load PDF headers from bytes: {e}"))
}

fn resolve_object<'a>(doc: &'a Document, obj: &'a Object) -> Option<&'a Object> {
    let mut current = obj;
    for _ in 0..16 {
        match current {
            Object::Reference(id) => {
                current = doc.get_object(*id).ok()?;
            }
            _ => return Some(current),
        }
    }
    None
}

fn resolve_dict<'a>(doc: &'a Document, obj: &'a Object) -> Option<&'a Dictionary> {
    match resolve_object(doc, obj)? {
        Object::Dictionary(d) => Some(d),
        Object::Stream(s) => Some(&s.dict),
        _ => None,
    }
}

fn resolve_inherited_page_attr(doc: &Document, page_id: ObjectId, key: &[u8]) -> Option<Object> {
    let mut visited = HashSet::new();
    let mut current = Some(page_id);
    while let Some(obj_id) = current {
        if !visited.insert(obj_id) {
            break;
        }
        let Ok(dict) = doc.get_dictionary(obj_id) else {
            break;
        };
        if let Ok(val) = dict.get(key) {
            return Some(val.clone());
        }
        current = dict
            .get(b"Parent")
            .ok()
            .and_then(|parent| parent.as_reference().ok());
    }
    None
}

fn obj_as_f64(obj: &Object) -> Option<f64> {
    match obj {
        Object::Real(r) => Some(*r as f64),
        Object::Integer(i) => Some(*i as f64),
        _ => None,
    }
}

fn parse_rect_dims(doc: &Document, obj: &Object) -> Option<(f32, f32)> {
    let Object::Array(arr) = resolve_object(doc, obj)? else {
        return None;
    };
    if arr.len() != 4 {
        return None;
    }
    let x0 = obj_as_f64(resolve_object(doc, &arr[0])?)?;
    let y0 = obj_as_f64(resolve_object(doc, &arr[1])?)?;
    let x1 = obj_as_f64(resolve_object(doc, &arr[2])?)?;
    let y1 = obj_as_f64(resolve_object(doc, &arr[3])?)?;
    let w = (x1 - x0).abs() as f32;
    let h = (y1 - y0).abs() as f32;
    if w.is_finite() && h.is_finite() && w > 0.1 && h > 0.1 {
        Some((w, h))
    } else {
        None
    }
}

fn resolve_page_upright_dims_pt(doc: &Document, page_id: ObjectId) -> (f32, f32) {
    let box_dims = resolve_inherited_page_attr(doc, page_id, b"CropBox")
        .and_then(|o| parse_rect_dims(doc, &o))
        .or_else(|| {
            resolve_inherited_page_attr(doc, page_id, b"MediaBox")
                .and_then(|o| parse_rect_dims(doc, &o))
        })
        .unwrap_or((612.0, 792.0));

    let rot = resolve_inherited_page_attr(doc, page_id, b"Rotate")
        .and_then(|o| resolve_object(doc, &o).and_then(|r| r.as_i64().ok()))
        .unwrap_or(0)
        .rem_euclid(360);

    if rot == 90 || rot == 270 {
        (box_dims.1, box_dims.0)
    } else {
        box_dims
    }
}

fn resolve_inherited_page_resources(doc: &Document, page_id: ObjectId) -> Option<Dictionary> {
    resolve_inherited_page_attr(doc, page_id, b"Resources")
        .and_then(|o| resolve_dict(doc, &o).cloned())
}

fn concat_matrix(m_op: [f64; 6], m_cur: [f64; 6]) -> [f64; 6] {
    let [a1, b1, c1, d1, e1, f1] = m_op;
    let [a2, b2, c2, d2, e2, f2] = m_cur;
    [
        a1 * a2 + b1 * c2,
        a1 * b2 + b1 * d2,
        c1 * a2 + d1 * c2,
        c1 * b2 + d1 * d2,
        e1 * a2 + f1 * c2 + e2,
        e1 * b2 + f1 * d2 + f2,
    ]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ScanImageFilterKind {
    Raw,
    Flate,
    Dct,
    Ccitt,
    Jbig2,
    Jpx,
    Other,
}

fn parse_scan_filter(doc: &Document, dict: &Dictionary) -> ScanImageFilterKind {
    let Ok(filter_obj) = dict.get(b"Filter") else {
        return ScanImageFilterKind::Raw;
    };
    let Some(resolved) = resolve_object(doc, filter_obj) else {
        return ScanImageFilterKind::Other;
    };
    let filter_name = match resolved {
        Object::Name(n) => n.as_slice(),
        Object::Array(arr) => {
            if arr.is_empty() {
                return ScanImageFilterKind::Raw;
            }
            if arr.len() != 1 {
                return ScanImageFilterKind::Other;
            }
            match resolve_object(doc, &arr[0]).and_then(|o| o.as_name().ok()) {
                Some(n) => n,
                None => return ScanImageFilterKind::Other,
            }
        }
        _ => return ScanImageFilterKind::Other,
    };

    match filter_name {
        b"DCTDecode" | b"DCT" => ScanImageFilterKind::Dct,
        b"FlateDecode" | b"Fl" => ScanImageFilterKind::Flate,
        b"CCITTFaxDecode" | b"CCF" => ScanImageFilterKind::Ccitt,
        b"JBIG2Decode" => ScanImageFilterKind::Jbig2,
        b"JPXDecode" => ScanImageFilterKind::Jpx,
        _ => ScanImageFilterKind::Other,
    }
}

#[derive(Debug, Clone, Copy)]
struct FlateDecodeParms {
    predictor: i64,
    colors: usize,
    columns: usize,
}

fn parse_flate_decode_parms(
    doc: &Document,
    dict: &Dictionary,
    default_colors: usize,
    default_columns: usize,
) -> Option<FlateDecodeParms> {
    let Ok(parms_obj) = dict.get(b"DecodeParms") else {
        return Some(FlateDecodeParms {
            predictor: 1,
            colors: default_colors,
            columns: default_columns,
        });
    };
    let resolved = resolve_object(doc, parms_obj)?;
    let parms_dict = match resolved {
        Object::Dictionary(d) => d,
        Object::Array(arr) => {
            if arr.is_empty() {
                return Some(FlateDecodeParms {
                    predictor: 1,
                    colors: default_colors,
                    columns: default_columns,
                });
            }
            match resolve_object(doc, &arr[0])? {
                Object::Dictionary(d) => d,
                Object::Null => {
                    return Some(FlateDecodeParms {
                        predictor: 1,
                        colors: default_colors,
                        columns: default_columns,
                    });
                }
                _ => return None,
            }
        }
        Object::Null => {
            return Some(FlateDecodeParms {
                predictor: 1,
                colors: default_colors,
                columns: default_columns,
            });
        }
        _ => return None,
    };

    let predictor = parms_dict
        .get(b"Predictor")
        .ok()
        .and_then(|o| o.as_i64().ok())
        .unwrap_or(1);
    let bpc = parms_dict
        .get(b"BitsPerComponent")
        .ok()
        .and_then(|o| o.as_i64().ok())
        .unwrap_or(8);
    if bpc != 8 {
        return None;
    }
    if !(predictor == 1 || predictor == 2 || (10..=15).contains(&predictor)) {
        return None;
    }
    let colors = parms_dict
        .get(b"Colors")
        .ok()
        .and_then(|o| o.as_i64().ok())
        .map(|v| v.max(1) as usize)
        .unwrap_or(default_colors);
    let columns = parms_dict
        .get(b"Columns")
        .ok()
        .and_then(|o| o.as_i64().ok())
        .map(|v| v.max(1) as usize)
        .unwrap_or(default_columns);

    Some(FlateDecodeParms {
        predictor,
        colors,
        columns,
    })
}

fn get_icc_components(doc: &Document, cs_obj: &Object) -> Option<i64> {
    let Object::Array(arr) = resolve_object(doc, cs_obj)? else {
        return None;
    };
    if arr.len() < 2 {
        return None;
    }
    if arr[0].as_name().ok() != Some(b"ICCBased") {
        return None;
    }
    let Object::Stream(icc_stream) = resolve_object(doc, &arr[1])? else {
        return None;
    };
    icc_stream.dict.get(b"N").ok()?.as_i64().ok()
}

fn parse_supported_channels(doc: &Document, dict: &Dictionary) -> Option<usize> {
    let cs_obj = dict.get(b"ColorSpace").ok()?;
    let resolved = resolve_object(doc, cs_obj)?;
    match resolved {
        Object::Name(n) => match n.as_slice() {
            b"DeviceRGB" => Some(3),
            b"DeviceGray" => Some(1),
            _ => None,
        },
        Object::Array(arr) => {
            if arr.is_empty() {
                return None;
            }
            match resolve_object(doc, &arr[0]).and_then(|o| o.as_name().ok())? {
                b"DeviceRGB" | b"CalRGB" => Some(3),
                b"DeviceGray" | b"CalGray" => Some(1),
                b"ICCBased" => match get_icc_components(doc, cs_obj) {
                    Some(1) => Some(1),
                    Some(3) => Some(3),
                    _ => None,
                },
                _ => None,
            }
        }
        _ => None,
    }
}

fn is_cleanable_option_a_colorspace(doc: &Document, dict: &Dictionary) -> bool {
    let Ok(cs_obj) = dict.get(b"ColorSpace") else {
        return parse_scan_filter(doc, dict) == ScanImageFilterKind::Jpx;
    };
    let Some(resolved) = resolve_object(doc, cs_obj) else {
        return false;
    };
    match resolved {
        Object::Name(n) => matches!(
            n.as_slice(),
            b"DeviceRGB" | b"DeviceGray" | b"DeviceCMYK"
        ),
        Object::Array(arr) => {
            let Some(first_name) = arr
                .first()
                .and_then(|o| resolve_object(doc, o))
                .and_then(|o| o.as_name().ok())
            else {
                return false;
            };
            match first_name {
                b"DeviceRGB" | b"CalRGB" | b"DeviceGray" | b"CalGray" | b"DeviceCMYK"
                | b"Lab" | b"Indexed" | b"Separation" | b"DeviceN" => true,
                b"ICCBased" => matches!(get_icc_components(doc, cs_obj), Some(1 | 3 | 4)),
                _ => false,
            }
        }
        _ => false,
    }
}

fn operand_non_whitespace_char_count(obj: &Object) -> u32 {
    match obj {
        Object::String(bytes, _) => {
            if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
                return bytes[2..]
                    .chunks_exact(2)
                    .filter(|pair| {
                        let code = u16::from_be_bytes([pair[0], pair[1]]);
                        code != 0 && !(code <= 0x7F && (code as u8).is_ascii_whitespace())
                    })
                    .count() as u32;
            }
            if bytes.len() >= 2 && bytes.len() % 2 == 0 {
                let pair_count = bytes.len() / 2;
                let even_zero_count = bytes.iter().step_by(2).filter(|&&b| b == 0).count();
                if even_zero_count * 2 >= pair_count {
                    return bytes
                        .chunks_exact(2)
                        .filter(|pair| {
                            let code = u16::from_be_bytes([pair[0], pair[1]]);
                            code != 0 && !(code <= 0x7F && (code as u8).is_ascii_whitespace())
                        })
                        .count() as u32;
                }
            }
            bytes
                .iter()
                .filter(|b| **b != 0 && !b.is_ascii_whitespace())
                .count() as u32
        }
        Object::Array(arr) => arr
            .iter()
            .map(operand_non_whitespace_char_count)
            .fold(0u32, u32::saturating_add),
        _ => 0,
    }
}

fn is_axis_aligned_full_page_quad(pts: &[(f64, f64)], ctm: [f64; 6], page_area: f64) -> bool {
    if page_area <= 0.0 {
        return false;
    }
    let valid_len = pts.len() == 4
        || (pts.len() == 5
            && (pts[4].0 - pts[0].0).abs() <= 1e-3
            && (pts[4].1 - pts[0].1).abs() <= 1e-3);
    if !valid_len {
        return false;
    }

    let mut transformed = [(0.0f64, 0.0f64); 4];
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for i in 0..4 {
        let (x, y) = pts[i];
        let tx = ctm[0] * x + ctm[2] * y + ctm[4];
        let ty = ctm[1] * x + ctm[3] * y + ctm[5];
        if !tx.is_finite() || !ty.is_finite() {
            return false;
        }
        transformed[i] = (tx, ty);
        min_x = min_x.min(tx);
        max_x = max_x.max(tx);
        min_y = min_y.min(ty);
        max_y = max_y.max(ty);
    }

    let mut prev_is_horiz: Option<bool> = None;
    for i in 0..4 {
        let (x0, y0) = transformed[i];
        let (x1, y1) = transformed[(i + 1) % 4];
        let dx = (x1 - x0).abs();
        let dy = (y1 - y0).abs();
        let is_horiz = if dy <= 0.5 && dx > 0.5 {
            true
        } else if dx <= 0.5 && dy > 0.5 {
            false
        } else {
            return false;
        };
        if let Some(prev) = prev_is_horiz {
            if prev == is_horiz {
                return false;
            }
        }
        prev_is_horiz = Some(is_horiz);
    }

    let bbox_area = (max_x - min_x) * (max_y - min_y);
    bbox_area >= page_area * 0.90
}

fn page_has_printable_annots(doc: &Document, page_id: ObjectId) -> bool {
    let Ok(page_dict) = doc.get_dictionary(page_id) else {
        return false;
    };
    let Ok(annots_obj) = page_dict.get(b"Annots") else {
        return false;
    };
    let Some(Object::Array(annots)) = resolve_object(doc, annots_obj) else {
        return false;
    };
    for entry in annots {
        let Some(annot_dict) = resolve_dict(doc, entry) else {
            continue;
        };
        let subtype = annot_dict
            .get(b"Subtype")
            .ok()
            .and_then(|o| resolve_object(doc, o))
            .and_then(|o| o.as_name().ok());
        if matches!(subtype, Some(b"Link") | Some(b"Popup") | None) {
            continue;
        }
        if let Ok(f_obj) = annot_dict.get(b"F") {
            if let Some(Object::Integer(f)) = resolve_object(doc, f_obj) {
                // Hidden (bit 2) or NoView (bit 6) or Print bit off (bit 3 = 4)
                if (*f & 2) != 0 || (*f & 32) != 0 || (*f & 4) == 0 {
                    continue;
                }
            }
        }
        return true;
    }
    false
}

fn page_has_interactive_annots(doc: &Document, page_id: ObjectId) -> bool {
    let Ok(page_dict) = doc.get_dictionary(page_id) else {
        return false;
    };
    let Ok(annots_obj) = page_dict.get(b"Annots") else {
        return false;
    };
    let Some(Object::Array(annots)) = resolve_object(doc, annots_obj) else {
        return false;
    };
    for entry in annots {
        if resolve_dict(doc, entry).is_some() {
            return true;
        }
    }
    false
}

#[derive(Clone, Copy)]
struct GState {
    ctm: [f64; 6],
    text_render_mode: i64,
    fill_is_white: bool,
}

impl Default for GState {
    fn default() -> Self {
        Self {
            ctm: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            text_render_mode: 0,
            fill_is_white: false,
        }
    }
}

struct PageScanAcc {
    page_area: f64,
    cleanable_area: f64,
    mono1bit_area: f64,
    max_scan_pixels: u64,
    max_scan_dpi: f32,
    max_scan_side: u32,
    cleanable_image_draws: u32,
    all_cleanable_xobj_supported: bool,
    has_inline_image: bool,
    visible_text_ops: u32,
    visible_text_chars: u32,
    invisible_ocr_text_ops: u32,
    non_trivial_vector_paint_ops: u32,
    cleanable_xobj_ids: Vec<ObjectId>,
    seen_cleanable_ids: HashSet<ObjectId>,
}

fn resolve_image_mask_dims(doc: &Document, img_dict: &Dictionary) -> (u32, u32) {
    let mut max_w = 0u32;
    let mut max_h = 0u32;
    for key in [b"SMask".as_slice(), b"Mask".as_slice()] {
        let Ok(mask_obj) = img_dict.get(key) else {
            continue;
        };
        let Some(Object::Stream(mask_stream)) = resolve_object(doc, mask_obj) else {
            continue;
        };
        let mw = mask_stream
            .dict
            .get(b"Width")
            .ok()
            .and_then(|o| resolve_object(doc, o))
            .and_then(|o| o.as_i64().ok())
            .filter(|&v| v > 0 && v <= 65536)
            .unwrap_or(0) as u32;
        let mh = mask_stream
            .dict
            .get(b"Height")
            .ok()
            .and_then(|o| resolve_object(doc, o))
            .and_then(|o| o.as_i64().ok())
            .filter(|&v| v > 0 && v <= 65536)
            .unwrap_or(0) as u32;
        max_w = max_w.max(mw);
        max_h = max_h.max(mh);
    }
    (max_w, max_h)
}

fn walk_content_for_scan_class(
    doc: &Document,
    content_bytes: &[u8],
    resources: &Dictionary,
    initial_ctm: [f64; 6],
    visited_forms: &mut HashSet<ObjectId>,
    depth: usize,
    acc: &mut PageScanAcc,
) {
    if depth > MAX_FORM_DEPTH || content_bytes.is_empty() {
        return;
    }
    let Ok(content) = Content::decode(content_bytes) else {
        return;
    };

    let xobjects_dict = resources
        .get(b"XObject")
        .ok()
        .and_then(|o| resolve_dict(doc, o));

    let mut gs = GState {
        ctm: initial_ctm,
        text_render_mode: 0,
        fill_is_white: false,
    };
    let mut stack: Vec<GState> = Vec::with_capacity(16);

    let mut path_has_ops = false;
    let mut path_is_single_full_page_rect = false;
    let mut poly_pts = [(0.0f64, 0.0f64); 5];
    let mut poly_len: usize = 0;
    let mut poly_valid = true;

    for op in &content.operations {
        match op.operator.as_str() {
            "q" => {
                if stack.len() < MAX_GSTATE_DEPTH {
                    stack.push(gs);
                }
            }
            "Q" => {
                if let Some(prev) = stack.pop() {
                    gs = prev;
                }
            }
            "cm" => {
                if op.operands.len() == 6 {
                    if let (Some(a), Some(b), Some(c), Some(d), Some(e), Some(f)) = (
                        obj_as_f64(&op.operands[0]),
                        obj_as_f64(&op.operands[1]),
                        obj_as_f64(&op.operands[2]),
                        obj_as_f64(&op.operands[3]),
                        obj_as_f64(&op.operands[4]),
                        obj_as_f64(&op.operands[5]),
                    ) {
                        gs.ctm = concat_matrix([a, b, c, d, e, f], gs.ctm);
                    }
                }
            }
            "Tr" => {
                if let Some(Object::Integer(mode)) = op.operands.first() {
                    gs.text_render_mode = *mode;
                }
            }
            "Tj" | "TJ" | "'" | "\"" => {
                let char_count = op
                    .operands
                    .iter()
                    .map(operand_non_whitespace_char_count)
                    .fold(0u32, u32::saturating_add);
                if char_count > 0 {
                    if gs.text_render_mode == 3 {
                        acc.invisible_ocr_text_ops = acc.invisible_ocr_text_ops.saturating_add(1);
                    } else {
                        acc.visible_text_ops = acc.visible_text_ops.saturating_add(1);
                        acc.visible_text_chars =
                            acc.visible_text_chars.saturating_add(char_count);
                    }
                }
            }
            "g" => {
                if let Some(v) = op.operands.first().and_then(obj_as_f64) {
                    gs.fill_is_white = v >= 0.99;
                }
            }
            "rg" => {
                if op.operands.len() == 3 {
                    if let (Some(r), Some(g), Some(b)) = (
                        obj_as_f64(&op.operands[0]),
                        obj_as_f64(&op.operands[1]),
                        obj_as_f64(&op.operands[2]),
                    ) {
                        gs.fill_is_white = r >= 0.99 && g >= 0.99 && b >= 0.99;
                    }
                }
            }
            "k" => {
                if op.operands.len() == 4 {
                    if let (Some(c), Some(m), Some(y), Some(k)) = (
                        obj_as_f64(&op.operands[0]),
                        obj_as_f64(&op.operands[1]),
                        obj_as_f64(&op.operands[2]),
                        obj_as_f64(&op.operands[3]),
                    ) {
                        gs.fill_is_white = c <= 0.01 && m <= 0.01 && y <= 0.01 && k <= 0.01;
                    }
                }
            }
            "sc" | "scn" => {
                if op.operands.len() == 1 {
                    gs.fill_is_white = op
                        .operands
                        .first()
                        .and_then(obj_as_f64)
                        .map(|v| v >= 0.99)
                        .unwrap_or(false);
                } else if op.operands.len() == 3 {
                    gs.fill_is_white = op
                        .operands
                        .iter()
                        .take(3)
                        .all(|o| obj_as_f64(o).map(|v| v >= 0.99).unwrap_or(false));
                } else if op.operands.len() == 4 {
                    gs.fill_is_white = op
                        .operands
                        .iter()
                        .take(4)
                        .all(|o| obj_as_f64(o).map(|v| v <= 0.01).unwrap_or(false));
                } else {
                    gs.fill_is_white = false;
                }
            }
            "re" => {
                if !path_has_ops && op.operands.len() == 4 {
                    if let (Some(rw), Some(rh)) = (
                        obj_as_f64(&op.operands[2]),
                        obj_as_f64(&op.operands[3]),
                    ) {
                        let scale_x = gs.ctm[0].hypot(gs.ctm[1]);
                        let scale_y = gs.ctm[2].hypot(gs.ctm[3]);
                        let rect_area = (rw.abs() * scale_x) * (rh.abs() * scale_y);
                        path_is_single_full_page_rect =
                            acc.page_area > 0.0 && rect_area >= acc.page_area * 0.90;
                    } else {
                        path_is_single_full_page_rect = false;
                    }
                } else {
                    path_is_single_full_page_rect = false;
                }
                poly_valid = false;
                path_has_ops = true;
            }
            "m" => {
                if !path_has_ops && op.operands.len() == 2 {
                    if let (Some(x), Some(y)) = (
                        obj_as_f64(&op.operands[0]),
                        obj_as_f64(&op.operands[1]),
                    ) {
                        poly_pts[0] = (x, y);
                        poly_len = 1;
                        poly_valid = true;
                    } else {
                        poly_valid = false;
                    }
                } else {
                    poly_valid = false;
                }
                path_has_ops = true;
                path_is_single_full_page_rect = false;
            }
            "l" => {
                if poly_valid && poly_len >= 1 && poly_len < 5 && op.operands.len() == 2 {
                    if let (Some(x), Some(y)) = (
                        obj_as_f64(&op.operands[0]),
                        obj_as_f64(&op.operands[1]),
                    ) {
                        poly_pts[poly_len] = (x, y);
                        poly_len += 1;
                    } else {
                        poly_valid = false;
                    }
                } else {
                    poly_valid = false;
                }
                path_has_ops = true;
                path_is_single_full_page_rect = false;
            }
            "c" | "v" | "y" => {
                path_has_ops = true;
                path_is_single_full_page_rect = false;
                poly_valid = false;
            }
            "h" => {
                // Closepath: preserve full-page re / 4-corner quad flags so `re h f` and
                // `m l l l h f` white backgrounds are still exempted.
                path_has_ops = true;
            }
            "n" => {
                // Clip-only endpath; does not paint vector ink.
                path_has_ops = false;
                path_is_single_full_page_rect = false;
                poly_len = 0;
                poly_valid = true;
            }
            "S" | "s" | "f" | "F" | "f*" | "B" | "B*" | "b" | "b*" => {
                let is_full_page_rect = path_is_single_full_page_rect
                    || (poly_valid
                        && is_axis_aligned_full_page_quad(
                            &poly_pts[..poly_len],
                            gs.ctm,
                            acc.page_area,
                        ));
                let is_white_bg_fill = gs.fill_is_white
                    && is_full_page_rect
                    && matches!(op.operator.as_str(), "f" | "F" | "f*");
                if path_has_ops && !is_white_bg_fill {
                    acc.non_trivial_vector_paint_ops =
                        acc.non_trivial_vector_paint_ops.saturating_add(1);
                }
                path_has_ops = false;
                path_is_single_full_page_rect = false;
                poly_len = 0;
                poly_valid = true;
            }
            "BI" => {
                acc.has_inline_image = true;
            }
            "Do" => {
                let Some(xobjs) = xobjects_dict else {
                    continue;
                };
                let Some(name) = op.operands.first().and_then(|o| o.as_name().ok()) else {
                    continue;
                };
                let Ok(xobj_ref) = xobjs.get(name) else {
                    continue;
                };
                let Ok(xobj_id) = xobj_ref.as_reference() else {
                    continue;
                };
                let Some(Object::Stream(stream)) = doc.objects.get(&xobj_id) else {
                    continue;
                };
                let subtype = stream
                    .dict
                    .get(b"Subtype")
                    .ok()
                    .and_then(|o| o.as_name().ok());

                match subtype {
                    Some(b"Form") => {
                        if !visited_forms.insert(xobj_id) {
                            continue;
                        }
                        let form_ctm = stream
                            .dict
                            .get(b"Matrix")
                            .ok()
                            .and_then(|m| resolve_object(doc, m))
                            .and_then(|m| match m {
                                Object::Array(arr) if arr.len() == 6 => {
                                    if let (
                                        Some(a),
                                        Some(b),
                                        Some(c),
                                        Some(d),
                                        Some(e),
                                        Some(f),
                                    ) = (
                                        obj_as_f64(&arr[0]),
                                        obj_as_f64(&arr[1]),
                                        obj_as_f64(&arr[2]),
                                        obj_as_f64(&arr[3]),
                                        obj_as_f64(&arr[4]),
                                        obj_as_f64(&arr[5]),
                                    ) {
                                        Some(concat_matrix([a, b, c, d, e, f], gs.ctm))
                                    } else {
                                        None
                                    }
                                }
                                _ => None,
                            })
                            .unwrap_or(gs.ctm);

                        let form_resources = stream
                            .dict
                            .get(b"Resources")
                            .ok()
                            .and_then(|o| resolve_dict(doc, o))
                            .cloned()
                            .unwrap_or_else(|| resources.clone());

                        let decoded_form = stream
                            .decompressed_content()
                            .unwrap_or_else(|_| stream.content.clone());

                        walk_content_for_scan_class(
                            doc,
                            &decoded_form,
                            &form_resources,
                            form_ctm,
                            visited_forms,
                            depth + 1,
                            acc,
                        );
                        visited_forms.remove(&xobj_id);
                    }
                    Some(b"Image") => {
                        let pts_w = gs.ctm[0].hypot(gs.ctm[1]);
                        let pts_h = gs.ctm[2].hypot(gs.ctm[3]);
                        if !pts_w.is_finite() || !pts_h.is_finite() || pts_w <= 0.0 || pts_h <= 0.0
                        {
                            continue;
                        }
                        let area = (pts_w * pts_h).min(acc.page_area);

                        let px_w = stream
                            .dict
                            .get(b"Width")
                            .ok()
                            .and_then(|o| resolve_object(doc, o))
                            .and_then(|o| o.as_i64().ok())
                            .filter(|&v| v > 0 && v <= 65536)
                            .unwrap_or(0) as u32;
                        let px_h = stream
                            .dict
                            .get(b"Height")
                            .ok()
                            .and_then(|o| resolve_object(doc, o))
                            .and_then(|o| o.as_i64().ok())
                            .filter(|&v| v > 0 && v <= 65536)
                            .unwrap_or(0) as u32;

                        let (mask_w, mask_h) = resolve_image_mask_dims(doc, &stream.dict);
                        let eff_px_w = px_w.max(mask_w);
                        let eff_px_h = px_h.max(mask_h);

                        if eff_px_w.max(eff_px_h) < SCAN_MIN_PIXEL_SIDE {
                            continue;
                        }

                        let dpi_x = (eff_px_w as f64) / (pts_w / 72.0);
                        let dpi_y = (eff_px_h as f64) / (pts_h / 72.0);
                        let eff_dpi = dpi_x.max(dpi_y) as f32;

                        let is_image_mask = matches!(
                            stream.dict.get(b"ImageMask").ok().and_then(|o| resolve_object(doc, o)),
                            Some(Object::Boolean(true))
                        );
                        let bpc = stream
                            .dict
                            .get(b"BitsPerComponent")
                            .ok()
                            .and_then(|o| resolve_object(doc, o))
                            .and_then(|o| o.as_i64().ok())
                            .unwrap_or(if is_image_mask { 1 } else { 8 });
                        let filter = parse_scan_filter(doc, &stream.dict);
                        let is_1bit = is_image_mask
                            || bpc == 1
                            || matches!(
                                filter,
                                ScanImageFilterKind::Ccitt | ScanImageFilterKind::Jbig2
                            );

                        if is_1bit {
                            acc.mono1bit_area += area;
                            if eff_dpi.is_finite() && eff_dpi > acc.max_scan_dpi {
                                acc.max_scan_dpi = eff_dpi;
                            }
                            continue;
                        }

                        let opt_b_channels = if bpc == 8 {
                            parse_supported_channels(doc, &stream.dict)
                        } else {
                            None
                        };
                        let is_cleanable_non_1bit = opt_b_channels.is_some()
                            || (matches!(bpc, 2 | 4 | 8 | 16)
                                && is_cleanable_option_a_colorspace(doc, &stream.dict));
                        if !is_cleanable_non_1bit {
                            continue;
                        }

                        acc.cleanable_area += area;
                        acc.cleanable_image_draws = acc.cleanable_image_draws.saturating_add(1);
                        acc.max_scan_side = acc.max_scan_side.max(eff_px_w.max(eff_px_h));
                        let pixels = (px_w as u64).saturating_mul(px_h as u64);
                        if pixels > acc.max_scan_pixels {
                            acc.max_scan_pixels = pixels;
                        }
                        if eff_dpi.is_finite() && eff_dpi > acc.max_scan_dpi {
                            acc.max_scan_dpi = eff_dpi;
                        }

                        let xobj_ok = if let Some(channels) = opt_b_channels {
                            matches!(
                                filter,
                                ScanImageFilterKind::Dct
                                    | ScanImageFilterKind::Flate
                                    | ScanImageFilterKind::Raw
                            ) && !stream.dict.has(b"Decode")
                                && !stream.dict.has(b"SMask")
                                && !stream.dict.has(b"Mask")
                                && (filter != ScanImageFilterKind::Flate
                                    || parse_flate_decode_parms(
                                        doc,
                                        &stream.dict,
                                        channels,
                                        px_w as usize,
                                    )
                                    .is_some())
                        } else {
                            false
                        };

                        acc.all_cleanable_xobj_supported &= xobj_ok;
                        if opt_b_channels.is_some() && acc.seen_cleanable_ids.insert(xobj_id) {
                            acc.cleanable_xobj_ids.push(xobj_id);
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
}

pub(crate) fn classify_lopdf_doc(
    doc: &Document,
) -> (Vec<PrintScanPageClass>, Vec<Vec<ObjectId>>) {
    let pages = doc.get_pages();
    let mut classes = Vec::with_capacity(pages.len());
    let mut page_xobj_ids = Vec::with_capacity(pages.len());

    for (page_number, page_id) in pages {
        let (width_pt, height_pt) = resolve_page_upright_dims_pt(doc, page_id);
        let page_area = (width_pt as f64 * height_pt as f64).max(1.0);
        let is_large_format = is_large_format_pt(width_pt, height_pt);

        let mut acc = PageScanAcc {
            page_area,
            cleanable_area: 0.0,
            mono1bit_area: 0.0,
            max_scan_pixels: 0,
            max_scan_dpi: 0.0,
            max_scan_side: 0,
            cleanable_image_draws: 0,
            all_cleanable_xobj_supported: true,
            has_inline_image: false,
            visible_text_ops: 0,
            visible_text_chars: 0,
            invisible_ocr_text_ops: 0,
            non_trivial_vector_paint_ops: 0,
            cleanable_xobj_ids: Vec::new(),
            seen_cleanable_ids: HashSet::new(),
        };

        if let Some(resources) = resolve_inherited_page_resources(doc, page_id) {
            let content_bytes = doc.get_page_content(page_id);
            if !content_bytes.is_empty() {
                let mut visited_forms = HashSet::new();
                walk_content_for_scan_class(
                    doc,
                    &content_bytes,
                    &resources,
                    [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                    &mut visited_forms,
                    0,
                    &mut acc,
                );
            }
        }

        let has_printable_annots = page_has_printable_annots(doc, page_id);
        let has_interactive_annots = page_has_interactive_annots(doc, page_id);
        let has_invisible_ocr_text = acc.invisible_ocr_text_ops > 0;
        let has_visible_vector_overlay = acc.visible_text_ops > 0
            || acc.non_trivial_vector_paint_ops > 0
            || has_printable_annots;

        let cleanable_ratio = acc.cleanable_area / page_area;
        let mono1bit_ratio = acc.mono1bit_area / page_area;
        let has_large_vector_body =
            acc.visible_text_chars >= 40 || acc.non_trivial_vector_paint_ops > 20;
        let scaled_cleanable = cleanable_ratio >= SCAN_MIN_SCALED_COVERAGE_RATIO
            && acc.max_scan_side >= SCAN_MIN_SCALED_PIXEL_SIDE
            && !has_large_vector_body;
        let single_xobj_supported = acc.cleanable_image_draws == 1
            && acc.all_cleanable_xobj_supported
            && !acc.has_inline_image
            && !acc.cleanable_xobj_ids.is_empty();

        let (kind, xobject_cleanup_supported, max_scan_pixels, max_scan_dpi, kept_ids) =
            if cleanable_ratio >= SCAN_MIN_COVERAGE_RATIO || scaled_cleanable {
                (
                    PrintScanPageKind::CleanableScan,
                    acc.mono1bit_area == 0.0 && single_xobj_supported,
                    acc.max_scan_pixels,
                    acc.max_scan_dpi,
                    acc.cleanable_xobj_ids,
                )
            } else if mono1bit_ratio >= SCAN_MIN_COVERAGE_RATIO {
                (
                    PrintScanPageKind::Monochrome1bit,
                    false,
                    0,
                    acc.max_scan_dpi,
                    Vec::new(),
                )
            } else if (acc.cleanable_area + acc.mono1bit_area) / page_area
                >= SCAN_MIN_COVERAGE_RATIO
            {
                if acc.cleanable_area > 0.0 {
                    let supported = acc.mono1bit_area == 0.0 && single_xobj_supported;
                    let kept_ids = if supported {
                        acc.cleanable_xobj_ids
                    } else {
                        Vec::new()
                    };
                    (
                        PrintScanPageKind::CleanableScan,
                        supported,
                        acc.max_scan_pixels,
                        acc.max_scan_dpi,
                        kept_ids,
                    )
                } else {
                    (
                        PrintScanPageKind::Monochrome1bit,
                        false,
                        0,
                        acc.max_scan_dpi,
                        Vec::new(),
                    )
                }
            } else {
                (PrintScanPageKind::Vector, false, 0, 0.0, Vec::new())
            };

        classes.push(PrintScanPageClass {
            page_number,
            width_pt,
            height_pt,
            is_large_format,
            kind,
            xobject_cleanup_supported,
            has_visible_vector_overlay,
            max_scan_pixels,
            has_invisible_ocr_text,
            has_interactive_annots,
            max_scan_dpi,
            visible_text_ops: acc.visible_text_ops,
            visible_text_chars: acc.visible_text_chars,
            vector_paint_ops: acc.non_trivial_vector_paint_ops,
        });
        page_xobj_ids.push(kept_ids);
    }

    (classes, page_xobj_ids)
}

// =========================================================================
// PDFIUM FALLBACK (ENCRYPTED / UNPARSEABLE PDFS)
// =========================================================================

fn bind_pdfium_for_scan(resource_dir: Option<&Path>) -> Option<Pdfium> {
    match crate::desktop_render::locate_pdfium_dll(resource_dir) {
        Ok(path) => Pdfium::bind_to_library(&path)
            .or_else(|_| Pdfium::bind_to_system_library())
            .ok()
            .map(Pdfium::new),
        Err(_) => Pdfium::bind_to_system_library().ok().map(Pdfium::new),
    }
}

fn walk_pdfium_obj_for_scan(
    bindings: &dyn PdfiumLibraryBindings,
    page: FPDF_PAGE,
    obj: FPDF_PAGEOBJECT,
    page_area: f64,
    depth: usize,
    cleanable_area: &mut f64,
    mono1bit_area: &mut f64,
    max_scan_pixels: &mut u64,
    max_scan_dpi: &mut f32,
    max_scan_side: &mut u32,
    visible_text_ops: &mut u32,
    vector_paint_ops: &mut u32,
    has_overlay: &mut bool,
) {
    if obj.is_null() || depth > MAX_FORM_DEPTH {
        return;
    }
    const FPDF_PAGEOBJ_TEXT: c_int = 1;
    const FPDF_PAGEOBJ_PATH: c_int = 2;
    const FPDF_PAGEOBJ_IMAGE: c_int = 3;
    const FPDF_PAGEOBJ_FORM: c_int = 5;

    match bindings.FPDFPageObj_GetType(obj) {
        FPDF_PAGEOBJ_FORM => {
            let count = bindings.FPDFFormObj_CountObjects(obj);
            if count > 0 {
                for i in 0..(count as c_ulong) {
                    let child = bindings.FPDFFormObj_GetObject(obj, i);
                    walk_pdfium_obj_for_scan(
                        bindings,
                        page,
                        child,
                        page_area,
                        depth + 1,
                        cleanable_area,
                        mono1bit_area,
                        max_scan_pixels,
                        max_scan_dpi,
                        max_scan_side,
                        visible_text_ops,
                        vector_paint_ops,
                        has_overlay,
                    );
                }
            }
        }
        FPDF_PAGEOBJ_IMAGE => {
            let mut px_w: c_uint = 0;
            let mut px_h: c_uint = 0;
            if !bindings.is_true(bindings.FPDFImageObj_GetImagePixelSize(obj, &mut px_w, &mut px_h))
                || px_w.max(px_h) < SCAN_MIN_PIXEL_SIDE
            {
                return;
            }
            let mut left: c_float = 0.0;
            let mut bottom: c_float = 0.0;
            let mut right: c_float = 0.0;
            let mut top: c_float = 0.0;
            if !bindings.is_true(bindings.FPDFPageObj_GetBounds(
                obj,
                &mut left,
                &mut bottom,
                &mut right,
                &mut top,
            )) {
                return;
            }
            let draw_w_pt = (right - left).abs() as f64;
            let draw_h_pt = (top - bottom).abs() as f64;
            let area = (draw_w_pt * draw_h_pt).min(page_area);

            let mut meta: FPDF_IMAGEOBJ_METADATA = unsafe { std::mem::zeroed() };
            let got_meta = bindings.is_true(bindings.FPDFImageObj_GetImageMetadata(obj, page, &mut meta));
            let meta_dpi = if got_meta {
                meta.horizontal_dpi.max(meta.vertical_dpi)
            } else {
                0.0
            };
            let eff_dpi = if meta_dpi.is_finite() && meta_dpi > 0.0 {
                meta_dpi
            } else if draw_w_pt > 0.0 && draw_h_pt > 0.0 {
                ((px_w as f64) / (draw_w_pt / 72.0)).max((px_h as f64) / (draw_h_pt / 72.0)) as f32
            } else {
                0.0
            };
            if eff_dpi.is_finite() && eff_dpi > *max_scan_dpi {
                *max_scan_dpi = eff_dpi;
            }
            if got_meta && meta.bits_per_pixel == 1 {
                *mono1bit_area += area;
            } else {
                *cleanable_area += area;
                *max_scan_side = (*max_scan_side).max(px_w.max(px_h));
                let pixels = (px_w as u64).saturating_mul(px_h as u64);
                if pixels > *max_scan_pixels {
                    *max_scan_pixels = pixels;
                }
            }
        }
        FPDF_PAGEOBJ_TEXT => {
            *visible_text_ops = visible_text_ops.saturating_add(1);
            *has_overlay = true;
        }
        FPDF_PAGEOBJ_PATH => {
            *vector_paint_ops = vector_paint_ops.saturating_add(1);
            *has_overlay = true;
        }
        _ => {}
    }
}

fn inspect_via_pdfium_fallback(
    source: &DocSource,
    resource_dir: Option<&Path>,
) -> Vec<PrintScanPageClass> {
    let Some(pdfium) = bind_pdfium_for_scan(resource_dir) else {
        return Vec::new();
    };
    let bindings = pdfium.bindings();
    let raw_doc = match source {
        DocSource::Path(path) | DocSource::TempFile(path) => {
            let p = path.to_string_lossy();
            bindings.FPDF_LoadDocument(&p, None)
        }
        DocSource::InlineBytes(bytes) => bindings.FPDF_LoadMemDocument(bytes.as_slice(), None),
    };
    if raw_doc.is_null() {
        return Vec::new();
    }

    let page_count = bindings.FPDF_GetPageCount(raw_doc);
    let mut out = if page_count > 0 {
        Vec::with_capacity(page_count as usize)
    } else {
        Vec::new()
    };

    for page_idx in 0..page_count.max(0) {
        let page = bindings.FPDF_LoadPage(raw_doc, page_idx);
        if page.is_null() {
            continue;
        }
        let width_pt = bindings.FPDF_GetPageWidthF(page).max(1.0);
        let height_pt = bindings.FPDF_GetPageHeightF(page).max(1.0);
        let page_area = (width_pt as f64 * height_pt as f64).max(1.0);
        let mut cleanable_area = 0.0;
        let mut mono1bit_area = 0.0;
        let mut max_scan_pixels = 0u64;
        let mut max_scan_dpi = 0.0f32;
        let mut max_scan_side = 0u32;
        let mut visible_text_ops = 0u32;
        let mut vector_paint_ops = 0u32;
        let mut has_overlay = false;

        let obj_count = bindings.FPDFPage_CountObjects(page);
        for obj_idx in 0..obj_count.max(0) {
            let obj = bindings.FPDFPage_GetObject(page, obj_idx);
            walk_pdfium_obj_for_scan(
                bindings,
                page,
                obj,
                page_area,
                0,
                &mut cleanable_area,
                &mut mono1bit_area,
                &mut max_scan_pixels,
                &mut max_scan_dpi,
                &mut max_scan_side,
                &mut visible_text_ops,
                &mut vector_paint_ops,
                &mut has_overlay,
            );
        }

        let mut visible_text_chars = 0u32;
        let text_page = bindings.FPDFText_LoadPage(page);
        if !text_page.is_null() {
            let char_count = bindings.FPDFText_CountChars(text_page);
            for char_idx in 0..char_count.max(0) {
                let code = bindings.FPDFText_GetUnicode(text_page, char_idx);
                if code == 0 || code == 0xFFFE || code == 0xFFFF || (0xDC00..=0xDFFF).contains(&code)
                {
                    continue;
                }
                if (0xD800..=0xDBFF).contains(&code) {
                    visible_text_chars = visible_text_chars.saturating_add(1);
                    continue;
                }
                if let Some(ch) = char::from_u32(code) {
                    if !ch.is_whitespace() {
                        visible_text_chars = visible_text_chars.saturating_add(1);
                    }
                }
            }
            bindings.FPDFText_ClosePage(text_page);
        }

        bindings.FPDF_ClosePage(page);

        let cleanable_ratio = cleanable_area / page_area;
        let mono1bit_ratio = mono1bit_area / page_area;
        let has_large_vector_body = visible_text_chars >= 40 || vector_paint_ops > 20;
        let scaled_cleanable = cleanable_ratio >= SCAN_MIN_SCALED_COVERAGE_RATIO
            && max_scan_side >= SCAN_MIN_SCALED_PIXEL_SIDE
            && !has_large_vector_body;

        let kind = if cleanable_ratio >= SCAN_MIN_COVERAGE_RATIO || scaled_cleanable {
            PrintScanPageKind::CleanableScan
        } else if mono1bit_ratio >= SCAN_MIN_COVERAGE_RATIO {
            PrintScanPageKind::Monochrome1bit
        } else if (cleanable_area + mono1bit_area) / page_area >= SCAN_MIN_COVERAGE_RATIO {
            if cleanable_area > 0.0 {
                PrintScanPageKind::CleanableScan
            } else {
                PrintScanPageKind::Monochrome1bit
            }
        } else {
            PrintScanPageKind::Vector
        };

        out.push(PrintScanPageClass {
            page_number: (page_idx + 1) as u32,
            width_pt,
            height_pt,
            is_large_format: is_large_format_pt(width_pt, height_pt),
            kind,
            // Option B requires lopdf rewrite; always route fallback PDFs to Option A.
            xobject_cleanup_supported: false,
            has_visible_vector_overlay: has_overlay,
            max_scan_pixels: if kind == PrintScanPageKind::CleanableScan {
                max_scan_pixels
            } else {
                0
            },
            has_invisible_ocr_text: false,
            has_interactive_annots: false,
            max_scan_dpi: if matches!(
                kind,
                PrintScanPageKind::CleanableScan | PrintScanPageKind::Monochrome1bit
            ) {
                max_scan_dpi
            } else {
                0.0
            },
            visible_text_ops,
            visible_text_chars,
            vector_paint_ops,
        });
    }

    bindings.FPDF_CloseDocument(raw_doc);
    out
}

pub fn inspect_print_scan_pages_from_source(
    source: &DocSource,
    resource_dir: Option<&Path>,
) -> Vec<PrintScanPageClass> {
    match load_lopdf_headers_from_source(source) {
        Ok(doc) => classify_lopdf_doc(&doc).0,
        Err(_) => inspect_via_pdfium_fallback(source, resource_dir),
    }
}

pub fn inspect_print_scan_pages_from_bytes(
    bytes: &[u8],
    resource_dir: Option<&Path>,
) -> Vec<PrintScanPageClass> {
    match load_lopdf_headers_from_bytes(bytes) {
        Ok(doc) => classify_lopdf_doc(&doc).0,
        Err(_) => {
            let src = DocSource::InlineBytes(std::sync::Arc::new(bytes.to_vec()));
            inspect_via_pdfium_fallback(&src, resource_dir)
        }
    }
}

// =========================================================================
// REFINED HYBRID TRUE-BLACK PIXEL ALGORITHM
// =========================================================================

#[inline]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let denom = edge1 - edge0;
    if denom == 0.0 {
        return if x < edge0 { 0.0 } else { 1.0 };
    }
    let t = ((x - edge0) / denom).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline]
fn histogram_percentile(hist: &[u32], total: u32, pct: f32) -> u8 {
    if total == 0 || hist.is_empty() {
        return 255;
    }
    let target = ((total as f32) * pct).ceil().clamp(1.0, total as f32) as u32;
    let mut accum = 0u32;
    for (i, &count) in hist.iter().enumerate() {
        accum = accum.saturating_add(count);
        if accum >= target {
            return i.min(255) as u8;
        }
    }
    (hist.len() - 1).min(255) as u8
}

#[inline]
fn compute_neutral_weight(r: f32, g: f32, b: f32) -> (f32, f32, f32) {
    let luma = 0.299 * r + 0.587 * g + 0.114 * b;
    let max_c = r.max(g).max(b);
    let min_c = r.min(g).min(b);
    let chroma = max_c - min_c;
    // Floor denominator at 72.0 so low-chroma warm dark text (chroma <= 10) hits
    // w_neutral = 1.0 (exact RGB(0,0,0)), while dark navy/maroon logos remain colored.
    let sat = chroma / max_c.max(72.0);
    let w_neutral = (1.0 - smoothstep(10.0, 28.0, chroma)) * (1.0 - smoothstep(0.14, 0.30, sat));
    (luma, w_neutral, chroma)
}

struct TrueBlackParams {
    gain_r: f32,
    gain_g: f32,
    gain_b: f32,
    bp: f32,
    inv_span: f32,
}

fn estimate_true_black_params_with_reader<F>(
    width: u32,
    height: u32,
    read_rgb: F,
) -> Option<TrueBlackParams>
where
    F: Fn(usize, usize) -> (u8, u8, u8),
{
    let w = width as usize;
    let h = height as usize;
    if w == 0 || h == 0 {
        return None;
    }

    let use_inner = w >= 48 && h >= 48;
    let start_x = if use_inner { (w as f32 * 0.07).floor() as usize } else { 0 };
    let end_x = if use_inner { ((w as f32 * 0.93).ceil() as usize).min(w) } else { w };
    let start_y = if use_inner { (h as f32 * 0.07).floor() as usize } else { 0 };
    let end_y = if use_inner { ((h as f32 * 0.93).ceil() as usize).min(h) } else { h };
    let sample_w = end_x.saturating_sub(start_x).max(1);
    let sample_h = end_y.saturating_sub(start_y).max(1);
    let stride = (((sample_w * sample_h) as f64 / 25000.0).sqrt().floor() as usize).max(1);

    let mut bin_counts = [0u32; 4096];
    let mut bin_sum_r = [0u64; 4096];
    let mut bin_sum_g = [0u64; 4096];
    let mut bin_sum_b = [0u64; 4096];
    let mut total_samples = 0u32;

    let mut y = start_y;
    while y < end_y {
        let mut x = start_x;
        while x < end_x {
            let (r, g, b) = read_rgb(x, y);
            let b_idx = (((r >> 4) as usize) << 8) | (((g >> 4) as usize) << 4) | ((b >> 4) as usize);
            bin_counts[b_idx] += 1;
            bin_sum_r[b_idx] += r as u64;
            bin_sum_g[b_idx] += g as u64;
            bin_sum_b[b_idx] += b as u64;
            total_samples += 1;
            x += stride;
        }
        y += stride;
    }

    if total_samples == 0 {
        return None;
    }

    let mut peak_bin: Option<usize> = None;
    let mut peak_count = 0u32;
    let mut fallback_bin = 0usize;
    let mut fallback_count = 0u32;
    for i in 0..4096 {
        let c = bin_counts[i];
        if c == 0 {
            continue;
        }
        if c > fallback_count {
            fallback_count = c;
            fallback_bin = i;
        }
        let avg_r = bin_sum_r[i] as f32 / c as f32;
        let avg_g = bin_sum_g[i] as f32 / c as f32;
        let avg_b = bin_sum_b[i] as f32 / c as f32;
        let avg_luma = 0.299 * avg_r + 0.587 * avg_g + 0.114 * avg_b;
        if avg_luma >= 115.0 && c > peak_count {
            peak_count = c;
            peak_bin = Some(i);
        }
    }
    let chosen_bin = peak_bin.unwrap_or(fallback_bin);
    let peak_n = bin_counts[chosen_bin].max(1) as f32;
    let peak_r = bin_sum_r[chosen_bin] as f32 / peak_n;
    let peak_g = bin_sum_g[chosen_bin] as f32 / peak_n;
    let peak_b = bin_sum_b[chosen_bin] as f32 / peak_n;

    const CLUSTER_RADIUS_SQ: f32 = 56.0 * 56.0;
    let mut cluster_hist_r = [0u32; 256];
    let mut cluster_hist_g = [0u32; 256];
    let mut cluster_hist_b = [0u32; 256];
    let mut cluster_count = 0u32;

    y = start_y;
    while y < end_y {
        let mut x = start_x;
        while x < end_x {
            let (r, g, b) = read_rgb(x, y);
            let dr = r as f32 - peak_r;
            let dg = g as f32 - peak_g;
            let db = b as f32 - peak_b;
            if dr * dr + dg * dg + db * db <= CLUSTER_RADIUS_SQ {
                cluster_hist_r[r as usize] += 1;
                cluster_hist_g[g as usize] += 1;
                cluster_hist_b[b as usize] += 1;
                cluster_count += 1;
            }
            x += stride;
        }
        y += stride;
    }

    let cluster_ratio = cluster_count as f32 / total_samples as f32;
    let bg_r = if cluster_count > 0 {
        histogram_percentile(&cluster_hist_r, cluster_count, 0.90) as f32
    } else {
        peak_r
    };
    let bg_g = if cluster_count > 0 {
        histogram_percentile(&cluster_hist_g, cluster_count, 0.90) as f32
    } else {
        peak_g
    };
    let bg_b = if cluster_count > 0 {
        histogram_percentile(&cluster_hist_b, cluster_count, 0.90) as f32
    } else {
        peak_b
    };

    let bg_luma = 0.299 * bg_r + 0.587 * bg_g + 0.114 * bg_b;
    let bg_max = bg_r.max(bg_g).max(bg_b);
    let bg_min = bg_r.min(bg_g).min(bg_b);
    let bg_chroma = bg_max - bg_min;
    let bg_sat = if bg_max > 0.0 { bg_chroma / bg_max } else { 0.0 };

    // Photo guard (tolerates dense shaded forms & mild uneven lighting on bright white paper)
    let min_cluster_ratio = if bg_luma >= 180.0 { 0.42 } else { 0.55 };
    if cluster_ratio < min_cluster_ratio || bg_luma < 135.0 {
        return None;
    }

    let apply_wb = bg_chroma >= 6.0 && bg_sat <= 0.16 && bg_luma >= 165.0;
    let (gain_r, gain_g, gain_b) = if apply_wb {
        (
            255.0 / bg_r.clamp(165.0, 255.0),
            255.0 / bg_g.clamp(165.0, 255.0),
            255.0 / bg_b.clamp(165.0, 255.0),
        )
    } else {
        (1.0, 1.0, 1.0)
    };

    let eff_bg_luma = if apply_wb {
        0.299 * (bg_r * gain_r).min(255.0)
            + 0.587 * (bg_g * gain_g).min(255.0)
            + 0.114 * (bg_b * gain_b).min(255.0)
    } else {
        bg_luma
    };
    let wp = (eff_bg_luma - 10.0).clamp(228.0, 248.0);

    // Estimate dark neutral text core percentile (post-WB)
    let mut dark_hist = [0u32; 140];
    let mut dark_count = 0u32;
    y = start_y;
    while y < end_y {
        let mut x = start_x;
        while x < end_x {
            let (r, g, b) = read_rgb(x, y);
            let r1 = (r as f32 * gain_r).min(255.0);
            let g1 = (g as f32 * gain_g).min(255.0);
            let b1 = (b as f32 * gain_b).min(255.0);
            let (luma, w_neutral, _) = compute_neutral_weight(r1, g1, b1);
            if luma < 140.0 && w_neutral >= 0.5 {
                let bin = (luma.round() as usize).min(139);
                dark_hist[bin] += 1;
                dark_count += 1;
            }
            x += stride;
        }
        y += stride;
    }

    let dark_core_p08 = if dark_count >= 10 {
        histogram_percentile(&dark_hist, dark_count, 0.08) as f32
    } else {
        40.0
    };
    let bp = (dark_core_p08 + 20.0).clamp(60.0, 85.0);
    let inv_span = 1.0 / (wp - bp).max(1.0);

    Some(TrueBlackParams {
        gain_r,
        gain_g,
        gain_b,
        bp,
        inv_span,
    })
}

#[inline]
fn transform_rgb_pixel(r: u8, g: u8, b: u8, p: &TrueBlackParams) -> (u8, u8, u8) {
    let r1 = (r as f32 * p.gain_r).min(255.0);
    let g1 = (g as f32 * p.gain_g).min(255.0);
    let b1 = (b as f32 * p.gain_b).min(255.0);
    let (luma, w_neutral, _) = compute_neutral_weight(r1, g1, b1);
    let t = ((luma - p.bp) * p.inv_span).clamp(0.0, 1.0);
    let t_dark = t.powf(1.75);
    let w_toe = 1.0 - smoothstep(0.42, 0.72, t);
    let t_out = t + (t_dark - t) * w_toe;
    let luma_out = t_out * 255.0;

    if w_neutral >= 0.999 {
        let v = luma_out.round().clamp(0.0, 255.0) as u8;
        (v, v, v)
    } else if w_neutral > 0.001 {
        let out_r = (r1 + (luma_out - r1) * w_neutral).round().clamp(0.0, 255.0) as u8;
        let out_g = (g1 + (luma_out - g1) * w_neutral).round().clamp(0.0, 255.0) as u8;
        let out_b = (b1 + (luma_out - b1) * w_neutral).round().clamp(0.0, 255.0) as u8;
        (out_r, out_g, out_b)
    } else {
        (
            r1.round().clamp(0.0, 255.0) as u8,
            g1.round().clamp(0.0, 255.0) as u8,
            b1.round().clamp(0.0, 255.0) as u8,
        )
    }
}

pub fn apply_true_black_scan_pass_rgb(rgb: &mut [u8], width: u32, height: u32) -> bool {
    let w = width as usize;
    let h = height as usize;
    let expected = match w.checked_mul(h).and_then(|px| px.checked_mul(3)) {
        Some(n) if n > 0 && rgb.len() >= n => n,
        _ => return false,
    };
    let slice = &mut rgb[..expected];

    let Some(params) = estimate_true_black_params_with_reader(width, height, |x, y| {
        let i = (y * w + x) * 3;
        (slice[i], slice[i + 1], slice[i + 2])
    }) else {
        return false;
    };

    for px in slice.chunks_exact_mut(3) {
        let (r, g, b) = transform_rgb_pixel(px[0], px[1], px[2], &params);
        px[0] = r;
        px[1] = g;
        px[2] = b;
    }
    true
}

pub fn apply_true_black_scan_pass_bgra(
    bgra: &mut [u8],
    width: u32,
    height: u32,
    stride: usize,
) -> bool {
    let w = width as usize;
    let h = height as usize;
    let row_bytes = match w.checked_mul(4) {
        Some(rb) if rb > 0 && stride >= rb => rb,
        _ => return false,
    };
    if h == 0 || bgra.len() < (h - 1).saturating_mul(stride).saturating_add(row_bytes) {
        return false;
    }

    let Some(params) = estimate_true_black_params_with_reader(width, height, |x, y| {
        let i = y * stride + x * 4;
        (bgra[i + 2], bgra[i + 1], bgra[i])
    }) else {
        return false;
    };

    for y in 0..h {
        let start = y * stride;
        let row = &mut bgra[start..start + row_bytes];
        for px in row.chunks_exact_mut(4) {
            let (r, g, b) = transform_rgb_pixel(px[2], px[1], px[0], &params);
            px[0] = b;
            px[1] = g;
            px[2] = r;
            // Preserve px[3] alpha byte untouched.
        }
    }
    true
}

pub fn apply_true_black_scan_pass_gray(gray: &mut [u8], width: u32, height: u32) -> bool {
    let w = width as usize;
    let h = height as usize;
    let expected = match w.checked_mul(h) {
        Some(n) if n > 0 && gray.len() >= n => n,
        _ => return false,
    };
    let slice = &mut gray[..expected];

    let Some(params) = estimate_true_black_params_with_reader(width, height, |x, y| {
        let v = slice[y * w + x];
        (v, v, v)
    }) else {
        return false;
    };

    // Build a 256-entry LUT for ultra-fast 1-channel transform.
    let mut lut = [0u8; 256];
    for i in 0..256 {
        let (v, _, _) = transform_rgb_pixel(i as u8, i as u8, i as u8, &params);
        lut[i] = v;
    }
    for px in slice.iter_mut() {
        *px = lut[*px as usize];
    }
    true
}

// =========================================================================
// TIERED ROUTING PLANNER & IN-MEMORY OPTION B XOBJECT REWRITER
// =========================================================================

pub fn plan_true_black_routes(
    pages: &[PrintScanPageClass],
    print_as_image: bool,
    true_black_scanned_text: bool,
    true_black_include_blueprints: bool,
) -> Vec<TrueBlackPageRoute> {
    if !true_black_scanned_text {
        return vec![TrueBlackPageRoute::SkipVector; pages.len()];
    }

    let mut routes = Vec::with_capacity(pages.len());
    let mut opt_b_std = 0usize;
    let mut opt_b_bp = 0usize;

    for page in pages {
        if page.kind != PrintScanPageKind::CleanableScan
            || (page.is_large_format && !true_black_include_blueprints)
        {
            routes.push(TrueBlackPageRoute::SkipVector);
            continue;
        }

        let can_try_option_b = !print_as_image
            && page.xobject_cleanup_supported
            && page.has_visible_vector_overlay
            && page.max_scan_pixels <= MAX_OPTION_B_SCAN_PIXELS;

        if can_try_option_b {
            if !page.is_large_format && opt_b_std < MAX_OPTION_B_STANDARD_PAGES {
                opt_b_std += 1;
                routes.push(TrueBlackPageRoute::OptionBXObject);
                continue;
            }
            if page.is_large_format && opt_b_bp < MAX_OPTION_B_BLUEPRINT_PAGES {
                opt_b_bp += 1;
                routes.push(TrueBlackPageRoute::OptionBXObject);
                continue;
            }
        }

        routes.push(TrueBlackPageRoute::OptionABgraDib);
    }

    routes
}

fn paeth_predictor(a: u8, b: u8, c: u8) -> u8 {
    let a = a as i32;
    let b = b as i32;
    let c = c as i32;
    let p = a + b - c;
    let pa = (p - a).abs();
    let pb = (p - b).abs();
    let pc = (p - c).abs();
    if pa <= pb && pa <= pc {
        a as u8
    } else if pb <= pc {
        b as u8
    } else {
        c as u8
    }
}

fn undo_predictor(raw: Vec<u8>, parms: FlateDecodeParms, height: usize) -> Result<Vec<u8>, String> {
    let row_bytes = parms
        .columns
        .checked_mul(parms.colors)
        .ok_or_else(|| "Row byte size overflow".to_string())?;
    let expected = row_bytes
        .checked_mul(height)
        .ok_or_else(|| "Image byte size overflow".to_string())?;

    if parms.predictor == 1 {
        if raw.len() < expected {
            return Err("Decompressed stream shorter than expected".to_string());
        }
        let mut out = raw;
        out.truncate(expected);
        return Ok(out);
    }

    if parms.predictor == 2 {
        if raw.len() < expected {
            return Err("TIFF predictor stream shorter than expected".to_string());
        }
        let mut out = raw;
        out.truncate(expected);
        let bpp = parms.colors;
        for row in 0..height {
            let start = row * row_bytes;
            for i in bpp..row_bytes {
                let left = out[start + i - bpp];
                out[start + i] = out[start + i].wrapping_add(left);
            }
        }
        return Ok(out);
    }

    if (10..=15).contains(&parms.predictor) {
        let stride = row_bytes + 1;
        let expected_encoded = stride
            .checked_mul(height)
            .ok_or_else(|| "PNG predictor size overflow".to_string())?;
        if raw.len() < expected_encoded {
            return Err("PNG predictor stream shorter than expected".to_string());
        }
        let mut out = vec![0u8; expected];
        let bpp = parms.colors;
        for row in 0..height {
            let src_start = row * stride;
            let filter_type = raw[src_start];
            let src_row = &raw[src_start + 1..src_start + 1 + row_bytes];
            let dst_start = row * row_bytes;
            for i in 0..row_bytes {
                let x = src_row[i];
                let left = if i >= bpp {
                    out[dst_start + i - bpp]
                } else {
                    0
                };
                let up = if row > 0 {
                    out[(row - 1) * row_bytes + i]
                } else {
                    0
                };
                let up_left = if row > 0 && i >= bpp {
                    out[(row - 1) * row_bytes + i - bpp]
                } else {
                    0
                };
                out[dst_start + i] = match filter_type {
                    0 => x,
                    1 => x.wrapping_add(left),
                    2 => x.wrapping_add(up),
                    3 => x.wrapping_add(((left as u16 + up as u16) / 2) as u8),
                    4 => x.wrapping_add(paeth_predictor(left, up, up_left)),
                    _ => return Err(format!("Unsupported PNG filter type {filter_type}")),
                };
            }
        }
        return Ok(out);
    }

    Err(format!("Unsupported predictor {}", parms.predictor))
}

fn inflate_zlib(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut decoder = ZlibDecoder::new(data);
    let mut out = Vec::new();
    decoder
        .read_to_end(&mut out)
        .map_err(|e| format!("Zlib decompression failed: {e}"))?;
    Ok(out)
}

fn deflate_zlib_fast(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
    encoder
        .write_all(data)
        .map_err(|e| format!("Zlib compression write failed: {e}"))?;
    encoder
        .finish()
        .map_err(|e| format!("Zlib compression finish failed: {e}"))
}

fn decode_rewrite_and_reencode_xobject(
    doc: &Document,
    xobj_id: ObjectId,
) -> Result<Option<(u32, u32, usize, Vec<u8>)>, String> {
    let Some(Object::Stream(stream)) = doc.objects.get(&xobj_id) else {
        return Err("Missing Image XObject stream".into());
    };
    let width = stream
        .dict
        .get(b"Width")
        .ok()
        .and_then(|o| resolve_object(doc, o))
        .and_then(|o| o.as_i64().ok())
        .filter(|&v| v > 0 && v <= 65536)
        .ok_or_else(|| "Invalid Image XObject Width".to_string())? as u32;
    let height = stream
        .dict
        .get(b"Height")
        .ok()
        .and_then(|o| resolve_object(doc, o))
        .and_then(|o| o.as_i64().ok())
        .filter(|&v| v > 0 && v <= 65536)
        .ok_or_else(|| "Invalid Image XObject Height".to_string())? as u32;
    let channels = parse_supported_channels(doc, &stream.dict)
        .ok_or_else(|| "Unsupported Image XObject ColorSpace".to_string())?;
    let filter = parse_scan_filter(doc, &stream.dict);

    let (mut pixels, out_w, out_h) = match filter {
        ScanImageFilterKind::Dct => {
            let dyn_img = image::load_from_memory_with_format(&stream.content, ImageFormat::Jpeg)
                .map_err(|e| format!("JPEG decode failed: {e}"))?;
            let dw = dyn_img.width();
            let dh = dyn_img.height();
            if channels == 1 {
                (dyn_img.to_luma8().into_raw(), dw, dh)
            } else {
                (dyn_img.to_rgb8().into_raw(), dw, dh)
            }
        }
        ScanImageFilterKind::Flate => {
            let parms = parse_flate_decode_parms(doc, &stream.dict, channels, width as usize)
                .ok_or_else(|| "Unsupported Flate DecodeParms".to_string())?;
            let inflated = inflate_zlib(&stream.content)?;
            let raw = undo_predictor(inflated, parms, height as usize)?;
            (raw, width, height)
        }
        ScanImageFilterKind::Raw => {
            let expected = (width as usize)
                .checked_mul(height as usize)
                .and_then(|px| px.checked_mul(channels))
                .ok_or_else(|| "Raw image byte size overflow".to_string())?;
            if stream.content.len() < expected {
                return Err("Raw image stream shorter than expected".into());
            }
            (stream.content[..expected].to_vec(), width, height)
        }
        _ => return Err("Unsupported Image XObject filter for Option B".into()),
    };

    let modified = if channels == 1 {
        apply_true_black_scan_pass_gray(&mut pixels, out_w, out_h)
    } else {
        apply_true_black_scan_pass_rgb(&mut pixels, out_w, out_h)
    };

    if !modified {
        return Ok(None);
    }

    let flate_bytes = deflate_zlib_fast(&pixels)?;
    Ok(Some((out_w, out_h, channels, flate_bytes)))
}

pub fn rewrite_option_b_xobjects_in_memory(
    pdf_bytes: &[u8],
    routes: &[TrueBlackPageRoute],
) -> Result<(Vec<u8>, Vec<TrueBlackPageRoute>), String> {
    let mut doc = Document::load_mem(pdf_bytes)
        .map_err(|e| format!("Failed to load print PDF for Option B rewrite: {e}"))?;
    let (_classes, page_xobj_ids) = classify_lopdf_doc(&doc);
    let mut updated_routes = routes.to_vec();

    // Guard against shared Image XObjects referenced on any non-Option-B (e.g. SkipVector) page.
    let mut non_opt_b_ids: HashSet<ObjectId> = HashSet::new();
    for (idx, ids) in page_xobj_ids.iter().enumerate() {
        let route = updated_routes
            .get(idx)
            .copied()
            .unwrap_or(TrueBlackPageRoute::SkipVector);
        if route != TrueBlackPageRoute::OptionBXObject {
            for &id in ids {
                non_opt_b_ids.insert(id);
            }
        }
    }

    let mut processed_xobjs: HashMap<ObjectId, Result<Option<(u32, u32, usize, Vec<u8>)>, String>> =
        HashMap::new();
    let mut any_rewritten = false;

    for (idx, ids) in page_xobj_ids.iter().enumerate() {
        if updated_routes.get(idx).copied() != Some(TrueBlackPageRoute::OptionBXObject) {
            continue;
        }
        if ids.is_empty() || ids.iter().any(|id| non_opt_b_ids.contains(id)) {
            updated_routes[idx] = TrueBlackPageRoute::OptionABgraDib;
            continue;
        }

        let mut page_ok = true;
        let mut page_replacements: Vec<(ObjectId, u32, u32, usize, Vec<u8>)> = Vec::new();
        for &xobj_id in ids {
            if let Some(res) = processed_xobjs.get(&xobj_id) {
                if res.is_err() {
                    page_ok = false;
                    break;
                }
                continue;
            }
            let res = decode_rewrite_and_reencode_xobject(&doc, xobj_id);
            match &res {
                Ok(Some((w, h, ch, bytes))) => {
                    page_replacements.push((xobj_id, *w, *h, *ch, bytes.clone()));
                }
                Ok(None) => {}
                Err(_) => {
                    page_ok = false;
                }
            }
            processed_xobjs.insert(xobj_id, res);
            if !page_ok {
                break;
            }
        }

        if !page_ok {
            updated_routes[idx] = TrueBlackPageRoute::OptionABgraDib;
            continue;
        }

        for (xobj_id, new_w, new_h, channels, flate_bytes) in page_replacements {
            if let Some(Object::Stream(stream)) = doc.objects.get_mut(&xobj_id) {
                stream.dict.set("Width", Object::Integer(new_w as i64));
                stream.dict.set("Height", Object::Integer(new_h as i64));
                stream.dict.set(
                    "ColorSpace",
                    Object::Name(if channels == 1 {
                        b"DeviceGray".to_vec()
                    } else {
                        b"DeviceRGB".to_vec()
                    }),
                );
                stream.dict.set("BitsPerComponent", Object::Integer(8));
                stream
                    .dict
                    .set("Filter", Object::Name(b"FlateDecode".to_vec()));
                stream.dict.remove(b"DecodeParms");
                stream
                    .dict
                    .set("Length", Object::Integer(flate_bytes.len() as i64));
                stream.content = flate_bytes;
                any_rewritten = true;
            }
        }
    }

    if !any_rewritten {
        return Ok((pdf_bytes.to_vec(), updated_routes));
    }

    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|e| format!("Failed to serialize Option B rewritten print PDF: {e}"))?;
    Ok((out, updated_routes))
}

// =========================================================================
// TAURI COMMAND
// =========================================================================

#[tauri::command]
pub async fn desktop_inspect_print_scan_pages(
    app: tauri::AppHandle,
    state: State<'_, RenderEngineState>,
    doc_key: String,
    revision: u64,
) -> Result<Vec<PrintScanPageClass>, String> {
    if let Some(cached) = state.get_cached_print_scan(&doc_key, revision) {
        return Ok(cached);
    }

    let source = state.get_doc_source(&doc_key)?;
    let resource_dir = app.path().resource_dir().ok();

    let pages = tauri::async_runtime::spawn_blocking(move || {
        inspect_print_scan_pages_from_source(&source, resource_dir.as_deref())
    })
    .await
    .map_err(|e| format!("Print scan inspection task failed: {e}"))?;

    state.set_cached_print_scan(doc_key, revision, pages.clone());
    Ok(pages)
}

// =========================================================================
// UNIT TESTS
// =========================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Stream};

    fn make_page_class(
        page_number: u32,
        is_large_format: bool,
        kind: PrintScanPageKind,
        xobject_cleanup_supported: bool,
        has_visible_vector_overlay: bool,
        max_scan_pixels: u64,
    ) -> PrintScanPageClass {
        PrintScanPageClass {
            page_number,
            width_pt: if is_large_format { 1728.0 } else { 612.0 },
            height_pt: if is_large_format { 2592.0 } else { 792.0 },
            is_large_format,
            kind,
            xobject_cleanup_supported,
            has_visible_vector_overlay,
            max_scan_pixels,
            has_invisible_ocr_text: false,
            has_interactive_annots: false,
            max_scan_dpi: 0.0,
            visible_text_ops: 0,
            visible_text_chars: 0,
            vector_paint_ops: 0,
        }
    }

    #[test]
    fn warm_text_snaps_to_pure_black_while_dark_navy_and_maroon_stay_colored() {
        let w = 64u32;
        let h = 64u32;
        let mut rgb = vec![0u8; (w * h * 3) as usize];

        // Fill with warm scanned paper (245, 238, 224)
        for px in rgb.chunks_exact_mut(3) {
            px[0] = 245;
            px[1] = 238;
            px[2] = 224;
        }

        // Helper to set pixel
        let set_px = |buf: &mut [u8], x: u32, y: u32, r: u8, g: u8, b: u8| {
            let i = ((y * w + x) * 3) as usize;
            buf[i] = r;
            buf[i + 1] = g;
            buf[i + 2] = b;
        };

        // Warm-cast dark text block
        for y in 10..20 {
            for x in 10..25 {
                set_px(&mut rgb, x, y, 48, 42, 36);
            }
        }
        // Dark navy logo block (10, 26, 54)
        for y in 24..34 {
            for x in 10..22 {
                set_px(&mut rgb, x, y, 10, 26, 54);
            }
        }
        // Dark maroon logo block (36, 8, 10)
        for y in 24..34 {
            for x in 26..38 {
                set_px(&mut rgb, x, y, 36, 8, 10);
            }
        }

        // Mirror into BGRA buffer with alpha = 255
        let stride = (w as usize) * 4;
        let mut bgra = vec![0u8; stride * (h as usize)];
        for y in 0..h as usize {
            for x in 0..w as usize {
                let si = (y * (w as usize) + x) * 3;
                let di = y * stride + x * 4;
                bgra[di] = rgb[si + 2];
                bgra[di + 1] = rgb[si + 1];
                bgra[di + 2] = rgb[si];
                bgra[di + 3] = 255;
            }
        }

        assert!(apply_true_black_scan_pass_rgb(&mut rgb, w, h));
        assert!(apply_true_black_scan_pass_bgra(&mut bgra, w, h, stride));

        // Paper cleans to exact pure white
        assert_eq!(&rgb[0..3], &[255, 255, 255]);
        assert_eq!(&bgra[0..4], &[255, 255, 255, 255]);

        // Warm-cast dark text snaps to exact RGB(0,0,0)
        let ti = ((12 * w + 12) * 3) as usize;
        assert_eq!(&rgb[ti..ti + 3], &[0, 0, 0]);
        let tbi = (12 * w as usize + 12) * 4;
        assert_eq!(&bgra[tbi..tbi + 4], &[0, 0, 0, 255]);

        // Dark navy remains strongly blue (B - R preserved)
        let ni = ((28 * w + 14) * 3) as usize;
        assert!(rgb[ni + 2] > rgb[ni] + 25, "navy lost color: {:?}", &rgb[ni..ni + 3]);

        // Dark maroon remains strongly red (R - G preserved)
        let mi = ((28 * w + 30) * 3) as usize;
        assert!(rgb[mi] > rgb[mi + 1] + 20, "maroon lost color: {:?}", &rgb[mi..mi + 3]);
    }

    #[test]
    fn preserves_light_gray_table_shading_and_skips_photo_dominant_pages() {
        let w = 64u32;
        let h = 64u32;
        let mut rgb = vec![252u8; (w * h * 3) as usize];

        // Light gray table header fill (#D9D9D9 = 217)
        for y in 10..20 {
            for x in 10..50 {
                let i = ((y * w + x) * 3) as usize;
                rgb[i] = 217;
                rgb[i + 1] = 217;
                rgb[i + 2] = 217;
            }
        }
        // Dark text core so bp calibrates naturally
        for y in 30..36 {
            for x in 10..30 {
                let i = ((y * w + x) * 3) as usize;
                rgb[i] = 35;
                rgb[i + 1] = 35;
                rgb[i + 2] = 35;
            }
        }

        assert!(apply_true_black_scan_pass_rgb(&mut rgb, w, h));
        let si = ((15 * w + 25) * 3) as usize;
        assert_eq!(rgb[si], rgb[si + 1]);
        assert_eq!(rgb[si + 1], rgb[si + 2]);
        assert!(
            rgb[si] < 245,
            "light gray #D9D9D9 shading was wiped too close to white: {}",
            rgb[si]
        );

        // Photo-dominant gradient image must trigger photo guard and remain untouched
        let mut photo = vec![0u8; (w * h * 3) as usize];
        for y in 0..h {
            for x in 0..w {
                let i = ((y * w + x) * 3) as usize;
                photo[i] = ((x * 4) % 256) as u8;
                photo[i + 1] = ((y * 4) % 256) as u8;
                photo[i + 2] = (((x + y) * 2) % 256) as u8;
            }
        }
        let photo_orig = photo.clone();
        assert!(!apply_true_black_scan_pass_rgb(&mut photo, w, h));
        assert_eq!(photo, photo_orig);
    }

    #[test]
    fn tiered_routing_matrix_matches_policy() {
        let mut pages = vec![
            // 1: Pure vector -> SkipVector
            make_page_class(1, false, PrintScanPageKind::Vector, false, true, 0),
            // 2: 1-bit monochrome scan -> SkipVector
            make_page_class(2, false, PrintScanPageKind::Monochrome1bit, false, false, 0),
            // 3: Scan-only (no vector overlay) -> OptionABgraDib
            make_page_class(3, false, PrintScanPageKind::CleanableScan, true, false, 8_000_000),
            // 4: Cleanable scan with unsupported XObject -> OptionABgraDib
            make_page_class(4, false, PrintScanPageKind::CleanableScan, false, true, 8_000_000),
            // 5: Blueprint (>17.5") -> SkipVector when blueprints disabled, OptionB when enabled
            make_page_class(5, true, PrintScanPageKind::CleanableScan, true, true, 20_000_000),
            // 6: Huge blueprint (>100M px) -> OptionABgraDib even when blueprints enabled
            make_page_class(6, true, PrintScanPageKind::CleanableScan, true, true, 120_000_000),
        ];

        // 7..=22: 16 standard Option-B-eligible pages (first 15 -> OptionB, 16th -> OptionA)
        for p in 7..=22 {
            pages.push(make_page_class(
                p,
                false,
                PrintScanPageKind::CleanableScan,
                true,
                true,
                8_000_000,
            ));
        }

        // Blueprints OFF
        let r_off = plan_true_black_routes(&pages, false, true, false);
        assert_eq!(r_off[0], TrueBlackPageRoute::SkipVector);
        assert_eq!(r_off[1], TrueBlackPageRoute::SkipVector);
        assert_eq!(r_off[2], TrueBlackPageRoute::OptionABgraDib);
        assert_eq!(r_off[3], TrueBlackPageRoute::OptionABgraDib);
        assert_eq!(r_off[4], TrueBlackPageRoute::SkipVector);
        assert_eq!(r_off[5], TrueBlackPageRoute::SkipVector);
        for i in 6..21 {
            assert_eq!(r_off[i], TrueBlackPageRoute::OptionBXObject);
        }
        assert_eq!(r_off[21], TrueBlackPageRoute::OptionABgraDib);

        // Blueprints ON + 4 blueprints -> first 3 OptionB, 4th OptionA
        let r_on = plan_true_black_routes(&pages, false, true, true);
        assert_eq!(r_on[4], TrueBlackPageRoute::OptionBXObject);
        assert_eq!(r_on[5], TrueBlackPageRoute::OptionABgraDib);

        let bp_only: Vec<PrintScanPageClass> = (1..=4)
            .map(|p| {
                make_page_class(p, true, PrintScanPageKind::CleanableScan, true, true, 10_000_000)
            })
            .collect();
        let r_bp = plan_true_black_routes(&bp_only, false, true, true);
        assert_eq!(
            r_bp,
            vec![
                TrueBlackPageRoute::OptionBXObject,
                TrueBlackPageRoute::OptionBXObject,
                TrueBlackPageRoute::OptionBXObject,
                TrueBlackPageRoute::OptionABgraDib,
            ]
        );

        // print_as_image forces OptionA for all cleanable pages
        let r_img = plan_true_black_routes(&pages[..5], true, true, true);
        assert_eq!(r_img[0], TrueBlackPageRoute::SkipVector);
        assert_eq!(r_img[1], TrueBlackPageRoute::SkipVector);
        assert_eq!(r_img[2], TrueBlackPageRoute::OptionABgraDib);
        assert_eq!(r_img[3], TrueBlackPageRoute::OptionABgraDib);
        assert_eq!(r_img[4], TrueBlackPageRoute::OptionABgraDib);
    }

    #[test]
    fn lopdf_classifier_and_option_b_rewrite_handle_vector_1bit_ocr_and_marked_up_scans() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });

        // Helper to build an RGB scan image with warm paper + dark text
        let img_w = 800u32;
        let img_h = 64u32;
        let mut rgb_scan = vec![0u8; (img_w * img_h * 3) as usize];
        for px in rgb_scan.chunks_exact_mut(3) {
            px[0] = 244;
            px[1] = 238;
            px[2] = 226;
        }
        for y in 20..36 {
            for x in 100..220 {
                let i = ((y * img_w + x) * 3) as usize;
                rgb_scan[i] = 48;
                rgb_scan[i + 1] = 42;
                rgb_scan[i + 2] = 36;
            }
        }
        let raw_img_bytes = deflate_zlib_fast(&rgb_scan).unwrap();

        let ccitt_img_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 800,
                "Height" => 1000,
                "ColorSpace" => "DeviceGray",
                "BitsPerComponent" => 1,
                "Filter" => "CCITTFaxDecode",
            },
            vec![0u8; 32],
        ));
        let ocr_scan_img_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => img_w as i64,
                "Height" => img_h as i64,
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8,
                "Filter" => "FlateDecode",
            },
            raw_img_bytes.clone(),
        ));
        let markup_scan_img_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => img_w as i64,
                "Height" => img_h as i64,
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8,
                "Filter" => "FlateDecode",
            },
            raw_img_bytes,
        ));

        // Page 1: Pure vector text + line
        let c1 = doc.add_object(Stream::new(
            dictionary! {},
            b"BT /F1 12 Tf 72 700 Td (Hello Vector) Tj ET 0 0 m 100 100 l S".to_vec(),
        ));
        let p1 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! { "Font" => dictionary! { "F1" => font_id } },
            "Contents" => c1,
        });

        // Page 2: 1-bit CCITT full-page scan
        let c2 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 612 0 0 792 0 0 cm /Im1 Do Q".to_vec(),
        ));
        let p2 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "Im1" => ccitt_img_id } },
            "Contents" => c2,
        });

        // Page 3: OCR'd scan (3 Tr invisible text only -> hasVisibleVectorOverlay must be false)
        let c3 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 1 1 1 rg 0 0 612 792 re f Q q 612 0 0 792 0 0 cm /Im1 Do Q BT /F1 12 Tf 3 Tr 72 700 Td (Invisible OCR) Tj ET".to_vec(),
        ));
        let p3 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "Font" => dictionary! { "F1" => font_id },
                "XObject" => dictionary! { "Im1" => ocr_scan_img_id },
            },
            "Contents" => c3,
        });

        // Page 4: Marked-up scan (visible text Tr 0 -> Option B eligible)
        let c4 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 612 0 0 792 0 0 cm /Im1 Do Q BT /F1 12 Tf 0 Tr 72 700 Td (Markup) Tj ET".to_vec(),
        ));
        let p4 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "Font" => dictionary! { "F1" => font_id },
                "XObject" => dictionary! { "Im1" => markup_scan_img_id },
            },
            "Contents" => c4,
        });

        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![p1.into(), p2.into(), p3.into(), p4.into()],
                "Count" => 4,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);

        let mut pdf_bytes = Vec::new();
        doc.save_to(&mut pdf_bytes).unwrap();

        let classes = inspect_print_scan_pages_from_bytes(&pdf_bytes, None);
        assert_eq!(classes.len(), 4);

        assert_eq!(classes[0].kind, PrintScanPageKind::Vector);
        assert!(classes[0].has_visible_vector_overlay);
        assert!(!classes[0].has_invisible_ocr_text);
        assert!(!classes[0].has_interactive_annots);
        assert_eq!(classes[0].max_scan_dpi, 0.0);

        assert_eq!(classes[1].kind, PrintScanPageKind::Monochrome1bit);
        assert!(!classes[1].xobject_cleanup_supported);
        assert!(!classes[1].has_invisible_ocr_text);
        assert!(!classes[1].has_interactive_annots);
        let expected_p2_dpi = (800.0f32 / (612.0f32 / 72.0f32)).max(1000.0f32 / (792.0f32 / 72.0f32));
        assert!(
            (classes[1].max_scan_dpi - expected_p2_dpi).abs() < 0.1,
            "expected ~{expected_p2_dpi} dpi, got {}",
            classes[1].max_scan_dpi
        );

        assert_eq!(classes[2].kind, PrintScanPageKind::CleanableScan);
        assert!(classes[2].xobject_cleanup_supported);
        assert!(classes[2].has_invisible_ocr_text);
        assert!(!classes[2].has_interactive_annots);
        assert!(
            !classes[2].has_visible_vector_overlay,
            "3 Tr OCR text and white bg fill must not trigger visible vector overlay"
        );
        let expected_p3_dpi = 800.0f32 / (612.0f32 / 72.0f32);
        assert!(
            (classes[2].max_scan_dpi - expected_p3_dpi).abs() < 0.1,
            "expected ~{expected_p3_dpi} dpi, got {}",
            classes[2].max_scan_dpi
        );

        assert_eq!(classes[3].kind, PrintScanPageKind::CleanableScan);
        assert!(classes[3].xobject_cleanup_supported);
        assert!(classes[3].has_visible_vector_overlay);
        assert!(!classes[3].has_invisible_ocr_text);
        assert!(!classes[3].has_interactive_annots);

        let routes = plan_true_black_routes(&classes, false, true, false);
        assert_eq!(
            routes,
            vec![
                TrueBlackPageRoute::SkipVector,
                TrueBlackPageRoute::SkipVector,
                TrueBlackPageRoute::OptionABgraDib,
                TrueBlackPageRoute::OptionBXObject,
            ]
        );

        let (rewritten, next_routes) =
            rewrite_option_b_xobjects_in_memory(&pdf_bytes, &routes).unwrap();
        assert_eq!(next_routes, routes);

        // Verify page 4's XObject was rewritten to pure black/white while page 3's was untouched
        let reloaded = Document::load_mem(&rewritten).unwrap();
        let ocr_stream = reloaded.get_object(ocr_scan_img_id).unwrap().as_stream().unwrap();
        let ocr_px = inflate_zlib(&ocr_stream.content).unwrap();
        assert_eq!(&ocr_px[0..3], &[244, 238, 226]);

        let markup_stream = reloaded
            .get_object(markup_scan_img_id)
            .unwrap()
            .as_stream()
            .unwrap();
        assert_eq!(
            markup_stream.dict.get(b"Filter").unwrap().as_name().unwrap(),
            b"FlateDecode"
        );
        let markup_px = inflate_zlib(&markup_stream.content).unwrap();
        assert_eq!(&markup_px[0..3], &[255, 255, 255]);
        let ti = ((25 * img_w + 150) * 3) as usize;
        assert_eq!(&markup_px[ti..ti + 3], &[0, 0, 0]);
    }

    #[test]
    fn lopdf_classifier_detects_interactive_annots_and_300_dpi_and_camel_case_json() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });

        // Header-only 300 DPI US Letter image (2550x3300 drawn at 612x792 pt)
        let img_300dpi_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 2550,
                "Height" => 3300,
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8,
                "Filter" => "DCTDecode",
            },
            vec![0u8; 16],
        ));

        let link_annot_id = doc.add_object(dictionary! {
            "Type" => "Annot",
            "Subtype" => "Link",
            "Rect" => vec![72.into(), 700.into(), 200.into(), 720.into()],
        });
        let widget_annot_id = doc.add_object(dictionary! {
            "Type" => "Annot",
            "Subtype" => "Widget",
            "FT" => "Tx",
            "F" => 0,
            "Rect" => vec![72.into(), 650.into(), 220.into(), 670.into()],
        });

        // Page 1: 300 DPI cleanable scan + /Link annotation
        let c1 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 612 0 0 792 0 0 cm /Im1 Do Q".to_vec(),
        ));
        let p1 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "Im1" => img_300dpi_id } },
            "Contents" => c1,
            "Annots" => vec![link_annot_id.into()],
        });

        // Page 2: 300 DPI cleanable scan + non-printing /Widget annotation (F = 0)
        let c2 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 612 0 0 792 0 0 cm /Im1 Do Q".to_vec(),
        ));
        let p2 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "Im1" => img_300dpi_id } },
            "Contents" => c2,
            "Annots" => vec![widget_annot_id.into()],
        });

        // Page 3: 300 DPI cleanable scan + 3 Tr invisible OCR text only
        let c3 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 612 0 0 792 0 0 cm /Im1 Do Q BT /F1 12 Tf 3 Tr 72 700 Td (OCR) Tj ET".to_vec(),
        ));
        let p3 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "Font" => dictionary! { "F1" => font_id },
                "XObject" => dictionary! { "Im1" => img_300dpi_id },
            },
            "Contents" => c3,
        });

        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![p1.into(), p2.into(), p3.into()],
                "Count" => 3,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);

        let mut pdf_bytes = Vec::new();
        doc.save_to(&mut pdf_bytes).unwrap();

        let classes = inspect_print_scan_pages_from_bytes(&pdf_bytes, None);
        assert_eq!(classes.len(), 3);

        // Page 1: /Link sets has_interactive_annots without affecting has_visible_vector_overlay
        assert_eq!(classes[0].kind, PrintScanPageKind::CleanableScan);
        assert!(classes[0].has_interactive_annots);
        assert!(!classes[0].has_visible_vector_overlay);
        assert!(!classes[0].has_invisible_ocr_text);
        assert!(
            (classes[0].max_scan_dpi - 300.0).abs() < 0.1,
            "expected ~300.0 dpi, got {}",
            classes[0].max_scan_dpi
        );

        // Page 2: non-printing /Widget (F = 0) sets has_interactive_annots without affecting has_visible_vector_overlay
        assert_eq!(classes[1].kind, PrintScanPageKind::CleanableScan);
        assert!(classes[1].has_interactive_annots);
        assert!(!classes[1].has_visible_vector_overlay);
        assert!(!classes[1].has_invisible_ocr_text);
        assert!((classes[1].max_scan_dpi - 300.0).abs() < 0.1);

        // Page 3: 3 Tr sets has_invisible_ocr_text without affecting has_visible_vector_overlay
        assert_eq!(classes[2].kind, PrintScanPageKind::CleanableScan);
        assert!(classes[2].has_invisible_ocr_text);
        assert!(!classes[2].has_visible_vector_overlay);
        assert!(!classes[2].has_interactive_annots);
        assert!((classes[2].max_scan_dpi - 300.0).abs() < 0.1);

        // Verify camelCase JSON serialization keys
        let json = serde_json::to_value(&classes[0]).unwrap();
        assert_eq!(json.get("hasInvisibleOcrText"), Some(&serde_json::Value::Bool(false)));
        assert_eq!(json.get("hasInteractiveAnnots"), Some(&serde_json::Value::Bool(true)));
        let dpi_json = json.get("maxScanDpi").and_then(|v| v.as_f64()).unwrap();
        assert!((dpi_json - 300.0).abs() < 0.1);
    }

    #[test]
    fn lopdf_classifier_handles_1bit_dpi_mrc_masks_and_mixed_strips() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();

        let ccitt_300_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 2550,
                "Height" => 3300,
                "ColorSpace" => "DeviceGray",
                "BitsPerComponent" => 1,
                "Filter" => "CCITTFaxDecode",
            },
            vec![0u8; 16],
        ));

        let bg_100_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 850,
                "Height" => 1100,
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8,
                "Filter" => "DCTDecode",
            },
            vec![0u8; 16],
        ));

        let image_mask_300_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "ImageMask" => true,
                "Width" => 2550,
                "Height" => 3300,
                "BitsPerComponent" => 1,
                "Filter" => "JBIG2Decode",
            },
            vec![0u8; 16],
        ));

        let smask_300_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 2550,
                "Height" => 3300,
                "ColorSpace" => "DeviceGray",
                "BitsPerComponent" => 8,
                "Filter" => "FlateDecode",
            },
            vec![0u8; 16],
        ));

        // 75 DPI base image (637x825 drawn at 612x792 pt) paired with 300 DPI /SMask
        let fg_75_with_smask_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 637,
                "Height" => 825,
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8,
                "Filter" => "DCTDecode",
                "SMask" => smask_300_id,
            },
            vec![0u8; 16],
        ));

        // 40% height strips on US Letter (316.8 pt of 792 pt) at 300 DPI
        let color_strip_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 2550,
                "Height" => 1320,
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8,
                "Filter" => "DCTDecode",
            },
            vec![0u8; 16],
        ));
        let mono_strip_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 2550,
                "Height" => 1320,
                "ColorSpace" => "DeviceGray",
                "BitsPerComponent" => 1,
                "Filter" => "CCITTFaxDecode",
            },
            vec![0u8; 16],
        ));

        // Page 1: 300 DPI 1-bit CCITT scan
        let c1 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 612 0 0 792 0 0 cm /Im1 Do Q".to_vec(),
        ));
        let p1 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "Im1" => ccitt_300_id } },
            "Contents" => c1,
        });

        // Page 2: MRC 100 DPI RGB JPEG background + 300 DPI 1-bit /ImageMask true
        let c2 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 612 0 0 792 0 0 cm /Bg Do Q q 612 0 0 792 0 0 cm /Mk Do Q".to_vec(),
        ));
        let p2 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "XObject" => dictionary! {
                    "Bg" => bg_100_id,
                    "Mk" => image_mask_300_id,
                }
            },
            "Contents" => c2,
        });

        // Page 3: MRC 75 DPI RGB base + 300 DPI /SMask stream
        let c3 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 612 0 0 792 0 0 cm /Fg Do Q".to_vec(),
        ));
        let p3 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "Fg" => fg_75_with_smask_id } },
            "Contents" => c3,
        });

        // Page 4: Mixed-strip scan (40% 300 DPI color + 40% 300 DPI 1-bit CCITT)
        let c4 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 612 0 0 316.8 0 0 cm /CStrip Do Q q 612 0 0 316.8 0 316.8 cm /MStrip Do Q".to_vec(),
        ));
        let p4 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "XObject" => dictionary! {
                    "CStrip" => color_strip_id,
                    "MStrip" => mono_strip_id,
                }
            },
            "Contents" => c4,
        });

        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![p1.into(), p2.into(), p3.into(), p4.into()],
                "Count" => 4,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);

        let mut pdf_bytes = Vec::new();
        doc.save_to(&mut pdf_bytes).unwrap();

        let classes = inspect_print_scan_pages_from_bytes(&pdf_bytes, None);
        assert_eq!(classes.len(), 4);

        // (a) 1-bit scan reports true max_scan_dpi
        assert_eq!(classes[0].kind, PrintScanPageKind::Monochrome1bit);
        assert!(!classes[0].xobject_cleanup_supported);
        assert!(
            (classes[0].max_scan_dpi - 300.0).abs() < 0.1,
            "expected ~300.0 dpi for 1-bit scan, got {}",
            classes[0].max_scan_dpi
        );

        // (b1) MRC 100 DPI background + 300 DPI /ImageMask true reports ~300 DPI
        assert_eq!(classes[1].kind, PrintScanPageKind::CleanableScan);
        assert!(
            (classes[1].max_scan_dpi - 300.0).abs() < 0.1,
            "expected ~300.0 dpi for MRC /ImageMask scan, got {}",
            classes[1].max_scan_dpi
        );

        // (b2) MRC 75 DPI base + 300 DPI /SMask reports ~300 DPI and keeps Option B disabled
        assert_eq!(classes[2].kind, PrintScanPageKind::CleanableScan);
        assert!(!classes[2].xobject_cleanup_supported);
        assert!(
            (classes[2].max_scan_dpi - 300.0).abs() < 0.1,
            "expected ~300.0 dpi for MRC /SMask scan, got {}",
            classes[2].max_scan_dpi
        );

        // (c) 40% color strip + 40% 1-bit strip classifies as CleanableScan with Option B disabled
        assert_eq!(classes[3].kind, PrintScanPageKind::CleanableScan);
        assert!(!classes[3].xobject_cleanup_supported);
        assert!(
            (classes[3].max_scan_dpi - 300.0).abs() < 0.1,
            "expected ~300.0 dpi for mixed-strip scan, got {}",
            classes[3].max_scan_dpi
        );
    }

    #[test]
    fn lopdf_classifier_reports_text_vector_counts_and_ignores_benign_scanner_artifacts() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });

        let ccitt_300_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 2550,
                "Height" => 3300,
                "ColorSpace" => "DeviceGray",
                "BitsPerComponent" => 1,
                "Filter" => "CCITTFaxDecode",
            },
            vec![0u8; 16],
        ));
        let rgb_300_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 2550,
                "Height" => 3300,
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8,
                "Filter" => "DCTDecode",
            },
            vec![0u8; 16],
        ));

        // Page 1: Digital/hybrid page (300 DPI 1-bit CCITT bg + >= 40 visible chars + 1 vector line)
        let c1 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 612 0 0 792 0 0 cm /Im1 Do Q BT /F1 12 Tf 0 Tr 72 700 Td (This is a digital hybrid document containing plenty of embedded text.) Tj ET 72 680 m 540 680 l S".to_vec(),
        ));
        let p1 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "Font" => dictionary! { "F1" => font_id },
                "XObject" => dictionary! { "Im1" => ccitt_300_id },
            },
            "Contents" => c1,
        });

        // Page 2: Scan page with short Bates stamp ("BATES-00142" = 11 chars)
        let c2 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 612 0 0 792 0 0 cm /Im1 Do Q BT /F1 10 Tf 0 Tr 480 24 Td (BATES-00142) Tj ET".to_vec(),
        ));
        let p2 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "Font" => dictionary! { "F1" => font_id },
                "XObject" => dictionary! { "Im1" => rgb_300_id },
            },
            "Contents" => c2,
        });

        // Page 3: Pure scan with benign scanner artifacts (`re h f`, CMYK `0 0 0 0 scn` quad, `<0020> Tj`)
        let c3 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 1 1 1 rg 0 0 612 792 re h f Q q 0 0 0 0 scn 0 0 m 612 0 l 612 792 l 0 792 l h f Q q 612 0 0 792 0 0 cm /Im1 Do Q BT /F1 12 Tf 0 Tr 72 700 Td <0020> Tj ET".to_vec(),
        ));
        let p3 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "Font" => dictionary! { "F1" => font_id },
                "XObject" => dictionary! { "Im1" => rgb_300_id },
            },
            "Contents" => c3,
        });

        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![p1.into(), p2.into(), p3.into()],
                "Count" => 3,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);

        let mut pdf_bytes = Vec::new();
        doc.save_to(&mut pdf_bytes).unwrap();

        let classes = inspect_print_scan_pages_from_bytes(&pdf_bytes, None);
        assert_eq!(classes.len(), 3);

        // Page 1: Digital/hybrid page
        assert_eq!(classes[0].kind, PrintScanPageKind::Monochrome1bit);
        assert!(classes[0].has_visible_vector_overlay);
        assert!(classes[0].visible_text_ops >= 1);
        assert!(
            classes[0].visible_text_chars >= 40,
            "expected >= 40 visible chars, got {}",
            classes[0].visible_text_chars
        );
        assert_eq!(classes[0].vector_paint_ops, 1);

        // Page 2: Bates-stamped scan keeps strict has_visible_vector_overlay for Print Studio
        assert_eq!(classes[1].kind, PrintScanPageKind::CleanableScan);
        assert!(classes[1].has_visible_vector_overlay);
        assert_eq!(classes[1].visible_text_ops, 1);
        assert_eq!(classes[1].visible_text_chars, 11);
        assert_eq!(classes[1].vector_paint_ops, 0);

        // Page 3: Benign scanner artifacts produce zero vector/text overlay counts
        assert_eq!(classes[2].kind, PrintScanPageKind::CleanableScan);
        assert!(!classes[2].has_visible_vector_overlay);
        assert!(!classes[2].has_invisible_ocr_text);
        assert_eq!(classes[2].vector_paint_ops, 0);
        assert_eq!(classes[2].visible_text_ops, 0);
        assert_eq!(classes[2].visible_text_chars, 0);

        // Verify camelCase JSON serialization keys
        let json = serde_json::to_value(&classes[1]).unwrap();
        assert_eq!(json.get("visibleTextOps"), Some(&serde_json::Value::from(1)));
        assert_eq!(json.get("visibleTextChars"), Some(&serde_json::Value::from(11)));
        assert_eq!(json.get("vectorPaintOps"), Some(&serde_json::Value::from(0)));
    }

    #[test]
    fn localized_mid_dark_toe_darkens_thin_lines_without_crushing_shading() {
        let w = 100u32;
        let h = 100u32;
        let mut rgb = vec![255u8; (w * h * 3) as usize];

        let set_px = |buf: &mut [u8], x: u32, y: u32, v: u8| {
            let i = ((y * w + x) * 3) as usize;
            buf[i] = v;
            buf[i + 1] = v;
            buf[i + 2] = v;
        };

        // Dark text core at luma 35 (enough pixels so p08 ~= 35 -> bp = 60)
        for y in 15..25 {
            for x in 15..55 {
                set_px(&mut rgb, x, y, 35);
            }
        }
        // Tiny dark barcode/block at luma 5 (< 8% of dark pixels; must not drag bp down)
        for y in 15..18 {
            for x in 60..66 {
                set_px(&mut rgb, x, y, 5);
            }
        }
        // Thin neutral gray lines (luma 100, 120, 140)
        for x in 15..80 {
            set_px(&mut rgb, x, 40, 100);
            set_px(&mut rgb, x, 45, 120);
            set_px(&mut rgb, x, 50, 140);
        }
        // #D9D9D9 table header fill (luma 217)
        for y in 60..70 {
            for x in 15..80 {
                set_px(&mut rgb, x, y, 217);
            }
        }

        assert!(apply_true_black_scan_pass_rgb(&mut rgb, w, h));

        let px_at = |x: u32, y: u32| rgb[((y * w + x) * 3) as usize];
        let out_100 = px_at(30, 40);
        let out_120 = px_at(30, 45);
        let out_140 = px_at(30, 50);
        let out_217 = px_at(30, 65);

        assert!(
            out_100 <= 25,
            "expected luma 100 thin line <= 25, got {out_100}"
        );
        assert!(
            out_120 <= 45,
            "expected luma 120 thin line <= 45, got {out_120}"
        );
        assert!(
            out_140 <= 70,
            "expected luma 140 thin line <= 70, got {out_140}"
        );
        assert!(
            (out_217 as i32 - 217).abs() <= 3,
            "expected #D9D9D9 (217) to stay within +-3, got {out_217}"
        );
    }

    #[test]
    fn photo_guard_tolerates_dense_white_form_and_skips_dark_photo() {
        let w = 100u32;
        let h = 100u32;

        // Dense white-paper form (~48% white paper inside inner 86% crop, rest dark/shaded blocks)
        let mut form = vec![248u8; (w * h * 3) as usize];
        for y in 0..h {
            for x in 0..w {
                if y >= 10 && y < 48 {
                    let i = ((y * w + x) * 3) as usize;
                    form[i] = 175;
                    form[i + 1] = 175;
                    form[i + 2] = 175;
                } else if y >= 48 && y < 56 {
                    let i = ((y * w + x) * 3) as usize;
                    form[i] = 40;
                    form[i + 1] = 40;
                    form[i + 2] = 40;
                }
            }
        }
        assert!(
            apply_true_black_scan_pass_rgb(&mut form, w, h),
            "dense white-paper form should pass photo guard"
        );

        // Dark-background photo (bg_luma < 135) must remain skipped
        let mut dark_photo = vec![90u8; (w * h * 3) as usize];
        for y in 20..40 {
            for x in 20..40 {
                let i = ((y * w + x) * 3) as usize;
                dark_photo[i] = 20;
                dark_photo[i + 1] = 25;
                dark_photo[i + 2] = 30;
            }
        }
        let orig = dark_photo.clone();
        assert!(!apply_true_black_scan_pass_rgb(&mut dark_photo, w, h));
        assert_eq!(dark_photo, orig);
    }

    #[test]
    fn lopdf_classifier_handles_cmyk_4bit_indexed_tiled_and_scaled_scans() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });

        let cmyk_img_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 1200,
                "Height" => 1500,
                "ColorSpace" => "DeviceCMYK",
                "BitsPerComponent" => 8,
                "Filter" => "DCTDecode",
            },
            vec![0u8; 16],
        ));
        let gray4_img_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 1200,
                "Height" => 1500,
                "ColorSpace" => "DeviceGray",
                "BitsPerComponent" => 4,
                "Filter" => "FlateDecode",
            },
            vec![0u8; 16],
        ));
        let indexed_img_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 1200,
                "Height" => 1500,
                "ColorSpace" => vec![
                    Object::Name(b"Indexed".to_vec()),
                    Object::Name(b"DeviceRGB".to_vec()),
                    Object::Integer(15),
                    Object::String(vec![0u8; 48], lopdf::StringFormat::Hexadecimal),
                ],
                "BitsPerComponent" => 8,
                "Filter" => "FlateDecode",
            },
            vec![0u8; 16],
        ));
        let tile_512_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 512,
                "Height" => 512,
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8,
                "Filter" => "DCTDecode",
            },
            vec![0u8; 16],
        ));
        let scaled_rgb_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 1200,
                "Height" => 1500,
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8,
                "Filter" => "DCTDecode",
            },
            vec![0u8; 16],
        ));
        let small_logo_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 500,
                "Height" => 500,
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8,
                "Filter" => "DCTDecode",
            },
            vec![0u8; 16],
        ));

        // Page 1: Full-page DeviceCMYK 8-bit DCT scan
        let c1 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 612 0 0 792 0 0 cm /Im1 Do Q".to_vec(),
        ));
        let p1 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "Im1" => cmyk_img_id } },
            "Contents" => c1,
        });

        // Page 2: Full-page DeviceGray 4-bit Flate scan
        let c2 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 612 0 0 792 0 0 cm /Im1 Do Q".to_vec(),
        ));
        let p2 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "Im1" => gray4_img_id } },
            "Contents" => c2,
        });

        // Page 3: Full-page Indexed 8-bit scan
        let c3 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 612 0 0 792 0 0 cm /Im1 Do Q".to_vec(),
        ));
        let p3 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "Im1" => indexed_img_id } },
            "Contents" => c3,
        });

        // Page 4: Tiled 2x3 grid of 512x512 RGB JPEG tiles covering 100% of Letter page
        let c4 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 306 0 0 264 0 0 cm /T Do Q \
              q 306 0 0 264 306 0 cm /T Do Q \
              q 306 0 0 264 0 264 cm /T Do Q \
              q 306 0 0 264 306 264 cm /T Do Q \
              q 306 0 0 264 0 528 cm /T Do Q \
              q 306 0 0 264 306 528 cm /T Do Q"
                .to_vec(),
        ));
        let p4 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "T" => tile_512_id } },
            "Contents" => c4,
        });

        // Page 5: Scaled-down imposed scan (~30% coverage, 1200x1500 px + 8 bleed-mark lines, no vector body)
        let c5 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 330 0 0 440 141 176 cm /Im1 Do Q \
              130 176 m 141 176 l S 141 165 m 141 176 l S \
              471 176 m 482 176 l S 471 165 m 471 176 l S \
              130 616 m 141 616 l S 141 616 m 141 627 l S \
              471 616 m 482 616 l S 471 616 m 471 627 l S"
                .to_vec(),
        ));
        let p5 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "Im1" => scaled_rgb_id } },
            "Contents" => c5,
        });

        // Page 6: Digital vector page (>= 40 visible chars + 30% embedded photo)
        let c6 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 330 0 0 440 141 176 cm /Im1 Do Q \
              BT /F1 12 Tf 0 Tr 72 700 Td (This is a digital brochure page with plenty of native vector text content.) Tj ET"
                .to_vec(),
        ));
        let p6 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "Font" => dictionary! { "F1" => font_id },
                "XObject" => dictionary! { "Im1" => scaled_rgb_id },
            },
            "Contents" => c6,
        });

        // Page 7: Small 500x500 logo covering < 10% of page
        let c7 = doc.add_object(Stream::new(
            dictionary! {},
            b"q 180 0 0 180 72 580 cm /Logo Do Q".to_vec(),
        ));
        let p7 = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "Logo" => small_logo_id } },
            "Contents" => c7,
        });

        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![
                    p1.into(),
                    p2.into(),
                    p3.into(),
                    p4.into(),
                    p5.into(),
                    p6.into(),
                    p7.into(),
                ],
                "Count" => 7,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);

        let mut pdf_bytes = Vec::new();
        doc.save_to(&mut pdf_bytes).unwrap();

        let classes = inspect_print_scan_pages_from_bytes(&pdf_bytes, None);
        assert_eq!(classes.len(), 7);

        for i in 0..4 {
            assert_eq!(
                classes[i].kind,
                PrintScanPageKind::CleanableScan,
                "page {} should be CleanableScan",
                i + 1
            );
            assert!(
                !classes[i].xobject_cleanup_supported,
                "page {} should force Option A (xobject_cleanup_supported = false)",
                i + 1
            );
        }

        assert_eq!(classes[4].kind, PrintScanPageKind::CleanableScan);
        assert_eq!(classes[5].kind, PrintScanPageKind::Vector);
        assert_eq!(classes[6].kind, PrintScanPageKind::Vector);

        let routes = plan_true_black_routes(&classes, false, true, false);
        for i in 0..4 {
            assert_eq!(
                routes[i],
                TrueBlackPageRoute::OptionABgraDib,
                "page {} should route to OptionABgraDib",
                i + 1
            );
        }
    }
}
