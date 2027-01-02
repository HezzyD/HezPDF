use pdfium_render::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::ffi::c_void;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::os::raw::{c_char, c_double, c_float, c_int, c_uint, c_ulong, c_ushort};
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
        #[serde(default)]
        printing: bool,
    },
    #[serde(rename = "FlattenNativeAnnotsForPrint")]
    FlattenNativeAnnotsForPrint,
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
    #[serde(rename = "FlatEditInspectPage", rename_all = "camelCase")]
    FlatEditInspectPage {
        doc_key: String,
        revision: u32,
        page_index: u32,
    },
    #[serde(rename = "FlatEditTransformObjects", rename_all = "camelCase")]
    FlatEditTransformObjects {
        doc_key: String,
        revision: u32,
        page_index: u32,
        ops: Vec<FlatObjectTransformOp>,
        #[serde(default)]
        output_path: Option<String>,
    },
    #[serde(rename = "FlatEditDeleteObjects", rename_all = "camelCase")]
    FlatEditDeleteObjects {
        doc_key: String,
        revision: u32,
        page_index: u32,
        object_paths: Vec<Vec<usize>>,
        #[serde(default)]
        output_path: Option<String>,
    },
    #[serde(rename = "FlatEditInspectFont", rename_all = "camelCase")]
    FlatEditInspectFont {
        doc_key: String,
        revision: u32,
        page_index: u32,
        object_path: Vec<usize>,
    },
    #[serde(rename = "FlatEditExtractEmbeddedFont", rename_all = "camelCase")]
    FlatEditExtractEmbeddedFont {
        doc_key: String,
        revision: u32,
        page_index: u32,
        object_path: Vec<usize>,
    },
    #[serde(rename = "FlatEditUpdateTextLine", rename_all = "camelCase")]
    FlatEditUpdateTextLine {
        doc_key: String,
        revision: u32,
        page_index: u32,
        object_paths: Vec<Vec<usize>>,
        new_text: String,
        align: String,
        try_in_place_fast_path: bool,
        runs: Vec<FlatTextRunSpec>,
        #[serde(default)]
        font_size_pt_override: Option<f32>,
        #[serde(default)]
        fill_color_rgba: Option<[u32; 4]>,
        #[serde(default)]
        letter_spacing_pt: Option<f32>,
        #[serde(default)]
        replacement_char_widths_em: HashMap<char, f32>,
        #[serde(default)]
        original_char_widths_em: HashMap<char, f32>,
        #[serde(default)]
        standard_font_fallback: Option<String>,
        #[serde(default)]
        reuse_page_font_target: Option<PageFontReuseTarget>,
        #[serde(default)]
        output_path: Option<String>,
    },
    #[serde(rename = "FlatEditJoinParagraph", rename_all = "camelCase")]
    FlatEditJoinParagraph {
        doc_key: String,
        revision: u32,
        page_index: u32,
        line_object_paths: Vec<Vec<Vec<usize>>>,
        new_text: String,
        #[serde(default)]
        max_width_pt: Option<f32>,
        #[serde(default)]
        no_wrap: bool,
        #[serde(default)]
        line_height_pt: Option<f32>,
        align: String,
        use_replacement_font: bool,
        #[serde(default)]
        font_size_pt_override: Option<f32>,
        #[serde(default)]
        fill_color_rgba: Option<[u32; 4]>,
        #[serde(default)]
        letter_spacing_pt: Option<f32>,
        #[serde(default)]
        char_widths_em: HashMap<char, f32>,
        #[serde(default)]
        standard_font_fallback: Option<String>,
        #[serde(default)]
        reuse_page_font_target: Option<PageFontReuseTarget>,
        #[serde(default)]
        output_path: Option<String>,
    },
    #[serde(rename = "FlatEditUpdatePathStyle", rename_all = "camelCase")]
    FlatEditUpdatePathStyle {
        doc_key: String,
        revision: u32,
        page_index: u32,
        object_paths: Vec<Vec<usize>>,
        #[serde(default)]
        stroke_color: Option<String>,
        #[serde(default)]
        fill_color: Option<String>,
        #[serde(default)]
        stroke_width_pt: Option<f32>,
        #[serde(default)]
        line_style: Option<String>,
        #[serde(default)]
        opacity: Option<f32>,
        #[serde(default)]
        output_path: Option<String>,
    },
    #[serde(rename = "FlatEditReplaceImage", rename_all = "camelCase")]
    FlatEditReplaceImage {
        doc_key: String,
        revision: u32,
        page_index: u32,
        object_path: Vec<usize>,
        img_width: u32,
        img_height: u32,
        #[serde(default)]
        output_path: Option<String>,
    },
    #[serde(rename = "FlatEditReorderObjects", rename_all = "camelCase")]
    FlatEditReorderObjects {
        doc_key: String,
        revision: u32,
        page_index: u32,
        object_paths: Vec<Vec<usize>>,
        action: String,
        #[serde(default)]
        output_path: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlatTextRunSpec {
    pub text: String,
    pub use_replacement_font: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PageFontReuseTarget {
    pub base_family: String,
    pub desired_bold: bool,
    pub desired_italic: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct InjectedTextTrackingSpec {
    pub origin_x: f64,
    pub origin_y: f64,
    pub letter_spacing_pt: f32,
    #[serde(default)]
    pub tw_pt: Option<f32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct FlatTextEditMutationMeta {
    pub injected_tracking: Vec<InjectedTextTrackingSpec>,
    pub excluded_pre_origins: Vec<(f64, f64)>,
    #[serde(default)]
    pub edited_origin_pairs: Vec<((f64, f64), (f64, f64))>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_bounds_norm: Option<FlatBoundsNorm>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_line_count: Option<usize>,
}

fn pack_text_edit_mutation_payload(
    meta: &FlatTextEditMutationMeta,
    pdf_bytes: &[u8],
) -> Result<Vec<u8>, String> {
    let json_bytes = serde_json::to_vec(meta)
        .map_err(|e| format!("Failed to serialize FlatTextEditMutationMeta: {e}"))?;
    let mut payload = Vec::with_capacity(4 + json_bytes.len() + pdf_bytes.len());
    payload.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    payload.extend_from_slice(&json_bytes);
    payload.extend_from_slice(pdf_bytes);
    Ok(payload)
}

pub(crate) fn unpack_text_edit_mutation_payload(
    payload: &[u8],
) -> Result<(FlatTextEditMutationMeta, Vec<u8>), String> {
    if payload.len() < 4 {
        return Err("Worker text-edit mutation payload truncated before header length".to_string());
    }
    let json_len = u32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]) as usize;
    let header_end = 4usize
        .checked_add(json_len)
        .ok_or_else(|| "Worker text-edit mutation header length overflow".to_string())?;
    if header_end > payload.len() {
        return Err("Worker text-edit mutation payload truncated inside header".to_string());
    }
    let meta: FlatTextEditMutationMeta = serde_json::from_slice(&payload[4..header_end])
        .map_err(|e| format!("Failed to deserialize FlatTextEditMutationMeta: {e}"))?;
    Ok((meta, payload[header_end..].to_vec()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerFlatFontInspection {
    pub raw_font_name: String,
    pub font_name: String,
    pub family_name: String,
    pub is_embedded: bool,
    pub flags: i32,
    pub weight: i32,
    pub italic_angle: i32,
    pub ascent: f32,
    pub descent: f32,
    pub font_size_pt: f32,
    pub pdfium_avg_char_width: Option<f32>,
    #[serde(default)]
    pub existing_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerFlatEmbeddedFontMeta {
    pub raw_font_name: String,
    pub font_name: String,
    pub is_embedded: bool,
    pub is_bold: bool,
    pub is_italic: bool,
    pub weight: i32,
    pub italic_angle: i32,
    #[serde(default)]
    pub sample_text: String,
}

fn default_scale_one() -> f64 {
    1.0
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlatBoundsNorm {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatTextLineObject {
    pub id: String,
    pub object_paths: Vec<Vec<usize>>,
    pub text: String,
    pub raw_font_name: String,
    pub font_name: String,
    pub is_embedded: bool,
    pub is_bold: bool,
    pub is_italic: bool,
    pub detected_align: String,
    pub font_size_pt: f32,
    pub fill_color_hex: Option<String>,
    pub bounds_norm: FlatBoundsNorm,
    pub baseline_y_norm: f32,
    pub rotation_deg: f32,
    #[serde(rename = "letterSpacingPt")]
    pub letter_spacing_pt: Option<f32>,
    #[serde(rename = "inFormXObject")]
    pub in_form_x_object: bool,
    pub is_shared_form: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatImageObject {
    pub id: String,
    pub object_path: Vec<usize>,
    pub bounds_norm: FlatBoundsNorm,
    pub matrix: [f64; 6],
    pub pixel_width: u32,
    pub pixel_height: u32,
    #[serde(rename = "inFormXObject")]
    pub in_form_x_object: bool,
    pub is_shared_form: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatPathObject {
    pub id: String,
    pub object_path: Vec<usize>,
    pub bounds_norm: FlatBoundsNorm,
    pub fill_color_hex: Option<String>,
    pub stroke_color_hex: Option<String>,
    pub stroke_width_pt: f32,
    pub fill_opacity: f32,
    pub stroke_opacity: f32,
    pub line_style: String,
    pub is_white_or_hidden: bool,
    #[serde(rename = "inFormXObject")]
    pub in_form_x_object: bool,
    pub is_shared_form: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatPageClassification {
    pub has_native_text: bool,
    pub is_likely_scan: bool,
    pub full_page_image_object_path: Option<Vec<usize>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatObjectTransformOp {
    pub object_paths: Vec<Vec<usize>>,
    #[serde(default)]
    pub dx_norm: f64,
    #[serde(default)]
    pub dy_norm: f64,
    #[serde(default = "default_scale_one")]
    pub scale_x: f64,
    #[serde(default = "default_scale_one")]
    pub scale_y: f64,
    #[serde(default)]
    pub pivot_x_norm: Option<f64>,
    #[serde(default)]
    pub pivot_y_norm: Option<f64>,
    #[serde(default)]
    pub display_matrix: Option<[f64; 6]>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerFlatTextLine {
    pub item: FlatTextLineObject,
    pub form_ordinal_paths: Vec<Vec<usize>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerFlatImage {
    pub item: FlatImageObject,
    pub form_ordinal_path: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerFlatPath {
    pub item: FlatPathObject,
    pub form_ordinal_path: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerFlatFormMapping {
    pub object_path: Vec<usize>,
    pub form_ordinal_path: Vec<usize>,
}

fn default_display_transform() -> [f64; 6] {
    [1.0, 0.0, 0.0, -1.0, 0.0, 0.0]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerFlatPageInspection {
    pub page_index: usize,
    pub width_pt: f32,
    pub height_pt: f32,
    #[serde(default = "default_display_transform")]
    pub display_transform: [f64; 6],
    pub text_lines: Vec<WorkerFlatTextLine>,
    pub images: Vec<WorkerFlatImage>,
    pub paths: Vec<WorkerFlatPath>,
    pub paths_truncated: bool,
    pub total_path_count: usize,
    pub page_classification: FlatPageClassification,
    pub top_level_form_count: usize,
    pub form_mappings: Vec<WorkerFlatFormMapping>,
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
    printing: bool,
) -> Result<Vec<u8>, String> {
    if width_px == 0 || height_px == 0 {
        return Err("Render widthPx and heightPx must be > 0".to_string());
    }

    const FPDF_ANNOT_FLAG: i32 = 0x01;
    const FPDF_LCD_TEXT_FLAG: i32 = 0x02;
    const FPDF_PRINTING_FLAG: i32 = 0x0800;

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

        let clip_flags = if printing {
            FPDF_ANNOT_FLAG | FPDF_PRINTING_FLAG
        } else {
            FPDF_ANNOT_FLAG | FPDF_LCD_TEXT_FLAG
        };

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
            clip_flags,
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
    let render_flags = if printing {
        FPDF_ANNOT_FLAG | FPDF_PRINTING_FLAG
    } else {
        FPDF_ANNOT_FLAG | if is_jpeg { 0 } else { FPDF_LCD_TEXT_FLAG }
    };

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
const FPDF_PAGEOBJ_TEXT_TYPE: c_int = 1;
const FPDF_PAGEOBJ_PATH_TYPE: c_int = 2;
const FPDF_PAGEOBJ_IMAGE_TYPE: c_int = 3;
const FPDF_PAGEOBJ_FORM_TYPE: c_int = 5;
const FPDF_SEGMENT_LINETO_TYPE: c_int = 0;
const FPDF_SEGMENT_BEZIERTO_TYPE: c_int = 1;
const FPDF_SEGMENT_MOVETO_TYPE: c_int = 2;
const FPDF_NO_INCREMENTAL_FLAG: FPDF_DWORD = 2;
const MAX_FLAT_PATH_OBJECTS: usize = 4000;
const MAX_FLAT_FORM_DEPTH: usize = 8;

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

    #[inline]
    fn invert(&self) -> Option<Self> {
        let det = self.m_xx * self.m_yy - self.m_xy * self.m_yx;
        if !det.is_finite() || det.abs() < 1e-12 {
            return None;
        }
        let inv_det = 1.0 / det;
        let m_xx = self.m_yy * inv_det;
        let m_xy = -self.m_xy * inv_det;
        let m_yx = -self.m_yx * inv_det;
        let m_yy = self.m_xx * inv_det;
        let tx = -(m_xx * self.tx + m_yx * self.ty);
        let ty = -(m_xy * self.tx + m_yy * self.ty);
        Some(Self {
            m_xx,
            m_xy,
            m_yx,
            m_yy,
            tx,
            ty,
        })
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

struct FlatEditPageRawDocGuard<'a> {
    bindings: &'a dyn PdfiumLibraryBindings,
    handle: FPDF_DOCUMENT,
}

impl Drop for FlatEditPageRawDocGuard<'_> {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            self.bindings.FPDF_CloseDocument(self.handle);
            self.handle = std::ptr::null_mut();
        }
    }
}

fn open_fresh_raw_doc_for_edit<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    raw_source: &RawDocSource,
) -> Result<FlatEditPageRawDocGuard<'a>, String> {
    let handle = match raw_source {
        RawDocSource::Path(path) => bindings.FPDF_LoadDocument(path, None),
        RawDocSource::Bytes(bytes) => bindings.FPDF_LoadMemDocument(bytes, None),
    };
    if handle.is_null() {
        return Err("Failed to open isolated FPDF_DOCUMENT for flat edit".to_string());
    }
    Ok(FlatEditPageRawDocGuard { bindings, handle })
}

#[repr(C)]
struct VecFileWrite {
    version: c_int,
    write_block: Option<
        unsafe extern "C" fn(
            file_write: *mut VecFileWrite,
            buf: *const c_void,
            size: c_ulong,
        ) -> c_int,
    >,
    out: *mut Vec<u8>,
}

unsafe extern "C" fn vec_file_write_block(
    file_write: *mut VecFileWrite,
    buf: *const c_void,
    size: c_ulong,
) -> c_int {
    if file_write.is_null() || (buf.is_null() && size > 0) {
        return 0;
    }
    let out = &mut *(*file_write).out;
    if size > 0 {
        let slice = std::slice::from_raw_parts(buf as *const u8, size as usize);
        out.extend_from_slice(slice);
    }
    1
}

#[repr(C)]
struct FileBufWrite {
    version: c_int,
    write_block: Option<
        unsafe extern "C" fn(
            file_write: *mut FileBufWrite,
            buf: *const c_void,
            size: c_ulong,
        ) -> c_int,
    >,
    writer: *mut BufWriter<std::fs::File>,
    failed: bool,
}

unsafe extern "C" fn file_buf_write_block(
    file_write: *mut FileBufWrite,
    buf: *const c_void,
    size: c_ulong,
) -> c_int {
    if file_write.is_null() || (buf.is_null() && size > 0) {
        return 0;
    }
    let fw = &mut *file_write;
    if fw.failed {
        return 0;
    }
    if size > 0 {
        let slice = std::slice::from_raw_parts(buf as *const u8, size as usize);
        if (*fw.writer).write_all(slice).is_err() {
            fw.failed = true;
            return 0;
        }
    }
    1
}

fn save_raw_doc_no_incremental(
    bindings: &dyn PdfiumLibraryBindings,
    doc_handle: FPDF_DOCUMENT,
    output_path: Option<&str>,
) -> Result<Vec<u8>, String> {
    if let Some(path_str) = output_path {
        let file = std::fs::File::create(path_str)
            .map_err(|e| format!("Failed to create flat-edit output file '{path_str}': {e}"))?;
        let mut writer = BufWriter::new(file);
        let mut fw = FileBufWrite {
            version: 1,
            write_block: Some(file_buf_write_block),
            writer: &mut writer,
            failed: false,
        };
        let ok = bindings.is_true(bindings.FPDF_SaveAsCopy(
            doc_handle,
            &mut fw as *mut FileBufWrite as *mut FPDF_FILEWRITE,
            FPDF_NO_INCREMENTAL_FLAG,
        ));
        let flush_ok = writer.flush().is_ok();
        drop(writer);
        if !ok || fw.failed || !flush_ok {
            let _ = std::fs::remove_file(path_str);
            return Err(format!("FPDF_SaveAsCopy failed writing to '{path_str}'"));
        }
        Ok(Vec::new())
    } else {
        let mut out = Vec::new();
        let mut fw = VecFileWrite {
            version: 1,
            write_block: Some(vec_file_write_block),
            out: &mut out,
        };
        let ok = bindings.is_true(bindings.FPDF_SaveAsCopy(
            doc_handle,
            &mut fw as *mut VecFileWrite as *mut FPDF_FILEWRITE,
            FPDF_NO_INCREMENTAL_FLAG,
        ));
        if !ok {
            return Err("FPDF_SaveAsCopy failed serializing PDF in memory".to_string());
        }
        Ok(out)
    }
}

fn compute_obj_display_bounds(
    bindings: &dyn PdfiumLibraryBindings,
    obj: FPDF_PAGEOBJECT,
    ctm: Affine2D,
    display: &PageDisplayTransform,
    safe_w: f64,
    safe_h: f64,
) -> Option<(FlatBoundsNorm, f64, f64, f64, f64)> {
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
        return None;
    }
    if !(left.is_finite() && bottom.is_finite() && right.is_finite() && top.is_finite()) {
        return None;
    }
    let pdf_corners = [
        ctm.transform_point(left as f64, bottom as f64),
        ctm.transform_point(right as f64, bottom as f64),
        ctm.transform_point(left as f64, top as f64),
        ctm.transform_point(right as f64, top as f64),
    ];
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for (px, py) in pdf_corners {
        let (vx, vy) = display.transform_point(px, py);
        if vx.is_finite() && vy.is_finite() {
            min_x = min_x.min(vx);
            min_y = min_y.min(vy);
            max_x = max_x.max(vx);
            max_y = max_y.max(vy);
        }
    }
    if !min_x.is_finite() || !min_y.is_finite() || !max_x.is_finite() || !max_y.is_finite() {
        return None;
    }
    let x = (min_x / safe_w).clamp(0.0, 1.0);
    let y = (min_y / safe_h).clamp(0.0, 1.0);
    let x2 = (max_x / safe_w).clamp(0.0, 1.0);
    let y2 = (max_y / safe_h).clamp(0.0, 1.0);
    let bounds_norm = FlatBoundsNorm {
        x,
        y,
        width: (x2 - x).max(0.0),
        height: (y2 - y).max(0.0),
    };
    Some((bounds_norm, min_x, min_y, max_x, max_y))
}

fn union_bounds_norm(a: FlatBoundsNorm, b: FlatBoundsNorm) -> FlatBoundsNorm {
    let x1 = a.x.min(b.x);
    let y1 = a.y.min(b.y);
    let x2 = (a.x + a.width).max(b.x + b.width);
    let y2 = (a.y + a.height).max(b.y + b.height);
    FlatBoundsNorm {
        x: x1,
        y: y1,
        width: (x2 - x1).max(0.0),
        height: (y2 - y1).max(0.0),
    }
}

fn read_text_obj_string(
    bindings: &dyn PdfiumLibraryBindings,
    text_obj: FPDF_PAGEOBJECT,
    text_page: FPDF_TEXTPAGE,
) -> String {
    let byte_len = bindings.FPDFTextObj_GetText(text_obj, text_page, std::ptr::null_mut(), 0);
    if byte_len <= 2 || byte_len > 16 * 1024 * 1024 {
        return String::new();
    }
    let u16_cap = (byte_len as usize).div_ceil(2);
    let mut buf = vec![0u16; u16_cap];
    let written =
        bindings.FPDFTextObj_GetText(text_obj, text_page, buf.as_mut_ptr(), byte_len);
    if written <= 2 {
        return String::new();
    }
    let valid_bytes = (written as usize).min(buf.len() * 2);
    let valid_u16 = valid_bytes / 2;
    let slice = &buf[..valid_u16];
    let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    String::from_utf16_lossy(&slice[..end])
}

fn read_font_utf8_name(
    bindings: &dyn PdfiumLibraryBindings,
    font: FPDF_FONT,
    use_family: bool,
) -> String {
    if font.is_null() {
        return String::new();
    }
    let len = if use_family {
        bindings.FPDFFont_GetFamilyName(font, std::ptr::null_mut(), 0)
    } else {
        bindings.FPDFFont_GetBaseFontName(font, std::ptr::null_mut(), 0)
    };
    if len <= 1 || len > 4096 {
        return String::new();
    }
    let mut buf = vec![0u8; len];
    let written = if use_family {
        bindings.FPDFFont_GetFamilyName(font, buf.as_mut_ptr() as *mut c_char, len)
    } else {
        bindings.FPDFFont_GetBaseFontName(font, buf.as_mut_ptr() as *mut c_char, len)
    };
    if written <= 1 {
        return String::new();
    }
    let slice = &buf[..written.min(buf.len())];
    let end = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
    String::from_utf8_lossy(&slice[..end]).trim().to_string()
}

#[inline]
fn is_near_white(rgba: (c_uint, c_uint, c_uint, c_uint)) -> bool {
    rgba.0 >= 252 && rgba.1 >= 252 && rgba.2 >= 252
}

/// Classifies a vector path into `(skip, is_white_or_hidden)`:
/// - `skip = true` for hard no-op paths (no visible fill AND no visible stroke) or full-page white backgrounds.
/// - `is_white_or_hidden = true` for sub-page pure-white stroked unfilled paths or unstroked pure-white filled paths.
pub(crate) fn classify_flat_path_visibility(
    bounds_norm: &FlatBoundsNorm,
    fillmode: c_int,
    fill_rgba: (c_uint, c_uint, c_uint, c_uint),
    stroke: FPDF_BOOL,
    stroke_rgba: (c_uint, c_uint, c_uint, c_uint),
    stroke_width_pt: f32,
) -> (bool, bool) {
    let has_visible_fill = fillmode != 0 && fill_rgba.3 > 0;
    let has_visible_stroke = stroke != 0 && stroke_rgba.3 > 0 && stroke_width_pt > 0.0;

    if !has_visible_fill && !has_visible_stroke {
        return (true, false);
    }
    if is_ignorable_background_path(
        bounds_norm,
        fillmode,
        fill_rgba,
        stroke,
        stroke_rgba.3,
        stroke_width_pt,
    ) {
        return (true, false);
    }

    let is_white_or_hidden = (!has_visible_fill && has_visible_stroke && is_near_white(stroke_rgba))
        || (!has_visible_stroke && has_visible_fill && is_near_white(fill_rgba));
    (false, is_white_or_hidden)
}

fn infer_path_line_style(
    bindings: &dyn PdfiumLibraryBindings,
    obj: FPDF_PAGEOBJECT,
    stroke_width_pt: f32,
) -> String {
    let dash_count = bindings.FPDFPageObj_GetDashCount(obj);
    if dash_count <= 0 || dash_count > 64 {
        return "solid".to_string();
    }
    let mut dashes = vec![0.0 as c_float; dash_count as usize];
    if !bindings.is_true(bindings.FPDFPageObj_GetDashArray(
        obj,
        dashes.as_mut_ptr(),
        dash_count as usize,
    )) {
        return "solid".to_string();
    }
    if dashes[0] > 0.0 {
        if dashes[0] <= stroke_width_pt.max(0.5) * 2.2 {
            "dotted".to_string()
        } else {
            "dashed".to_string()
        }
    } else {
        "solid".to_string()
    }
}

fn is_ignorable_background_path(
    bounds_norm: &FlatBoundsNorm,
    fillmode: c_int,
    fill_rgba: (c_uint, c_uint, c_uint, c_uint),
    stroke: FPDF_BOOL,
    stroke_alpha: c_uint,
    stroke_width_pt: f32,
) -> bool {
    let area_ratio = bounds_norm.width * bounds_norm.height;
    let has_visible_stroke = stroke != 0 && stroke_alpha > 0 && stroke_width_pt > 0.0;
    let (fr, fg, fb, fa) = fill_rgba;
    let is_white_or_transparent_fill =
        fillmode == 0 || fa == 0 || (fr >= 252 && fg >= 252 && fb >= 252);
    area_ratio >= 0.98 && !has_visible_stroke && is_white_or_transparent_fill
}

#[derive(Clone, Copy, Debug)]
enum FlatTextGlyphStep {
    Glyph {
        ox: f64,
        oy: f64,
        natural_advance_pt: f64,
    },
    Break,
}

#[derive(Clone, Copy, Debug)]
struct TextPageCharEntry {
    ch: char,
    ox: f64,
    oy: f64,
    is_break: bool,
}

fn collect_text_page_chars_by_object(
    bindings: &dyn PdfiumLibraryBindings,
    text_page: FPDF_TEXTPAGE,
) -> HashMap<usize, Vec<TextPageCharEntry>> {
    let mut by_obj: HashMap<usize, Vec<TextPageCharEntry>> = HashMap::new();
    if text_page.is_null() {
        return by_obj;
    }
    let char_count = bindings.FPDFText_CountChars(text_page);
    if char_count <= 0 {
        return by_obj;
    }

    let mut last_obj_key: Option<usize> = None;
    let mut pending_gen_break = false;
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

        let is_gen = bindings.FPDFText_IsGenerated(text_page, cur_idx) != 0;
        let text_obj = bindings.FPDFText_GetTextObject(text_page, cur_idx);
        if is_gen || text_obj.is_null() {
            if ch.is_whitespace() {
                pending_gen_break = true;
            }
            continue;
        }

        let obj_key = text_obj as usize;
        let list = by_obj.entry(obj_key).or_default();
        if pending_gen_break && last_obj_key == Some(obj_key) {
            list.push(TextPageCharEntry {
                ch: ' ',
                ox: 0.0,
                oy: 0.0,
                is_break: true,
            });
        }
        pending_gen_break = false;
        last_obj_key = Some(obj_key);

        if ch.is_whitespace() || ((ch as u32) < 0x20 && ch != '\t') {
            list.push(TextPageCharEntry {
                ch,
                ox: 0.0,
                oy: 0.0,
                is_break: true,
            });
            continue;
        }

        let mut ox: c_double = 0.0;
        let mut oy: c_double = 0.0;
        if bindings.is_true(bindings.FPDFText_GetCharOrigin(
            text_page,
            cur_idx,
            &mut ox,
            &mut oy,
        )) && ox.is_finite()
            && oy.is_finite()
        {
            list.push(TextPageCharEntry {
                ch,
                ox,
                oy,
                is_break: false,
            });
        } else {
            list.push(TextPageCharEntry {
                ch,
                ox: 0.0,
                oy: 0.0,
                is_break: true,
            });
        }
    }

    by_obj
}

fn compute_consistent_letter_spacing_pt(
    glyphs: &[FlatTextGlyphStep],
    u_base: (f64, f64),
) -> Option<f32> {
    if glyphs.len() < 2 {
        return None;
    }
    let mut extras: Vec<f64> = Vec::with_capacity(glyphs.len() - 1);
    for pair in glyphs.windows(2) {
        if let (
            FlatTextGlyphStep::Glyph {
                ox: ox0,
                oy: oy0,
                natural_advance_pt,
            },
            FlatTextGlyphStep::Glyph { ox: ox1, oy: oy1, .. },
        ) = (pair[0], pair[1])
        {
            let actual_step_pt = (ox1 - ox0) * u_base.0 + (oy1 - oy0) * u_base.1;
            let extra_pt = actual_step_pt - natural_advance_pt;
            if extra_pt.is_finite() {
                extras.push(extra_pt);
            }
        }
    }
    if extras.is_empty() {
        return None;
    }

    extras.sort_by(|a, b| a.total_cmp(b));
    let mid = extras.len() / 2;
    let median = if extras.len() % 2 == 1 {
        extras[mid]
    } else {
        (extras[mid - 1] + extras[mid]) * 0.5
    };

    let consistent_count = extras.iter().filter(|&&e| (e - median).abs() <= 0.25).count();
    if consistent_count * 4 < extras.len() * 3 {
        return None;
    }

    let mut rounded = (median * 10_000.0).round() / 10_000.0;
    if rounded.abs() < 0.0005 {
        rounded = 0.0;
    }
    Some(rounded as f32)
}

#[derive(Clone, Debug)]
struct RawFlatTextFragment {
    object_path: Vec<usize>,
    form_ordinal_path: Vec<usize>,
    in_form_x_object: bool,
    text: String,
    raw_font_name: String,
    font_name: String,
    font_key: Option<String>,
    is_embedded: bool,
    is_bold: bool,
    is_italic: bool,
    font_size_pt: f32,
    fill_color_hex: Option<String>,
    bounds_norm: FlatBoundsNorm,
    baseline_y_norm: f32,
    rotation_deg: f32,
    origin_vx: f64,
    origin_vy: f64,
    advance_pt: f32,
    u_base: (f64, f64),
    glyph_steps: Vec<FlatTextGlyphStep>,
}

pub(crate) fn classify_font_bold_italic(
    raw_name: &str,
    flags: i32,
    weight: i32,
    italic_angle: i32,
) -> (bool, bool) {
    const ITALIC_FLAG: i32 = 1 << 6;
    const FORCE_BOLD_FLAG: i32 = 1 << 18;
    let lower = raw_name.trim().to_ascii_lowercase();

    let mut is_italic = (flags >= 0 && (flags & ITALIC_FLAG) != 0)
        || italic_angle != 0
        || lower.contains("italic")
        || lower.contains("oblique")
        || lower.ends_with("-it")
        || lower.ends_with("boldit");

    let mut is_bold = weight >= 600
        || (flags >= 0 && (flags & FORCE_BOLD_FLAG) != 0)
        || lower.contains("bold")
        || lower.contains("black")
        || lower.contains("heavy")
        || lower.contains("semibold")
        || lower.contains("semi-bold")
        || lower.contains("demibold")
        || lower.contains("demi-bold")
        || lower.contains("demi");

    if let Some((_, suf)) = lower.rsplit_once(['-', '_', ',']) {
        if !is_italic
            && matches!(
                suf,
                "it" | "i" | "bi" | "ob" | "bo" | "sl" | "italicmt" | "bolditalicmt"
            )
        {
            is_italic = true;
        }
        if !is_bold
            && matches!(
                suf,
                "bd" | "b" | "bi" | "boldmt" | "boldpsmt" | "w700" | "700"
            )
        {
            is_bold = true;
        }
    }

    (is_bold, is_italic)
}

fn infer_text_line_alignments(lines: &mut [WorkerFlatTextLine], page_w_pt: f32, _page_h_pt: f32) {
    let pw = (page_w_pt as f64).max(1.0);
    struct Geom {
        left: f64,
        right: f64,
        mid: f64,
        mid_y: f64,
        width: f64,
        fs: f64,
        is_horiz: bool,
    }
    let geoms: Vec<Geom> = lines
        .iter()
        .map(|w| {
            let b = &w.item.bounds_norm;
            let left = b.x * pw;
            let width = b.width * pw;
            let right = left + width;
            let mid = left + width * 0.5;
            let mid_y = (b.y + b.height * 0.5) * (_page_h_pt as f64).max(1.0);
            let is_horiz = angle_diff_deg(w.item.rotation_deg, 0.0) <= 5.0;
            Geom {
                left,
                right,
                mid,
                mid_y,
                width,
                fs: (w.item.font_size_pt as f64).max(1.0),
                is_horiz,
            }
        })
        .collect();

    for i in 0..lines.len() {
        let gi = &geoms[i];
        if !gi.is_horiz {
            lines[i].item.detected_align = "left".to_string();
            continue;
        }
        let mut flush_left_with_neighbor = false;
        let mut right_aligned_with_neighbor = false;
        let mut center_aligned_with_neighbor = false;

        for j in 0..lines.len() {
            if i == j || !geoms[j].is_horiz {
                continue;
            }
            let gj = &geoms[j];
            let max_fs = gi.fs.max(gj.fs);
            let v_dist = (gi.mid_y - gj.mid_y).abs();
            if v_dist <= 0.5 * max_fs || v_dist > (4.0 * max_fs).max(72.0) {
                continue;
            }
            // Require genuine horizontal column overlap (or center inside wider peer)
            // so unrelated table columns cannot act as alignment peers.
            let horiz_overlap = gi.right.min(gj.right) - gi.left.max(gj.left);
            let center_within_wider = (gi.width >= gj.width && gj.mid >= gi.left && gj.mid <= gi.right)
                || (gj.width > gi.width && gi.mid >= gj.left && gi.mid <= gj.right);
            if horiz_overlap <= 0.0 && !center_within_wider {
                continue;
            }
            let d_left = (gi.left - gj.left).abs();
            let d_right = (gi.right - gj.right).abs();
            let d_mid = (gi.mid - gj.mid).abs();

            if d_left <= 3.0 && d_mid > 4.0 {
                flush_left_with_neighbor = true;
            }
            let wide_line_over_narrow_col = gi.width > pw * 0.45 && gi.width > gj.width * 2.5;
            if d_right <= 3.0 && d_left > 4.0 && !wide_line_over_narrow_col {
                right_aligned_with_neighbor = true;
            }
            if v_dist <= (3.0 * max_fs).max(48.0) && d_mid <= 3.0 && d_left > 3.0 && d_right > 3.0 {
                center_aligned_with_neighbor = true;
            }
        }

        let near_page_center = (gi.mid - pw * 0.5).abs() <= 4.0 && gi.width < pw * 0.85;
        let align = if center_aligned_with_neighbor
            || (near_page_center && !flush_left_with_neighbor)
        {
            "center"
        } else if right_aligned_with_neighbor && !flush_left_with_neighbor {
            "right"
        } else {
            "left"
        };
        lines[i].item.detected_align = align.to_string();
    }
}

fn merge_flat_text_fragments(
    mut frags: Vec<RawFlatTextFragment>,
    page_index: usize,
) -> Vec<WorkerFlatTextLine> {
    if frags.is_empty() {
        return Vec::new();
    }

    // Group and sort within each Form XObject container along reading order so
    // same-baseline kerning fragments are adjacent and never merge across containers.
    frags.sort_by(|a, b| {
        a.in_form_x_object
            .cmp(&b.in_form_x_object)
            .then_with(|| a.form_ordinal_path.cmp(&b.form_ordinal_path))
            .then_with(|| {
                let ab = (a.rotation_deg / 10.0).round() as i32;
                let bb = (b.rotation_deg / 10.0).round() as i32;
                ab.cmp(&bb)
            })
            .then_with(|| {
                let (dx, dy) = reading_axis_from_angle_deg(a.rotation_deg);
                let a_perp = -a.origin_vx * dy + a.origin_vy * dx;
                let b_perp = -b.origin_vx * dy + b.origin_vy * dx;
                let max_fs = a.font_size_pt.max(b.font_size_pt).max(1.0) as f64;
                if (a_perp - b_perp).abs() > 0.55 * max_fs {
                    a_perp.total_cmp(&b_perp)
                } else {
                    let a_proj = a.origin_vx * dx + a.origin_vy * dy;
                    let b_proj = b.origin_vx * dx + b.origin_vy * dy;
                    a_proj.total_cmp(&b_proj)
                }
            })
    });

    struct MergedState {
        object_paths: Vec<Vec<usize>>,
        form_ordinal_paths: Vec<Vec<usize>>,
        in_form_x_object: bool,
        text: String,
        raw_font_name: String,
        font_name: String,
        font_key: Option<String>,
        is_embedded: bool,
        is_bold: bool,
        is_italic: bool,
        font_size_pt: f32,
        fill_color_hex: Option<String>,
        bounds_norm: FlatBoundsNorm,
        baseline_y_norm: f32,
        rotation_deg: f32,
        origin_vx: f64,
        origin_vy: f64,
        advance_pt: f32,
        u_base: (f64, f64),
        glyph_steps: Vec<FlatTextGlyphStep>,
    }

    let mut merged: Vec<MergedState> = Vec::with_capacity(frags.len());
    for cur in frags {
        if let Some(prev) = merged.last_mut() {
            let same_container = prev.in_form_x_object == cur.in_form_x_object
                && prev
                    .form_ordinal_paths
                    .first()
                    .map(|v| v.as_slice())
                    .unwrap_or(&[])
                    == cur.form_ordinal_path.as_slice();
            let same_angle = angle_diff_deg(prev.rotation_deg, cur.rotation_deg) <= 5.0;
            let max_fs = prev.font_size_pt.max(cur.font_size_pt).max(1.0);
            let prev_tiny = prev.text.chars().count() <= 2;
            let cur_tiny = cur.text.chars().count() <= 2;
            let size_tol = if prev_tiny || cur_tiny {
                (max_fs * 0.45).max(1.5)
            } else {
                0.5_f32.max(max_fs * 0.08)
            };
            let same_size = (prev.font_size_pt - cur.font_size_pt).abs() <= size_tol;
            let same_font = prev.font_name.eq_ignore_ascii_case(&cur.font_name)
                && prev.is_embedded == cur.is_embedded
                && prev.is_bold == cur.is_bold
                && prev.is_italic == cur.is_italic
                && prev.fill_color_hex == cur.fill_color_hex;

            if same_container && same_angle && same_size && same_font {
                let (dir_x, dir_y) = reading_axis_from_angle_deg(prev.rotation_deg);
                let dx = cur.origin_vx - prev.origin_vx;
                let dy = cur.origin_vy - prev.origin_vy;
                let perp_dist = (-dx * dir_y + dy * dir_x).abs() as f32;
                let proj = (dx * dir_x + dy * dir_y) as f32;
                let gap = proj - prev.advance_pt;

                if perp_dist <= 0.55 * max_fs
                    && proj >= -0.25 * max_fs
                    && gap <= 0.45 * max_fs
                {
                    let insert_space = gap >= 0.28 * max_fs
                        && !prev.text.ends_with(' ')
                        && !cur.text.starts_with(' ');
                    if insert_space {
                        prev.text.push(' ');
                        prev.glyph_steps.push(FlatTextGlyphStep::Break);
                    }
                    prev.text.push_str(&cur.text);
                    prev.glyph_steps.extend(cur.glyph_steps);
                    prev.advance_pt = prev.advance_pt.max(proj + cur.advance_pt);
                    prev.bounds_norm = union_bounds_norm(prev.bounds_norm, cur.bounds_norm);
                    if cur.font_size_pt > prev.font_size_pt {
                        prev.font_size_pt = cur.font_size_pt;
                    }
                    prev.object_paths.push(cur.object_path);
                    prev.form_ordinal_paths.push(cur.form_ordinal_path);
                    continue;
                }
            }
        }

        merged.push(MergedState {
            object_paths: vec![cur.object_path],
            form_ordinal_paths: vec![cur.form_ordinal_path],
            in_form_x_object: cur.in_form_x_object,
            text: cur.text,
            raw_font_name: cur.raw_font_name,
            font_name: cur.font_name,
            font_key: cur.font_key,
            is_embedded: cur.is_embedded,
            is_bold: cur.is_bold,
            is_italic: cur.is_italic,
            font_size_pt: cur.font_size_pt,
            fill_color_hex: cur.fill_color_hex,
            bounds_norm: cur.bounds_norm,
            baseline_y_norm: cur.baseline_y_norm,
            rotation_deg: cur.rotation_deg,
            origin_vx: cur.origin_vx,
            origin_vy: cur.origin_vy,
            advance_pt: cur.advance_pt,
            u_base: cur.u_base,
            glyph_steps: cur.glyph_steps,
        });
    }

    merged
        .into_iter()
        .enumerate()
        .map(|(idx, m)| WorkerFlatTextLine {
            item: FlatTextLineObject {
                id: format!("txt_{page_index}_{idx}"),
                object_paths: m.object_paths,
                text: m.text,
                raw_font_name: m.raw_font_name,
                font_name: m.font_name,
                is_embedded: m.is_embedded,
                is_bold: m.is_bold,
                is_italic: m.is_italic,
                detected_align: "left".to_string(),
                font_size_pt: m.font_size_pt,
                fill_color_hex: m.fill_color_hex,
                bounds_norm: m.bounds_norm,
                baseline_y_norm: m.baseline_y_norm,
                rotation_deg: m.rotation_deg,
                letter_spacing_pt: compute_consistent_letter_spacing_pt(&m.glyph_steps, m.u_base),
                in_form_x_object: m.in_form_x_object,
                is_shared_form: false,
                font_key: m.font_key,
            },
            form_ordinal_paths: m.form_ordinal_paths,
        })
        .collect()
}

struct FlatInspectAccum {
    page_index: usize,
    text_frags: Vec<RawFlatTextFragment>,
    images: Vec<WorkerFlatImage>,
    paths: Vec<WorkerFlatPath>,
    paths_truncated: bool,
    total_path_count: usize,
    largest_scan_img_area: f64,
    full_page_image_object_path: Option<Vec<usize>>,
    top_level_form_count: usize,
    form_mappings: Vec<WorkerFlatFormMapping>,
    text_page_chars: HashMap<usize, Vec<TextPageCharEntry>>,
    glyph_width_cache: HashMap<(usize, u32, u32), f64>,
    empty_widths_em: HashMap<char, f32>,
    font_ptr_to_ordinal: HashMap<usize, usize>,
}

#[allow(clippy::too_many_arguments)]
fn walk_page_object_for_flat_inspect(
    bindings: &dyn PdfiumLibraryBindings,
    text_page: FPDF_TEXTPAGE,
    obj: FPDF_PAGEOBJECT,
    object_path: &[usize],
    form_ordinal_path: &[usize],
    ctm: Affine2D,
    display: &PageDisplayTransform,
    safe_w: f64,
    safe_h: f64,
    depth: usize,
    accum: &mut FlatInspectAccum,
) {
    if obj.is_null() {
        return;
    }

    let in_form = !form_ordinal_path.is_empty();
    match bindings.FPDFPageObj_GetType(obj) {
        FPDF_PAGEOBJ_FORM_TYPE => {
            if depth >= MAX_FLAT_FORM_DEPTH {
                return;
            }
            let form_mat = read_page_obj_matrix(bindings, obj);
            let child_ctm = mul_matrix(ctm, form_mat);
            let child_count = bindings.FPDFFormObj_CountObjects(obj);
            if child_count <= 0 {
                return;
            }
            let mut child_form_ordinal: usize = 0;
            for i in 0..(child_count as usize) {
                let child = bindings.FPDFFormObj_GetObject(obj, i as c_ulong);
                if child.is_null() {
                    continue;
                }
                let mut child_path = Vec::with_capacity(object_path.len() + 1);
                child_path.extend_from_slice(object_path);
                child_path.push(i);

                if bindings.FPDFPageObj_GetType(child) == FPDF_PAGEOBJ_FORM_TYPE {
                    let mut next_ord = Vec::with_capacity(form_ordinal_path.len() + 1);
                    next_ord.extend_from_slice(form_ordinal_path);
                    next_ord.push(child_form_ordinal);
                    child_form_ordinal += 1;
                    accum.form_mappings.push(WorkerFlatFormMapping {
                        object_path: child_path.clone(),
                        form_ordinal_path: next_ord.clone(),
                    });
                    walk_page_object_for_flat_inspect(
                        bindings,
                        text_page,
                        child,
                        &child_path,
                        &next_ord,
                        child_ctm,
                        display,
                        safe_w,
                        safe_h,
                        depth + 1,
                        accum,
                    );
                } else {
                    walk_page_object_for_flat_inspect(
                        bindings,
                        text_page,
                        child,
                        &child_path,
                        form_ordinal_path,
                        child_ctm,
                        display,
                        safe_w,
                        safe_h,
                        depth + 1,
                        accum,
                    );
                }
            }
        }
        FPDF_PAGEOBJ_TEXT_TYPE => {
            if text_page.is_null() {
                return;
            }
            let text = read_text_obj_string(bindings, obj, text_page);
            if text.trim().is_empty() {
                return;
            }
            let Some((bounds_norm, min_x, min_y, max_x, max_y)) =
                compute_obj_display_bounds(bindings, obj, ctm, display, safe_w, safe_h)
            else {
                return;
            };
            let font = bindings.FPDFTextObj_GetFont(obj);
            let mut raw_font_name = read_font_utf8_name(bindings, font, false);
            if raw_font_name.is_empty() {
                raw_font_name = read_font_utf8_name(bindings, font, true);
            }
            let font_name = strip_font_subset_prefix(&raw_font_name).to_string();
            let font_ptr = font as usize;
            let font_key = if !font.is_null() {
                let next_ord = accum.font_ptr_to_ordinal.len();
                let ord = *accum
                    .font_ptr_to_ordinal
                    .entry(font_ptr)
                    .or_insert(next_ord);
                Some(format!("f{ord}:{raw_font_name}"))
            } else {
                None
            };
            let is_embedded = !font.is_null() && bindings.FPDFFont_GetIsEmbedded(font) == 1;
            let font_weight = if !font.is_null() {
                bindings.FPDFFont_GetWeight(font)
            } else {
                -1
            };
            let font_flags = if !font.is_null() {
                bindings.FPDFFont_GetFlags(font)
            } else {
                -1
            };
            let mut italic_angle: c_int = 0;
            if !font.is_null()
                && !bindings.is_true(bindings.FPDFFont_GetItalicAngle(font, &mut italic_angle))
            {
                italic_angle = 0;
            }
            let (is_bold, is_italic) =
                classify_font_bold_italic(&raw_font_name, font_flags, font_weight, italic_angle);

            let obj_mat = read_page_obj_matrix(bindings, obj);
            let eff_mat = mul_matrix(ctm, obj_mat);

            let mut raw_fs: c_float = 0.0;
            let base_fs = if bindings.is_true(bindings.FPDFTextObj_GetFontSize(obj, &mut raw_fs))
                && raw_fs.is_finite()
                && raw_fs > 0.0
            {
                raw_fs as f64
            } else {
                12.0
            };
            let scale_y = eff_mat.m_yx.hypot(eff_mat.m_yy);
            let font_size_pt = if scale_y.is_finite() && scale_y > 1e-4 {
                (base_fs * scale_y) as f32
            } else {
                base_fs as f32
            };

            let mut r: c_uint = 0;
            let mut g: c_uint = 0;
            let mut b: c_uint = 0;
            let mut a: c_uint = 0;
            let fill_color_hex = if bindings.is_true(bindings.FPDFPageObj_GetFillColor(
                obj, &mut r, &mut g, &mut b, &mut a,
            )) {
                format_fill_color_hex(r, g, b)
            } else {
                None
            };

            let (origin_vx, origin_vy) = display.transform_point(eff_mat.tx, eff_mat.ty);
            let baseline_y_norm = if origin_vy.is_finite() {
                (origin_vy / safe_h).clamp(0.0, 1.0) as f32
            } else {
                (bounds_norm.y + bounds_norm.height * 0.82).clamp(0.0, 1.0) as f32
            };
            let (dir_x, dir_y) = display.transform_vector(eff_mat.m_xx, eff_mat.m_xy);
            let rotation_deg = if dir_x.hypot(dir_y) > 1e-6 {
                normalize_angle_deg(dir_y.atan2(dir_x).to_degrees() as f32)
            } else {
                0.0
            };
            let (axis_x, axis_y) = reading_axis_from_angle_deg(rotation_deg);
            let advance_pt = ((max_x - min_x) * axis_x.abs() + (max_y - min_y) * axis_y.abs())
                .max(0.0) as f32;

            let sx = eff_mat.m_xx.hypot(eff_mat.m_xy).max(1e-4);
            let sy = eff_mat.m_yx.hypot(eff_mat.m_yy).max(1e-4);
            let aspect_x = (sx / sy).clamp(0.25, 4.0);
            let u_base = (eff_mat.m_xx / sx, eff_mat.m_xy / sx);
            let fs_bits = font_size_pt.to_bits();
            let empty_widths_em = &accum.empty_widths_em;
            let glyph_width_cache = &mut accum.glyph_width_cache;
            let mut lookup_natural_advance = |ch: char| -> f64 {
                let cache_key = (font_ptr, ch as u32, fs_bits);
                let base_adv = if let Some(&cached) = glyph_width_cache.get(&cache_key) {
                    cached
                } else {
                    let computed =
                        char_advance_pt(bindings, font, empty_widths_em, ch, font_size_pt);
                    glyph_width_cache.insert(cache_key, computed);
                    computed
                };
                base_adv * aspect_x
            };
            let mut glyph_steps: Vec<FlatTextGlyphStep> = Vec::new();
            if let Some(entries) = accum.text_page_chars.get(&(obj as usize)) {
                glyph_steps.reserve(entries.len());
                for entry in entries {
                    if entry.is_break {
                        glyph_steps.push(FlatTextGlyphStep::Break);
                    } else {
                        glyph_steps.push(FlatTextGlyphStep::Glyph {
                            ox: entry.ox,
                            oy: entry.oy,
                            natural_advance_pt: lookup_natural_advance(entry.ch),
                        });
                    }
                }
            } else {
                let trimmed = text.trim();
                let mut trimmed_chars = trimmed.chars();
                if let (Some(ch), None) = (trimmed_chars.next(), trimmed_chars.next()) {
                    if text.starts_with(char::is_whitespace) {
                        glyph_steps.push(FlatTextGlyphStep::Break);
                    }
                    glyph_steps.push(FlatTextGlyphStep::Glyph {
                        ox: eff_mat.tx,
                        oy: eff_mat.ty,
                        natural_advance_pt: lookup_natural_advance(ch),
                    });
                    if text.ends_with(char::is_whitespace) {
                        glyph_steps.push(FlatTextGlyphStep::Break);
                    }
                }
            }

            accum.text_frags.push(RawFlatTextFragment {
                object_path: object_path.to_vec(),
                form_ordinal_path: form_ordinal_path.to_vec(),
                in_form_x_object: in_form,
                text,
                raw_font_name,
                font_name,
                font_key,
                is_embedded,
                is_bold,
                is_italic,
                font_size_pt,
                fill_color_hex,
                bounds_norm,
                baseline_y_norm,
                rotation_deg,
                origin_vx,
                origin_vy,
                advance_pt,
                u_base,
                glyph_steps,
            });
        }
        FPDF_PAGEOBJ_IMAGE_TYPE => {
            let Some((bounds_norm, _, _, _, _)) =
                compute_obj_display_bounds(bindings, obj, ctm, display, safe_w, safe_h)
            else {
                return;
            };
            let obj_mat = read_page_obj_matrix(bindings, obj);
            let eff_mat = mul_matrix(ctm, obj_mat);
            let mut pw: c_uint = 0;
            let mut ph: c_uint = 0;
            let (pixel_width, pixel_height) = if bindings.is_true(
                bindings.FPDFImageObj_GetImagePixelSize(obj, &mut pw, &mut ph),
            ) {
                (pw, ph)
            } else {
                (0, 0)
            };

            let area = bounds_norm.width * bounds_norm.height;
            if area >= 0.85 && area > accum.largest_scan_img_area {
                accum.largest_scan_img_area = area;
                accum.full_page_image_object_path = Some(object_path.to_vec());
            }

            let idx = accum.images.len();
            accum.images.push(WorkerFlatImage {
                item: FlatImageObject {
                    id: format!("img_{}_{idx}", accum.page_index),
                    object_path: object_path.to_vec(),
                    bounds_norm,
                    matrix: [
                        eff_mat.m_xx,
                        eff_mat.m_xy,
                        eff_mat.m_yx,
                        eff_mat.m_yy,
                        eff_mat.tx,
                        eff_mat.ty,
                    ],
                    pixel_width,
                    pixel_height,
                    in_form_x_object: in_form,
                    is_shared_form: false,
                },
                form_ordinal_path: form_ordinal_path.to_vec(),
            });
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
            let Some((bounds_norm, _, _, _, _)) =
                compute_obj_display_bounds(bindings, obj, ctm, display, safe_w, safe_h)
            else {
                return;
            };

            let (fill_rgba, fill_color_hex) = if fillmode != 0 {
                let mut r: c_uint = 0;
                let mut g: c_uint = 0;
                let mut b: c_uint = 0;
                let mut a: c_uint = 0;
                if bindings.is_true(bindings.FPDFPageObj_GetFillColor(
                    obj, &mut r, &mut g, &mut b, &mut a,
                )) {
                    let hex = if a > 0 {
                        format_fill_color_hex(r, g, b)
                    } else {
                        None
                    };
                    ((r, g, b, a), hex)
                } else {
                    ((0, 0, 0, 255), None)
                }
            } else {
                ((0, 0, 0, 0), None)
            };

            let (stroke_rgba, stroke_color_hex) = if stroke != 0 {
                let mut r: c_uint = 0;
                let mut g: c_uint = 0;
                let mut b: c_uint = 0;
                let mut a: c_uint = 0;
                if bindings.is_true(bindings.FPDFPageObj_GetStrokeColor(
                    obj, &mut r, &mut g, &mut b, &mut a,
                )) {
                    let hex = if a > 0 {
                        format_fill_color_hex(r, g, b)
                    } else {
                        None
                    };
                    ((r, g, b, a), hex)
                } else {
                    ((0, 0, 0, 255), None)
                }
            } else {
                ((0, 0, 0, 0), None)
            };

            let mut sw: c_float = 0.0;
            let stroke_width_pt = if stroke != 0
                && bindings.is_true(bindings.FPDFPageObj_GetStrokeWidth(obj, &mut sw))
                && sw.is_finite()
                && sw > 0.0
            {
                sw
            } else {
                0.0
            };

            let (skip, is_white_or_hidden) = classify_flat_path_visibility(
                &bounds_norm,
                fillmode,
                fill_rgba,
                stroke,
                stroke_rgba,
                stroke_width_pt,
            );
            if skip {
                return;
            }

            let fill_opacity = if fillmode != 0 {
                (fill_rgba.3 as f32 / 255.0).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let stroke_opacity = if stroke != 0 && stroke_width_pt > 0.0 {
                (stroke_rgba.3 as f32 / 255.0).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let line_style = if stroke != 0 && stroke_width_pt > 0.0 {
                infer_path_line_style(bindings, obj, stroke_width_pt)
            } else {
                "solid".to_string()
            };

            accum.total_path_count += 1;
            if accum.paths.len() < MAX_FLAT_PATH_OBJECTS {
                let idx = accum.paths.len();
                accum.paths.push(WorkerFlatPath {
                    item: FlatPathObject {
                        id: format!("pth_{}_{idx}", accum.page_index),
                        object_path: object_path.to_vec(),
                        bounds_norm,
                        fill_color_hex,
                        stroke_color_hex,
                        stroke_width_pt,
                        fill_opacity,
                        stroke_opacity,
                        line_style,
                        is_white_or_hidden,
                        in_form_x_object: in_form,
                        is_shared_form: false,
                    },
                    form_ordinal_path: form_ordinal_path.to_vec(),
                });
            } else {
                accum.paths_truncated = true;
            }
        }
        _ => {}
    }
}

fn flat_edit_inspect_page_internal<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    entry: &mut CachedDoc<'a>,
    page_index: u32,
) -> Result<WorkerFlatPageInspection, String> {
    let raw_doc = entry.ensure_raw_doc(bindings)?;
    let page_count = bindings.FPDF_GetPageCount(raw_doc);
    if page_count <= 0 || page_index as c_int >= page_count {
        return Err(format!("Page index {page_index} out of range (count={page_count})"));
    }

    let page_handle = bindings.FPDF_LoadPage(raw_doc, page_index as c_int);
    if page_handle.is_null() {
        return Err(format!("Failed to load page {page_index} for flat inspect"));
    }
    let _page_guard = RawPdfPageGuard {
        bindings,
        handle: page_handle,
    };

    let text_page = bindings.FPDFText_LoadPage(page_handle);
    let _text_guard = RawPdfTextPageGuard {
        bindings,
        handle: text_page,
    };

    let page_w = bindings.FPDF_GetPageWidthF(page_handle);
    let page_h = bindings.FPDF_GetPageHeightF(page_handle);
    let safe_w = (page_w as f64).max(1.0);
    let safe_h = (page_h as f64).max(1.0);
    let display = PageDisplayTransform::from_page(bindings, page_handle, page_w, page_h);

    let mut accum = FlatInspectAccum {
        page_index: page_index as usize,
        text_frags: Vec::new(),
        images: Vec::new(),
        paths: Vec::new(),
        paths_truncated: false,
        total_path_count: 0,
        largest_scan_img_area: 0.0,
        full_page_image_object_path: None,
        top_level_form_count: 0,
        form_mappings: Vec::new(),
        text_page_chars: collect_text_page_chars_by_object(bindings, text_page),
        glyph_width_cache: HashMap::new(),
        empty_widths_em: HashMap::new(),
        font_ptr_to_ordinal: HashMap::new(),
    };

    let obj_count = bindings.FPDFPage_CountObjects(page_handle);
    if obj_count > 0 {
        let mut top_form_ordinal: usize = 0;
        for i in 0..(obj_count as usize) {
            let obj = bindings.FPDFPage_GetObject(page_handle, i as c_int);
            if obj.is_null() {
                continue;
            }
            let obj_path = [i];
            if bindings.FPDFPageObj_GetType(obj) == FPDF_PAGEOBJ_FORM_TYPE {
                let ord_path = vec![top_form_ordinal];
                top_form_ordinal += 1;
                accum.top_level_form_count += 1;
                accum.form_mappings.push(WorkerFlatFormMapping {
                    object_path: vec![i],
                    form_ordinal_path: ord_path.clone(),
                });
                walk_page_object_for_flat_inspect(
                    bindings,
                    text_page,
                    obj,
                    &obj_path,
                    &ord_path,
                    Affine2D::IDENTITY,
                    &display,
                    safe_w,
                    safe_h,
                    0,
                    &mut accum,
                );
            } else {
                walk_page_object_for_flat_inspect(
                    bindings,
                    text_page,
                    obj,
                    &obj_path,
                    &[],
                    Affine2D::IDENTITY,
                    &display,
                    safe_w,
                    safe_h,
                    0,
                    &mut accum,
                );
            }
        }
    }

    let mut text_lines = merge_flat_text_fragments(accum.text_frags, page_index as usize);
    infer_text_line_alignments(&mut text_lines, page_w, page_h);
    let has_native_text = !text_lines.is_empty();
    let is_likely_scan = !has_native_text && accum.full_page_image_object_path.is_some();

    Ok(WorkerFlatPageInspection {
        page_index: page_index as usize,
        width_pt: page_w,
        height_pt: page_h,
        display_transform: [
            display.m_xx,
            display.m_xy,
            display.m_yx,
            display.m_yy,
            display.tx,
            display.ty,
        ],
        text_lines,
        images: accum.images,
        paths: accum.paths,
        paths_truncated: accum.paths_truncated,
        total_path_count: accum.total_path_count,
        page_classification: FlatPageClassification {
            has_native_text,
            is_likely_scan,
            full_page_image_object_path: accum.full_page_image_object_path,
        },
        top_level_form_count: accum.top_level_form_count,
        form_mappings: accum.form_mappings,
    })
}

fn resolve_object_path(
    bindings: &dyn PdfiumLibraryBindings,
    page_handle: FPDF_PAGE,
    path: &[usize],
) -> Result<(FPDF_PAGEOBJECT, Option<FPDF_PAGEOBJECT>, Affine2D), String> {
    if path.is_empty() {
        return Err("Object path cannot be empty".to_string());
    }
    let top_idx = path[0];
    let top_count = bindings.FPDFPage_CountObjects(page_handle);
    if top_count <= 0 || top_idx >= top_count as usize {
        return Err(format!(
            "Object path {:?} out of range at root (count={top_count})",
            path
        ));
    }
    let mut current = bindings.FPDFPage_GetObject(page_handle, top_idx as c_int);
    if current.is_null() {
        return Err(format!("Null page object at path {:?}", path));
    }

    let mut parent_form: Option<FPDF_PAGEOBJECT> = None;
    let mut parent_ctm = Affine2D::IDENTITY;

    for &child_idx in &path[1..] {
        if bindings.FPDFPageObj_GetType(current) != FPDF_PAGEOBJ_FORM_TYPE {
            return Err(format!(
                "Object path {:?} traverses non-form object",
                path
            ));
        }
        let form_mat = read_page_obj_matrix(bindings, current);
        parent_ctm = mul_matrix(parent_ctm, form_mat);
        let child_count = bindings.FPDFFormObj_CountObjects(current);
        if child_count <= 0 || child_idx >= child_count as usize {
            return Err(format!(
                "Object path {:?} out of range inside form (count={child_count})",
                path
            ));
        }
        parent_form = Some(current);
        current = bindings.FPDFFormObj_GetObject(current, child_idx as c_ulong);
        if current.is_null() {
            return Err(format!("Null form child object at path {:?}", path));
        }
    }

    Ok((current, parent_form, parent_ctm))
}

fn compute_pdf_transform_from_display(
    display_aff: Affine2D,
    display_inv: Affine2D,
    t_vis: Affine2D,
) -> Affine2D {
    mul_matrix(display_inv, mul_matrix(t_vis, display_aff))
}

fn flat_edit_transform_objects_internal<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    entry: &CachedDoc<'a>,
    page_index: u32,
    ops: &[FlatObjectTransformOp],
    output_path: Option<&str>,
) -> Result<Vec<u8>, String> {
    if ops.is_empty() {
        return Err("No transform operations provided".to_string());
    }
    let doc_guard = open_fresh_raw_doc_for_edit(bindings, &entry.raw_source)?;
    let page_count = bindings.FPDF_GetPageCount(doc_guard.handle);
    if page_count <= 0 || page_index as c_int >= page_count {
        return Err(format!("Page index {page_index} out of range (count={page_count})"));
    }

    let page_handle = bindings.FPDF_LoadPage(doc_guard.handle, page_index as c_int);
    if page_handle.is_null() {
        return Err(format!("Failed to load page {page_index} for transform"));
    }
    let page_guard = RawPdfPageGuard {
        bindings,
        handle: page_handle,
    };

    let page_w = bindings.FPDF_GetPageWidthF(page_handle);
    let page_h = bindings.FPDF_GetPageHeightF(page_handle);
    let safe_w = (page_w as f64).max(1.0);
    let safe_h = (page_h as f64).max(1.0);
    let display = PageDisplayTransform::from_page(bindings, page_handle, page_w, page_h);
    let display_aff = Affine2D::from_display(&display);
    let display_inv = display_aff
        .invert()
        .ok_or_else(|| "PageDisplayTransform matrix is singular".to_string())?;

    for op in ops {
        if op.object_paths.is_empty() {
            continue;
        }
        let unique_paths: BTreeSet<&[usize]> =
            op.object_paths.iter().map(|p| p.as_slice()).collect();

        let t_vis = if let Some([a, b, c, d, e, f]) = op.display_matrix {
            if !(a.is_finite()
                && b.is_finite()
                && c.is_finite()
                && d.is_finite()
                && e.is_finite()
                && f.is_finite())
            {
                return Err("Transform displayMatrix contains non-finite value".to_string());
            }
            Affine2D {
                m_xx: a,
                m_xy: b,
                m_yx: c,
                m_yy: d,
                tx: e,
                ty: f,
            }
        } else {
            let sx = op.scale_x;
            let sy = op.scale_y;
            if !(sx.is_finite() && sy.is_finite() && sx.abs() > 1e-6 && sy.abs() > 1e-6) {
                return Err("Transform scaleX/scaleY must be finite and non-zero".to_string());
            }
            if !(op.dx_norm.is_finite() && op.dy_norm.is_finite()) {
                return Err("Transform dxNorm/dyNorm must be finite".to_string());
            }
            let (p_vx, p_vy) = match (op.pivot_x_norm, op.pivot_y_norm) {
                (Some(px), Some(py)) if px.is_finite() && py.is_finite() => {
                    (px * safe_w, py * safe_h)
                }
                _ => {
                    let mut min_x = f64::INFINITY;
                    let mut min_y = f64::INFINITY;
                    let mut max_x = f64::NEG_INFINITY;
                    let mut max_y = f64::NEG_INFINITY;
                    for path in &unique_paths {
                        let (obj, _, parent_ctm) = resolve_object_path(bindings, page_handle, path)?;
                        if let Some((_, bx0, by0, bx1, by1)) = compute_obj_display_bounds(
                            bindings, obj, parent_ctm, &display, safe_w, safe_h,
                        ) {
                            min_x = min_x.min(bx0);
                            min_y = min_y.min(by0);
                            max_x = max_x.max(bx1);
                            max_y = max_y.max(by1);
                        }
                    }
                    if min_x.is_finite() && max_x.is_finite() && min_y.is_finite() && max_y.is_finite()
                    {
                        (0.5 * (min_x + max_x), 0.5 * (min_y + max_y))
                    } else {
                        (0.0, 0.0)
                    }
                }
            };
            let dx = op.dx_norm * safe_w;
            let dy = op.dy_norm * safe_h;
            Affine2D {
                m_xx: sx,
                m_xy: 0.0,
                m_yx: 0.0,
                m_yy: sy,
                tx: dx + (1.0 - sx) * p_vx,
                ty: dy + (1.0 - sy) * p_vy,
            }
        };

        let t_pdf = compute_pdf_transform_from_display(display_aff, display_inv, t_vis);

        for path in unique_paths {
            let (obj, _, parent_ctm) = resolve_object_path(bindings, page_handle, path)?;
            let t_local = if path.len() == 1 {
                t_pdf
            } else {
                let parent_inv = parent_ctm
                    .invert()
                    .ok_or_else(|| format!("Parent Form XObject matrix is singular for {:?}", path))?;
                mul_matrix(parent_inv, mul_matrix(t_pdf, parent_ctm))
            };
            bindings.FPDFPageObj_Transform(
                obj,
                t_local.m_xx,
                t_local.m_xy,
                t_local.m_yx,
                t_local.m_yy,
                t_local.tx,
                t_local.ty,
            );
            if !bindings.FPDFPageObj_GetClipPath(obj).is_null() {
                bindings.FPDFPageObj_TransformClipPath(
                    obj,
                    t_local.m_xx,
                    t_local.m_xy,
                    t_local.m_yx,
                    t_local.m_yy,
                    t_local.tx,
                    t_local.ty,
                );
            }
        }
    }

    if !bindings.is_true(bindings.FPDFPage_GenerateContent(page_handle)) {
        return Err("FPDFPage_GenerateContent failed after transform".to_string());
    }
    drop(page_guard);
    save_raw_doc_no_incremental(bindings, doc_guard.handle, output_path)
}

fn sort_and_dedup_delete_paths(object_paths: &[Vec<usize>]) -> Vec<Vec<usize>> {
    let mut unique: BTreeSet<Vec<usize>> = BTreeSet::new();
    for path in object_paths {
        if !path.is_empty() {
            unique.insert(path.clone());
        }
    }
    let mut sorted: Vec<Vec<usize>> = unique.into_iter().collect();
    sorted.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| b.cmp(a)));
    sorted
}

fn flat_edit_delete_objects_internal<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    entry: &CachedDoc<'a>,
    page_index: u32,
    object_paths: &[Vec<usize>],
    output_path: Option<&str>,
) -> Result<Vec<u8>, String> {
    let sorted_paths = sort_and_dedup_delete_paths(object_paths);
    if sorted_paths.is_empty() {
        return Err("No valid object paths provided for deletion".to_string());
    }

    let doc_guard = open_fresh_raw_doc_for_edit(bindings, &entry.raw_source)?;
    let page_count = bindings.FPDF_GetPageCount(doc_guard.handle);
    if page_count <= 0 || page_index as c_int >= page_count {
        return Err(format!("Page index {page_index} out of range (count={page_count})"));
    }

    let page_handle = bindings.FPDF_LoadPage(doc_guard.handle, page_index as c_int);
    if page_handle.is_null() {
        return Err(format!("Failed to load page {page_index} for delete"));
    }
    let page_guard = RawPdfPageGuard {
        bindings,
        handle: page_handle,
    };

    for path in &sorted_paths {
        let (obj, parent_form_opt, _) = resolve_object_path(bindings, page_handle, path)?;
        let removed = if let Some(form_obj) = parent_form_opt {
            bindings.is_true(bindings.FPDFFormObj_RemoveObject(form_obj, obj))
        } else {
            bindings.is_true(bindings.FPDFPage_RemoveObject(page_handle, obj))
        };
        if !removed {
            return Err(format!("Failed to remove page object at path {:?}", path));
        }
        bindings.FPDFPageObj_Destroy(obj);
    }

    if !bindings.is_true(bindings.FPDFPage_GenerateContent(page_handle)) {
        return Err("FPDFPage_GenerateContent failed after delete".to_string());
    }
    drop(page_guard);
    save_raw_doc_no_incremental(bindings, doc_guard.handle, output_path)
}

fn flat_edit_inspect_font_internal<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    entry: &mut CachedDoc<'a>,
    page_index: u32,
    object_path: &[usize],
) -> Result<(WorkerFlatFontInspection, Vec<u8>), String> {
    let raw_doc = entry.ensure_raw_doc(bindings)?;
    let page_count = bindings.FPDF_GetPageCount(raw_doc);
    if page_count <= 0 || page_index as c_int >= page_count {
        return Err(format!(
            "Page index {page_index} out of range (count={page_count})"
        ));
    }

    let page_handle = bindings.FPDF_LoadPage(raw_doc, page_index as c_int);
    if page_handle.is_null() {
        return Err(format!(
            "Failed to load page {page_index} for font inspect"
        ));
    }
    let _page_guard = RawPdfPageGuard {
        bindings,
        handle: page_handle,
    };

    let (obj, _, parent_ctm) = resolve_object_path(bindings, page_handle, object_path)?;
    if bindings.FPDFPageObj_GetType(obj) != FPDF_PAGEOBJ_TEXT_TYPE {
        return Err(format!(
            "Page object at path {:?} is not a text object",
            object_path
        ));
    }

    let font = bindings.FPDFTextObj_GetFont(obj);
    if font.is_null() {
        return Err(format!(
            "Text object at path {:?} returned null FPDF_FONT",
            object_path
        ));
    }

    let family_name = read_font_utf8_name(bindings, font, true);
    let mut raw_font_name = read_font_utf8_name(bindings, font, false);
    if raw_font_name.is_empty() {
        raw_font_name = family_name.clone();
    }
    let font_name = strip_font_subset_prefix(&raw_font_name).to_string();
    let is_embedded = bindings.FPDFFont_GetIsEmbedded(font) == 1;
    let flags = bindings.FPDFFont_GetFlags(font);
    let weight = bindings.FPDFFont_GetWeight(font);

    let mut italic_angle: c_int = 0;
    if !bindings.is_true(bindings.FPDFFont_GetItalicAngle(font, &mut italic_angle)) {
        italic_angle = 0;
    }

    let mut asc: c_float = 0.0;
    let ascent = if bindings.is_true(bindings.FPDFFont_GetAscent(font, 1.0, &mut asc))
        && asc.is_finite()
        && asc > 0.0
    {
        asc
    } else {
        0.75
    };

    let mut desc: c_float = 0.0;
    let descent = if bindings.is_true(bindings.FPDFFont_GetDescent(font, 1.0, &mut desc))
        && desc.is_finite()
    {
        desc
    } else {
        -0.25
    };

    let obj_mat = read_page_obj_matrix(bindings, obj);
    let eff_mat = mul_matrix(parent_ctm, obj_mat);
    let mut raw_fs: c_float = 0.0;
    let base_fs = if bindings.is_true(bindings.FPDFTextObj_GetFontSize(obj, &mut raw_fs))
        && raw_fs.is_finite()
        && raw_fs > 0.0
    {
        raw_fs as f64
    } else {
        12.0
    };
    let scale_y = eff_mat.m_yx.hypot(eff_mat.m_yy);
    let font_size_pt = if scale_y.is_finite() && scale_y > 1e-4 {
        (base_fs * scale_y) as f32
    } else {
        base_fs as f32
    };

    let mut width_sum: f64 = 0.0;
    let mut width_count: usize = 0;
    for ch in ('a'..='z')
        .chain('A'..='Z')
        .chain('0'..='9')
        .chain(std::iter::once(' '))
    {
        let mut w: c_float = 0.0;
        if bindings.is_true(bindings.FPDFFont_GetGlyphWidth(
            font,
            ch as c_uint,
            1.0,
            &mut w,
        )) && w.is_finite()
            && w > 0.05
            && w < 2.5
        {
            width_sum += w as f64;
            width_count += 1;
        }
    }
    let pdfium_avg_char_width = if width_count >= 5 {
        Some((width_sum / width_count as f64) as f32)
    } else {
        None
    };

    let mut font_bytes: Vec<u8> = Vec::new();
    if is_embedded {
        let mut needed: usize = 0;
        let ok1 = bindings.is_true(bindings.FPDFFont_GetFontData(
            font,
            std::ptr::null_mut(),
            0,
            &mut needed,
        ));
        if ok1 && needed > 0 && needed <= 32 * 1024 * 1024 {
            let mut buf = vec![0u8; needed];
            let mut written: usize = 0;
            let ok2 = bindings.is_true(bindings.FPDFFont_GetFontData(
                font,
                buf.as_mut_ptr(),
                needed,
                &mut written,
            ));
            if ok2 && written > 0 {
                buf.truncate(written.min(buf.len()));
                font_bytes = buf;
            }
        }
    }

    let existing_text = {
        let tp = bindings.FPDFText_LoadPage(page_handle);
        if !tp.is_null() {
            let _tp_guard = RawPdfTextPageGuard {
                bindings,
                handle: tp,
            };
            read_text_obj_string(bindings, obj, tp)
        } else {
            String::new()
        }
    };

    Ok((
        WorkerFlatFontInspection {
            raw_font_name,
            font_name,
            family_name,
            is_embedded,
            flags,
            weight,
            italic_angle,
            ascent,
            descent,
            font_size_pt,
            pdfium_avg_char_width,
            existing_text,
        },
        font_bytes,
    ))
}

fn flat_edit_extract_embedded_font_internal<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    entry: &mut CachedDoc<'a>,
    page_index: u32,
    object_path: &[usize],
) -> Result<Option<(WorkerFlatEmbeddedFontMeta, Vec<u8>)>, String> {
    let raw_doc = entry.ensure_raw_doc(bindings)?;
    let page_count = bindings.FPDF_GetPageCount(raw_doc);
    if page_count <= 0 || page_index as c_int >= page_count {
        return Err(format!(
            "Page index {page_index} out of range (count={page_count})"
        ));
    }

    let page_handle = bindings.FPDF_LoadPage(raw_doc, page_index as c_int);
    if page_handle.is_null() {
        return Err(format!(
            "Failed to load page {page_index} for embedded font extraction"
        ));
    }
    let _page_guard = RawPdfPageGuard {
        bindings,
        handle: page_handle,
    };

    let (obj, _, _) = resolve_object_path(bindings, page_handle, object_path)?;
    if bindings.FPDFPageObj_GetType(obj) != FPDF_PAGEOBJ_TEXT_TYPE {
        return Err(format!(
            "Page object at path {:?} is not a text object",
            object_path
        ));
    }

    let font = bindings.FPDFTextObj_GetFont(obj);
    if font.is_null() {
        return Ok(None);
    }

    let is_embedded = bindings.FPDFFont_GetIsEmbedded(font) == 1;
    if !is_embedded {
        return Ok(None);
    }

    let mut needed: usize = 0;
    let ok1 = bindings.is_true(bindings.FPDFFont_GetFontData(
        font,
        std::ptr::null_mut(),
        0,
        &mut needed,
    ));
    if !ok1 || needed == 0 || needed > 32 * 1024 * 1024 {
        return Ok(None);
    }
    let mut font_bytes = vec![0u8; needed];
    let mut written: usize = 0;
    let ok2 = bindings.is_true(bindings.FPDFFont_GetFontData(
        font,
        font_bytes.as_mut_ptr(),
        needed,
        &mut written,
    ));
    if !ok2 || written == 0 {
        return Ok(None);
    }
    font_bytes.truncate(written.min(font_bytes.len()));
    if font_bytes.is_empty() {
        return Ok(None);
    }

    let family_name = read_font_utf8_name(bindings, font, true);
    let mut raw_font_name = read_font_utf8_name(bindings, font, false);
    if raw_font_name.is_empty() {
        raw_font_name = family_name;
    }
    let font_name = strip_font_subset_prefix(&raw_font_name).to_string();
    let flags = bindings.FPDFFont_GetFlags(font);
    let weight = bindings.FPDFFont_GetWeight(font);
    let mut italic_angle: c_int = 0;
    if !bindings.is_true(bindings.FPDFFont_GetItalicAngle(font, &mut italic_angle)) {
        italic_angle = 0;
    }
    let (is_bold, is_italic) =
        classify_font_bold_italic(&raw_font_name, flags, weight, italic_angle);

    let sample_text = {
        let tp = bindings.FPDFText_LoadPage(page_handle);
        if !tp.is_null() {
            let _tp_guard = RawPdfTextPageGuard {
                bindings,
                handle: tp,
            };
            read_text_obj_string(bindings, obj, tp)
        } else {
            String::new()
        }
    };

    Ok(Some((
        WorkerFlatEmbeddedFontMeta {
            raw_font_name,
            font_name,
            is_embedded,
            is_bold,
            is_italic,
            weight,
            italic_angle,
            sample_text,
        },
        font_bytes,
    )))
}

struct RawPdfFontGuard<'a> {
    bindings: &'a dyn PdfiumLibraryBindings,
    handle: FPDF_FONT,
}

impl Drop for RawPdfFontGuard<'_> {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            self.bindings.FPDFFont_Close(self.handle);
            self.handle = std::ptr::null_mut();
        }
    }
}

pub(crate) fn split_text_runs_by_scope(
    new_text: &str,
    scope: &str,
    covered_in_original: &HashSet<char>,
    selection_start: Option<usize>,
    selection_end: Option<usize>,
) -> Vec<FlatTextRunSpec> {
    if new_text.is_empty() {
        return Vec::new();
    }
    let chars: Vec<char> = new_text.chars().collect();
    let sel_range = match (selection_start, selection_end) {
        (Some(s), Some(e)) => {
            let s_c = s.min(chars.len());
            let e_c = e.min(chars.len()).max(s_c);
            s_c..e_c
        }
        _ => 0..0,
    };

    if scope != "missing-chars" && scope != "selection" {
        return vec![FlatTextRunSpec {
            text: new_text.to_string(),
            use_replacement_font: true,
        }];
    }

    let mut runs: Vec<FlatTextRunSpec> = Vec::new();
    for (idx, &ch) in chars.iter().enumerate() {
        let use_repl = if ch.is_whitespace() && !runs.is_empty() {
            if scope == "selection" && sel_range.contains(&idx) {
                true
            } else {
                runs.last().unwrap().use_replacement_font
            }
        } else if scope == "selection" {
            sel_range.contains(&idx) || (!ch.is_whitespace() && !covered_in_original.contains(&ch))
        } else {
            !ch.is_whitespace() && !covered_in_original.contains(&ch)
        };

        if let Some(last) = runs.last_mut() {
            if last.use_replacement_font == use_repl {
                last.text.push(ch);
                continue;
            }
        }
        runs.push(FlatTextRunSpec {
            text: ch.to_string(),
            use_replacement_font: use_repl,
        });
    }
    runs
}

pub(crate) fn compute_alignment_anchor_shift(
    align: &str,
    orig_width_pt: f64,
    new_width_pt: f64,
    base_unit_x: f64,
    base_unit_y: f64,
) -> (f64, f64) {
    let delta = new_width_pt - orig_width_pt;
    let shift_along = match align {
        "center" => -delta * 0.5,
        "right" => -delta,
        _ => 0.0,
    };
    (shift_along * base_unit_x, shift_along * base_unit_y)
}

pub(crate) fn wrap_paragraph_lines(
    text: &str,
    max_width_pt: f32,
    font_size_pt: f32,
    letter_spacing_pt: f32,
    aspect_x: f32,
    char_width_em: impl Fn(char) -> f32,
) -> Vec<String> {
    let norm = text.replace("\r\n", "\n").replace('\r', "\n");
    let fs = font_size_pt.max(1.0);
    let ax = if aspect_x.is_finite() {
        aspect_x.clamp(0.25, 4.0)
    } else {
        1.0
    };
    let edge_tol_pt = (fs * ax * 0.22).min(4.0);
    let max_w = (max_width_pt + edge_tol_pt).max(fs);
    let track = if letter_spacing_pt.is_finite() {
        letter_spacing_pt
    } else {
        0.0
    };

    let measure_str = |s: &str| -> f32 {
        let mut w = 0.0f32;
        let mut n = 0usize;
        for ch in s.chars() {
            w += char_width_em(ch).max(0.0) * fs;
            n += 1;
        }
        if n > 1 {
            w += (n - 1) as f32 * track;
        }
        w
    };

    let mut out_lines: Vec<String> = Vec::new();
    for para in norm.split('\n') {
        if para.trim().is_empty() {
            out_lines.push(String::new());
            continue;
        }
        let mut cur_line = String::new();
        for word in para.split_whitespace() {
            let candidate = if cur_line.is_empty() {
                word.to_string()
            } else {
                format!("{cur_line} {word}")
            };
            if measure_str(&candidate) <= max_w {
                cur_line = candidate;
                continue;
            }
            if !cur_line.is_empty() {
                out_lines.push(std::mem::take(&mut cur_line));
            }
            if measure_str(word) <= max_w {
                cur_line = word.to_string();
            } else {
                // Hard-break single word wider than max_w
                for ch in word.chars() {
                    let mut next = cur_line.clone();
                    next.push(ch);
                    if !cur_line.is_empty() && measure_str(&next) > max_w {
                        out_lines.push(std::mem::take(&mut cur_line));
                    }
                    cur_line.push(ch);
                }
            }
        }
        if !cur_line.is_empty() {
            out_lines.push(cur_line);
        }
    }

    if out_lines.is_empty() {
        out_lines.push(String::new());
    }
    out_lines
}

pub(crate) fn split_paragraph_lines_no_wrap(text: &str) -> Vec<String> {
    let norm = text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<String> = norm.split('\n').map(|s| s.to_string()).collect();
    if lines.is_empty() {
        vec![String::new()]
    } else {
        lines
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn compute_paragraph_line_origin(
    line0_origin: (f64, f64),
    line0_base_proj: f64,
    block_left_base: f64,
    align_ref_width: f64,
    line_width_pt: f64,
    align: &str,
    u_base: (f64, f64),
    u_down: (f64, f64),
    step_down: f64,
) -> (f64, f64) {
    let delta_left = block_left_base - line0_base_proj;
    let anchor_x = line0_origin.0 + u_base.0 * delta_left;
    let anchor_y = line0_origin.1 + u_base.1 * delta_left;
    let align_off = match align {
        "center" => (align_ref_width - line_width_pt) * 0.5,
        "right" => align_ref_width - line_width_pt,
        _ => 0.0,
    };
    (
        anchor_x + u_base.0 * align_off + u_down.0 * step_down,
        anchor_y + u_base.1 * align_off + u_down.1 * step_down,
    )
}

fn load_standard_font_into_doc<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    doc_handle: FPDF_DOCUMENT,
    standard_font_name: &str,
) -> Result<RawPdfFontGuard<'a>, String> {
    let handle = bindings.FPDFText_LoadStandardFont(doc_handle, standard_font_name);
    if handle.is_null() {
        return Err(format!(
            "FPDFText_LoadStandardFont returned null for '{standard_font_name}'"
        ));
    }
    Ok(RawPdfFontGuard { bindings, handle })
}

fn load_replacement_font_into_doc<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    doc_handle: FPDF_DOCUMENT,
    replacement_font_bytes: &[u8],
    standard_font_fallback: Option<&str>,
) -> Result<RawPdfFontGuard<'a>, String> {
    if !replacement_font_bytes.is_empty() {
        return load_subset_font_into_doc(bindings, doc_handle, replacement_font_bytes);
    }
    if let Some(std_name) = standard_font_fallback.map(str::trim).filter(|s| !s.is_empty()) {
        return load_standard_font_into_doc(bindings, doc_handle, std_name);
    }
    Err(
        "MISSING_GLYPHS: In-place round-trip verification failed and no replacement font was provided"
            .to_string(),
    )
}

fn load_subset_font_into_doc<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    doc_handle: FPDF_DOCUMENT,
    font_bytes: &[u8],
) -> Result<RawPdfFontGuard<'a>, String> {
    if font_bytes.is_empty() {
        return Err("MISSING_GLYPHS: Empty replacement font buffer".to_string());
    }
    const FPDF_FONT_TYPE1_VAL: c_int = 1;
    const FPDF_FONT_TRUETYPE_VAL: c_int = 2;
    let is_otf_cff = font_bytes.len() >= 4 && &font_bytes[0..4] == b"OTTO";

    let try_load = |font_type: c_int, cid: bool| -> FPDF_FONT {
        bindings.FPDFText_LoadFont(
            doc_handle,
            font_bytes.as_ptr(),
            font_bytes.len() as c_uint,
            font_type,
            bindings.bool_to_pdfium(cid),
        )
    };

    let mut handle = try_load(FPDF_FONT_TRUETYPE_VAL, true);
    if handle.is_null() {
        handle = try_load(FPDF_FONT_TRUETYPE_VAL, false);
    }
    if handle.is_null() && is_otf_cff {
        handle = try_load(FPDF_FONT_TYPE1_VAL, true);
        if handle.is_null() {
            handle = try_load(FPDF_FONT_TYPE1_VAL, false);
        }
    }
    if handle.is_null() {
        return Err("Failed to load subsetted font into PDF document via PDFium".to_string());
    }
    Ok(RawPdfFontGuard { bindings, handle })
}

struct CapturedTextObjStyle {
    eff_mat: Affine2D,
    unit_mat: Affine2D,
    orig_font: FPDF_FONT,
    eff_font_size_pt: f32,
    fill_rgba: [c_uint; 4],
    stroke_rgba: Option<[c_uint; 4]>,
    stroke_width: f32,
    render_mode: FPDF_TEXT_RENDERMODE,
    u_base: (f64, f64),
    u_down: (f64, f64),
}

fn capture_text_obj_style(
    bindings: &dyn PdfiumLibraryBindings,
    obj: FPDF_PAGEOBJECT,
    parent_ctm: Affine2D,
    font_size_pt_override: Option<f32>,
    fill_color_rgba_override: Option<[u32; 4]>,
) -> CapturedTextObjStyle {
    let obj_mat = read_page_obj_matrix(bindings, obj);
    let eff_mat = mul_matrix(parent_ctm, obj_mat);
    let orig_font = bindings.FPDFTextObj_GetFont(obj);

    let mut raw_fs: c_float = 0.0;
    let base_fs = if bindings.is_true(bindings.FPDFTextObj_GetFontSize(obj, &mut raw_fs))
        && raw_fs.is_finite()
        && raw_fs > 0.0
    {
        raw_fs as f64
    } else {
        12.0
    };
    let sx = eff_mat.m_xx.hypot(eff_mat.m_xy).max(1e-4);
    let sy = eff_mat.m_yx.hypot(eff_mat.m_yy).max(1e-4);
    let orig_eff_fs = (base_fs * sy) as f32;
    let eff_font_size_pt = font_size_pt_override
        .filter(|v| v.is_finite() && *v > 0.5)
        .unwrap_or(orig_eff_fs);

    // Preserve rotation and any horizontal condensation/expansion ratio while normalizing
    // Y scale to 1.0 so FPDFPageObj_CreateTextObj(doc, font, eff_font_size_pt) never double-scales.
    let aspect_x = (sx / sy).clamp(0.25, 4.0);
    let u_base = (eff_mat.m_xx / sx, eff_mat.m_xy / sx);
    let u_up = (eff_mat.m_yx / sy, eff_mat.m_yy / sy);
    let u_down = (-u_up.0, -u_up.1);
    let unit_mat = Affine2D {
        m_xx: u_base.0 * aspect_x,
        m_xy: u_base.1 * aspect_x,
        m_yx: u_up.0,
        m_yy: u_up.1,
        tx: eff_mat.tx,
        ty: eff_mat.ty,
    };

    let fill_rgba = if let Some([r, g, b, a]) = fill_color_rgba_override {
        [r as c_uint, g as c_uint, b as c_uint, a as c_uint]
    } else {
        let (mut r, mut g, mut b, mut a) = (0, 0, 0, 255);
        let _ = bindings.FPDFPageObj_GetFillColor(obj, &mut r, &mut g, &mut b, &mut a);
        [r, g, b, a]
    };

    let stroke_rgba = {
        let (mut r, mut g, mut b, mut a) = (0, 0, 0, 0);
        if bindings.is_true(bindings.FPDFPageObj_GetStrokeColor(
            obj, &mut r, &mut g, &mut b, &mut a,
        )) && a > 0
        {
            Some([r, g, b, a])
        } else {
            None
        }
    };
    let mut sw: c_float = 0.0;
    let stroke_width = if bindings.is_true(bindings.FPDFPageObj_GetStrokeWidth(obj, &mut sw))
        && sw.is_finite()
        && sw > 0.0
    {
        sw
    } else {
        0.0
    };
    let render_mode = bindings.FPDFTextObj_GetTextRenderMode(obj);

    CapturedTextObjStyle {
        eff_mat,
        unit_mat,
        orig_font,
        eff_font_size_pt,
        fill_rgba,
        stroke_rgba,
        stroke_width,
        render_mode,
        u_base,
        u_down,
    }
}

fn measure_objects_interval_along_axis(
    bindings: &dyn PdfiumLibraryBindings,
    page_handle: FPDF_PAGE,
    paths: &[Vec<usize>],
    axis_x: f64,
    axis_y: f64,
) -> Option<(f64, f64)> {
    let mut min_p = f64::INFINITY;
    let mut max_p = f64::NEG_INFINITY;
    for path in paths {
        let Ok((obj, _, ctm)) = resolve_object_path(bindings, page_handle, path) else {
            continue;
        };
        let (mut l, mut b, mut r, mut t) = (0.0f32, 0.0f32, 0.0f32, 0.0f32);
        if !bindings.is_true(bindings.FPDFPageObj_GetBounds(obj, &mut l, &mut b, &mut r, &mut t)) {
            continue;
        }
        for (px, py) in [
            ctm.transform_point(l as f64, b as f64),
            ctm.transform_point(r as f64, b as f64),
            ctm.transform_point(l as f64, t as f64),
            ctm.transform_point(r as f64, t as f64),
        ] {
            let proj = px * axis_x + py * axis_y;
            if proj.is_finite() {
                min_p = min_p.min(proj);
                max_p = max_p.max(proj);
            }
        }
    }
    if min_p.is_finite() && max_p.is_finite() {
        Some((min_p, max_p))
    } else {
        None
    }
}

fn normalize_roundtrip_whitespace(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_space = false;
    for ch in s.chars() {
        if ch == ' ' || ch == '\u{00A0}' {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    while out.ends_with(' ') {
        out.pop();
    }
    out
}

pub(crate) fn flat_edit_roundtrip_text_matches(readback: &str, expected: &str) -> bool {
    normalize_roundtrip_whitespace(readback) == normalize_roundtrip_whitespace(expected)
}

fn median_f64_step(diffs: &mut [f64]) -> Option<f32> {
    if diffs.is_empty() {
        return None;
    }
    diffs.sort_by(|a, b| a.total_cmp(b));
    let mid = diffs.len() / 2;
    let val = if diffs.len() % 2 == 1 {
        diffs[mid]
    } else {
        (diffs[mid - 1] + diffs[mid]) * 0.5
    };
    Some(val as f32)
}

fn measure_objects_span_along_axis(
    bindings: &dyn PdfiumLibraryBindings,
    page_handle: FPDF_PAGE,
    paths: &[Vec<usize>],
    axis_x: f64,
    axis_y: f64,
) -> Option<f64> {
    measure_objects_interval_along_axis(bindings, page_handle, paths, axis_x, axis_y)
        .map(|(min_p, max_p)| (max_p - min_p).max(0.0))
}

fn measure_single_obj_span_along_axis(
    bindings: &dyn PdfiumLibraryBindings,
    obj: FPDF_PAGEOBJECT,
    ctm: Affine2D,
    axis_x: f64,
    axis_y: f64,
) -> Option<f64> {
    let (mut l, mut b, mut r, mut t) = (0.0f32, 0.0f32, 0.0f32, 0.0f32);
    if !bindings.is_true(bindings.FPDFPageObj_GetBounds(obj, &mut l, &mut b, &mut r, &mut t)) {
        return None;
    }
    let mut min_p = f64::INFINITY;
    let mut max_p = f64::NEG_INFINITY;
    for (px, py) in [
        ctm.transform_point(l as f64, b as f64),
        ctm.transform_point(r as f64, b as f64),
        ctm.transform_point(l as f64, t as f64),
        ctm.transform_point(r as f64, t as f64),
    ] {
        let proj = px * axis_x + py * axis_y;
        if proj.is_finite() {
            min_p = min_p.min(proj);
            max_p = max_p.max(proj);
        }
    }
    if min_p.is_finite() && max_p.is_finite() {
        Some((max_p - min_p).max(0.0))
    } else {
        None
    }
}

fn measure_raw_objs_interval_along_axis(
    bindings: &dyn PdfiumLibraryBindings,
    objs: &[FPDF_PAGEOBJECT],
    axis_x: f64,
    axis_y: f64,
) -> Option<(f64, f64)> {
    let mut min_p = f64::INFINITY;
    let mut max_p = f64::NEG_INFINITY;
    for &obj in objs {
        if obj.is_null() {
            continue;
        }
        let (mut l, mut b, mut r, mut t) = (0.0f32, 0.0f32, 0.0f32, 0.0f32);
        if !bindings.is_true(bindings.FPDFPageObj_GetBounds(obj, &mut l, &mut b, &mut r, &mut t)) {
            continue;
        }
        for (px, py) in [(l as f64, b as f64), (r as f64, b as f64), (l as f64, t as f64), (r as f64, t as f64)] {
            let proj = px * axis_x + py * axis_y;
            if proj.is_finite() {
                min_p = min_p.min(proj);
                max_p = max_p.max(proj);
            }
        }
    }
    if min_p.is_finite() && max_p.is_finite() {
        Some((min_p, max_p))
    } else {
        None
    }
}

fn char_advance_pt(
    bindings: &dyn PdfiumLibraryBindings,
    font: FPDF_FONT,
    widths_em: &HashMap<char, f32>,
    ch: char,
    eff_font_size_pt: f32,
) -> f64 {
    if let Some(&w_em) = widths_em.get(&ch) {
        if w_em.is_finite() && w_em >= 0.0 {
            return (w_em * eff_font_size_pt) as f64;
        }
    }
    let mut w: c_float = 0.0;
    if !font.is_null()
        && bindings.is_true(bindings.FPDFFont_GetGlyphWidth(
            font,
            ch as c_uint,
            eff_font_size_pt,
            &mut w,
        ))
        && w.is_finite()
        && w >= 0.0
    {
        return w as f64;
    }
    if ch == ' ' {
        (eff_font_size_pt * 0.28) as f64
    } else {
        (eff_font_size_pt * 0.52) as f64
    }
}

struct UnattachedPageObjectsGuard<'a> {
    bindings: &'a dyn PdfiumLibraryBindings,
    objs: Vec<FPDF_PAGEOBJECT>,
}

impl<'a> UnattachedPageObjectsGuard<'a> {
    fn new(bindings: &'a dyn PdfiumLibraryBindings, objs: Vec<FPDF_PAGEOBJECT>) -> Self {
        Self { bindings, objs }
    }

    fn as_slice(&self) -> &[FPDF_PAGEOBJECT] {
        &self.objs
    }

    fn take_all(mut self) -> Vec<FPDF_PAGEOBJECT> {
        std::mem::take(&mut self.objs)
    }
}

impl Drop for UnattachedPageObjectsGuard<'_> {
    fn drop(&mut self) {
        for obj in self.objs.drain(..) {
            if !obj.is_null() {
                self.bindings.FPDFPageObj_Destroy(obj);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn create_positioned_text_objects_tracked(
    bindings: &dyn PdfiumLibraryBindings,
    doc_handle: FPDF_DOCUMENT,
    font: FPDF_FONT,
    style: &CapturedTextObjStyle,
    origin_x: f64,
    origin_y: f64,
    text: &str,
    letter_spacing_pt: f32,
    widths_em: &HashMap<char, f32>,
) -> Result<(Vec<(FPDF_PAGEOBJECT, String)>, f64), String> {
    let apply_style = |obj: FPDF_PAGEOBJECT, tx: f64, ty: f64| {
        let mat = FS_MATRIX {
            a: style.unit_mat.m_xx as c_float,
            b: style.unit_mat.m_xy as c_float,
            c: style.unit_mat.m_yx as c_float,
            d: style.unit_mat.m_yy as c_float,
            e: tx as c_float,
            f: ty as c_float,
        };
        let _ = bindings.FPDFPageObj_SetMatrix(obj, &mat);
        let [fr, fg, fb, fa] = style.fill_rgba;
        let _ = bindings.FPDFPageObj_SetFillColor(obj, fr, fg, fb, fa);
        if let Some([sr, sg, sb, sa]) = style.stroke_rgba {
            let _ = bindings.FPDFPageObj_SetStrokeColor(obj, sr, sg, sb, sa);
            if style.stroke_width > 0.0 {
                let _ = bindings.FPDFPageObj_SetStrokeWidth(obj, style.stroke_width);
            }
        }
        if style.render_mode >= 0 {
            let _ = bindings.FPDFTextObj_SetTextRenderMode(obj, style.render_mode);
        }
    };

    let clean_text: String = text
        .chars()
        .filter(|c| !matches!(c, '\r' | '\n'))
        .collect();
    if clean_text.is_empty() {
        return Ok((Vec::new(), 0.0));
    }

    let track = if letter_spacing_pt.is_finite() {
        letter_spacing_pt as f64
    } else {
        0.0
    };
    let aspect_x = {
        let ax = style.unit_mat.m_xx.hypot(style.unit_mat.m_xy);
        if ax.is_finite() && ax > 1e-4 {
            ax
        } else {
            1.0
        }
    };

    // Always emit a single whole-run text object; non-zero tracking is injected
    // as genuine PDF `<tc> Tc` by `desktop_flat_edit_preserve.rs`.
    let obj = bindings.FPDFPageObj_CreateTextObj(doc_handle, font, style.eff_font_size_pt);
    if obj.is_null() {
        return Err("FPDFPageObj_CreateTextObj returned null".to_string());
    }
    if !bindings.is_true(bindings.FPDFText_SetText_str(obj, &clean_text)) {
        bindings.FPDFPageObj_Destroy(obj);
        return Err("FPDFText_SetText failed on newly created text object".to_string());
    }
    apply_style(obj, origin_x, origin_y);
    let mut nat_advance = 0.0f64;
    let mut char_count = 0usize;
    for ch in clean_text.chars() {
        nat_advance +=
            char_advance_pt(bindings, font, widths_em, ch, style.eff_font_size_pt) * aspect_x;
        char_count += 1;
    }
    let advance = (nat_advance + (char_count as f64) * track).max(0.0);
    Ok((vec![(obj, clean_text)], advance))
}

#[allow(clippy::too_many_arguments)]
fn create_positioned_text_objects(
    bindings: &dyn PdfiumLibraryBindings,
    doc_handle: FPDF_DOCUMENT,
    font: FPDF_FONT,
    style: &CapturedTextObjStyle,
    origin_x: f64,
    origin_y: f64,
    text: &str,
    letter_spacing_pt: f32,
    widths_em: &HashMap<char, f32>,
) -> Result<(Vec<FPDF_PAGEOBJECT>, f64), String> {
    create_positioned_text_objects_tracked(
        bindings,
        doc_handle,
        font,
        style,
        origin_x,
        origin_y,
        text,
        letter_spacing_pt,
        widths_em,
    )
    .map(|(pairs, adv)| (pairs.into_iter().map(|(o, _)| o).collect(), adv))
}

fn remove_paths_on_page(
    bindings: &dyn PdfiumLibraryBindings,
    page_handle: FPDF_PAGE,
    object_paths: &[Vec<usize>],
) -> Result<(), String> {
    let sorted = sort_and_dedup_delete_paths(object_paths);
    for path in &sorted {
        let (obj, parent_form_opt, _) = resolve_object_path(bindings, page_handle, path)?;
        let removed = if let Some(form_obj) = parent_form_opt {
            bindings.is_true(bindings.FPDFFormObj_RemoveObject(form_obj, obj))
        } else {
            bindings.is_true(bindings.FPDFPage_RemoveObject(page_handle, obj))
        };
        if !removed {
            return Err(format!("Failed to remove page object at path {:?}", path));
        }
        bindings.FPDFPageObj_Destroy(obj);
    }
    Ok(())
}

fn insert_page_object_at_index(
    bindings: &dyn PdfiumLibraryBindings,
    page: FPDF_PAGE,
    page_obj: FPDF_PAGEOBJECT,
    index: usize,
) {
    #[cfg(target_os = "windows")]
    {
        type FpdfInsertObjAtIndexFn =
            unsafe extern "system" fn(page: FPDF_PAGE, page_obj: FPDF_PAGEOBJECT, index: usize) -> FPDF_BOOL;
        static RESOLVED_FN: std::sync::OnceLock<Option<FpdfInsertObjAtIndexFn>> =
            std::sync::OnceLock::new();
        let fn_opt = *RESOLVED_FN.get_or_init(|| unsafe {
            use windows::core::s;
            use windows::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress};
            let hmod = GetModuleHandleA(s!("pdfium.dll")).ok()?;
            let proc = GetProcAddress(hmod, s!("FPDFPage_InsertObjectAtIndex"))?;
            Some(std::mem::transmute::<
                unsafe extern "system" fn() -> isize,
                FpdfInsertObjAtIndexFn,
            >(proc))
        });
        if let Some(insert_at) = fn_opt {
            if bindings.is_true(unsafe { insert_at(page, page_obj, index) }) {
                return;
            }
        }
    }
    #[cfg(unix)]
    {
        type FpdfInsertObjAtIndexFn =
            unsafe extern "C" fn(page: FPDF_PAGE, page_obj: FPDF_PAGEOBJECT, index: usize) -> FPDF_BOOL;
        static RESOLVED_FN: std::sync::OnceLock<Option<FpdfInsertObjAtIndexFn>> =
            std::sync::OnceLock::new();
        let fn_opt = *RESOLVED_FN.get_or_init(|| unsafe {
            let sym = c"FPDFPage_InsertObjectAtIndex".as_ptr();
            let mut ptr = libc::dlsym(libc::RTLD_DEFAULT, sym);
            if ptr.is_null() {
                #[cfg(target_os = "macos")]
                let lib_name = c"libpdfium.dylib".as_ptr();
                #[cfg(not(target_os = "macos"))]
                let lib_name = c"libpdfium.so".as_ptr();
                let handle = libc::dlopen(lib_name, libc::RTLD_NOLOAD | libc::RTLD_LAZY);
                if !handle.is_null() {
                    ptr = libc::dlsym(handle, sym);
                    libc::dlclose(handle);
                }
            }
            if ptr.is_null() {
                None
            } else {
                Some(std::mem::transmute::<
                    *mut libc::c_void,
                    FpdfInsertObjAtIndexFn,
                >(ptr))
            }
        });
        if let Some(insert_at) = fn_opt {
            if bindings.is_true(unsafe { insert_at(page, page_obj, index) }) {
                return;
            }
        }
    }
    #[cfg(not(any(target_os = "windows", unix)))]
    let _ = index;
    bindings.FPDFPage_InsertObject(page, page_obj);
}

fn compute_insert_z_index(object_paths: &[Vec<usize>]) -> usize {
    object_paths
        .iter()
        .filter_map(|p| {
            p.first().map(|&top| if p.len() > 1 { top + 1 } else { top })
        })
        .min()
        .unwrap_or(0)
}

fn collect_object_origins(
    bindings: &dyn PdfiumLibraryBindings,
    page_handle: FPDF_PAGE,
    object_paths: &[Vec<usize>],
) -> Vec<(f64, f64)> {
    let mut origins = Vec::with_capacity(object_paths.len());
    for path in object_paths {
        if let Ok((obj, _, ctm)) = resolve_object_path(bindings, page_handle, path) {
            let eff = mul_matrix(ctm, read_page_obj_matrix(bindings, obj));
            origins.push((eff.tx, eff.ty));
        }
    }
    origins
}

fn measure_objects_letter_spacing_pt(
    bindings: &dyn PdfiumLibraryBindings,
    page_handle: FPDF_PAGE,
    object_paths: &[Vec<usize>],
    u_base: (f64, f64),
) -> Option<f32> {
    if object_paths.is_empty() {
        return None;
    }
    let text_page = bindings.FPDFText_LoadPage(page_handle);
    if text_page.is_null() {
        return None;
    }
    let _tp_guard = RawPdfTextPageGuard {
        bindings,
        handle: text_page,
    };
    let text_page_chars = collect_text_page_chars_by_object(bindings, text_page);
    let empty_widths: HashMap<char, f32> = HashMap::new();
    let mut glyph_width_cache: HashMap<(usize, u32, u32), f64> = HashMap::new();

    struct ObjStepGroup {
        base_proj: f64,
        leading_ws: bool,
        trailing_ws: bool,
        steps: Vec<FlatTextGlyphStep>,
    }

    let mut groups: Vec<ObjStepGroup> = Vec::with_capacity(object_paths.len());
    for path in object_paths {
        let Ok((obj, _, ctm)) = resolve_object_path(bindings, page_handle, path) else {
            continue;
        };
        if bindings.FPDFPageObj_GetType(obj) != FPDF_PAGEOBJ_TEXT_TYPE {
            continue;
        }
        let font = bindings.FPDFTextObj_GetFont(obj);
        let obj_mat = read_page_obj_matrix(bindings, obj);
        let eff_mat = mul_matrix(ctm, obj_mat);

        let mut raw_fs: c_float = 0.0;
        let base_fs = if bindings.is_true(bindings.FPDFTextObj_GetFontSize(obj, &mut raw_fs))
            && raw_fs.is_finite()
            && raw_fs > 0.0
        {
            raw_fs as f64
        } else {
            12.0
        };
        let sx = eff_mat.m_xx.hypot(eff_mat.m_xy).max(1e-4);
        let sy = eff_mat.m_yx.hypot(eff_mat.m_yy).max(1e-4);
        let font_size_pt = if sy.is_finite() && sy > 1e-4 {
            (base_fs * sy) as f32
        } else {
            base_fs as f32
        };
        let aspect_x = (sx / sy).clamp(0.25, 4.0);
        let font_key = font as usize;
        let fs_bits = font_size_pt.to_bits();
        let mut lookup_natural_advance = |ch: char| -> f64 {
            let cache_key = (font_key, ch as u32, fs_bits);
            let base_adv = if let Some(&cached) = glyph_width_cache.get(&cache_key) {
                cached
            } else {
                let computed = char_advance_pt(bindings, font, &empty_widths, ch, font_size_pt);
                glyph_width_cache.insert(cache_key, computed);
                computed
            };
            base_adv * aspect_x
        };

        let obj_text = read_text_obj_string(bindings, obj, text_page);
        let leading_ws = obj_text.starts_with(char::is_whitespace);
        let trailing_ws = obj_text.ends_with(char::is_whitespace);
        let mut steps: Vec<FlatTextGlyphStep> = Vec::new();
        if let Some(entries) = text_page_chars.get(&(obj as usize)) {
            steps.reserve(entries.len());
            for entry in entries {
                if entry.is_break {
                    steps.push(FlatTextGlyphStep::Break);
                } else {
                    steps.push(FlatTextGlyphStep::Glyph {
                        ox: entry.ox,
                        oy: entry.oy,
                        natural_advance_pt: lookup_natural_advance(entry.ch),
                    });
                }
            }
        } else {
            let trimmed = obj_text.trim();
            let mut trimmed_chars = trimmed.chars();
            if let (Some(ch), None) = (trimmed_chars.next(), trimmed_chars.next()) {
                if leading_ws {
                    steps.push(FlatTextGlyphStep::Break);
                }
                steps.push(FlatTextGlyphStep::Glyph {
                    ox: eff_mat.tx,
                    oy: eff_mat.ty,
                    natural_advance_pt: lookup_natural_advance(ch),
                });
                if trailing_ws {
                    steps.push(FlatTextGlyphStep::Break);
                }
            }
        }

        groups.push(ObjStepGroup {
            base_proj: eff_mat.tx * u_base.0 + eff_mat.ty * u_base.1,
            leading_ws,
            trailing_ws,
            steps,
        });
    }

    if groups.is_empty() {
        return None;
    }
    groups.sort_by(|a, b| a.base_proj.total_cmp(&b.base_proj));

    let mut combined: Vec<FlatTextGlyphStep> = Vec::new();
    let mut prev_trailing_ws = false;
    for (idx, g) in groups.into_iter().enumerate() {
        if idx > 0 && (prev_trailing_ws || g.leading_ws) {
            combined.push(FlatTextGlyphStep::Break);
        }
        prev_trailing_ws = g.trailing_ws;
        combined.extend(g.steps);
    }

    compute_consistent_letter_spacing_pt(&combined, u_base)
}

#[cfg(target_os = "windows")]
unsafe fn resolve_pdfium_symbol(name: &std::ffi::CStr) -> Option<unsafe extern "system" fn() -> isize> {
    use windows::core::PCSTR;
    use windows::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress};
    let hmod = GetModuleHandleA(windows::core::s!("pdfium.dll")).ok()?;
    GetProcAddress(hmod, PCSTR(name.as_ptr() as *const u8))
}

#[cfg(unix)]
unsafe fn resolve_pdfium_symbol(name: &std::ffi::CStr) -> Option<*mut libc::c_void> {
    let mut ptr = libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr());
    if ptr.is_null() {
        #[cfg(target_os = "macos")]
        let lib_name = c"libpdfium.dylib".as_ptr();
        #[cfg(not(target_os = "macos"))]
        let lib_name = c"libpdfium.so".as_ptr();
        let handle = libc::dlopen(lib_name, libc::RTLD_NOLOAD | libc::RTLD_LAZY);
        if !handle.is_null() {
            ptr = libc::dlsym(handle, name.as_ptr());
            libc::dlclose(handle);
        }
    }
    if ptr.is_null() {
        None
    } else {
        Some(ptr)
    }
}

#[cfg(target_os = "windows")]
type FpdfPageFlattenFn = unsafe extern "system" fn(page: FPDF_PAGE, n_flag: c_int) -> c_int;

#[cfg(unix)]
type FpdfPageFlattenFn = unsafe extern "C" fn(page: FPDF_PAGE, n_flag: c_int) -> c_int;

fn resolve_fpdf_page_flatten() -> Result<FpdfPageFlattenFn, String> {
    #[cfg(any(target_os = "windows", unix))]
    {
        let proc = unsafe { resolve_pdfium_symbol(c"FPDFPage_Flatten") }.ok_or_else(|| {
            "pdfium library does not export FPDFPage_Flatten".to_string()
        })?;
        Ok(unsafe { std::mem::transmute::<_, FpdfPageFlattenFn>(proc) })
    }
    #[cfg(not(any(target_os = "windows", unix)))]
    {
        Err("FPDFPage_Flatten is not supported on this platform".to_string())
    }
}

pub(crate) fn flatten_native_annots_for_print_bytes(
    bindings: &dyn PdfiumLibraryBindings,
    pdf_bytes: &[u8],
) -> Result<(Vec<u8>, bool), String> {
    const FLAT_PRINT: c_int = 1;
    const FLATTEN_FAIL: c_int = 0;
    const FLATTEN_SUCCESS: c_int = 1;
    const FLATTEN_NOTHINGTODO: c_int = 2;

    if pdf_bytes.is_empty() {
        return Err("PDF payload is empty".to_string());
    }

    let doc_handle = bindings.FPDF_LoadMemDocument(pdf_bytes, None);
    if doc_handle.is_null() {
        return Err("Failed to load PDF document in PDFium for print annotation flatten".to_string());
    }
    let mut form_fill_info: Box<FPDF_FORMFILLINFO> = Box::new(unsafe { std::mem::zeroed() });
    form_fill_info.version = 1;
    let form_handle = bindings.FPDFDOC_InitFormFillEnvironment(
        doc_handle,
        form_fill_info.as_mut() as *mut FPDF_FORMFILLINFO,
    );
    let _doc_guard = RawPdfDocGuard {
        bindings,
        handle: doc_handle,
        form_handle,
        _form_fill_info: form_fill_info,
    };

    let fpdf_page_flatten = resolve_fpdf_page_flatten()?;
    let page_count = bindings.FPDF_GetPageCount(doc_handle);
    if page_count <= 0 {
        return Ok((pdf_bytes.to_vec(), false));
    }

    let mut any_flattened = false;
    for page_idx in 0..page_count {
        let page_handle = bindings.FPDF_LoadPage(doc_handle, page_idx);
        if page_handle.is_null() {
            return Err(format!(
                "Failed to load PDF page {} for print annotation flatten",
                page_idx + 1
            ));
        }
        let _page_guard = RawPdfPageGuard {
            bindings,
            handle: page_handle,
        };

        let annot_count = bindings.FPDFPage_GetAnnotCount(page_handle);
        if annot_count <= 0 {
            continue;
        }

        let _form_page_guard = if !form_handle.is_null() {
            bindings.FORM_OnAfterLoadPage(page_handle, form_handle);
            Some(RawFormPageGuard {
                bindings,
                page_handle,
                form_handle,
            })
        } else {
            None
        };

        let res = unsafe { fpdf_page_flatten(page_handle, FLAT_PRINT) };
        match res {
            FLATTEN_SUCCESS => {
                any_flattened = true;
            }
            FLATTEN_NOTHINGTODO => {}
            FLATTEN_FAIL => {
                return Err(format!(
                    "FPDFPage_Flatten failed on page {} (FLATTEN_FAIL)",
                    page_idx + 1
                ));
            }
            other => {
                return Err(format!(
                    "FPDFPage_Flatten failed on page {} (code {other})",
                    page_idx + 1
                ));
            }
        }
    }

    if !any_flattened {
        return Ok((pdf_bytes.to_vec(), false));
    }

    let flattened_bytes = save_raw_doc_no_incremental(bindings, doc_handle, None)?;
    Ok((flattened_bytes, true))
}

fn set_text_obj_font_size(
    bindings: &dyn PdfiumLibraryBindings,
    obj: FPDF_PAGEOBJECT,
    font_size: f32,
) -> bool {
    if !font_size.is_finite() || font_size <= 0.1 {
        return false;
    }
    #[cfg(target_os = "windows")]
    {
        type FnType = unsafe extern "system" fn(FPDF_PAGEOBJECT, c_float) -> FPDF_BOOL;
        static RESOLVED: std::sync::OnceLock<Option<FnType>> = std::sync::OnceLock::new();
        let fn_opt = *RESOLVED.get_or_init(|| unsafe {
            let proc = resolve_pdfium_symbol(c"FPDFTextObj_SetFontSize")?;
            Some(std::mem::transmute::<
                unsafe extern "system" fn() -> isize,
                FnType,
            >(proc))
        });
        if let Some(f) = fn_opt {
            return bindings.is_true(unsafe { f(obj, font_size) });
        }
    }
    #[cfg(unix)]
    {
        type FnType = unsafe extern "C" fn(FPDF_PAGEOBJECT, c_float) -> FPDF_BOOL;
        static RESOLVED: std::sync::OnceLock<Option<FnType>> = std::sync::OnceLock::new();
        let fn_opt = *RESOLVED.get_or_init(|| unsafe {
            let proc = resolve_pdfium_symbol(c"FPDFTextObj_SetFontSize")?;
            Some(std::mem::transmute::<*mut libc::c_void, FnType>(proc))
        });
        if let Some(f) = fn_opt {
            return bindings.is_true(unsafe { f(obj, font_size) });
        }
    }
    #[cfg(not(any(target_os = "windows", unix)))]
    let _ = (bindings, obj, font_size);
    false
}

fn utf16le_bytes_to_string(buf: &[u8]) -> String {
    let mut u16s = Vec::with_capacity(buf.len() / 2);
    for pair in buf.chunks_exact(2) {
        let code = u16::from_le_bytes([pair[0], pair[1]]);
        if code == 0 {
            break;
        }
        u16s.push(code);
    }
    String::from_utf16_lossy(&u16s)
}

#[allow(unused_variables)]
fn copy_page_obj_marks(
    bindings: &dyn PdfiumLibraryBindings,
    doc_handle: FPDF_DOCUMENT,
    src_obj: FPDF_PAGEOBJECT,
    dst_obj: FPDF_PAGEOBJECT,
) {
    #[cfg(any(target_os = "windows", unix))]
    {
        #[cfg(target_os = "windows")]
        macro_rules! mark_fn {
            ($sig:ty, $name:expr) => {{
                static CELL: std::sync::OnceLock<Option<$sig>> = std::sync::OnceLock::new();
                *CELL.get_or_init(|| unsafe {
                    let proc = resolve_pdfium_symbol($name)?;
                    Some(std::mem::transmute::<unsafe extern "system" fn() -> isize, $sig>(proc))
                })
            }};
        }
        #[cfg(unix)]
        macro_rules! mark_fn {
            ($sig:ty, $name:expr) => {{
                static CELL: std::sync::OnceLock<Option<$sig>> = std::sync::OnceLock::new();
                *CELL.get_or_init(|| unsafe {
                    let proc = resolve_pdfium_symbol($name)?;
                    Some(std::mem::transmute::<*mut libc::c_void, $sig>(proc))
                })
            }};
        }
        #[cfg(target_os = "windows")]
        type CountMarksFn = unsafe extern "system" fn(FPDF_PAGEOBJECT) -> c_int;
        #[cfg(unix)]
        type CountMarksFn = unsafe extern "C" fn(FPDF_PAGEOBJECT) -> c_int;
        #[cfg(target_os = "windows")]
        type GetMarkFn = unsafe extern "system" fn(FPDF_PAGEOBJECT, std::os::raw::c_ulong) -> *mut std::ffi::c_void;
        #[cfg(unix)]
        type GetMarkFn = unsafe extern "C" fn(FPDF_PAGEOBJECT, std::os::raw::c_ulong) -> *mut std::ffi::c_void;
        #[cfg(target_os = "windows")]
        type AddMarkFn = unsafe extern "system" fn(FPDF_PAGEOBJECT, *const c_char) -> *mut std::ffi::c_void;
        #[cfg(unix)]
        type AddMarkFn = unsafe extern "C" fn(FPDF_PAGEOBJECT, *const c_char) -> *mut std::ffi::c_void;
        #[cfg(target_os = "windows")]
        type MarkStrFn = unsafe extern "system" fn(*mut std::ffi::c_void, *mut std::ffi::c_void, std::os::raw::c_ulong, *mut std::os::raw::c_ulong) -> FPDF_BOOL;
        #[cfg(unix)]
        type MarkStrFn = unsafe extern "C" fn(*mut std::ffi::c_void, *mut std::ffi::c_void, std::os::raw::c_ulong, *mut std::os::raw::c_ulong) -> FPDF_BOOL;
        #[cfg(target_os = "windows")]
        type CountParamsFn = unsafe extern "system" fn(*mut std::ffi::c_void) -> c_int;
        #[cfg(unix)]
        type CountParamsFn = unsafe extern "C" fn(*mut std::ffi::c_void) -> c_int;
        #[cfg(target_os = "windows")]
        type GetParamKeyFn = unsafe extern "system" fn(*mut std::ffi::c_void, std::os::raw::c_ulong, *mut std::ffi::c_void, std::os::raw::c_ulong, *mut std::os::raw::c_ulong) -> FPDF_BOOL;
        #[cfg(unix)]
        type GetParamKeyFn = unsafe extern "C" fn(*mut std::ffi::c_void, std::os::raw::c_ulong, *mut std::ffi::c_void, std::os::raw::c_ulong, *mut std::os::raw::c_ulong) -> FPDF_BOOL;
        #[cfg(target_os = "windows")]
        type GetParamIntFn = unsafe extern "system" fn(*mut std::ffi::c_void, *const c_char, *mut c_int) -> FPDF_BOOL;
        #[cfg(unix)]
        type GetParamIntFn = unsafe extern "C" fn(*mut std::ffi::c_void, *const c_char, *mut c_int) -> FPDF_BOOL;
        #[cfg(target_os = "windows")]
        type SetParamIntFn = unsafe extern "system" fn(FPDF_DOCUMENT, FPDF_PAGEOBJECT, *mut std::ffi::c_void, *const c_char, c_int) -> FPDF_BOOL;
        #[cfg(unix)]
        type SetParamIntFn = unsafe extern "C" fn(FPDF_DOCUMENT, FPDF_PAGEOBJECT, *mut std::ffi::c_void, *const c_char, c_int) -> FPDF_BOOL;
        #[cfg(target_os = "windows")]
        type GetParamFloatFn = unsafe extern "system" fn(*mut std::ffi::c_void, *const c_char, *mut c_float) -> FPDF_BOOL;
        #[cfg(unix)]
        type GetParamFloatFn = unsafe extern "C" fn(*mut std::ffi::c_void, *const c_char, *mut c_float) -> FPDF_BOOL;
        #[cfg(target_os = "windows")]
        type SetParamFloatFn = unsafe extern "system" fn(FPDF_DOCUMENT, FPDF_PAGEOBJECT, *mut std::ffi::c_void, *const c_char, c_float) -> FPDF_BOOL;
        #[cfg(unix)]
        type SetParamFloatFn = unsafe extern "C" fn(FPDF_DOCUMENT, FPDF_PAGEOBJECT, *mut std::ffi::c_void, *const c_char, c_float) -> FPDF_BOOL;
        #[cfg(target_os = "windows")]
        type GetParamStrFn = unsafe extern "system" fn(*mut std::ffi::c_void, *const c_char, *mut std::ffi::c_void, std::os::raw::c_ulong, *mut std::os::raw::c_ulong) -> FPDF_BOOL;
        #[cfg(unix)]
        type GetParamStrFn = unsafe extern "C" fn(*mut std::ffi::c_void, *const c_char, *mut std::ffi::c_void, std::os::raw::c_ulong, *mut std::os::raw::c_ulong) -> FPDF_BOOL;
        #[cfg(target_os = "windows")]
        type SetParamStrFn = unsafe extern "system" fn(FPDF_DOCUMENT, FPDF_PAGEOBJECT, *mut std::ffi::c_void, *const c_char, *const c_char) -> FPDF_BOOL;
        #[cfg(unix)]
        type SetParamStrFn = unsafe extern "C" fn(FPDF_DOCUMENT, FPDF_PAGEOBJECT, *mut std::ffi::c_void, *const c_char, *const c_char) -> FPDF_BOOL;
        #[cfg(target_os = "windows")]
        type GetParamBlobFn = unsafe extern "system" fn(*mut std::ffi::c_void, *const c_char, *mut std::ffi::c_void, std::os::raw::c_ulong, *mut std::os::raw::c_ulong) -> FPDF_BOOL;
        #[cfg(unix)]
        type GetParamBlobFn = unsafe extern "C" fn(*mut std::ffi::c_void, *const c_char, *mut std::ffi::c_void, std::os::raw::c_ulong, *mut std::os::raw::c_ulong) -> FPDF_BOOL;
        #[cfg(target_os = "windows")]
        type SetParamBlobFn = unsafe extern "system" fn(FPDF_DOCUMENT, FPDF_PAGEOBJECT, *mut std::ffi::c_void, *const c_char, *const std::ffi::c_void, std::os::raw::c_ulong) -> FPDF_BOOL;
        #[cfg(unix)]
        type SetParamBlobFn = unsafe extern "C" fn(FPDF_DOCUMENT, FPDF_PAGEOBJECT, *mut std::ffi::c_void, *const c_char, *const std::ffi::c_void, std::os::raw::c_ulong) -> FPDF_BOOL;

        let (Some(count_marks), Some(get_mark), Some(add_mark), Some(get_name)) = (
            mark_fn!(CountMarksFn, c"FPDFPageObj_CountMarks"),
            mark_fn!(GetMarkFn, c"FPDFPageObj_GetMark"),
            mark_fn!(AddMarkFn, c"FPDFPageObj_AddMark"),
            mark_fn!(MarkStrFn, c"FPDFPageObjMark_GetName"),
        ) else {
            return;
        };
        let count = unsafe { count_marks(src_obj) };
        if count <= 0 {
            return;
        }
        let count_params = mark_fn!(CountParamsFn, c"FPDFPageObjMark_CountParams");
        let get_param_key = mark_fn!(GetParamKeyFn, c"FPDFPageObjMark_GetParamKey");
        let get_int = mark_fn!(GetParamIntFn, c"FPDFPageObjMark_GetParamIntValue");
        let set_int = mark_fn!(SetParamIntFn, c"FPDFPageObjMark_SetIntParam");
        let get_float = mark_fn!(GetParamFloatFn, c"FPDFPageObjMark_GetParamFloatValue");
        let set_float = mark_fn!(SetParamFloatFn, c"FPDFPageObjMark_SetFloatParam");
        let get_str = mark_fn!(GetParamStrFn, c"FPDFPageObjMark_GetParamStringValue");
        let set_str = mark_fn!(SetParamStrFn, c"FPDFPageObjMark_SetStringParam");
        let get_blob = mark_fn!(GetParamBlobFn, c"FPDFPageObjMark_GetParamBlobValue");
        let set_blob = mark_fn!(SetParamBlobFn, c"FPDFPageObjMark_SetBlobParam");

        for i in 0..count {
            let src_mark = unsafe { get_mark(src_obj, i as std::os::raw::c_ulong) };
            if src_mark.is_null() {
                continue;
            }
            let mut out_len: std::os::raw::c_ulong = 0;
            if !bindings.is_true(unsafe { get_name(src_mark, std::ptr::null_mut(), 0, &mut out_len) })
                || out_len == 0
                || out_len > 4096
            {
                continue;
            }
            let mut name_buf = vec![0u8; out_len as usize];
            if !bindings.is_true(unsafe {
                get_name(src_mark, name_buf.as_mut_ptr() as *mut std::ffi::c_void, out_len, &mut out_len)
            }) {
                continue;
            }
            let name_str = utf16le_bytes_to_string(&name_buf);
            let Ok(name_c) = std::ffi::CString::new(name_str) else {
                continue;
            };
            let dst_mark = unsafe { add_mark(dst_obj, name_c.as_ptr()) };
            if dst_mark.is_null() {
                continue;
            }
            if let (Some(cp_fn), Some(gk_fn)) = (count_params, get_param_key) {
                let p_count = unsafe { cp_fn(src_mark) };
                for pi in 0..p_count.max(0) {
                    let mut klen: std::os::raw::c_ulong = 0;
                    if !bindings.is_true(unsafe {
                        gk_fn(src_mark, pi as std::os::raw::c_ulong, std::ptr::null_mut(), 0, &mut klen)
                    }) || klen == 0
                        || klen > 4096
                    {
                        continue;
                    }
                    let mut kbuf = vec![0u8; klen as usize];
                    if !bindings.is_true(unsafe {
                        gk_fn(
                            src_mark,
                            pi as std::os::raw::c_ulong,
                            kbuf.as_mut_ptr() as *mut std::ffi::c_void,
                            klen,
                            &mut klen,
                        )
                    }) {
                        continue;
                    }
                    let key_str = utf16le_bytes_to_string(&kbuf);
                    let Ok(key_c) = std::ffi::CString::new(key_str) else {
                        continue;
                    };
                    let mut iv: c_int = 0;
                    if let (Some(gi), Some(si)) = (get_int, set_int) {
                        if bindings.is_true(unsafe { gi(src_mark, key_c.as_ptr(), &mut iv) }) {
                            let _ = unsafe { si(doc_handle, dst_obj, dst_mark, key_c.as_ptr(), iv) };
                            continue;
                        }
                    }
                    let mut fv: c_float = 0.0;
                    if let (Some(gf), Some(sf)) = (get_float, set_float) {
                        if bindings.is_true(unsafe { gf(src_mark, key_c.as_ptr(), &mut fv) }) {
                            let _ = unsafe { sf(doc_handle, dst_obj, dst_mark, key_c.as_ptr(), fv) };
                            continue;
                        }
                    }
                    if let (Some(gs), Some(ss)) = (get_str, set_str) {
                        let mut slen: std::os::raw::c_ulong = 0;
                        if bindings.is_true(unsafe {
                            gs(src_mark, key_c.as_ptr(), std::ptr::null_mut(), 0, &mut slen)
                        }) && slen > 0
                            && slen <= 65_536
                        {
                            let mut sbuf = vec![0u8; slen as usize];
                            if bindings.is_true(unsafe {
                                gs(
                                    src_mark,
                                    key_c.as_ptr(),
                                    sbuf.as_mut_ptr() as *mut std::ffi::c_void,
                                    slen,
                                    &mut slen,
                                )
                            }) {
                                let sval = utf16le_bytes_to_string(&sbuf);
                                if let Ok(sc) = std::ffi::CString::new(sval) {
                                    let _ = unsafe {
                                        ss(doc_handle, dst_obj, dst_mark, key_c.as_ptr(), sc.as_ptr())
                                    };
                                    continue;
                                }
                            }
                        }
                    }
                    if let (Some(gb), Some(sb)) = (get_blob, set_blob) {
                        let mut blen: std::os::raw::c_ulong = 0;
                        if bindings.is_true(unsafe {
                            gb(src_mark, key_c.as_ptr(), std::ptr::null_mut(), 0, &mut blen)
                        }) && blen > 0
                            && blen <= 65_536
                        {
                            let mut bbuf = vec![0u8; blen as usize];
                            if bindings.is_true(unsafe {
                                gb(
                                    src_mark,
                                    key_c.as_ptr(),
                                    bbuf.as_mut_ptr() as *mut std::ffi::c_void,
                                    blen,
                                    &mut blen,
                                )
                            }) {
                                let _ = unsafe {
                                    sb(
                                        doc_handle,
                                        dst_obj,
                                        dst_mark,
                                        key_c.as_ptr(),
                                        bbuf.as_ptr() as *const std::ffi::c_void,
                                        blen,
                                    )
                                };
                            }
                        }
                    }
                }
            }
        }
    }
}

fn find_same_page_matching_font_in_container(
    bindings: &dyn PdfiumLibraryBindings,
    doc_handle: FPDF_DOCUMENT,
    page_handle: FPDF_PAGE,
    container_form: Option<FPDF_PAGEOBJECT>,
    target: &PageFontReuseTarget,
    test_text: &str,
    seen_fonts: &mut HashSet<usize>,
    depth: usize,
) -> Option<FPDF_FONT> {
    if depth > 4 {
        return None;
    }
    let count = match container_form {
        Some(f) => bindings.FPDFFormObj_CountObjects(f),
        None => bindings.FPDFPage_CountObjects(page_handle),
    };
    for i in 0..count.max(0) as c_int {
        let obj = match container_form {
            Some(f) => bindings.FPDFFormObj_GetObject(f, i as c_ulong),
            None => bindings.FPDFPage_GetObject(page_handle, i),
        };
        if obj.is_null() {
            continue;
        }
        let obj_type = bindings.FPDFPageObj_GetType(obj);
        if obj_type == FPDF_PAGEOBJ_FORM_TYPE {
            if let Some(found) = find_same_page_matching_font_in_container(
                bindings,
                doc_handle,
                page_handle,
                Some(obj),
                target,
                test_text,
                seen_fonts,
                depth + 1,
            ) {
                return Some(found);
            }
            continue;
        }
        if obj_type != FPDF_PAGEOBJ_TEXT_TYPE {
            continue;
        }
        let font = bindings.FPDFTextObj_GetFont(obj);
        if font.is_null() || !seen_fonts.insert(font as usize) {
            continue;
        }
        let mut raw_name = read_font_utf8_name(bindings, font, false);
        let family_name = read_font_utf8_name(bindings, font, true);
        if raw_name.is_empty() {
            raw_name = family_name.clone();
        }
        let flags = bindings.FPDFFont_GetFlags(font);
        let weight = bindings.FPDFFont_GetWeight(font);
        let mut italic_angle: c_int = 0;
        if !bindings.is_true(bindings.FPDFFont_GetItalicAngle(font, &mut italic_angle)) {
            italic_angle = 0;
        }
        let (base_family, is_bold, is_italic) =
            crate::desktop_flat_edit_fonts::normalize_base_family_for_reuse(
                &raw_name,
                &family_name,
                flags,
                weight,
                italic_angle,
            );
        if base_family != target.base_family
            || is_bold != target.desired_bold
            || is_italic != target.desired_italic
        {
            continue;
        }
        // Verify live font covers test_text cleanly via temporary object round-trip
        if test_text.trim().is_empty() {
            return Some(font);
        }
        let tmp_obj = bindings.FPDFPageObj_CreateTextObj(doc_handle, font, 12.0);
        if tmp_obj.is_null() {
            continue;
        }
        let mut ok = false;
        if bindings.is_true(bindings.FPDFText_SetText_str(tmp_obj, test_text)) {
            bindings.FPDFPage_InsertObject(page_handle, tmp_obj);
            let tp = bindings.FPDFText_LoadPage(page_handle);
            if !tp.is_null() {
                let _tp_guard = RawPdfTextPageGuard {
                    bindings,
                    handle: tp,
                };
                ok = flat_edit_roundtrip_text_matches(
                    &read_text_obj_string(bindings, tmp_obj, tp),
                    test_text,
                );
            }
            let _ = bindings.FPDFPage_RemoveObject(page_handle, tmp_obj);
        }
        bindings.FPDFPageObj_Destroy(tmp_obj);
        if ok {
            return Some(font);
        }
    }
    None
}

fn find_same_page_matching_font(
    bindings: &dyn PdfiumLibraryBindings,
    doc_handle: FPDF_DOCUMENT,
    page_handle: FPDF_PAGE,
    target: &PageFontReuseTarget,
    test_text: &str,
) -> Option<FPDF_FONT> {
    let mut seen_fonts = HashSet::new();
    find_same_page_matching_font_in_container(
        bindings,
        doc_handle,
        page_handle,
        None,
        target,
        test_text,
        &mut seen_fonts,
        0,
    )
}

#[allow(clippy::too_many_arguments)]
fn flat_edit_update_text_line_internal<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    entry: &CachedDoc<'a>,
    page_index: u32,
    object_paths: &[Vec<usize>],
    new_text: &str,
    align: &str,
    try_in_place_fast_path: bool,
    runs: &[FlatTextRunSpec],
    font_size_pt_override: Option<f32>,
    fill_color_rgba: Option<[u32; 4]>,
    letter_spacing_pt: Option<f32>,
    replacement_char_widths_em: &HashMap<char, f32>,
    original_char_widths_em: &HashMap<char, f32>,
    replacement_font_bytes: &[u8],
    standard_font_fallback: Option<&str>,
    reuse_page_font_target: Option<&PageFontReuseTarget>,
    output_path: Option<&str>,
) -> Result<(Vec<u8>, FlatTextEditMutationMeta), String> {
    if object_paths.is_empty() {
        return Err("No object paths provided for text line update".to_string());
    }

    // 1. Optional in-place fast path (supports pure property-only edits on subsetted fonts
    //    via FPDFPageObj_SetFillColor / FPDFTextObj_SetFontSize without re-encoding glyphs!)
    if try_in_place_fast_path {
        let doc_guard = open_fresh_raw_doc_for_edit(bindings, &entry.raw_source)?;
        let page_count = bindings.FPDF_GetPageCount(doc_guard.handle);
        if page_count <= 0 || page_index as c_int >= page_count {
            return Err(format!(
                "Page index {page_index} out of range (count={page_count})"
            ));
        }
        let page_handle = bindings.FPDF_LoadPage(doc_guard.handle, page_index as c_int);
        if page_handle.is_null() {
            return Err(format!("Failed to load page {page_index} for text edit"));
        }
        let page_guard = RawPdfPageGuard {
            bindings,
            handle: page_handle,
        };

        let (primary_obj, _, primary_ctm) =
            resolve_object_path(bindings, page_handle, &object_paths[0])?;
        if bindings.FPDFPageObj_GetType(primary_obj) == FPDF_PAGEOBJ_TEXT_TYPE {
            let style = capture_text_obj_style(
                bindings,
                primary_obj,
                primary_ctm,
                font_size_pt_override,
                fill_color_rgba,
            );
            let excluded_pre_origins =
                collect_object_origins(bindings, page_handle, object_paths);
            let effective_letter_spacing_pt = match letter_spacing_pt {
                Some(v) => {
                    if v.is_finite() {
                        v
                    } else {
                        0.0
                    }
                }
                None => measure_objects_letter_spacing_pt(
                    bindings,
                    page_handle,
                    object_paths,
                    style.u_base,
                )
                .unwrap_or(0.0),
            };
            let can_inject_tc_in_place =
                effective_letter_spacing_pt.abs() <= 1e-4 || object_paths[0].len() == 1;

            if can_inject_tc_in_place {
                let orig_width_pt = measure_objects_span_along_axis(
                    bindings,
                    page_handle,
                    object_paths,
                    style.u_base.0,
                    style.u_base.1,
                )
                .unwrap_or(0.0);

                let existing_text = {
                    let tp = bindings.FPDFText_LoadPage(page_handle);
                    if !tp.is_null() {
                        let _tp_guard = RawPdfTextPageGuard {
                            bindings,
                            handle: tp,
                        };
                        let mut parts = Vec::with_capacity(object_paths.len());
                        for p in object_paths {
                            if let Ok((o, _, _)) = resolve_object_path(bindings, page_handle, p) {
                                if bindings.FPDFPageObj_GetType(o) == FPDF_PAGEOBJ_TEXT_TYPE {
                                    parts.push(read_text_obj_string(bindings, o, tp));
                                }
                            }
                        }
                        parts.join("")
                    } else {
                        String::new()
                    }
                };
                let text_unchanged =
                    !existing_text.is_empty() && flat_edit_roundtrip_text_matches(&existing_text, new_text);

                // Case A: Pure property-only mutation (color / font size) without
                // re-encoding text glyphs at all. When letter_spacing_pt is explicitly
                // specified (e.g., Some(0.0) to clear Tc or Some(2.0) to re-track),
                // proceed to Case B so FPDFText_SetText_str clears any baked spacing.
                if text_unchanged
                    && letter_spacing_pt.is_none()
                    && (font_size_pt_override.is_none() || object_paths.len() == 1)
                {
                    let mut size_ok = true;
                    if let Some(target_fs) =
                        font_size_pt_override.filter(|v| v.is_finite() && *v > 0.5)
                    {
                        let sy = style.eff_mat.m_yx.hypot(style.eff_mat.m_yy).max(1e-4);
                        size_ok = set_text_obj_font_size(
                            bindings,
                            primary_obj,
                            (target_fs as f64 / sy) as f32,
                        );
                    }
                    if size_ok {
                        if let Some([r, g, b, a]) = fill_color_rgba {
                            for p in object_paths {
                                if let Ok((o, _, _)) = resolve_object_path(bindings, page_handle, p)
                                {
                                    let _ = bindings.FPDFPageObj_SetFillColor(
                                        o,
                                        r as c_uint,
                                        g as c_uint,
                                        b as c_uint,
                                        a as c_uint,
                                    );
                                }
                            }
                        }
                        if font_size_pt_override.is_some() || letter_spacing_pt.is_some() {
                            if let Some(base_new_width_pt) = measure_objects_span_along_axis(
                                bindings,
                                page_handle,
                                object_paths,
                                style.u_base.0,
                                style.u_base.1,
                            ) {
                                let non_nl_chars = new_text
                                    .chars()
                                    .filter(|c| !matches!(c, '\r' | '\n'))
                                    .count();
                                let new_width_pt = (base_new_width_pt
                                    + non_nl_chars.saturating_sub(1) as f64
                                        * effective_letter_spacing_pt as f64)
                                    .max(0.0);
                                let (sx, sy) = compute_alignment_anchor_shift(
                                    align,
                                    orig_width_pt,
                                    new_width_pt,
                                    style.u_base.0,
                                    style.u_base.1,
                                );
                                if sx.hypot(sy) > 1e-4 {
                                    for p in object_paths {
                                        if let Ok((o, _, ctm)) =
                                            resolve_object_path(bindings, page_handle, p)
                                        {
                                            let (lsx, lsy) = if p.len() > 1 {
                                                if let Some(inv) = ctm.invert() {
                                                    (
                                                        inv.m_xx * sx + inv.m_yx * sy,
                                                        inv.m_xy * sx + inv.m_yy * sy,
                                                    )
                                                } else {
                                                    (sx, sy)
                                                }
                                            } else {
                                                (sx, sy)
                                            };
                                            bindings.FPDFPageObj_Transform(
                                                o, 1.0, 0.0, 0.0, 1.0, lsx, lsy,
                                            );
                                            if !bindings.FPDFPageObj_GetClipPath(o).is_null() {
                                                bindings.FPDFPageObj_TransformClipPath(
                                                    o, 1.0, 0.0, 0.0, 1.0, lsx, lsy,
                                                );
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        let mut injected_tracking = Vec::new();
                        let mut edited_origin_pairs = Vec::new();
                        let post_origins =
                            collect_object_origins(bindings, page_handle, object_paths);
                        for (pre, post) in excluded_pre_origins.iter().zip(post_origins.iter()) {
                            edited_origin_pairs.push((*pre, *post));
                        }
                        if effective_letter_spacing_pt.abs() > 1e-4 {
                            let post_mat =
                                mul_matrix(primary_ctm, read_page_obj_matrix(bindings, primary_obj));
                            injected_tracking.push(InjectedTextTrackingSpec {
                                origin_x: post_mat.tx,
                                origin_y: post_mat.ty,
                                letter_spacing_pt: effective_letter_spacing_pt,
                                tw_pt: None,
                            });
                        }
                        if !bindings.is_true(bindings.FPDFPage_GenerateContent(page_handle)) {
                            return Err(
                                "FPDFPage_GenerateContent failed after in-place property edit"
                                    .to_string(),
                            );
                        }
                        drop(page_guard);
                        let out_bytes =
                            save_raw_doc_no_incremental(bindings, doc_guard.handle, output_path)?;
                        return Ok((
                            out_bytes,
                            FlatTextEditMutationMeta {
                                injected_tracking,
                                excluded_pre_origins,
                                edited_origin_pairs,
                                created_bounds_norm: None,
                                created_line_count: None,
                            },
                        ));
                    }
                }

                // Case B: In-place text edit (+ optional color / font size / tracking)
                if bindings.is_true(bindings.FPDFText_SetText_str(primary_obj, new_text)) {
                    let verify_tp = bindings.FPDFText_LoadPage(page_handle);
                    let readback = if !verify_tp.is_null() {
                        let _tp_guard = RawPdfTextPageGuard {
                            bindings,
                            handle: verify_tp,
                        };
                        read_text_obj_string(bindings, primary_obj, verify_tp)
                    } else {
                        String::new()
                    };

                    if flat_edit_roundtrip_text_matches(&readback, new_text) {
                        let mut size_ok = true;
                        if let Some(target_fs) =
                            font_size_pt_override.filter(|v| v.is_finite() && *v > 0.5)
                        {
                            let sy = style.eff_mat.m_yx.hypot(style.eff_mat.m_yy).max(1e-4);
                            size_ok = set_text_obj_font_size(
                                bindings,
                                primary_obj,
                                (target_fs as f64 / sy) as f32,
                            );
                        }
                        if size_ok {
                            if let Some([r, g, b, a]) = fill_color_rgba {
                                let _ = bindings.FPDFPageObj_SetFillColor(
                                    primary_obj,
                                    r as c_uint,
                                    g as c_uint,
                                    b as c_uint,
                                    a as c_uint,
                                );
                            }
                            if object_paths.len() > 1 {
                                let extra_paths: Vec<Vec<usize>> = object_paths[1..]
                                    .iter()
                                    .filter(|p| p.as_slice() != object_paths[0].as_slice())
                                    .cloned()
                                    .collect();
                                if !extra_paths.is_empty() {
                                    remove_paths_on_page(bindings, page_handle, &extra_paths)?;
                                }
                            }
                            if let Some(base_new_width_pt) = measure_single_obj_span_along_axis(
                                bindings,
                                primary_obj,
                                primary_ctm,
                                style.u_base.0,
                                style.u_base.1,
                            ) {
                                let non_nl_chars = new_text
                                    .chars()
                                    .filter(|c| !matches!(c, '\r' | '\n'))
                                    .count();
                                let new_width_pt = (base_new_width_pt
                                    + non_nl_chars.saturating_sub(1) as f64
                                        * effective_letter_spacing_pt as f64)
                                    .max(0.0);
                                let (sx, sy) = compute_alignment_anchor_shift(
                                    align,
                                    orig_width_pt,
                                    new_width_pt,
                                    style.u_base.0,
                                    style.u_base.1,
                                );
                                if sx.hypot(sy) > 1e-4 {
                                    let (lsx, lsy) = if object_paths[0].len() > 1 {
                                        if let Some(inv) = primary_ctm.invert() {
                                            (
                                                inv.m_xx * sx + inv.m_yx * sy,
                                                inv.m_xy * sx + inv.m_yy * sy,
                                            )
                                        } else {
                                            (sx, sy)
                                        }
                                    } else {
                                        (sx, sy)
                                    };
                                    bindings.FPDFPageObj_Transform(
                                        primary_obj, 1.0, 0.0, 0.0, 1.0, lsx, lsy,
                                    );
                                    if !bindings.FPDFPageObj_GetClipPath(primary_obj).is_null() {
                                        bindings.FPDFPageObj_TransformClipPath(
                                            primary_obj, 1.0, 0.0, 0.0, 1.0, lsx, lsy,
                                        );
                                    }
                                }
                            }
                            let post_mat =
                                mul_matrix(primary_ctm, read_page_obj_matrix(bindings, primary_obj));
                            let mut edited_origin_pairs = Vec::new();
                            if let Some(&pre) = excluded_pre_origins.first() {
                                edited_origin_pairs.push((pre, (post_mat.tx, post_mat.ty)));
                            }
                            let mut injected_tracking = Vec::new();
                            if effective_letter_spacing_pt.abs() > 1e-4 {
                                injected_tracking.push(InjectedTextTrackingSpec {
                                    origin_x: post_mat.tx,
                                    origin_y: post_mat.ty,
                                    letter_spacing_pt: effective_letter_spacing_pt,
                                    tw_pt: None,
                                });
                            }
                            if !bindings.is_true(bindings.FPDFPage_GenerateContent(page_handle)) {
                                return Err(
                                    "FPDFPage_GenerateContent failed after in-place text edit"
                                        .to_string(),
                                );
                            }
                            drop(page_guard);
                            let out_bytes =
                                save_raw_doc_no_incremental(bindings, doc_guard.handle, output_path)?;
                            return Ok((
                                out_bytes,
                                FlatTextEditMutationMeta {
                                    injected_tracking,
                                    excluded_pre_origins,
                                    edited_origin_pairs,
                                    created_bounds_norm: None,
                                    created_line_count: None,
                                },
                            ));
                        }
                    }
                }
            }
        }
        // Round-trip failed: drop mutated doc/page cleanly and fall through to replacement path
    }

    // 2. Subset-embedded / Same-page Tier 0 / Standard 14 replacement path
    if replacement_font_bytes.is_empty()
        && standard_font_fallback.is_none()
        && reuse_page_font_target.is_none()
        && runs.iter().any(|r| r.use_replacement_font && !r.text.is_empty())
    {
        return Err(
            "MISSING_GLYPHS: In-place round-trip verification failed and no replacement font was provided"
                .to_string(),
        );
    }

    let doc_guard = open_fresh_raw_doc_for_edit(bindings, &entry.raw_source)?;
    let page_count = bindings.FPDF_GetPageCount(doc_guard.handle);
    if page_count <= 0 || page_index as c_int >= page_count {
        return Err(format!(
            "Page index {page_index} out of range (count={page_count})"
        ));
    }
    let page_handle = bindings.FPDF_LoadPage(doc_guard.handle, page_index as c_int);
    if page_handle.is_null() {
        return Err(format!(
            "Failed to load page {page_index} for text replacement"
        ));
    }
    let page_guard = RawPdfPageGuard {
        bindings,
        handle: page_handle,
    };

    let (primary_obj, _, primary_ctm) =
        resolve_object_path(bindings, page_handle, &object_paths[0])?;
    let style = capture_text_obj_style(
        bindings,
        primary_obj,
        primary_ctm,
        font_size_pt_override,
        fill_color_rgba,
    );
    let excluded_pre_origins = collect_object_origins(bindings, page_handle, object_paths);
    let effective_letter_spacing_pt = match letter_spacing_pt {
        Some(v) => {
            if v.is_finite() {
                v
            } else {
                0.0
            }
        }
        None => measure_objects_letter_spacing_pt(
            bindings,
            page_handle,
            object_paths,
            style.u_base,
        )
        .unwrap_or(0.0),
    };
    let orig_ink_interval = measure_objects_interval_along_axis(
        bindings,
        page_handle,
        object_paths,
        style.u_base.0,
        style.u_base.1,
    );
    let orig_width_pt = orig_ink_interval
        .map(|(min_p, max_p)| (max_p - min_p).max(0.0))
        .unwrap_or(0.0);

    let effective_runs: Vec<FlatTextRunSpec> = if runs.is_empty() {
        vec![FlatTextRunSpec {
            text: new_text.to_string(),
            use_replacement_font: true,
        }]
    } else {
        runs.to_vec()
    };

    let needs_repl_font = effective_runs
        .iter()
        .any(|r| r.use_replacement_font && !r.text.is_empty());
    let reused_live_font: Option<FPDF_FONT> = if needs_repl_font && replacement_font_bytes.is_empty() {
        reuse_page_font_target.and_then(|target| {
            find_same_page_matching_font(bindings, doc_guard.handle, page_handle, target, new_text)
        })
    } else {
        None
    };
    let mut repl_font_guard = if needs_repl_font && reused_live_font.is_none() {
        Some(load_replacement_font_into_doc(
            bindings,
            doc_guard.handle,
            replacement_font_bytes,
            standard_font_fallback,
        )?)
    } else {
        None
    };

    let mut new_objs: Vec<FPDF_PAGEOBJECT> = Vec::new();
    let mut cursor = 0.0f64;
    if !needs_repl_font {
        // Rebuilding with borrowed style.orig_font (e.g., font_size_pt or letter_spacing_pt change):
        // verify round-trip text BEFORE deleting any original objects.
        let mut candidates: Vec<(FPDF_PAGEOBJECT, String)> = Vec::new();
        for run in &effective_runs {
            if run.text.is_empty() {
                continue;
            }
            let ox = style.eff_mat.tx + style.u_base.0 * cursor;
            let oy = style.eff_mat.ty + style.u_base.1 * cursor;
            match create_positioned_text_objects_tracked(
                bindings,
                doc_guard.handle,
                style.orig_font,
                &style,
                ox,
                oy,
                &run.text,
                effective_letter_spacing_pt,
                original_char_widths_em,
            ) {
                Ok((pairs, adv)) => {
                    candidates.extend(pairs);
                    cursor += adv;
                }
                Err(e) => {
                    for (obj, _) in candidates {
                        bindings.FPDFPageObj_Destroy(obj);
                    }
                    return Err(e);
                }
            }
        }
        for (obj, _) in &candidates {
            bindings.FPDFPage_InsertObject(page_handle, *obj);
        }
        let all_verified = {
            let verify_tp = bindings.FPDFText_LoadPage(page_handle);
            if verify_tp.is_null() {
                false
            } else {
                let _tp_guard = RawPdfTextPageGuard {
                    bindings,
                    handle: verify_tp,
                };
                candidates.iter().all(|(obj, expected)| {
                    flat_edit_roundtrip_text_matches(
                        &read_text_obj_string(bindings, *obj, verify_tp),
                        expected,
                    )
                })
            }
        };
        for (obj, _) in &candidates {
            let _ = bindings.FPDFPage_RemoveObject(page_handle, *obj);
        }
        if all_verified {
            new_objs = candidates.into_iter().map(|(o, _)| o).collect();
        } else {
            for (obj, _) in candidates {
                bindings.FPDFPageObj_Destroy(obj);
            }
            cursor = 0.0;
            let fg = load_replacement_font_into_doc(
                bindings,
                doc_guard.handle,
                replacement_font_bytes,
                standard_font_fallback,
            )?;
            for run in &effective_runs {
                if run.text.is_empty() {
                    continue;
                }
                let ox = style.eff_mat.tx + style.u_base.0 * cursor;
                let oy = style.eff_mat.ty + style.u_base.1 * cursor;
                match create_positioned_text_objects(
                    bindings,
                    doc_guard.handle,
                    fg.handle,
                    &style,
                    ox,
                    oy,
                    &run.text,
                    effective_letter_spacing_pt,
                    replacement_char_widths_em,
                ) {
                    Ok((objs, adv)) => {
                        new_objs.extend(objs);
                        cursor += adv;
                    }
                    Err(e) => {
                        for obj in new_objs {
                            bindings.FPDFPageObj_Destroy(obj);
                        }
                        return Err(e);
                    }
                }
            }
            repl_font_guard = Some(fg);
        }
    } else {
        let has_orig_runs = effective_runs
            .iter()
            .any(|r| !r.use_replacement_font && !r.text.is_empty());
        if !has_orig_runs {
            for run in &effective_runs {
                if run.text.is_empty() {
                    continue;
                }
                let fg_handle = reused_live_font
                    .or_else(|| repl_font_guard.as_ref().map(|g| g.handle))
                    .ok_or_else(|| {
                        "MISSING_GLYPHS: Replacement font handle unavailable".to_string()
                    })?;
                let ox = style.eff_mat.tx + style.u_base.0 * cursor;
                let oy = style.eff_mat.ty + style.u_base.1 * cursor;
                match create_positioned_text_objects(
                    bindings,
                    doc_guard.handle,
                    fg_handle,
                    &style,
                    ox,
                    oy,
                    &run.text,
                    effective_letter_spacing_pt,
                    replacement_char_widths_em,
                ) {
                    Ok((objs, adv)) => {
                        new_objs.extend(objs);
                        cursor += adv;
                    }
                    Err(e) => {
                        for obj in new_objs {
                            bindings.FPDFPageObj_Destroy(obj);
                        }
                        return Err(e);
                    }
                }
            }
        } else {
            // Pass 1: build mixed orig_font + replacement runs and verify every orig_font run
            // with round-trip read-back before removing original objects.
            let mut built_runs: Vec<(bool, Vec<(FPDF_PAGEOBJECT, String)>)> =
                Vec::with_capacity(effective_runs.len());
            for run in &effective_runs {
                if run.text.is_empty() {
                    built_runs.push((run.use_replacement_font, Vec::new()));
                    continue;
                }
                let (font_handle, widths_map) = if run.use_replacement_font {
                    let fh = reused_live_font
                        .or_else(|| repl_font_guard.as_ref().map(|g| g.handle))
                        .ok_or_else(|| {
                            "MISSING_GLYPHS: Replacement font handle unavailable".to_string()
                        })?;
                    (fh, replacement_char_widths_em)
                } else {
                    (style.orig_font, original_char_widths_em)
                };
                let ox = style.eff_mat.tx + style.u_base.0 * cursor;
                let oy = style.eff_mat.ty + style.u_base.1 * cursor;
                match create_positioned_text_objects_tracked(
                    bindings,
                    doc_guard.handle,
                    font_handle,
                    &style,
                    ox,
                    oy,
                    &run.text,
                    effective_letter_spacing_pt,
                    widths_map,
                ) {
                    Ok((pairs, adv)) => {
                        built_runs.push((run.use_replacement_font, pairs));
                        cursor += adv;
                    }
                    Err(e) => {
                        for (_, pairs) in built_runs {
                            for (obj, _) in pairs {
                                bindings.FPDFPageObj_Destroy(obj);
                            }
                        }
                        return Err(e);
                    }
                }
            }

            for (use_repl, pairs) in &built_runs {
                if !*use_repl {
                    for (obj, _) in pairs {
                        bindings.FPDFPage_InsertObject(page_handle, *obj);
                    }
                }
            }
            let failed_runs: HashSet<usize> = {
                let verify_tp = bindings.FPDFText_LoadPage(page_handle);
                if verify_tp.is_null() {
                    built_runs
                        .iter()
                        .enumerate()
                        .filter(|(_, (use_repl, pairs))| !*use_repl && !pairs.is_empty())
                        .map(|(idx, _)| idx)
                        .collect()
                } else {
                    let _tp_guard = RawPdfTextPageGuard {
                        bindings,
                        handle: verify_tp,
                    };
                    built_runs
                        .iter()
                        .enumerate()
                        .filter(|(_, (use_repl, pairs))| {
                            !*use_repl
                                && !pairs.iter().all(|(obj, expected)| {
                                    flat_edit_roundtrip_text_matches(
                                        &read_text_obj_string(bindings, *obj, verify_tp),
                                        expected,
                                    )
                                })
                        })
                        .map(|(idx, _)| idx)
                        .collect()
                }
            };
            for (use_repl, pairs) in &built_runs {
                if !*use_repl {
                    for (obj, _) in pairs {
                        let _ = bindings.FPDFPage_RemoveObject(page_handle, *obj);
                    }
                }
            }

            if failed_runs.is_empty() {
                for (_, pairs) in built_runs {
                    new_objs.extend(pairs.into_iter().map(|(o, _)| o));
                }
            } else {
                for (_, pairs) in built_runs {
                    for (obj, _) in pairs {
                        bindings.FPDFPageObj_Destroy(obj);
                    }
                }
                let fg_handle = reused_live_font
                    .or_else(|| repl_font_guard.as_ref().map(|g| g.handle))
                    .ok_or_else(|| {
                        "MISSING_GLYPHS: Replacement font handle unavailable".to_string()
                    })?;
                cursor = 0.0;
                for (run_idx, run) in effective_runs.iter().enumerate() {
                    if run.text.is_empty() {
                        continue;
                    }
                    let use_repl = run.use_replacement_font || failed_runs.contains(&run_idx);
                    let (font_handle, widths_map) = if use_repl {
                        (fg_handle, replacement_char_widths_em)
                    } else {
                        (style.orig_font, original_char_widths_em)
                    };
                    let ox = style.eff_mat.tx + style.u_base.0 * cursor;
                    let oy = style.eff_mat.ty + style.u_base.1 * cursor;
                    match create_positioned_text_objects(
                        bindings,
                        doc_guard.handle,
                        font_handle,
                        &style,
                        ox,
                        oy,
                        &run.text,
                        effective_letter_spacing_pt,
                        widths_map,
                    ) {
                        Ok((objs, adv)) => {
                            new_objs.extend(objs);
                            cursor += adv;
                        }
                        Err(e) => {
                            for obj in new_objs {
                                bindings.FPDFPageObj_Destroy(obj);
                            }
                            return Err(e);
                        }
                    }
                }
            }
        }
    }

    let new_objs_guard = UnattachedPageObjectsGuard::new(bindings, new_objs);
    let insert_z_index = compute_insert_z_index(object_paths);
    // Preserve ContentMarks (OCG layer / accessibility tags) before removing original object.
    for &dst_obj in new_objs_guard.as_slice() {
        copy_page_obj_marks(bindings, doc_guard.handle, primary_obj, dst_obj);
    }
    remove_paths_on_page(bindings, page_handle, object_paths)?;

    let line_visual_width =
        if !new_objs_guard.as_slice().is_empty() && effective_letter_spacing_pt.abs() > 1e-4 {
            (cursor - effective_letter_spacing_pt as f64).max(0.0)
        } else {
            cursor
        };
    let new_ink_interval = measure_raw_objs_interval_along_axis(
        bindings,
        new_objs_guard.as_slice(),
        style.u_base.0,
        style.u_base.1,
    );
    let (sx, sy) = match (align, orig_ink_interval, new_ink_interval) {
        ("center" | "right", Some((orig_min, orig_max)), Some((new_min, new_max))) => {
            let extra_track = if new_objs_guard.as_slice().len() == 1 {
                let non_nl_chars = new_text
                    .chars()
                    .filter(|c| !matches!(c, '\r' | '\n'))
                    .count();
                non_nl_chars.saturating_sub(1) as f64 * effective_letter_spacing_pt as f64
            } else {
                0.0
            };
            let eff_new_max = new_max + extra_track;
            let eff_new_center = 0.5 * (new_min + eff_new_max);
            let shift_along = if align == "center" {
                0.5 * (orig_min + orig_max) - eff_new_center
            } else {
                orig_max - eff_new_max
            };
            (shift_along * style.u_base.0, shift_along * style.u_base.1)
        }
        _ => compute_alignment_anchor_shift(
            align,
            orig_width_pt,
            line_visual_width,
            style.u_base.0,
            style.u_base.1,
        ),
    };
    if sx.hypot(sy) > 1e-4 {
        for &obj in new_objs_guard.as_slice() {
            bindings.FPDFPageObj_Transform(obj, 1.0, 0.0, 0.0, 1.0, sx, sy);
        }
    }

    let mut injected_tracking = Vec::new();
    let mut edited_origin_pairs = Vec::new();
    for &obj in new_objs_guard.as_slice() {
        let m = read_page_obj_matrix(bindings, obj);
        if let Some(&pre) = excluded_pre_origins.first() {
            edited_origin_pairs.push((pre, (m.tx, m.ty)));
        }
        if effective_letter_spacing_pt.abs() > 1e-4 {
            injected_tracking.push(InjectedTextTrackingSpec {
                origin_x: m.tx,
                origin_y: m.ty,
                letter_spacing_pt: effective_letter_spacing_pt,
                tw_pt: None,
            });
        }
    }

    let cur_count = bindings.FPDFPage_CountObjects(page_handle).max(0) as usize;
    let base_idx = insert_z_index.min(cur_count);
    for (idx, obj) in new_objs_guard.take_all().into_iter().enumerate() {
        insert_page_object_at_index(bindings, page_handle, obj, base_idx + idx);
    }

    if !bindings.is_true(bindings.FPDFPage_GenerateContent(page_handle)) {
        return Err("FPDFPage_GenerateContent failed after text replacement".to_string());
    }
    drop(page_guard);
    drop(repl_font_guard);
    let out_bytes = save_raw_doc_no_incremental(bindings, doc_guard.handle, output_path)?;
    Ok((
        out_bytes,
        FlatTextEditMutationMeta {
            injected_tracking,
            excluded_pre_origins,
            edited_origin_pairs,
            created_bounds_norm: None,
            created_line_count: None,
        },
    ))
}

#[allow(clippy::too_many_arguments)]
fn flat_edit_join_paragraph_internal<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    entry: &CachedDoc<'a>,
    page_index: u32,
    line_object_paths: &[Vec<Vec<usize>>],
    new_text: &str,
    max_width_pt_opt: Option<f32>,
    no_wrap: bool,
    line_height_pt_opt: Option<f32>,
    align: &str,
    use_replacement_font: bool,
    font_size_pt_override: Option<f32>,
    fill_color_rgba: Option<[u32; 4]>,
    letter_spacing_pt: Option<f32>,
    char_widths_em: &HashMap<char, f32>,
    replacement_font_bytes: &[u8],
    standard_font_fallback: Option<&str>,
    reuse_page_font_target: Option<&PageFontReuseTarget>,
    output_path: Option<&str>,
) -> Result<(Vec<u8>, FlatTextEditMutationMeta), String> {
    if line_object_paths.is_empty() {
        return Err("Join into Paragraph requires at least 1 selected line".to_string());
    }
    let all_paths: Vec<Vec<usize>> = line_object_paths
        .iter()
        .flat_map(|line| line.iter().cloned())
        .collect();
    if all_paths.is_empty() {
        return Err("No object paths provided for Join into Paragraph".to_string());
    }

    let doc_guard = open_fresh_raw_doc_for_edit(bindings, &entry.raw_source)?;
    let page_count = bindings.FPDF_GetPageCount(doc_guard.handle);
    if page_count <= 0 || page_index as c_int >= page_count {
        return Err(format!(
            "Page index {page_index} out of range (count={page_count})"
        ));
    }
    let page_handle = bindings.FPDF_LoadPage(doc_guard.handle, page_index as c_int);
    if page_handle.is_null() {
        return Err(format!(
            "Failed to load page {page_index} for Join into Paragraph"
        ));
    }
    let page_guard = RawPdfPageGuard {
        bindings,
        handle: page_handle,
    };

    let (primary_obj, _, primary_ctm) = resolve_object_path(bindings, page_handle, &all_paths[0])?;
    let style = capture_text_obj_style(
        bindings,
        primary_obj,
        primary_ctm,
        font_size_pt_override,
        fill_color_rgba,
    );
    let excluded_pre_origins = collect_object_origins(bindings, page_handle, &all_paths);
    let effective_letter_spacing_pt = match letter_spacing_pt {
        Some(v) => {
            if v.is_finite() {
                v
            } else {
                0.0
            }
        }
        None => measure_objects_letter_spacing_pt(
            bindings,
            page_handle,
            &line_object_paths[0],
            style.u_base,
        )
        .unwrap_or(0.0),
    };

    let line0_base_proj = style.eff_mat.tx * style.u_base.0 + style.eff_mat.ty * style.u_base.1;
    let mut block_origin_left = line0_base_proj;
    for path in &all_paths {
        if let Ok((obj, _, ctm)) = resolve_object_path(bindings, page_handle, path) {
            let mat = mul_matrix(ctm, read_page_obj_matrix(bindings, obj));
            let proj = mat.tx * style.u_base.0 + mat.ty * style.u_base.1;
            if proj.is_finite() && proj < block_origin_left {
                block_origin_left = proj;
            }
        }
    }
    let block_ink_interval = measure_objects_interval_along_axis(
        bindings,
        page_handle,
        &all_paths,
        style.u_base.0,
        style.u_base.1,
    );
    let block_ink_center = block_ink_interval.map(|(l, r)| 0.5 * (l + r));
    let block_ink_right = block_ink_interval.map(|(_, r)| r);
    let measured_block_w = block_ink_interval
        .map(|(min_p, max_p)| (max_p - min_p).max(0.0))
        .unwrap_or(style.eff_font_size_pt as f64 * 20.0);

    let max_width_pt = if no_wrap {
        measured_block_w as f32
    } else {
        max_width_pt_opt
            .filter(|v| v.is_finite() && *v > 1.0 && *v < 50_000.0)
            .unwrap_or_else(|| measured_block_w.max(style.eff_font_size_pt as f64 * 4.0) as f32)
    };
    let align_ref_width = if no_wrap {
        measured_block_w
    } else {
        max_width_pt as f64
    };

    let line_height_pt = line_height_pt_opt
        .filter(|v| v.is_finite() && *v > 1.0)
        .unwrap_or_else(|| {
            let mut projs: Vec<f64> = line_object_paths
                .iter()
                .filter_map(|line| {
                    let first = line.first()?;
                    let (obj, _, ctm) = resolve_object_path(bindings, page_handle, first).ok()?;
                    let mat = mul_matrix(ctm, read_page_obj_matrix(bindings, obj));
                    Some(mat.tx * style.u_down.0 + mat.ty * style.u_down.1)
                })
                .collect();
            projs.sort_by(|a, b| a.total_cmp(b));
            let mut diffs: Vec<f64> = projs
                .windows(2)
                .map(|w| w[1] - w[0])
                .filter(|&d| d > style.eff_font_size_pt as f64 * 0.5 && d < style.eff_font_size_pt as f64 * 4.0)
                .collect();
            median_f64_step(&mut diffs).unwrap_or(style.eff_font_size_pt * 1.25)
        });

    let build_paragraph_objects = |font_handle: FPDF_FONT| -> Result<Vec<(FPDF_PAGEOBJECT, String)>, String> {
        let aspect_x = {
            let ax = style.unit_mat.m_xx.hypot(style.unit_mat.m_xy);
            if ax.is_finite() && ax > 1e-4 {
                ax
            } else {
                1.0
            }
        };
        let wrapped_lines = if no_wrap {
            split_paragraph_lines_no_wrap(new_text)
        } else {
            wrap_paragraph_lines(
                new_text,
                max_width_pt,
                style.eff_font_size_pt,
                effective_letter_spacing_pt,
                aspect_x as f32,
                |ch| {
                    (char_advance_pt(bindings, font_handle, char_widths_em, ch, style.eff_font_size_pt)
                        * aspect_x) as f32
                        / style.eff_font_size_pt.max(1.0)
                },
            )
        };

        let mut built: Vec<(FPDF_PAGEOBJECT, String)> = Vec::new();
        for (line_idx, line_str) in wrapped_lines.iter().enumerate() {
            if line_str.is_empty() {
                continue;
            }
            let line_w_pt = {
                let mut w = 0.0f64;
                let mut n = 0usize;
                let track = effective_letter_spacing_pt as f64;
                for ch in line_str.chars() {
                    w += char_advance_pt(
                        bindings,
                        font_handle,
                        char_widths_em,
                        ch,
                        style.eff_font_size_pt,
                    ) * aspect_x;
                    n += 1;
                }
                if n > 1 {
                    w += (n - 1) as f64 * track;
                }
                w
            };
            let step_down = line_idx as f64 * line_height_pt as f64;
            let (ox, oy) = compute_paragraph_line_origin(
                (style.eff_mat.tx, style.eff_mat.ty),
                line0_base_proj,
                block_origin_left,
                align_ref_width,
                line_w_pt,
                align,
                style.u_base,
                style.u_down,
                step_down,
            );
            match create_positioned_text_objects_tracked(
                bindings,
                doc_guard.handle,
                font_handle,
                &style,
                ox,
                oy,
                line_str,
                effective_letter_spacing_pt,
                char_widths_em,
            ) {
                Ok((objs, _)) => {
                    if align == "center" || align == "right" {
                        let raw_handles: Vec<FPDF_PAGEOBJECT> =
                            objs.iter().map(|(o, _)| *o).collect();
                        if let Some((line_ink_min, line_ink_max)) =
                            measure_raw_objs_interval_along_axis(
                                bindings,
                                &raw_handles,
                                style.u_base.0,
                                style.u_base.1,
                            )
                        {
                            let non_nl_chars = line_str
                                .chars()
                                .filter(|c| !matches!(c, '\r' | '\n'))
                                .count();
                            let extra_track = non_nl_chars.saturating_sub(1) as f64
                                * effective_letter_spacing_pt as f64;
                            let eff_ink_max = line_ink_max + extra_track;
                            let eff_ink_center = 0.5 * (line_ink_min + eff_ink_max);
                            let shift_along_opt = if align == "center" {
                                block_ink_center.map(|target_c| target_c - eff_ink_center)
                            } else {
                                block_ink_right.map(|target_r| target_r - eff_ink_max)
                            };
                            if let Some(shift_along) = shift_along_opt {
                                if shift_along.abs() > 1e-4 {
                                    let sx = shift_along * style.u_base.0;
                                    let sy = shift_along * style.u_base.1;
                                    for (obj, _) in &objs {
                                        bindings.FPDFPageObj_Transform(
                                            *obj, 1.0, 0.0, 0.0, 1.0, sx, sy,
                                        );
                                    }
                                }
                            }
                        }
                    }
                    built.extend(objs);
                }
                Err(e) => {
                    for (obj, _) in built {
                        bindings.FPDFPageObj_Destroy(obj);
                    }
                    return Err(e);
                }
            }
        }
        Ok(built)
    };

    let reused_live_font: Option<FPDF_FONT> = if use_replacement_font && replacement_font_bytes.is_empty() {
        reuse_page_font_target.and_then(|target| {
            find_same_page_matching_font(bindings, doc_guard.handle, page_handle, target, new_text)
        })
    } else {
        None
    };
    let mut repl_font_guard = if use_replacement_font && reused_live_font.is_none() {
        Some(load_replacement_font_into_doc(
            bindings,
            doc_guard.handle,
            replacement_font_bytes,
            standard_font_fallback,
        )?)
    } else {
        None
    };

    let new_objs: Vec<FPDF_PAGEOBJECT> = if let Some(fh) = reused_live_font {
        build_paragraph_objects(fh)?
            .into_iter()
            .map(|(o, _)| o)
            .collect()
    } else if let Some(ref fg) = repl_font_guard {
        build_paragraph_objects(fg.handle)?
            .into_iter()
            .map(|(o, _)| o)
            .collect()
    } else {
        // Mandatory round-trip verification when reusing borrowed style.orig_font
        // BEFORE deleting any original lines on page_handle.
        let candidates = build_paragraph_objects(style.orig_font)?;
        let mut inserted_count = 0usize;
        for (obj, _) in &candidates {
            bindings.FPDFPage_InsertObject(page_handle, *obj);
            inserted_count += 1;
        }
        let all_verified = {
            let verify_tp = bindings.FPDFText_LoadPage(page_handle);
            if verify_tp.is_null() {
                false
            } else {
                let _tp_guard = RawPdfTextPageGuard {
                    bindings,
                    handle: verify_tp,
                };
                candidates
                    .iter()
                    .all(|(obj, expected)| {
                        flat_edit_roundtrip_text_matches(
                            &read_text_obj_string(bindings, *obj, verify_tp),
                            expected,
                        )
                    })
            }
        };
        for (obj, _) in candidates.iter().take(inserted_count) {
            let _ = bindings.FPDFPage_RemoveObject(page_handle, *obj);
        }
        if all_verified {
            candidates.into_iter().map(|(o, _)| o).collect()
        } else {
            for (obj, _) in candidates {
                bindings.FPDFPageObj_Destroy(obj);
            }
            let fg = load_replacement_font_into_doc(
                bindings,
                doc_guard.handle,
                replacement_font_bytes,
                standard_font_fallback,
            )?;
            let rebuilt = build_paragraph_objects(fg.handle)?
                .into_iter()
                .map(|(o, _)| o)
                .collect();
            repl_font_guard = Some(fg);
            rebuilt
        }
    };

    let new_objs_guard = UnattachedPageObjectsGuard::new(bindings, new_objs);
    let insert_z_index = compute_insert_z_index(&all_paths);
    for &dst_obj in new_objs_guard.as_slice() {
        copy_page_obj_marks(bindings, doc_guard.handle, primary_obj, dst_obj);
    }
    remove_paths_on_page(bindings, page_handle, &all_paths)?;

    let mut injected_tracking = Vec::new();
    let mut edited_origin_pairs = Vec::new();
    for &obj in new_objs_guard.as_slice() {
        let m = read_page_obj_matrix(bindings, obj);
        if let Some(&pre) = excluded_pre_origins.first() {
            edited_origin_pairs.push((pre, (m.tx, m.ty)));
        }
        if effective_letter_spacing_pt.abs() > 1e-4 {
            injected_tracking.push(InjectedTextTrackingSpec {
                origin_x: m.tx,
                origin_y: m.ty,
                letter_spacing_pt: effective_letter_spacing_pt,
                tw_pt: None,
            });
        }
    }

    let cur_count = bindings.FPDFPage_CountObjects(page_handle).max(0) as usize;
    let base_idx = insert_z_index.min(cur_count);
    let inserted_objs = new_objs_guard.take_all();
    for (idx, &obj) in inserted_objs.iter().enumerate() {
        insert_page_object_at_index(bindings, page_handle, obj, base_idx + idx);
    }

    if !bindings.is_true(bindings.FPDFPage_GenerateContent(page_handle)) {
        return Err("FPDFPage_GenerateContent failed after Join into Paragraph".to_string());
    }

    let page_w = bindings.FPDF_GetPageWidthF(page_handle);
    let page_h = bindings.FPDF_GetPageHeightF(page_handle);
    let safe_w = (page_w as f64).max(1.0);
    let safe_h = (page_h as f64).max(1.0);
    let display = PageDisplayTransform::from_page(bindings, page_handle, page_w, page_h);
    let mut created_bounds_norm: Option<FlatBoundsNorm> = None;
    for &obj in &inserted_objs {
        if let Some((b, _, _, _, _)) =
            compute_obj_display_bounds(bindings, obj, Affine2D::IDENTITY, &display, safe_w, safe_h)
        {
            created_bounds_norm = Some(match created_bounds_norm {
                Some(acc) => union_bounds_norm(acc, b),
                None => b,
            });
        }
    }
    let created_line_count = Some(inserted_objs.len());

    drop(page_guard);
    drop(repl_font_guard);
    let out_bytes = save_raw_doc_no_incremental(bindings, doc_guard.handle, output_path)?;
    Ok((
        out_bytes,
        FlatTextEditMutationMeta {
            injected_tracking,
            excluded_pre_origins,
            edited_origin_pairs,
            created_bounds_norm,
            created_line_count,
        },
    ))
}

fn parse_worker_hex_rgb(raw: &str) -> Result<(c_uint, c_uint, c_uint), String> {
    let clean = raw.trim().trim_start_matches('#');
    if clean.len() != 6 || !clean.is_ascii() {
        return Err(format!("Invalid hex color '{raw}'"));
    }
    let r = u8::from_str_radix(&clean[0..2], 16)
        .map_err(|_| format!("Invalid red channel in '{raw}'"))?;
    let g = u8::from_str_radix(&clean[2..4], 16)
        .map_err(|_| format!("Invalid green channel in '{raw}'"))?;
    let b = u8::from_str_radix(&clean[4..6], 16)
        .map_err(|_| format!("Invalid blue channel in '{raw}'"))?;
    Ok((r as c_uint, g as c_uint, b as c_uint))
}

#[allow(clippy::too_many_arguments)]
fn flat_edit_update_path_style_internal<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    entry: &CachedDoc<'a>,
    page_index: u32,
    object_paths: &[Vec<usize>],
    stroke_color: Option<&str>,
    fill_color: Option<&str>,
    stroke_width_pt: Option<f32>,
    line_style: Option<&str>,
    opacity: Option<f32>,
    output_path: Option<&str>,
) -> Result<Vec<u8>, String> {
    if object_paths.is_empty() {
        return Err("No object paths provided for path style update".to_string());
    }

    let doc_guard = open_fresh_raw_doc_for_edit(bindings, &entry.raw_source)?;
    let page_count = bindings.FPDF_GetPageCount(doc_guard.handle);
    if page_count <= 0 || page_index as c_int >= page_count {
        return Err(format!("Page index {page_index} out of range (count={page_count})"));
    }
    let page_handle = bindings.FPDF_LoadPage(doc_guard.handle, page_index as c_int);
    if page_handle.is_null() {
        return Err(format!("Failed to load page {page_index} for path style update"));
    }
    let page_guard = RawPdfPageGuard {
        bindings,
        handle: page_handle,
    };

    const FPDF_FILLMODE_NONE: c_int = 0;
    const FPDF_FILLMODE_WINDING: c_int = 2;

    let alpha_override: Option<c_uint> =
        opacity.map(|o| (o.clamp(0.0, 1.0) * 255.0).round() as c_uint);

    for path in object_paths {
        let (obj, _, _) = resolve_object_path(bindings, page_handle, path)?;
        if bindings.FPDFPageObj_GetType(obj) != FPDF_PAGEOBJ_PATH_TYPE {
            return Err(format!("Page object at path {:?} is not a path object", path));
        }

        let mut cur_fillmode: c_int = FPDF_FILLMODE_NONE;
        let mut cur_stroke: FPDF_BOOL = 0;
        let _ = bindings.FPDFPath_GetDrawMode(obj, &mut cur_fillmode, &mut cur_stroke);

        let (mut fr, mut fg, mut fb, mut fa) = (0 as c_uint, 0 as c_uint, 0 as c_uint, 255 as c_uint);
        let _ = bindings.FPDFPageObj_GetFillColor(obj, &mut fr, &mut fg, &mut fb, &mut fa);
        let (mut sr, mut sg, mut sb, mut sa) = (0 as c_uint, 0 as c_uint, 0 as c_uint, 255 as c_uint);
        let _ = bindings.FPDFPageObj_GetStrokeColor(obj, &mut sr, &mut sg, &mut sb, &mut sa);
        let mut cur_sw: c_float = 1.0;
        if !bindings.is_true(bindings.FPDFPageObj_GetStrokeWidth(obj, &mut cur_sw))
            || !cur_sw.is_finite()
            || cur_sw <= 0.0
        {
            cur_sw = 1.0;
        }

        let mut next_fillmode = cur_fillmode;
        let mut next_stroke = cur_stroke;

        if let Some(fc) = fill_color {
            let trimmed = fc.trim().to_ascii_lowercase();
            if trimmed == "none" || trimmed == "transparent" || trimmed.is_empty() {
                next_fillmode = FPDF_FILLMODE_NONE;
            } else {
                let (r, g, b) = parse_worker_hex_rgb(fc)?;
                fr = r;
                fg = g;
                fb = b;
                fa = alpha_override.unwrap_or(if fa == 0 { 255 } else { fa });
                if next_fillmode == FPDF_FILLMODE_NONE {
                    next_fillmode = FPDF_FILLMODE_WINDING;
                }
                let _ = bindings.FPDFPageObj_SetFillColor(obj, fr, fg, fb, fa);
            }
        } else if let Some(a) = alpha_override {
            if next_fillmode != FPDF_FILLMODE_NONE {
                fa = a;
                let _ = bindings.FPDFPageObj_SetFillColor(obj, fr, fg, fb, fa);
            }
        }

        if let Some(sc) = stroke_color {
            let trimmed = sc.trim().to_ascii_lowercase();
            if trimmed == "none" || trimmed == "transparent" || trimmed.is_empty() {
                next_stroke = 0;
            } else {
                let (r, g, b) = parse_worker_hex_rgb(sc)?;
                sr = r;
                sg = g;
                sb = b;
                sa = alpha_override.unwrap_or(if sa == 0 { 255 } else { sa });
                next_stroke = 1;
                let _ = bindings.FPDFPageObj_SetStrokeColor(obj, sr, sg, sb, sa);
            }
        } else if let Some(a) = alpha_override {
            if next_stroke != 0 {
                sa = a;
                let _ = bindings.FPDFPageObj_SetStrokeColor(obj, sr, sg, sb, sa);
            }
        }

        let effective_sw = if let Some(sw) = stroke_width_pt {
            let clamped = sw.max(0.0);
            if clamped <= 0.0 {
                next_stroke = 0;
            } else {
                let _ = bindings.FPDFPageObj_SetStrokeWidth(obj, clamped);
            }
            clamped.max(0.5)
        } else {
            cur_sw.max(0.5)
        };

        let _ = bindings.FPDFPath_SetDrawMode(obj, next_fillmode, next_stroke);

        if let Some(ls) = line_style {
            match ls.trim().to_ascii_lowercase().as_str() {
                "solid" => {
                    let _ = bindings.FPDFPageObj_SetDashArray(obj, std::ptr::null(), 0, 0.0);
                }
                "dashed" => {
                    let arr: [c_float; 2] = [6.0 * effective_sw, 4.0 * effective_sw];
                    let _ = bindings.FPDFPageObj_SetDashArray(obj, arr.as_ptr(), arr.len(), 0.0);
                }
                "dotted" => {
                    let arr: [c_float; 2] = [1.5 * effective_sw, 3.0 * effective_sw];
                    let _ = bindings.FPDFPageObj_SetDashArray(obj, arr.as_ptr(), arr.len(), 0.0);
                }
                other => {
                    return Err(format!(
                        "Unsupported lineStyle '{other}'; expected solid, dashed, or dotted"
                    ));
                }
            }
        }
    }

    if !bindings.is_true(bindings.FPDFPage_GenerateContent(page_handle)) {
        return Err("FPDFPage_GenerateContent failed after path style update".to_string());
    }
    drop(page_guard);
    save_raw_doc_no_incremental(bindings, doc_guard.handle, output_path)
}

/// Computes a Fit-Inside + Centered affine matrix preserving aspect ratio, center point,
/// and rotation basis vectors of `old_mat`.
fn compute_fit_inside_centered_image_matrix(
    old_mat: Affine2D,
    new_img_w: u32,
    new_img_h: u32,
) -> Affine2D {
    let old_w = old_mat.m_xx.hypot(old_mat.m_xy).max(1e-4);
    let old_h = old_mat.m_yx.hypot(old_mat.m_yy).max(1e-4);
    let cx = old_mat.tx + 0.5 * (old_mat.m_xx + old_mat.m_yx);
    let cy = old_mat.ty + 0.5 * (old_mat.m_xy + old_mat.m_yy);

    let old_aspect = old_w / old_h;
    let new_aspect = (new_img_w.max(1) as f64) / (new_img_h.max(1) as f64);
    let (fit_w, fit_h) = if new_aspect >= old_aspect {
        (old_w, old_w / new_aspect)
    } else {
        (old_h * new_aspect, old_h)
    };

    let sx = fit_w / old_w;
    let sy = fit_h / old_h;
    let na = old_mat.m_xx * sx;
    let nb = old_mat.m_xy * sx;
    let nc = old_mat.m_yx * sy;
    let nd = old_mat.m_yy * sy;
    let ntx = cx - 0.5 * (na + nc);
    let nty = cy - 0.5 * (nb + nd);

    Affine2D {
        m_xx: na,
        m_xy: nb,
        m_yx: nc,
        m_yy: nd,
        tx: ntx,
        ty: nty,
    }
}

#[allow(clippy::too_many_arguments)]
fn flat_edit_replace_image_internal<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    entry: &CachedDoc<'a>,
    page_index: u32,
    object_path: &[usize],
    img_width: u32,
    img_height: u32,
    bgra_bytes: &[u8],
    output_path: Option<&str>,
) -> Result<Vec<u8>, String> {
    if img_width == 0 || img_height == 0 {
        return Err("Replacement image has zero width or height".to_string());
    }
    let expected_len = (img_width as usize)
        .checked_mul(img_height as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or_else(|| "Replacement image dimensions overflow".to_string())?;
    if bgra_bytes.len() < expected_len {
        return Err("Replacement image BGRA buffer is truncated".to_string());
    }

    let doc_guard = open_fresh_raw_doc_for_edit(bindings, &entry.raw_source)?;
    let page_count = bindings.FPDF_GetPageCount(doc_guard.handle);
    if page_count <= 0 || page_index as c_int >= page_count {
        return Err(format!("Page index {page_index} out of range (count={page_count})"));
    }
    let mut page_handle = bindings.FPDF_LoadPage(doc_guard.handle, page_index as c_int);
    if page_handle.is_null() {
        return Err(format!("Failed to load page {page_index} for image replacement"));
    }
    let page_guard = RawPdfPageGuard {
        bindings,
        handle: page_handle,
    };

    let (old_obj, parent_form_opt, parent_ctm) =
        resolve_object_path(bindings, page_handle, object_path)?;
    if bindings.FPDFPageObj_GetType(old_obj) != FPDF_PAGEOBJ_IMAGE_TYPE {
        return Err(format!(
            "Page object at path {:?} is not an image object",
            object_path
        ));
    }

    let old_mat = mul_matrix(parent_ctm, read_page_obj_matrix(bindings, old_obj));
    let fit_mat = compute_fit_inside_centered_image_matrix(old_mat, img_width, img_height);

    let new_obj = bindings.FPDFPageObj_NewImageObj(doc_guard.handle);
    if new_obj.is_null() {
        return Err("FPDFPageObj_NewImageObj returned null".to_string());
    }

    let bmp = bindings.FPDFBitmap_Create(img_width as c_int, img_height as c_int, 1);
    if bmp.is_null() {
        bindings.FPDFPageObj_Destroy(new_obj);
        return Err("FPDFBitmap_Create failed for replacement image".to_string());
    }
    let stride = bindings.FPDFBitmap_GetStride(bmp) as usize;
    let dst_ptr = bindings.FPDFBitmap_GetBuffer(bmp) as *mut u8;
    let row_bytes = (img_width as usize) * 4;
    if dst_ptr.is_null() || stride < row_bytes {
        bindings.FPDFBitmap_Destroy(bmp);
        bindings.FPDFPageObj_Destroy(new_obj);
        return Err("Invalid destination bitmap buffer for replacement image".to_string());
    }
    unsafe {
        for row in 0..(img_height as usize) {
            std::ptr::copy_nonoverlapping(
                bgra_bytes.as_ptr().add(row * row_bytes),
                dst_ptr.add(row * stride),
                row_bytes,
            );
        }
    }

    let set_ok = bindings.is_true(bindings.FPDFImageObj_SetBitmap(
        &mut page_handle,
        1,
        new_obj,
        bmp,
    ));
    bindings.FPDFBitmap_Destroy(bmp);
    if !set_ok {
        bindings.FPDFPageObj_Destroy(new_obj);
        return Err("FPDFImageObj_SetBitmap failed for replacement image".to_string());
    }

    let fs_mat = FS_MATRIX {
        a: fit_mat.m_xx as c_float,
        b: fit_mat.m_xy as c_float,
        c: fit_mat.m_yx as c_float,
        d: fit_mat.m_yy as c_float,
        e: fit_mat.tx as c_float,
        f: fit_mat.ty as c_float,
    };
    let _ = bindings.FPDFPageObj_SetMatrix(new_obj, &fs_mat);

    let insert_z_index = compute_insert_z_index(&[object_path.to_vec()]);
    let removed = if let Some(form_obj) = parent_form_opt {
        bindings.is_true(bindings.FPDFFormObj_RemoveObject(form_obj, old_obj))
    } else {
        bindings.is_true(bindings.FPDFPage_RemoveObject(page_handle, old_obj))
    };
    if !removed {
        bindings.FPDFPageObj_Destroy(new_obj);
        return Err(format!(
            "Failed to remove old image object at path {:?}",
            object_path
        ));
    }
    bindings.FPDFPageObj_Destroy(old_obj);

    let cur_count = bindings.FPDFPage_CountObjects(page_handle).max(0) as usize;
    insert_page_object_at_index(
        bindings,
        page_handle,
        new_obj,
        insert_z_index.min(cur_count),
    );

    if !bindings.is_true(bindings.FPDFPage_GenerateContent(page_handle)) {
        return Err("FPDFPage_GenerateContent failed after image replacement".to_string());
    }
    drop(page_guard);
    save_raw_doc_no_incremental(bindings, doc_guard.handle, output_path)
}

/// Computes the new z-order permutation of `0..total_count` for `"front"`, `"back"`,
/// `"forward"`, or `"backward"`, preserving relative order among selected objects.
pub(crate) fn compute_reordered_indices(
    total_count: usize,
    selected_indices: &[usize],
    action: &str,
) -> Vec<usize> {
    let sel_set: HashSet<usize> = selected_indices
        .iter()
        .copied()
        .filter(|&i| i < total_count)
        .collect();
    let mut order: Vec<usize> = (0..total_count).collect();
    if sel_set.is_empty() || total_count <= 1 {
        return order;
    }

    match action {
        "front" => {
            let mut rest = Vec::with_capacity(total_count - sel_set.len());
            let mut sel = Vec::with_capacity(sel_set.len());
            for idx in order {
                if sel_set.contains(&idx) {
                    sel.push(idx);
                } else {
                    rest.push(idx);
                }
            }
            rest.extend(sel);
            rest
        }
        "back" => {
            let mut sel = Vec::with_capacity(sel_set.len());
            let mut rest = Vec::with_capacity(total_count - sel_set.len());
            for idx in order {
                if sel_set.contains(&idx) {
                    sel.push(idx);
                } else {
                    rest.push(idx);
                }
            }
            sel.extend(rest);
            sel
        }
        "forward" => {
            if total_count >= 2 {
                for i in (0..=(total_count - 2)).rev() {
                    if sel_set.contains(&order[i]) && !sel_set.contains(&order[i + 1]) {
                        order.swap(i, i + 1);
                    }
                }
            }
            order
        }
        "backward" => {
            for i in 1..total_count {
                if sel_set.contains(&order[i]) && !sel_set.contains(&order[i - 1]) {
                    order.swap(i, i - 1);
                }
            }
            order
        }
        _ => order,
    }
}

fn flat_edit_reorder_objects_internal<'a>(
    bindings: &'a dyn PdfiumLibraryBindings,
    entry: &CachedDoc<'a>,
    page_index: u32,
    object_paths: &[Vec<usize>],
    action: &str,
    output_path: Option<&str>,
) -> Result<Vec<u8>, String> {
    if object_paths.is_empty() {
        return Err("No object paths provided for z-order reorder".to_string());
    }
    let mut selected_indices: Vec<usize> = Vec::with_capacity(object_paths.len());
    for p in object_paths {
        if p.len() != 1 {
            return Err(
                "Z-order reordering is only supported for top-level page objects (not inside Form XObjects)"
                    .to_string(),
            );
        }
        selected_indices.push(p[0]);
    }
    let norm_action = action.trim().to_ascii_lowercase();
    if !matches!(norm_action.as_str(), "front" | "back" | "forward" | "backward") {
        return Err(format!(
            "Invalid reorder action '{action}'; expected front, back, forward, or backward"
        ));
    }

    let doc_guard = open_fresh_raw_doc_for_edit(bindings, &entry.raw_source)?;
    let page_count = bindings.FPDF_GetPageCount(doc_guard.handle);
    if page_count <= 0 || page_index as c_int >= page_count {
        return Err(format!("Page index {page_index} out of range (count={page_count})"));
    }
    let page_handle = bindings.FPDF_LoadPage(doc_guard.handle, page_index as c_int);
    if page_handle.is_null() {
        return Err(format!("Failed to load page {page_index} for reorder"));
    }
    let page_guard = RawPdfPageGuard {
        bindings,
        handle: page_handle,
    };

    let total_count = bindings.FPDFPage_CountObjects(page_handle).max(0) as usize;
    if total_count <= 1 {
        drop(page_guard);
        return save_raw_doc_no_incremental(bindings, doc_guard.handle, output_path);
    }

    let new_order = compute_reordered_indices(total_count, &selected_indices, &norm_action);
    let identity: Vec<usize> = (0..total_count).collect();
    if new_order == identity {
        drop(page_guard);
        return save_raw_doc_no_incremental(bindings, doc_guard.handle, output_path);
    }

    let mut handles: Vec<FPDF_PAGEOBJECT> = Vec::with_capacity(total_count);
    for i in 0..total_count {
        let obj = bindings.FPDFPage_GetObject(page_handle, i as c_int);
        if obj.is_null() {
            return Err(format!("Null top-level page object at index {i}"));
        }
        handles.push(obj);
    }

    // Detach all top-level objects in reverse order (without destroying handles)
    for i in (0..total_count).rev() {
        if !bindings.is_true(bindings.FPDFPage_RemoveObject(page_handle, handles[i])) {
            // Re-insert any already-detached handles before aborting
            for &h in handles.iter().skip(i + 1) {
                bindings.FPDFPage_InsertObject(page_handle, h);
            }
            return Err(format!("Failed to detach page object at index {i} for reorder"));
        }
    }

    // Re-insert all objects in the requested z-order
    for orig_idx in new_order {
        bindings.FPDFPage_InsertObject(page_handle, handles[orig_idx]);
    }

    if !bindings.is_true(bindings.FPDFPage_GenerateContent(page_handle)) {
        return Err("FPDFPage_GenerateContent failed after z-order reorder".to_string());
    }
    drop(page_guard);
    save_raw_doc_no_incremental(bindings, doc_guard.handle, output_path)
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
                printing,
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
                        printing,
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
            WorkerRequest::FlattenNativeAnnotsForPrint => {
                match flatten_native_annots_for_print_bytes(pdfium.bindings(), &payload_bytes) {
                    Ok((bytes, _changed)) => (WorkerResponse::ok(), bytes),
                    Err(e) => (WorkerResponse::err(e), Vec::new()),
                }
            }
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
            WorkerRequest::FlatEditInspectPage {
                doc_key,
                revision,
                page_index,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    let res =
                        flat_edit_inspect_page_internal(pdfium.bindings(), entry, page_index)
                            .and_then(|payload| {
                                serde_json::to_vec(&payload).map_err(|e| {
                                    format!("Failed to serialize FlatEditInspectPage payload: {e}")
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
            WorkerRequest::FlatEditTransformObjects {
                doc_key,
                revision,
                page_index,
                ops,
                output_path,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    match flat_edit_transform_objects_internal(
                        pdfium.bindings(),
                        entry,
                        page_index,
                        &ops,
                        output_path.as_deref(),
                    ) {
                        Ok(out_bytes) => (WorkerResponse::ok(), out_bytes),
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
            WorkerRequest::FlatEditDeleteObjects {
                doc_key,
                revision,
                page_index,
                object_paths,
                output_path,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    match flat_edit_delete_objects_internal(
                        pdfium.bindings(),
                        entry,
                        page_index,
                        &object_paths,
                        output_path.as_deref(),
                    ) {
                        Ok(out_bytes) => (WorkerResponse::ok(), out_bytes),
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
            WorkerRequest::FlatEditInspectFont {
                doc_key,
                revision,
                page_index,
                object_path,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    match flat_edit_inspect_font_internal(
                        pdfium.bindings(),
                        entry,
                        page_index,
                        &object_path,
                    ) {
                        Ok((meta, font_bytes)) => match serde_json::to_vec(&meta) {
                            Ok(json_bytes) => {
                                let mut payload =
                                    Vec::with_capacity(4 + json_bytes.len() + font_bytes.len());
                                payload.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
                                payload.extend_from_slice(&json_bytes);
                                payload.extend_from_slice(&font_bytes);
                                (WorkerResponse::ok(), payload)
                            }
                            Err(e) => (
                                WorkerResponse::err(format!(
                                    "Failed to serialize FlatEditInspectFont payload: {e}"
                                )),
                                Vec::new(),
                            ),
                        },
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
            WorkerRequest::FlatEditExtractEmbeddedFont {
                doc_key,
                revision,
                page_index,
                object_path,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    match flat_edit_extract_embedded_font_internal(
                        pdfium.bindings(),
                        entry,
                        page_index,
                        &object_path,
                    ) {
                        Ok(None) => (WorkerResponse::ok(), Vec::new()),
                        Ok(Some((meta, font_bytes))) => match serde_json::to_vec(&meta) {
                            Ok(json_bytes) => {
                                let mut payload =
                                    Vec::with_capacity(4 + json_bytes.len() + font_bytes.len());
                                payload.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
                                payload.extend_from_slice(&json_bytes);
                                payload.extend_from_slice(&font_bytes);
                                (WorkerResponse::ok(), payload)
                            }
                            Err(e) => (
                                WorkerResponse::err(format!(
                                    "Failed to serialize FlatEditExtractEmbeddedFont payload: {e}"
                                )),
                                Vec::new(),
                            ),
                        },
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
            WorkerRequest::FlatEditUpdateTextLine {
                doc_key,
                revision,
                page_index,
                object_paths,
                new_text,
                align,
                try_in_place_fast_path,
                runs,
                font_size_pt_override,
                fill_color_rgba,
                letter_spacing_pt,
                replacement_char_widths_em,
                original_char_widths_em,
                standard_font_fallback,
                reuse_page_font_target,
                output_path,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    match flat_edit_update_text_line_internal(
                        pdfium.bindings(),
                        entry,
                        page_index,
                        &object_paths,
                        &new_text,
                        &align,
                        try_in_place_fast_path,
                        &runs,
                        font_size_pt_override,
                        fill_color_rgba,
                        letter_spacing_pt,
                        &replacement_char_widths_em,
                        &original_char_widths_em,
                        &payload_bytes,
                        standard_font_fallback.as_deref(),
                        reuse_page_font_target.as_ref(),
                        output_path.as_deref(),
                    ) {
                        Ok((out_bytes, meta)) => {
                            match pack_text_edit_mutation_payload(&meta, &out_bytes) {
                                Ok(packed) => (WorkerResponse::ok(), packed),
                                Err(e) => (WorkerResponse::err(e), Vec::new()),
                            }
                        }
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
            WorkerRequest::FlatEditJoinParagraph {
                doc_key,
                revision,
                page_index,
                line_object_paths,
                new_text,
                max_width_pt,
                no_wrap,
                line_height_pt,
                align,
                use_replacement_font,
                font_size_pt_override,
                fill_color_rgba,
                letter_spacing_pt,
                char_widths_em,
                standard_font_fallback,
                reuse_page_font_target,
                output_path,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    match flat_edit_join_paragraph_internal(
                        pdfium.bindings(),
                        entry,
                        page_index,
                        &line_object_paths,
                        &new_text,
                        max_width_pt,
                        no_wrap,
                        line_height_pt,
                        &align,
                        use_replacement_font,
                        font_size_pt_override,
                        fill_color_rgba,
                        letter_spacing_pt,
                        &char_widths_em,
                        &payload_bytes,
                        standard_font_fallback.as_deref(),
                        reuse_page_font_target.as_ref(),
                        output_path.as_deref(),
                    ) {
                        Ok((out_bytes, meta)) => {
                            match pack_text_edit_mutation_payload(&meta, &out_bytes) {
                                Ok(packed) => (WorkerResponse::ok(), packed),
                                Err(e) => (WorkerResponse::err(e), Vec::new()),
                            }
                        }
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
            WorkerRequest::FlatEditUpdatePathStyle {
                doc_key,
                revision,
                page_index,
                object_paths,
                stroke_color,
                fill_color,
                stroke_width_pt,
                line_style,
                opacity,
                output_path,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    match flat_edit_update_path_style_internal(
                        pdfium.bindings(),
                        entry,
                        page_index,
                        &object_paths,
                        stroke_color.as_deref(),
                        fill_color.as_deref(),
                        stroke_width_pt,
                        line_style.as_deref(),
                        opacity,
                        output_path.as_deref(),
                    ) {
                        Ok(out_bytes) => (WorkerResponse::ok(), out_bytes),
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
            WorkerRequest::FlatEditReplaceImage {
                doc_key,
                revision,
                page_index,
                object_path,
                img_width,
                img_height,
                output_path,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    match flat_edit_replace_image_internal(
                        pdfium.bindings(),
                        entry,
                        page_index,
                        &object_path,
                        img_width,
                        img_height,
                        &payload_bytes,
                        output_path.as_deref(),
                    ) {
                        Ok(out_bytes) => (WorkerResponse::ok(), out_bytes),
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
            WorkerRequest::FlatEditReorderObjects {
                doc_key,
                revision,
                page_index,
                object_paths,
                action,
                output_path,
            } => match open_docs.get_mut(&doc_key) {
                Some(entry) if entry.revision == revision => {
                    access_counter = access_counter.wrapping_add(1);
                    entry.last_used = access_counter;
                    match flat_edit_reorder_objects_internal(
                        pdfium.bindings(),
                        entry,
                        page_index,
                        &object_paths,
                        &action,
                        output_path.as_deref(),
                    ) {
                        Ok(out_bytes) => (WorkerResponse::ok(), out_bytes),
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

    #[test]
    fn flat_edit_display_to_pdf_transform_conjugation() {
        // 0-deg page with non-zero CropBox origin (10, 20), height 800
        let disp0 = PageDisplayTransform {
            m_xx: 1.0,
            m_xy: 0.0,
            m_yx: 0.0,
            m_yy: -1.0,
            tx: -10.0,
            ty: 820.0,
        };
        let aff0 = Affine2D::from_display(&disp0);
        let inv0 = aff0.invert().expect("disp0 invertible");
        // Translate +15 right, +25 down in display space => (+15, -25) in PDF space
        let t_vis = Affine2D {
            m_xx: 1.0,
            m_xy: 0.0,
            m_yx: 0.0,
            m_yy: 1.0,
            tx: 15.0,
            ty: 25.0,
        };
        let t_pdf0 = compute_pdf_transform_from_display(aff0, inv0, t_vis);
        let (nx0, ny0) = t_pdf0.transform_point(100.0, 200.0);
        assert!((nx0 - 115.0).abs() < 1e-6);
        assert!((ny0 - 175.0).abs() < 1e-6);

        // 90-deg CW rotated display transform: display_x = pdf_y, display_y = pdf_x
        let disp90 = PageDisplayTransform {
            m_xx: 0.0,
            m_xy: 1.0,
            m_yx: 1.0,
            m_yy: 0.0,
            tx: 0.0,
            ty: 0.0,
        };
        let aff90 = Affine2D::from_display(&disp90);
        let inv90 = aff90.invert().expect("disp90 invertible");
        let t_pdf90 = compute_pdf_transform_from_display(aff90, inv90, t_vis);
        let (nx90, ny90) = t_pdf90.transform_point(100.0, 200.0);
        let (vx_before, vy_before) = disp90.transform_point(100.0, 200.0);
        let (vx_after, vy_after) = disp90.transform_point(nx90, ny90);
        assert!((vx_after - (vx_before + 15.0)).abs() < 1e-6);
        assert!((vy_after - (vy_before + 25.0)).abs() < 1e-6);
    }

    #[test]
    fn flat_edit_merge_text_fragments_respects_baseline_font_and_container() {
        let mk = |path: Vec<usize>,
                  ord: Vec<usize>,
                  in_form: bool,
                  text: &str,
                  font: &str,
                  color: Option<&str>,
                  vx: f64,
                  vy: f64,
                  adv: f32| RawFlatTextFragment {
            object_path: path,
            form_ordinal_path: ord,
            in_form_x_object: in_form,
            text: text.to_string(),
            raw_font_name: format!("ABCDEF+{font}"),
            font_name: font.to_string(),
            font_key: None,
            is_embedded: true,
            is_bold: false,
            is_italic: false,
            font_size_pt: 12.0,
            fill_color_hex: color.map(|s| s.to_string()),
            bounds_norm: FlatBoundsNorm {
                x: vx / 600.0,
                y: (vy - 10.0) / 800.0,
                width: adv as f64 / 600.0,
                height: 12.0 / 800.0,
            },
            baseline_y_norm: (vy / 800.0) as f32,
            rotation_deg: 0.0,
            origin_vx: vx,
            origin_vy: vy,
            advance_pt: adv,
            u_base: (1.0, 0.0),
            glyph_steps: Vec::new(),
        };

        let frags = vec![
            mk(vec![0], vec![], false, "Hel", "ArialMT", Some("#000000"), 100.0, 100.0, 18.0),
            mk(vec![1], vec![], false, "lo", "ArialMT", Some("#000000"), 118.5, 100.0, 10.0),
            mk(vec![2], vec![], false, "World", "ArialMT", Some("#000000"), 132.5, 100.0, 30.0),
            // Different color -> separate line
            mk(vec![3], vec![], false, "Red", "ArialMT", Some("#ff0000"), 163.0, 100.0, 20.0),
            // Next baseline -> separate line
            mk(vec![4], vec![], false, "Line2", "ArialMT", Some("#000000"), 100.0, 120.0, 30.0),
            // Inside Form XObject [0] -> must not merge with top-level
            mk(vec![5, 0], vec![0], true, "FormTxt", "ArialMT", Some("#000000"), 100.0, 100.0, 40.0),
        ];

        let lines = merge_flat_text_fragments(frags, 0);
        assert_eq!(lines.len(), 4);
        assert_eq!(lines[0].item.text, "Hello World");
        assert_eq!(lines[0].item.object_paths, vec![vec![0], vec![1], vec![2]]);
        assert_eq!(lines[1].item.text, "Red");
        assert_eq!(lines[2].item.text, "Line2");
        assert_eq!(lines[3].item.text, "FormTxt");
        assert!(lines[3].item.in_form_x_object);
    }

    #[test]
    fn flat_edit_background_filter_and_delete_sort() {
        let full = FlatBoundsNorm {
            x: 0.0,
            y: 0.0,
            width: 0.995,
            height: 0.995,
        };
        assert!(is_ignorable_background_path(
            &full,
            1,
            (255, 255, 255, 255),
            0,
            0,
            0.0
        ));
        assert!(is_ignorable_background_path(&full, 1, (0, 0, 0, 0), 0, 0, 0.0));
        // Visible stroke -> keep
        assert!(!is_ignorable_background_path(
            &full,
            1,
            (255, 255, 255, 255),
            1,
            255,
            1.0
        ));
        // Colored fill -> keep
        assert!(!is_ignorable_background_path(
            &full,
            1,
            (200, 220, 255, 255),
            0,
            0,
            0.0
        ));
        // Smaller white rect -> keep
        let small = FlatBoundsNorm {
            x: 0.1,
            y: 0.1,
            width: 0.5,
            height: 0.5,
        };
        assert!(!is_ignorable_background_path(
            &small,
            1,
            (255, 255, 255, 255),
            0,
            0,
            0.0
        ));

        let deduped = sort_and_dedup_delete_paths(&[
            vec![],
            vec![0],
            vec![2],
            vec![0, 1],
            vec![0, 3],
            vec![0, 1],
            vec![2],
        ]);
        assert_eq!(deduped, vec![vec![0, 3], vec![0, 1], vec![2], vec![0]]);
    }

    #[test]
    fn flat_edit_alignment_heuristic_detects_left_center_right() {
        let mk_line = |id: &str, x_pt: f64, y_pt: f64, w_pt: f64| WorkerFlatTextLine {
            item: FlatTextLineObject {
                id: id.to_string(),
                object_paths: vec![vec![0]],
                text: id.to_string(),
                raw_font_name: "ArialMT".to_string(),
                font_name: "ArialMT".to_string(),
                is_embedded: true,
                is_bold: false,
                is_italic: false,
                detected_align: "left".to_string(),
                font_size_pt: 12.0,
                fill_color_hex: Some("#000000".to_string()),
                bounds_norm: FlatBoundsNorm {
                    x: x_pt / 600.0,
                    y: y_pt / 800.0,
                    width: w_pt / 600.0,
                    height: 12.0 / 800.0,
                },
                baseline_y_norm: ((y_pt + 10.0) / 800.0) as f32,
                rotation_deg: 0.0,
                letter_spacing_pt: None,
                in_form_x_object: false,
                is_shared_form: false,
                font_key: None,
            },
            form_ordinal_paths: vec![vec![]],
        };

        let mut lines = vec![
            // Centered single title (mid = 300.0 == page_w / 2)
            mk_line("title", 200.0, 40.0, 200.0),
            // Stacked centered subtitle pair (mid = 180.0, off page center)
            mk_line("sub1", 120.0, 140.0, 120.0),
            mk_line("sub2", 140.0, 158.0, 80.0),
            // Right-aligned invoice column (right = 540.0, differing left edges)
            mk_line("inv1", 460.0, 300.0, 80.0),
            mk_line("inv2", 490.0, 318.0, 50.0),
            mk_line("inv3", 475.0, 336.0, 65.0),
            // Flush-left body lines (left = 60.0)
            mk_line("body1", 60.0, 500.0, 220.0),
            mk_line("body2", 60.0, 518.0, 180.0),
            mk_line("body3", 60.0, 536.0, 240.0),
        ];

        infer_text_line_alignments(&mut lines, 600.0, 800.0);
        assert_eq!(lines[0].item.detected_align, "center");
        assert_eq!(lines[1].item.detected_align, "center");
        assert_eq!(lines[2].item.detected_align, "center");
        assert_eq!(lines[3].item.detected_align, "right");
        assert_eq!(lines[4].item.detected_align, "right");
        assert_eq!(lines[5].item.detected_align, "right");
        assert_eq!(lines[6].item.detected_align, "left");
        assert_eq!(lines[7].item.detected_align, "left");
        assert_eq!(lines[8].item.detected_align, "left");

        // Multi-column / table false-"right" regression cases:
        let mut table_lines = vec![
            // Page-centered header (x=180..420, mid=300 == pw/2) above a column cell sharing right=420
            mk_line("hdr_center", 180.0, 60.0, 240.0),
            mk_line("col_cell", 360.0, 90.0, 60.0),
            // Wide standalone header (x=50..540, w=490) above narrow right-aligned price column (x=490..540)
            mk_line("wide_hdr", 50.0, 260.0, 490.0),
            mk_line("price1", 490.0, 285.0, 50.0),
            mk_line("price2", 505.0, 303.0, 35.0),
            // Standalone off-center line with non-overlapping neighbor sharing vertical band
            mk_line("solo_left", 120.0, 420.0, 100.0),
            mk_line("other_col", 300.0, 440.0, 100.0),
        ];
        infer_text_line_alignments(&mut table_lines, 600.0, 800.0);
        assert_eq!(table_lines[0].item.detected_align, "center");
        assert_eq!(table_lines[2].item.detected_align, "left");
        assert_eq!(table_lines[3].item.detected_align, "right");
        assert_eq!(table_lines[4].item.detected_align, "right");
        assert_eq!(table_lines[5].item.detected_align, "left");
        assert_eq!(table_lines[6].item.detected_align, "left");
    }

    #[test]
    fn flat_edit_wrap_paragraph_handles_newlines_long_words_and_tracking() {
        let fixed_half_em = |ch: char| if ch == ' ' { 0.3 } else { 0.5 };
        // At 10pt, each char is 5pt, space is 3pt. max_width = 40pt (+ 2.2pt tol = 42.2pt).
        let lines = wrap_paragraph_lines(
            "One Two Three\n\nABCDEFGHIJK",
            40.0,
            10.0,
            0.0,
            1.0,
            fixed_half_em,
        );
        assert_eq!(lines, vec!["One Two", "Three", "", "ABCDEFGH", "IJK"]);

        // With +2pt tracking, "AB CD" = (5+2+5) + (2+3+2) + (5+2+5) = 31pt > 28pt (+2.2pt = 30.2pt) -> wraps
        let tracked = wrap_paragraph_lines("AB CD", 28.0, 10.0, 2.0, 1.0, fixed_half_em);
        assert_eq!(tracked, vec!["AB", "CD"]);

        // Side-bearing edge tolerance at 12pt (aspect_x=1.0): tol = min(12*1.0*0.22, 4.0) = 2.64pt.
        // "AA BB" with 10pt glyphs and 12pt space = 52pt total advance:
        let exact_12 = |ch: char| if ch == ' ' { 1.0 } else { 10.0 / 12.0 };
        let no_wrap = wrap_paragraph_lines("AA BB", 50.0, 12.0, 0.0, 1.0, exact_12);
        assert_eq!(no_wrap, vec!["AA BB"], "Advance within side-bearing tolerance should not wrap");

        // Narrowing max_width_pt by a word's width wraps promptly
        let narrowed = wrap_paragraph_lines("AA BB", 42.0, 12.0, 0.0, 1.0, exact_12);
        assert_eq!(narrowed, vec!["AA", "BB"], "Narrowing box must still wrap promptly");

        // Condensed aspect_x = 0.5 scales tolerance proportionally: min(12*0.5*0.22, 4.0) = 1.32pt
        let condensed_wrap = wrap_paragraph_lines("AA BB", 50.0, 12.0, 0.0, 0.5, exact_12);
        assert_eq!(
            condensed_wrap,
            vec!["AA", "BB"],
            "Condensed aspect_x=0.5 tolerance (1.32pt) should wrap 52pt > 51.32pt"
        );
    }

    #[test]
    fn flat_edit_scope_splitting_missing_chars_and_selection() {
        let covered: HashSet<char> = "Price:100HelloWorld".chars().collect();
        let miss = split_text_runs_by_scope("Price: €100", "missing-chars", &covered, None, None);
        assert_eq!(
            miss,
            vec![
                FlatTextRunSpec {
                    text: "Price: ".to_string(),
                    use_replacement_font: false,
                },
                FlatTextRunSpec {
                    text: "€".to_string(),
                    use_replacement_font: true,
                },
                FlatTextRunSpec {
                    text: "100".to_string(),
                    use_replacement_font: false,
                },
            ]
        );

        let sel = split_text_runs_by_scope("Hello World", "selection", &covered, Some(6), Some(11));
        assert_eq!(
            sel,
            vec![
                FlatTextRunSpec {
                    text: "Hello ".to_string(),
                    use_replacement_font: false,
                },
                FlatTextRunSpec {
                    text: "World".to_string(),
                    use_replacement_font: true,
                },
            ]
        );
    }

    #[test]
    fn flat_edit_alignment_anchor_delta_unrotated_and_rotated() {
        // Unrotated (1, 0), line grew by +20pt (100 -> 120)
        assert_eq!(compute_alignment_anchor_shift("left", 100.0, 120.0, 1.0, 0.0), (0.0, 0.0));
        assert_eq!(compute_alignment_anchor_shift("center", 100.0, 120.0, 1.0, 0.0), (-10.0, 0.0));
        assert_eq!(compute_alignment_anchor_shift("right", 100.0, 120.0, 1.0, 0.0), (-20.0, 0.0));

        // 90-deg rotated baseline (0, 1), line shrank by -16pt (80 -> 64)
        let (cx, cy) = compute_alignment_anchor_shift("center", 80.0, 64.0, 0.0, 1.0);
        assert!((cx - 0.0).abs() < 1e-6 && (cy - 8.0).abs() < 1e-6);
        let (rx, ry) = compute_alignment_anchor_shift("right", 80.0, 64.0, 0.0, 1.0);
        assert!((rx - 0.0).abs() < 1e-6 && (ry - 16.0).abs() < 1e-6);
    }

    #[test]
    fn flat_edit_no_wrap_split_and_paragraph_origin_alignment() {
        assert_eq!(
            split_paragraph_lines_no_wrap("123\n456\r\n\n789"),
            vec!["123", "456", "", "789"]
        );
        let long = "This is a very long single line that must never wrap automatically";
        assert_eq!(split_paragraph_lines_no_wrap(long), vec![long]);

        // Single centered line (block_left = 200, width = 100, line_w = 120):
        // origin shifts left by 10pt to stay centered at x = 250.
        let (cx, cy) = compute_paragraph_line_origin(
            (200.0, 500.0),
            200.0,
            200.0,
            100.0,
            120.0,
            "center",
            (1.0, 0.0),
            (0.0, -1.0),
            0.0,
        );
        assert!((cx - 190.0).abs() < 1e-6 && (cy - 500.0).abs() < 1e-6);

        // Multi-line block where line 0 is indented/right-shifted (line0=140, block_left=100, width=200):
        // left-aligned lines anchor to block_left (100), not line 0 (140), stepping down by 14pt.
        let (lx, ly) = compute_paragraph_line_origin(
            (140.0, 500.0),
            140.0,
            100.0,
            200.0,
            80.0,
            "left",
            (1.0, 0.0),
            (0.0, -1.0),
            14.0,
        );
        assert!((lx - 100.0).abs() < 1e-6 && (ly - 486.0).abs() < 1e-6);

        // Right-aligned line on 90-deg rotated baseline (u_base=(0,1), u_down=(1,0)):
        // block_left=50, width=100, line_w=60, line0=70 -> anchor_y = 50, align_off = 40 -> y = 90, x = 212.
        let (rx, ry) = compute_paragraph_line_origin(
            (200.0, 70.0),
            70.0,
            50.0,
            100.0,
            60.0,
            "right",
            (0.0, 1.0),
            (1.0, 0.0),
            12.0,
        );
        assert!((rx - 212.0).abs() < 1e-6 && (ry - 90.0).abs() < 1e-6);
    }

    #[test]
    fn flat_edit_path_visibility_classifies_noops_and_white_shapes() {
        let sub_page = FlatBoundsNorm {
            x: 0.05,
            y: 0.2,
            width: 0.5,
            height: 0.1,
        };
        let full_page = FlatBoundsNorm {
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
        };
        // Hard no-ops
        assert_eq!(
            classify_flat_path_visibility(&sub_page, 0, (0, 0, 0, 255), 0, (0, 0, 0, 255), 1.0),
            (true, false)
        );
        assert_eq!(
            classify_flat_path_visibility(&sub_page, 1, (0, 0, 0, 0), 0, (0, 0, 0, 0), 0.0),
            (true, false)
        );
        // Full-page white background skipped
        assert_eq!(
            classify_flat_path_visibility(&full_page, 1, (255, 255, 255, 255), 0, (0, 0, 0, 0), 0.0),
            (true, false)
        );
        // Sub-page white-stroked unfilled (proforma path[4]) -> white/hidden
        assert_eq!(
            classify_flat_path_visibility(&sub_page, 0, (0, 0, 0, 255), 1, (255, 255, 255, 255), 5.0),
            (false, true)
        );
        // Sub-page white-filled unstroked -> white/hidden
        assert_eq!(
            classify_flat_path_visibility(&sub_page, 1, (254, 254, 254, 255), 0, (0, 0, 0, 0), 0.0),
            (false, true)
        );
        // Normal black stroked rect -> visible
        assert_eq!(
            classify_flat_path_visibility(&sub_page, 0, (0, 0, 0, 255), 1, (0, 0, 0, 255), 1.0),
            (false, false)
        );
    }

    #[test]
    fn flat_edit_replace_image_fit_inside_centered_preserves_aspect_and_center() {
        // Landscape (400x200) into portrait slot (100x200 at origin 10,20 -> center 60,120)
        let portrait_slot = Affine2D {
            m_xx: 100.0,
            m_xy: 0.0,
            m_yx: 0.0,
            m_yy: 200.0,
            tx: 10.0,
            ty: 20.0,
        };
        let fit_lp = compute_fit_inside_centered_image_matrix(portrait_slot, 400, 200);
        assert!((fit_lp.m_xx - 100.0).abs() < 1e-6);
        assert!((fit_lp.m_yy - 50.0).abs() < 1e-6);
        assert!((fit_lp.tx - 10.0).abs() < 1e-6);
        assert!((fit_lp.ty - 95.0).abs() < 1e-6);

        // Portrait (100x200) into landscape slot (200x100 at origin 50,50 -> center 150,100)
        let landscape_slot = Affine2D {
            m_xx: 200.0,
            m_xy: 0.0,
            m_yx: 0.0,
            m_yy: 100.0,
            tx: 50.0,
            ty: 50.0,
        };
        let fit_pl = compute_fit_inside_centered_image_matrix(landscape_slot, 100, 200);
        assert!((fit_pl.m_xx - 50.0).abs() < 1e-6);
        assert!((fit_pl.m_yy - 100.0).abs() < 1e-6);
        assert!((fit_pl.tx - 125.0).abs() < 1e-6);
        assert!((fit_pl.ty - 50.0).abs() < 1e-6);

        // 90-deg rotated slot keeps center invariant
        let rot_slot = Affine2D {
            m_xx: 0.0,
            m_xy: 100.0,
            m_yx: -200.0,
            m_yy: 0.0,
            tx: 300.0,
            ty: 100.0,
        };
        let old_cx = rot_slot.tx + 0.5 * (rot_slot.m_xx + rot_slot.m_yx);
        let old_cy = rot_slot.ty + 0.5 * (rot_slot.m_xy + rot_slot.m_yy);
        let fit_rot = compute_fit_inside_centered_image_matrix(rot_slot, 300, 100);
        let new_cx = fit_rot.tx + 0.5 * (fit_rot.m_xx + fit_rot.m_yx);
        let new_cy = fit_rot.ty + 0.5 * (fit_rot.m_xy + fit_rot.m_yy);
        assert!((new_cx - old_cx).abs() < 1e-6 && (new_cy - old_cy).abs() < 1e-6);
    }

    #[test]
    fn flat_edit_reorder_indices_handles_front_back_forward_backward() {
        assert_eq!(compute_reordered_indices(5, &[1, 3], "front"), vec![0, 2, 4, 1, 3]);
        assert_eq!(compute_reordered_indices(5, &[1, 3], "back"), vec![1, 3, 0, 2, 4]);
        assert_eq!(compute_reordered_indices(5, &[1, 3], "forward"), vec![0, 2, 1, 4, 3]);
        assert_eq!(compute_reordered_indices(5, &[3, 4], "forward"), vec![0, 1, 2, 3, 4]);
        assert_eq!(compute_reordered_indices(5, &[1, 3], "backward"), vec![1, 0, 3, 2, 4]);
        assert_eq!(compute_reordered_indices(5, &[0, 1], "backward"), vec![0, 1, 2, 3, 4]);
    }

    #[test]
    fn flat_edit_roundtrip_whitespace_matching_and_even_median() {
        assert!(flat_edit_roundtrip_text_matches("Hello World", "Hello  World   "));
        assert!(flat_edit_roundtrip_text_matches("Hello  World", "Hello\u{00A0}World"));
        assert!(flat_edit_roundtrip_text_matches("Morgan’s  file", "Morgan’s file "));
        assert!(!flat_edit_roundtrip_text_matches("Morgan?s", "Morgan’s"));
        assert!(!flat_edit_roundtrip_text_matches("Morgans", "Morgan’s"));
        assert!(!flat_edit_roundtrip_text_matches("Hello\u{FFFD}World", "Hello World"));

        let mut odd = [12.0, 9.0, 10.0];
        assert_eq!(median_f64_step(&mut odd), Some(10.0));
        let mut even = [12.0, 9.0, 10.0, 11.0];
        assert_eq!(median_f64_step(&mut even), Some(10.5));
        let mut empty: [f64; 0] = [];
        assert_eq!(median_f64_step(&mut empty), None);
    }

    #[test]
    fn parse_worker_hex_rgb_rejects_non_ascii_six_byte_strings() {
        assert!(parse_worker_hex_rgb("€€").is_err());
        assert!(parse_worker_hex_rgb("ééé").is_err());
        assert_eq!(parse_worker_hex_rgb("#AABBCC").unwrap(), (0xAA, 0xBB, 0xCC));
    }

    #[test]
    fn flat_edit_compute_consistent_letter_spacing_cases() {
        let mk_g = |ox: f64, oy: f64, adv: f64| FlatTextGlyphStep::Glyph {
            ox,
            oy,
            natural_advance_pt: adv,
        };

        // Empty / single-character line -> None
        assert_eq!(compute_consistent_letter_spacing_pt(&[], (1.0, 0.0)), None);
        assert_eq!(
            compute_consistent_letter_spacing_pt(&[mk_g(10.0, 20.0, 6.0)], (1.0, 0.0)),
            None
        );

        // All characters separated by whitespace breaks -> None
        assert_eq!(
            compute_consistent_letter_spacing_pt(
                &[
                    mk_g(10.0, 20.0, 6.0),
                    FlatTextGlyphStep::Break,
                    mk_g(25.0, 20.0, 6.0),
                ],
                (1.0, 0.0)
            ),
            None
        );

        // Normal untracked text (sub-0.0005pt f32 noise snaps to 0.0)
        let untracked = [
            mk_g(0.0, 0.0, 6.0),
            mk_g(6.0004, 0.0, 5.0),
            mk_g(11.0000, 0.0, 7.0),
            mk_g(18.0002, 0.0, 6.0),
        ];
        assert_eq!(
            compute_consistent_letter_spacing_pt(&untracked, (1.0, 0.0)),
            Some(0.0)
        );

        // Fine tracking values (0.025, 0.125, 0.0625) preserve 4-decimal precision without snapping to 0.0
        for expected in [0.025_f64, 0.125_f64, 0.0625_f64] {
            let fine = [
                mk_g(0.0, 0.0, 6.0),
                mk_g(6.0 + expected, 0.0, 5.0),
                mk_g(11.0 + expected * 2.0, 0.0, 7.0),
                mk_g(18.0 + expected * 3.0, 0.0, 6.0),
            ];
            assert_eq!(
                compute_consistent_letter_spacing_pt(&fine, (1.0, 0.0)),
                Some(expected as f32)
            );
        }

        // Consistent +2.0pt tracking along 90-deg rotated baseline with a word Break
        let rotated_tracked = [
            mk_g(100.0, 10.0, 6.0),
            mk_g(100.0, 18.0, 5.0),
            mk_g(100.0, 25.0, 7.0),
            FlatTextGlyphStep::Break,
            mk_g(100.0, 40.0, 6.0),
            mk_g(100.0, 48.0, 5.0),
        ];
        assert_eq!(
            compute_consistent_letter_spacing_pt(&rotated_tracked, (0.0, 1.0)),
            Some(2.0)
        );

        // Tolerates 1 kerning outlier (-0.4pt) out of 4 pairs (75% within +/-0.25pt)
        let kerned = [
            mk_g(0.0, 0.0, 6.0),
            mk_g(5.6, 0.0, 6.0), // -0.4 outlier
            mk_g(11.6, 0.0, 6.0), // 0.0
            mk_g(17.6, 0.0, 6.0), // 0.0
            mk_g(23.6, 0.0, 6.0), // 0.0
        ];
        assert_eq!(
            compute_consistent_letter_spacing_pt(&kerned, (1.0, 0.0)),
            Some(0.0)
        );

        // Wildly uneven spacing -> None
        let uneven = [
            mk_g(0.0, 0.0, 6.0),
            mk_g(6.0, 0.0, 6.0),   // 0.0
            mk_g(15.0, 0.0, 6.0),  // +3.0
            mk_g(21.5, 0.0, 6.0),  // +0.5
            mk_g(32.0, 0.0, 6.0),  // +4.5
        ];
        assert_eq!(
            compute_consistent_letter_spacing_pt(&uneven, (1.0, 0.0)),
            None
        );
    }

    static TEST_PDFIUM_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn flat_edit_inspect_letter_spacing_roundtrip_and_edge_cases() {
        use crate::desktop_flat_edit_preserve::{
            apply_page_preservation_to_bytes, capture_page_preservation_snapshot,
            PagePreservationSnapshot, PreservationEdits,
        };
        use crate::desktop_render::DocSource;
        use lopdf::{dictionary, Document, Object, Stream};
        use std::sync::Arc;

        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let content_bytes = concat!(
            "BT /F1 12 Tf 72 700 Td (Tracking) Tj ET\n",
            "BT /F1 12 Tf 2 Tc 72 660 Td (Hello World) Tj 0 Tc ET\n",
            "BT /F1 12 Tf 72 620 Td (X) Tj ET\n",
            "BT /F1 12 Tf 72 580 Td [(A) 0 (B) -65 (C) 50 (D) -75 (E)] TJ ET\n",
            "BT /F1 12 Tf 72 540 Td (Untracked After) Tj ET\n",
        )
        .as_bytes()
        .to_vec();
        let content_id = doc.add_object(Stream::new(dictionary! {}, content_bytes));
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! {
                "F1" => font_id,
            },
        });
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => resources_id,
            "Contents" => content_id,
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);

        let mut pdf_bytes = Vec::new();
        doc.save_to(&mut pdf_bytes).expect("save test PDF");

        let _pdfium_test_guard = TEST_PDFIUM_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let pdfium = bind_worker_pdfium().expect("bind pdfium for test");
        let bindings = pdfium.bindings();

        fn inspect_bytes<'a>(
            pdfium: &'a Pdfium,
            bindings: &'a dyn PdfiumLibraryBindings,
            pdf_bytes: &[u8],
            rev: u32,
        ) -> WorkerFlatPageInspection {
            let raw_bytes: Box<[u8]> = pdf_bytes.to_vec().into_boxed_slice();
            let pdf_doc = pdfium
                .load_pdf_from_byte_slice(pdf_bytes, None)
                .expect("load PDF bytes");
            let mut entry = CachedDoc {
                revision: rev,
                _doc: pdf_doc,
                raw_doc: None,
                raw_source: RawDocSource::Bytes(raw_bytes),
                page_text_cache: Vec::new(),
                last_used: rev as u64,
            };
            flat_edit_inspect_page_internal(bindings, &mut entry, 0).expect("inspect page")
        }

        fn find_line<'a>(res: &'a WorkerFlatPageInspection, needle: &str) -> &'a WorkerFlatTextLine {
            res.text_lines
                .iter()
                .find(|l| l.item.text.trim() == needle)
                .unwrap_or_else(|| {
                    panic!(
                        "Expected exact line '{needle}', found: {:?}",
                        res.text_lines
                            .iter()
                            .map(|l| (&l.item.text, l.item.letter_spacing_pt))
                            .collect::<Vec<_>>()
                    )
                })
        }

        fn run_update_with_preservation<'a>(
            pdfium: &'a Pdfium,
            bindings: &'a dyn PdfiumLibraryBindings,
            pdf_bytes: &[u8],
            rev: u32,
            object_paths: &[Vec<usize>],
            new_text: &str,
            try_in_place: bool,
            letter_spacing_pt: Option<f32>,
        ) -> Vec<u8> {
            let snap = capture_page_preservation_snapshot(
                &DocSource::InlineBytes(Arc::new(pdf_bytes.to_vec())),
                0,
            )
            .expect("capture preservation snapshot")
            .unwrap_or_else(|| PagePreservationSnapshot::empty(0));

            let raw_bytes: Box<[u8]> = pdf_bytes.to_vec().into_boxed_slice();
            let pdf_doc = pdfium
                .load_pdf_from_byte_slice(pdf_bytes, None)
                .expect("load PDF bytes for update");
            let entry = CachedDoc {
                revision: rev,
                _doc: pdf_doc,
                raw_doc: None,
                raw_source: RawDocSource::Bytes(raw_bytes),
                page_text_cache: Vec::new(),
                last_used: rev as u64,
            };

            let (raw_updated, edit_meta) = flat_edit_update_text_line_internal(
                bindings,
                &entry,
                0,
                object_paths,
                new_text,
                "left",
                try_in_place,
                &[FlatTextRunSpec {
                    text: new_text.to_string(),
                    use_replacement_font: false,
                }],
                None,
                None,
                letter_spacing_pt,
                &HashMap::new(),
                &HashMap::new(),
                &[],
                Some("Helvetica"),
                None,
                None,
            )
            .expect("update text line");

            let edits = PreservationEdits {
                injected_tracking: edit_meta.injected_tracking,
                excluded_tracked_origins: edit_meta.excluded_pre_origins,
                ..Default::default()
            };
            apply_page_preservation_to_bytes(&raw_updated, &snap, &edits)
                .expect("apply page preservation")
        }

        let inspected = inspect_bytes(&pdfium, bindings, &pdf_bytes, 1);

        let untracked = find_line(&inspected, "Tracking");
        assert_eq!(untracked.item.letter_spacing_pt, Some(0.0));
        let untracked_json = serde_json::to_value(&untracked.item).expect("serialize item");
        assert_eq!(untracked_json["letterSpacingPt"], serde_json::json!(0.0));

        let tc_tracked = find_line(&inspected, "Hello World");
        let tc_val = tc_tracked
            .item
            .letter_spacing_pt
            .expect("expected Some letterSpacingPt for 2 Tc line");
        assert!(
            (tc_val - 2.0).abs() <= 0.15,
            "Expected ~2.0 for 2 Tc line, got {tc_val}"
        );

        let single_char = find_line(&inspected, "X");
        assert_eq!(single_char.item.letter_spacing_pt, None);

        let uneven = find_line(&inspected, "ABCDE");
        assert_eq!(uneven.item.letter_spacing_pt, None);

        let after_initial = find_line(&inspected, "Untracked After");
        assert_eq!(after_initial.item.letter_spacing_pt, Some(0.0));

        // 1. Update "Tracking" with letter_spacing_pt: Some(2.0) -> EXACT "Tracking" + ~2.0 pt
        let step1_bytes = run_update_with_preservation(
            &pdfium,
            bindings,
            &pdf_bytes,
            1,
            &untracked.item.object_paths,
            "Tracking",
            false,
            Some(2.0),
        );
        let step1_insp = inspect_bytes(&pdfium, bindings, &step1_bytes, 2);

        let updated_tracking = find_line(&step1_insp, "Tracking");
        let updated_val = updated_tracking
            .item
            .letter_spacing_pt
            .expect("expected Some letterSpacingPt after update");
        assert!(
            (updated_val - 2.0).abs() <= 0.15,
            "Expected ~2.0 after flat_edit_update_text_line, got {updated_val}"
        );

        // 2. Untouched 2 Tc "Hello World" survives with EXACT text and ~2.0 pt tracking
        let survived_hello = find_line(&step1_insp, "Hello World");
        let survived_val = survived_hello
            .item
            .letter_spacing_pt
            .expect("expected untouched 2 Tc line to keep letterSpacingPt");
        assert!(
            (survived_val - 2.0).abs() <= 0.15,
            "Expected ~2.0 for untouched 'Hello World', got {survived_val}"
        );

        // 3. Subsequent untracked block remains Some(0.0) (no Tc leakage)
        let after_step1 = find_line(&step1_insp, "Untracked After");
        assert_eq!(
            after_step1.item.letter_spacing_pt,
            Some(0.0),
            "Untracked line must not inherit Tc"
        );

        // 4a. Typo fix on 2 Tc "Hello World" -> "Hello Worlds" with letter_spacing_pt: None preserves ~2.0 pt
        let step2_bytes = run_update_with_preservation(
            &pdfium,
            bindings,
            &step1_bytes,
            2,
            &survived_hello.item.object_paths,
            "Hello Worlds",
            true,
            None,
        );
        let step2_insp = inspect_bytes(&pdfium, bindings, &step2_bytes, 3);
        let fixed_hello = find_line(&step2_insp, "Hello Worlds");
        let fixed_val = fixed_hello
            .item
            .letter_spacing_pt
            .expect("expected typo fix with None to preserve letterSpacingPt");
        assert!(
            (fixed_val - 2.0).abs() <= 0.15,
            "Expected ~2.0 preserved on typo fix with None, got {fixed_val}"
        );
        assert_eq!(
            find_line(&step2_insp, "Untracked After").item.letter_spacing_pt,
            Some(0.0)
        );

        // 4b. Explicitly updating "Hello Worlds" with letter_spacing_pt: Some(0.0) clears it to 0.0
        //     while keeping "Tracking" at ~2.0 pt.
        let step3_bytes = run_update_with_preservation(
            &pdfium,
            bindings,
            &step2_bytes,
            3,
            &fixed_hello.item.object_paths,
            "Hello Worlds",
            true,
            Some(0.0),
        );
        let step3_insp = inspect_bytes(&pdfium, bindings, &step3_bytes, 4);
        assert_eq!(
            find_line(&step3_insp, "Hello Worlds").item.letter_spacing_pt,
            Some(0.0),
            "Expected Some(0.0) to explicitly clear Tc"
        );
        let tracking_after_clear = find_line(&step3_insp, "Tracking")
            .item
            .letter_spacing_pt
            .expect("Tracking should remain ~2.0 pt");
        assert!(
            (tracking_after_clear - 2.0).abs() <= 0.15,
            "Expected Tracking to stay ~2.0 pt, got {tracking_after_clear}"
        );
        assert_eq!(
            find_line(&step3_insp, "Untracked After").item.letter_spacing_pt,
            Some(0.0)
        );

        // 5. Fine fractional tracking round-trip: 0.125 pt reinspects within +/-0.005 pt
        //    and equals 0.125 when rounded to 3 decimals, while untracked text stays Some(0.0).
        let cleared_hello = find_line(&step3_insp, "Hello Worlds");
        let step4_bytes = run_update_with_preservation(
            &pdfium,
            bindings,
            &step3_bytes,
            4,
            &cleared_hello.item.object_paths,
            "Hello Worlds",
            true,
            Some(0.125),
        );
        let step4_insp = inspect_bytes(&pdfium, bindings, &step4_bytes, 5);
        let fine_val = find_line(&step4_insp, "Hello Worlds")
            .item
            .letter_spacing_pt
            .expect("expected Some letterSpacingPt for 0.125 pt tracking");
        assert!(
            (fine_val - 0.125).abs() <= 0.005,
            "Expected ~0.125 pt after round-trip, got {fine_val}"
        );
        assert_eq!(
            ((fine_val as f64) * 1000.0).round() / 1000.0,
            0.125,
            "Expected 0.125 pt rounded to 3 decimals, got {fine_val}"
        );
        assert_eq!(
            find_line(&step4_insp, "Untracked After").item.letter_spacing_pt,
            Some(0.0),
            "Untracked line must remain Some(0.0)"
        );
    }

    #[test]
    fn flat_edit_standard_14_bold_toggle_prefers_std14_and_falls_back_for_unicode() {
        use crate::desktop_flat_edit_fonts::plan_text_edit_fonts;
        use crate::desktop_render::DocSource;
        use lopdf::{dictionary, Document, Object, Stream};
        use std::sync::Arc;

        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let f_helv = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let f_helv_bold = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica-Bold",
        });
        let content_bytes = concat!(
            "BT /F1 12 Tf 72 700 Td (Invoice Total) Tj ET\n",
            "BT /F2 12 Tf 72 660 Td (Summary) Tj ET\n",
        )
        .as_bytes()
        .to_vec();
        let content_id = doc.add_object(Stream::new(dictionary! {}, content_bytes));
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! {
                "F1" => f_helv,
                "F2" => f_helv_bold,
            },
        });
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => resources_id,
            "Contents" => content_id,
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);

        let mut pdf_bytes = Vec::new();
        doc.save_to(&mut pdf_bytes).expect("save test PDF");

        let _pdfium_test_guard = TEST_PDFIUM_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let pdfium = bind_worker_pdfium().expect("bind pdfium");
        let bindings = pdfium.bindings();

        fn make_entry<'a>(pdfium: &'a Pdfium, bytes: &'a [u8], rev: u32) -> CachedDoc<'a> {
            let raw_bytes: Box<[u8]> = bytes.to_vec().into_boxed_slice();
            let pdf_doc = pdfium.load_pdf_from_byte_slice(bytes, None).expect("load PDF");
            CachedDoc {
                revision: rev,
                _doc: pdf_doc,
                raw_doc: None,
                raw_source: RawDocSource::Bytes(raw_bytes),
                page_text_cache: Vec::new(),
                last_used: rev as u64,
            }
        }

        let find_line = |insp: &WorkerFlatPageInspection, needle: &str| -> FlatTextLineObject {
            insp.text_lines
                .iter()
                .find(|l| l.item.text.trim() == needle)
                .unwrap_or_else(|| panic!("Expected line '{needle}'"))
                .item
                .clone()
        };

        // 1. Toggle Bold ON on Helvetica -> Helvetica-Bold (NOT Arial-BoldMT)
        let mut entry1 = make_entry(&pdfium, &pdf_bytes, 1);
        let insp1 = flat_edit_inspect_page_internal(bindings, &mut entry1, 0).expect("inspect 1");
        let helv_line = find_line(&insp1, "Invoice Total");
        let (meta1, emb1) =
            flat_edit_inspect_font_internal(bindings, &mut entry1, 0, &helv_line.object_paths[0])
                .expect("inspect font 1");
        let plan1 = plan_text_edit_fonts(
            &DocSource::InlineBytes(Arc::new(pdf_bytes.clone())),
            0,
            &meta1,
            &emb1,
            None,
            "Invoice Total",
            "Invoice Total",
            None,
            Some(true),
            None,
            false,
        )
        .expect("plan bold on Helvetica");
        assert_eq!(plan1.standard_font_fallback.as_deref(), Some("Helvetica-Bold"));
        assert!(
            plan1.reuse_same_page_font,
            "Tier 0 should detect existing Helvetica-Bold on the same page"
        );
        assert!(plan1.subset_font_bytes.is_empty());

        let reuse_target1 = PageFontReuseTarget {
            base_family: plan1.target_base_family.clone(),
            desired_bold: plan1.target_bold,
            desired_italic: plan1.target_italic,
        };
        let (bytes2, _) = flat_edit_update_text_line_internal(
            bindings,
            &entry1,
            0,
            &helv_line.object_paths,
            "Invoice Total",
            "left",
            false,
            &[FlatTextRunSpec {
                text: "Invoice Total".to_string(),
                use_replacement_font: true,
            }],
            None,
            None,
            None,
            &plan1.replacement_char_widths_em,
            &plan1.original_char_widths_em,
            &plan1.subset_font_bytes,
            plan1.standard_font_fallback.as_deref(),
            Some(&reuse_target1),
            None,
        )
        .expect("update bold Helvetica");
        let mut entry2 = make_entry(&pdfium, &bytes2, 2);
        let insp2 = flat_edit_inspect_page_internal(bindings, &mut entry2, 0).expect("inspect 2");
        let updated_bold = find_line(&insp2, "Invoice Total");
        assert_eq!(updated_bold.raw_font_name, "Helvetica-Bold");
        assert!(!updated_bold.raw_font_name.to_ascii_lowercase().contains("arial"));
        assert!(updated_bold.is_bold);

        // 2. Toggle Bold OFF on Helvetica-Bold -> Helvetica (NOT ArialMT)
        let summary_line = find_line(&insp2, "Summary");
        let (meta2, emb2) =
            flat_edit_inspect_font_internal(bindings, &mut entry2, 0, &summary_line.object_paths[0])
                .expect("inspect font 2");
        let plan2 = plan_text_edit_fonts(
            &DocSource::InlineBytes(Arc::new(bytes2.clone())),
            0,
            &meta2,
            &emb2,
            None,
            "Summary",
            "Summary",
            None,
            Some(false),
            None,
            false,
        )
        .expect("plan regular on Helvetica-Bold");
        assert_eq!(plan2.standard_font_fallback.as_deref(), Some("Helvetica"));
        assert!(plan2.subset_font_bytes.is_empty());

        let reuse_target2 = PageFontReuseTarget {
            base_family: plan2.target_base_family.clone(),
            desired_bold: plan2.target_bold,
            desired_italic: plan2.target_italic,
        };
        let (bytes3, _) = flat_edit_update_text_line_internal(
            bindings,
            &entry2,
            0,
            &summary_line.object_paths,
            "Summary",
            "left",
            false,
            &[FlatTextRunSpec {
                text: "Summary".to_string(),
                use_replacement_font: true,
            }],
            None,
            None,
            None,
            &plan2.replacement_char_widths_em,
            &plan2.original_char_widths_em,
            &plan2.subset_font_bytes,
            plan2.standard_font_fallback.as_deref(),
            Some(&reuse_target2),
            None,
        )
        .expect("update regular Helvetica-Bold");
        let mut entry3 = make_entry(&pdfium, &bytes3, 3);
        let insp3 = flat_edit_inspect_page_internal(bindings, &mut entry3, 0).expect("inspect 3");
        let updated_reg = find_line(&insp3, "Summary");
        assert_eq!(updated_reg.raw_font_name, "Helvetica");
        assert!(!updated_reg.raw_font_name.to_ascii_lowercase().contains("arial"));
        assert!(!updated_reg.is_bold);

        // 3. Non-WinAnsi Unicode text (Cyrillic) still falls back to embedded OS font without tofu
        let plan3 = plan_text_edit_fonts(
            &DocSource::InlineBytes(Arc::new(pdf_bytes.clone())),
            0,
            &meta1,
            &emb1,
            None,
            "Привет",
            "Привет",
            None,
            Some(true),
            None,
            false,
        )
        .expect("plan bold Cyrillic on Helvetica");
        assert!(plan3.standard_font_fallback.is_none());
        assert!(!plan3.subset_font_bytes.is_empty());

        let (bytes4, _) = flat_edit_update_text_line_internal(
            bindings,
            &entry1,
            0,
            &helv_line.object_paths,
            "Привет",
            "left",
            false,
            &[FlatTextRunSpec {
                text: "Привет".to_string(),
                use_replacement_font: true,
            }],
            None,
            None,
            None,
            &plan3.replacement_char_widths_em,
            &plan3.original_char_widths_em,
            &plan3.subset_font_bytes,
            plan3.standard_font_fallback.as_deref(),
            None,
            None,
        )
        .expect("update bold Cyrillic");
        let mut entry4 = make_entry(&pdfium, &bytes4, 4);
        let insp4 = flat_edit_inspect_page_internal(bindings, &mut entry4, 0).expect("inspect 4");
        let updated_unicode = find_line(&insp4, "Привет");
        assert!(updated_unicode.is_bold);
    }

    #[test]
    fn flat_edit_minimal_inplace_color_size_preserves_aspect_x_and_typo_preserves_tw() {
        use crate::desktop_flat_edit_preserve::{
            apply_page_preservation_to_bytes, capture_page_preservation_snapshot,
            PagePreservationSnapshot, PreservationEdits,
        };
        use crate::desktop_render::DocSource;
        use lopdf::content::Content;
        use lopdf::{dictionary, Document, Object, Stream};
        use std::sync::Arc;

        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let f_helv = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        // Line 1: condensed text (Tm sx=0.8, sy=1.0 -> aspect_x=0.8, 12pt)
        // Line 2: word-spaced text (3 Tw)
        let content_bytes = concat!(
            "BT /F1 12 Tf 0.8 0 0 1 72 700 Tm (Condensed) Tj ET\n",
            "BT /F1 12 Tf 1 0 0 1 72 640 Tm 3 Tw (Hello World) Tj 0 Tw ET\n",
        )
        .as_bytes()
        .to_vec();
        let content_id = doc.add_object(Stream::new(dictionary! {}, content_bytes));
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => f_helv },
        });
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => resources_id,
            "Contents" => content_id,
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);

        let mut pdf_bytes = Vec::new();
        doc.save_to(&mut pdf_bytes).expect("save test PDF");

        let _pdfium_test_guard = TEST_PDFIUM_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let pdfium = bind_worker_pdfium().expect("bind pdfium");
        let bindings = pdfium.bindings();

        let raw1: Box<[u8]> = pdf_bytes.clone().into_boxed_slice();
        let doc1 = pdfium.load_pdf_from_byte_slice(&pdf_bytes, None).expect("load 1");
        let mut entry1 = CachedDoc {
            revision: 1,
            _doc: doc1,
            raw_doc: None,
            raw_source: RawDocSource::Bytes(raw1),
            page_text_cache: Vec::new(),
            last_used: 1,
        };
        let insp1 = flat_edit_inspect_page_internal(bindings, &mut entry1, 0).expect("inspect 1");
        let cond_line = insp1
            .text_lines
            .iter()
            .find(|l| l.item.text.trim() == "Condensed")
            .unwrap()
            .item
            .clone();
        let tw_line = insp1
            .text_lines
            .iter()
            .find(|l| l.item.text.trim() == "Hello World")
            .unwrap()
            .item
            .clone();

        // 1. Minimal in-place color-only + size-only (18pt) update on condensed line:
        //    must keep original Helvetica font intact and preserve aspect_x == 0.8!
        let snap1 = capture_page_preservation_snapshot(
            &DocSource::InlineBytes(Arc::new(pdf_bytes.clone())),
            0,
        )
        .expect("capture snap1")
        .unwrap_or_else(|| PagePreservationSnapshot::empty(0));
        let (bytes_resized_raw, meta1) = flat_edit_update_text_line_internal(
            bindings,
            &entry1,
            0,
            &cond_line.object_paths,
            "Condensed",
            "left",
            true,
            &[FlatTextRunSpec {
                text: "Condensed".to_string(),
                use_replacement_font: false,
            }],
            Some(18.0),
            Some([200, 30, 40, 255]),
            None,
            &HashMap::new(),
            &HashMap::new(),
            &[],
            None,
            None,
            None,
        )
        .expect("in-place color+size edit");
        let edits1 = PreservationEdits {
            injected_tracking: meta1.injected_tracking,
            excluded_tracked_origins: meta1.excluded_pre_origins,
            edited_origin_pairs: meta1.edited_origin_pairs,
            ..Default::default()
        };
        let bytes_resized = apply_page_preservation_to_bytes(&bytes_resized_raw, &snap1, &edits1)
            .expect("preserve Tw across step 1");

        let raw2: Box<[u8]> = bytes_resized.clone().into_boxed_slice();
        let doc2 = pdfium.load_pdf_from_byte_slice(&bytes_resized, None).expect("load 2");
        let mut entry2 = CachedDoc {
            revision: 2,
            _doc: doc2,
            raw_doc: None,
            raw_source: RawDocSource::Bytes(raw2),
            page_text_cache: Vec::new(),
            last_used: 2,
        };
        let insp2 = flat_edit_inspect_page_internal(bindings, &mut entry2, 0).expect("inspect 2");
        let cond_after = insp2
            .text_lines
            .iter()
            .find(|l| l.item.text.trim() == "Condensed")
            .unwrap()
            .item
            .clone();
        assert_eq!(cond_after.raw_font_name, "Helvetica");
        assert_eq!(cond_after.fill_color_hex.as_deref(), Some("#C81E28"));
        assert!((cond_after.font_size_pt - 18.0).abs() <= 0.15);

        // Verify matrix aspect_x (sx / sy) stayed ~0.8 (not reset to 1.0)
        {
            let raw_doc2 = entry2.ensure_raw_doc(bindings).unwrap();
            let pg = bindings.FPDF_LoadPage(raw_doc2, 0);
            assert!(!pg.is_null());
            let _pg_g = RawPdfPageGuard { bindings, handle: pg };
            let (obj, _, ctm) = resolve_object_path(bindings, pg, &cond_after.object_paths[0]).unwrap();
            let eff = mul_matrix(ctm, read_page_obj_matrix(bindings, obj));
            let sx = eff.m_xx.hypot(eff.m_xy);
            let sy = eff.m_yx.hypot(eff.m_yy);
            let aspect_x = sx / sy.max(1e-4);
            assert!(
                (aspect_x - 0.8).abs() <= 0.02,
                "Expected aspect_x ~0.8 preserved after size edit, got {aspect_x}"
            );
        }

        // 2. Typo fix on 3 Tw "Hello World" -> "Hello Worlds" preserves 3 Tw (and 0 Tw reset before ET)
        let snap = capture_page_preservation_snapshot(
            &DocSource::InlineBytes(Arc::new(bytes_resized.clone())),
            0,
        )
        .expect("capture snap")
        .unwrap_or_else(|| PagePreservationSnapshot::empty(0));
        let (bytes_typo_raw, edit_meta) = flat_edit_update_text_line_internal(
            bindings,
            &entry2,
            0,
            &tw_line.object_paths,
            "Hello Worlds",
            "left",
            true,
            &[FlatTextRunSpec {
                text: "Hello Worlds".to_string(),
                use_replacement_font: false,
            }],
            None,
            None,
            None,
            &HashMap::new(),
            &HashMap::new(),
            &[],
            None,
            None,
            None,
        )
        .expect("typo fix on Tw line");
        let edits = PreservationEdits {
            injected_tracking: edit_meta.injected_tracking,
            excluded_tracked_origins: edit_meta.excluded_pre_origins,
            edited_origin_pairs: edit_meta.edited_origin_pairs,
            ..Default::default()
        };
        let bytes_typo =
            apply_page_preservation_to_bytes(&bytes_typo_raw, &snap, &edits).expect("preserve Tw");

        let reloaded = Document::load_mem(&bytes_typo).expect("reload typo pdf");
        let p_id = *reloaded.get_pages().get(&1).expect("page 1");
        let ops = Content::decode(&reloaded.get_page_content(p_id))
            .expect("decode preserved")
            .operations;
        let tw_vals: Vec<f64> = ops
            .iter()
            .filter(|op| op.operator == "Tw")
            .filter_map(|op| match op.operands.first() {
                Some(Object::Real(v)) => Some(*v),
                Some(Object::Integer(v)) => Some(*v as f64),
                _ => None,
            })
            .collect();
        assert_eq!(
            tw_vals.len(),
            2,
            "Expected 3 Tw + 0 Tw reset after typo fix, got ops: {ops:?}"
        );
        assert!((tw_vals[0] - 3.0).abs() <= 1e-3);
        assert!(tw_vals[1].abs() <= 1e-6);

        let raw3: Box<[u8]> = bytes_typo.clone().into_boxed_slice();
        let doc3 = pdfium.load_pdf_from_byte_slice(&bytes_typo, None).expect("load 3");
        let mut entry3 = CachedDoc {
            revision: 3,
            _doc: doc3,
            raw_doc: None,
            raw_source: RawDocSource::Bytes(raw3),
            page_text_cache: Vec::new(),
            last_used: 3,
        };
        let insp3 = flat_edit_inspect_page_internal(bindings, &mut entry3, 0).expect("inspect 3");
        assert!(
            insp3.text_lines.iter().any(|l| l.item.text.trim() == "Hello Worlds"),
            "Expected exact 'Hello Worlds' after typo fix"
        );
    }

    #[test]
    fn flat_edit_join_paragraph_returns_exact_created_bounds_and_line_count() {
        use lopdf::{dictionary, Document, Object, Stream};

        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let f_helv = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        // Two paragraph lines at y=700, y=684 plus an adjacent unrelated line below at y=664.
        let content_bytes = concat!(
            "BT /F1 12 Tf 1 0 0 1 72 700 Tm (Hello World Line One) Tj ET\n",
            "BT /F1 12 Tf 1 0 0 1 72 684 Tm (Second Line Here) Tj ET\n",
            "BT /F1 12 Tf 1 0 0 1 72 664 Tm (Adjacent Below Line) Tj ET\n",
        )
        .as_bytes()
        .to_vec();
        let content_id = doc.add_object(Stream::new(dictionary! {}, content_bytes));
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => f_helv },
        });
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => resources_id,
            "Contents" => content_id,
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);

        let mut pdf_bytes = Vec::new();
        doc.save_to(&mut pdf_bytes).expect("save join test PDF");

        let _pdfium_test_guard = TEST_PDFIUM_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let pdfium = bind_worker_pdfium().expect("bind pdfium");
        let bindings = pdfium.bindings();

        let raw1: Box<[u8]> = pdf_bytes.clone().into_boxed_slice();
        let doc1 = pdfium.load_pdf_from_byte_slice(&pdf_bytes, None).expect("load 1");
        let mut entry1 = CachedDoc {
            revision: 1,
            _doc: doc1,
            raw_doc: None,
            raw_source: RawDocSource::Bytes(raw1),
            page_text_cache: Vec::new(),
            last_used: 1,
        };
        let insp1 = flat_edit_inspect_page_internal(bindings, &mut entry1, 0).expect("inspect 1");
        let line1 = insp1
            .text_lines
            .iter()
            .find(|l| l.item.text.trim() == "Hello World Line One")
            .expect("find line 1");
        let line2 = insp1
            .text_lines
            .iter()
            .find(|l| l.item.text.trim() == "Second Line Here")
            .expect("find line 2");
        let line3 = insp1
            .text_lines
            .iter()
            .find(|l| l.item.text.trim() == "Adjacent Below Line")
            .expect("find line 3");
        let line3_cy = line3.item.bounds_norm.y + line3.item.bounds_norm.height * 0.5;

        // Pass exact tight-ink width of the 2 lines as max_width_pt (zero extra padding).
        let tight_union = union_bounds_norm(line1.item.bounds_norm, line2.item.bounds_norm);
        let tight_max_width_pt = (tight_union.width * insp1.width_pt as f64) as f32;

        let empty_widths = HashMap::new();
        let (out_bytes, meta) = flat_edit_join_paragraph_internal(
            bindings,
            &entry1,
            0,
            &[line1.item.object_paths.clone(), line2.item.object_paths.clone()],
            "Hello World Line One\nSecond Line Here",
            Some(tight_max_width_pt),
            false,
            Some(16.0),
            "left",
            true,
            None,
            None,
            None,
            &empty_widths,
            &[],
            Some("Helvetica"),
            None,
            None,
        )
        .expect("join paragraph");

        assert_eq!(meta.created_line_count, Some(2), "Neither line should prematurely wrap");
        let created_b = meta
            .created_bounds_norm
            .expect("Expected created_bounds_norm to be populated");

        // Re-inspect post-commit PDF and confirm exact tight union match and no bleed into line 3.
        let raw2: Box<[u8]> = out_bytes.clone().into_boxed_slice();
        let doc2 = pdfium.load_pdf_from_byte_slice(&out_bytes, None).expect("load 2");
        let mut entry2 = CachedDoc {
            revision: 2,
            _doc: doc2,
            raw_doc: None,
            raw_source: RawDocSource::Bytes(raw2),
            page_text_cache: Vec::new(),
            last_used: 2,
        };
        let insp2 = flat_edit_inspect_page_internal(bindings, &mut entry2, 0).expect("inspect 2");
        let new1 = insp2
            .text_lines
            .iter()
            .find(|l| l.item.text.trim() == "Hello World Line One")
            .expect("find new line 1");
        let new2 = insp2
            .text_lines
            .iter()
            .find(|l| l.item.text.trim() == "Second Line Here")
            .expect("find new line 2");
        let expected_union = union_bounds_norm(new1.item.bounds_norm, new2.item.bounds_norm);

        assert!(
            (created_b.x - expected_union.x).abs() < 1e-4
                && (created_b.y - expected_union.y).abs() < 1e-4
                && (created_b.width - expected_union.width).abs() < 1e-4
                && (created_b.height - expected_union.height).abs() < 1e-4,
            "created_bounds_norm {created_b:?} != expected union {expected_union:?}"
        );
        assert!(
            created_b.y + created_b.height < line3_cy,
            "Paragraph bottom ({}) must stay strictly above adjacent line 3 center ({})",
            created_b.y + created_b.height,
            line3_cy
        );
    }

    #[test]
    fn flat_edit_3_cycle_idempotency_zero_horizontal_drift() {
        use lopdf::{dictionary, Document, Object, Stream};

        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let f_helv = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        // 3 separate 2-line paragraphs (left, center, right) using glyphs with noticeable LSB/RSB
        let content_bytes = concat!(
            "BT /F1 12 Tf 1 0 0 1 72 700 Tm (Left Anchor One) Tj ET\n",
            "BT /F1 12 Tf 1 0 0 1 72 684 Tm (Left Anchor Two) Tj ET\n",
            "BT /F1 12 Tf 1 0 0 1 250 600 Tm (Center Line One) Tj ET\n",
            "BT /F1 12 Tf 1 0 0 1 258 584 Tm (Center Two) Tj ET\n",
            "BT /F1 12 Tf 1 0 0 1 440 500 Tm (Right Line One) Tj ET\n",
            "BT /F1 12 Tf 1 0 0 1 460 484 Tm (Right Two) Tj ET\n",
            "BT /F1 12 Tf 1 0 0 1 260 400 Tm (Single Center Line) Tj ET\n",
            "BT /F1 12 Tf 1 0 0 1 430 350 Tm (Single Right Line) Tj ET\n",
        )
        .as_bytes()
        .to_vec();
        let content_id = doc.add_object(Stream::new(dictionary! {}, content_bytes));
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => f_helv },
        });
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => resources_id,
            "Contents" => content_id,
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);

        let mut cur_bytes = Vec::new();
        doc.save_to(&mut cur_bytes).expect("save idempotency PDF");

        let _pdfium_test_guard = TEST_PDFIUM_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let pdfium = bind_worker_pdfium().expect("bind pdfium");
        let bindings = pdfium.bindings();
        let empty_widths = HashMap::new();

        // Part A: Join Paragraph 3 consecutive cycles for left, center (wide box), right (wide box)
        let cases: &[(&str, &str, &str, Option<f32>)] = &[
            ("Left Anchor One", "Left Anchor Two", "left", Some(260.0)),
            ("Center Line One", "Center Two", "center", Some(260.0)),
            ("Right Line One", "Right Two", "right", Some(260.0)),
        ];

        for &(t1, t2, align, max_w) in cases {
            let mut cycle_bounds: Vec<FlatBoundsNorm> = Vec::new();
            let pre_union = {
                let raw: Box<[u8]> = cur_bytes.clone().into_boxed_slice();
                let loaded = pdfium.load_pdf_from_byte_slice(&cur_bytes, None).expect("load");
                let mut entry = CachedDoc {
                    revision: 0,
                    _doc: loaded,
                    raw_doc: None,
                    raw_source: RawDocSource::Bytes(raw),
                    page_text_cache: Vec::new(),
                    last_used: 0,
                };
                let init_insp =
                    flat_edit_inspect_page_internal(bindings, &mut entry, 0).expect("inspect");
                let i1 = init_insp.text_lines.iter().find(|l| l.item.text.trim() == t1).unwrap();
                let i2 = init_insp.text_lines.iter().find(|l| l.item.text.trim() == t2).unwrap();
                union_bounds_norm(i1.item.bounds_norm, i2.item.bounds_norm)
            };

            for cycle in 1..=3u32 {
                let next_bytes_and_cb = {
                    let raw: Box<[u8]> = cur_bytes.clone().into_boxed_slice();
                    let loaded = pdfium.load_pdf_from_byte_slice(&cur_bytes, None).expect("load");
                    let mut entry = CachedDoc {
                        revision: cycle,
                        _doc: loaded,
                        raw_doc: None,
                        raw_source: RawDocSource::Bytes(raw),
                        page_text_cache: Vec::new(),
                        last_used: cycle as u64,
                    };
                    let insp =
                        flat_edit_inspect_page_internal(bindings, &mut entry, 0).expect("inspect");
                    let l1 = insp.text_lines.iter().find(|l| l.item.text.trim() == t1).unwrap();
                    let l2 = insp.text_lines.iter().find(|l| l.item.text.trim() == t2).unwrap();
                    let text = format!("{t1}\n{t2}");
                    let (next_bytes, meta) = flat_edit_join_paragraph_internal(
                        bindings,
                        &entry,
                        0,
                        &[l1.item.object_paths.clone(), l2.item.object_paths.clone()],
                        &text,
                        max_w,
                        false,
                        Some(16.0),
                        align,
                        true,
                        None,
                        None,
                        None,
                        &empty_widths,
                        &[],
                        Some("Helvetica"),
                        None,
                        None,
                    )
                    .expect("join cycle");
                    (next_bytes, meta.created_bounds_norm.expect("created bounds"))
                };
                cur_bytes = next_bytes_and_cb.0;
                cycle_bounds.push(next_bytes_and_cb.1);
            }

            let c1 = cycle_bounds[0];
            let c3 = cycle_bounds[2];
            assert!(
                (c1.x - c3.x).abs() < 0.0001 && (c1.width - c3.width).abs() < 0.0001,
                "join '{align}' drifted between cycle 1 ({c1:?}) and cycle 3 ({c3:?})"
            );
            assert!(
                (pre_union.x - c3.x).abs() < 0.0001 && (pre_union.width - c3.width).abs() < 0.0001,
                "join '{align}' drifted from pre-edit ({pre_union:?}) to cycle 3 ({c3:?})"
            );
        }

        // Part B: flat_edit_update_text_line_internal replacement path 3 cycles for center & right
        for &(text, align) in &[("Single Center Line", "center"), ("Single Right Line", "right")] {
            let mut cycle_bounds: Vec<FlatBoundsNorm> = Vec::new();
            let pre_b = {
                let raw: Box<[u8]> = cur_bytes.clone().into_boxed_slice();
                let loaded = pdfium.load_pdf_from_byte_slice(&cur_bytes, None).expect("load");
                let mut entry = CachedDoc {
                    revision: 10,
                    _doc: loaded,
                    raw_doc: None,
                    raw_source: RawDocSource::Bytes(raw),
                    page_text_cache: Vec::new(),
                    last_used: 10,
                };
                let init_insp =
                    flat_edit_inspect_page_internal(bindings, &mut entry, 0).expect("inspect");
                init_insp
                    .text_lines
                    .iter()
                    .find(|l| l.item.text.trim() == text)
                    .unwrap()
                    .item
                    .bounds_norm
            };

            for cycle in 1..=3u32 {
                let next_bytes = {
                    let raw: Box<[u8]> = cur_bytes.clone().into_boxed_slice();
                    let loaded = pdfium.load_pdf_from_byte_slice(&cur_bytes, None).expect("load");
                    let mut entry = CachedDoc {
                        revision: 10 + cycle,
                        _doc: loaded,
                        raw_doc: None,
                        raw_source: RawDocSource::Bytes(raw),
                        page_text_cache: Vec::new(),
                        last_used: (10 + cycle) as u64,
                    };
                    let insp =
                        flat_edit_inspect_page_internal(bindings, &mut entry, 0).expect("inspect");
                    let l = insp.text_lines.iter().find(|l| l.item.text.trim() == text).unwrap();
                    let (nb, _) = flat_edit_update_text_line_internal(
                        bindings,
                        &entry,
                        0,
                        &l.item.object_paths,
                        text,
                        align,
                        false, // force replacement path
                        &[],
                        None,
                        None,
                        None,
                        &empty_widths,
                        &empty_widths,
                        &[],
                        Some("Helvetica"),
                        None,
                        None,
                    )
                    .expect("update line replacement cycle");
                    nb
                };
                cur_bytes = next_bytes;
                let post_b = {
                    let raw: Box<[u8]> = cur_bytes.clone().into_boxed_slice();
                    let loaded = pdfium.load_pdf_from_byte_slice(&cur_bytes, None).expect("load");
                    let mut entry = CachedDoc {
                        revision: 20 + cycle,
                        _doc: loaded,
                        raw_doc: None,
                        raw_source: RawDocSource::Bytes(raw),
                        page_text_cache: Vec::new(),
                        last_used: (20 + cycle) as u64,
                    };
                    let post_insp =
                        flat_edit_inspect_page_internal(bindings, &mut entry, 0).expect("inspect");
                    post_insp
                        .text_lines
                        .iter()
                        .find(|l| l.item.text.trim() == text)
                        .unwrap()
                        .item
                        .bounds_norm
                };
                cycle_bounds.push(post_b);
            }

            let c1 = cycle_bounds[0];
            let c3 = cycle_bounds[2];
            assert!(
                (c1.x - c3.x).abs() < 0.0001 && (c1.width - c3.width).abs() < 0.0001,
                "replace '{align}' drifted between cycle 1 ({c1:?}) and cycle 3 ({c3:?})"
            );
            assert!(
                (pre_b.x - c3.x).abs() < 0.0001 && (pre_b.width - c3.width).abs() < 0.0001,
                "replace '{align}' drifted from pre-edit ({pre_b:?}) to cycle 3 ({c3:?})"
            );
        }
    }

    fn build_shading_page_pdf_for_flatten_test(include_printable_annot_on_page1: bool, two_pages: bool) -> Vec<u8> {
        use lopdf::{dictionary, Document, Object, Stream};

        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();

        let shading_fn_id = doc.add_object(dictionary! {
            "FunctionType" => 2,
            "Domain" => vec![0.into(), 1.into()],
            "C0" => vec![1.0f32.into(), 0.0f32.into(), 0.0f32.into()],
            "C1" => vec![0.0f32.into(), 0.0f32.into(), 1.0f32.into()],
            "N" => 1.0f32,
        });
        let shading_id = doc.add_object(dictionary! {
            "ShadingType" => 2,
            "ColorSpace" => "DeviceRGB",
            "Coords" => vec![0.into(), 0.into(), 200.into(), 0.into()],
            "Function" => shading_fn_id,
            "Extend" => vec![true.into(), true.into()],
        });
        let resources_id = doc.add_object(dictionary! {
            "Shading" => dictionary! {
                "Sh1" => shading_id,
            },
        });
        let content_id = doc.add_object(Stream::new(
            dictionary! {},
            b"q 0 0 200 200 re W n /Sh1 sh Q\n".to_vec(),
        ));

        let mut page1_dict = dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => resources_id,
            "Contents" => content_id,
        };

        if include_printable_annot_on_page1 {
            let ap_stream_id = doc.add_object(Stream::new(
                dictionary! {
                    "Type" => "XObject",
                    "Subtype" => "Form",
                    "BBox" => vec![0.into(), 0.into(), 148.into(), 100.into()],
                    "Resources" => dictionary! {},
                },
                b"0.1 0.5 0.9 rg 0 0 148 100 re f\n".to_vec(),
            ));
            let annot_id = doc.add_object(dictionary! {
                "Type" => "Annot",
                "Subtype" => "Square",
                "Rect" => vec![72.into(), 600.into(), 220.into(), 700.into()],
                "F" => 4,
                "AP" => dictionary! {
                    "N" => ap_stream_id,
                },
            });
            page1_dict.set("Annots", Object::Array(vec![Object::Reference(annot_id)]));
        }
        let page1_id = doc.add_object(page1_dict);

        let mut kids = vec![Object::Reference(page1_id)];
        if two_pages {
            let content2_id = doc.add_object(Stream::new(
                dictionary! {},
                b"q 0 0 200 200 re W n /Sh1 sh Q\n".to_vec(),
            ));
            let page2_id = doc.add_object(dictionary! {
                "Type" => "Page",
                "Parent" => pages_id,
                "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
                "Resources" => resources_id,
                "Contents" => content2_id,
            });
            kids.push(Object::Reference(page2_id));
        }

        let count = kids.len() as i64;
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => kids,
                "Count" => count,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);

        let mut out = Vec::new();
        doc.save_to(&mut out).expect("save synthetic pdf");
        out
    }

    fn page_has_shading_and_sh_op(doc: &lopdf::Document, page_id: lopdf::ObjectId) -> (bool, bool) {
        let mut has_shading_res = false;
        if let Ok(page_dict) = doc.get_dictionary(page_id) {
            if let Ok(res_obj) = page_dict.get(b"Resources") {
                let res_dict = match res_obj {
                    lopdf::Object::Reference(id) => doc.get_dictionary(*id).ok(),
                    lopdf::Object::Dictionary(d) => Some(d),
                    _ => None,
                };
                if let Some(d) = res_dict {
                    has_shading_res = d.has(b"Shading");
                }
            }
        }
        let bytes = doc.get_page_content(page_id);
        let has_sh_op = lopdf::content::Content::decode(&bytes)
            .map(|content| content.operations.iter().any(|op| op.operator == "sh"))
            .unwrap_or(false);
        (has_shading_res, has_sh_op)
    }

    #[test]
    fn flatten_native_annots_flattens_annotated_page_and_preserves_shading() {
        let _guard = TEST_PDFIUM_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let pdfium = bind_worker_pdfium().expect("bind pdfium for flatten test");
        let input_bytes = build_shading_page_pdf_for_flatten_test(true, true);

        let (out_bytes, changed) =
            flatten_native_annots_for_print_bytes(pdfium.bindings(), &input_bytes)
                .expect("flatten native annots for print");
        assert!(changed, "expected annotated page to be flattened");

        let out_doc = lopdf::Document::load_mem(&out_bytes).expect("parse flattened pdf");
        let pages = out_doc.get_pages();
        let page1_id = *pages.get(&1).expect("page 1");
        let page2_id = *pages.get(&2).expect("page 2");

        // Page 1 must have no remaining /Annots (or an empty /Annots array)
        let page1_dict = out_doc.get_dictionary(page1_id).expect("page 1 dict");
        if let Ok(annots_obj) = page1_dict.get(b"Annots") {
            let arr = match annots_obj {
                lopdf::Object::Reference(id) => out_doc.get_object(*id).ok().and_then(|o| o.as_array().ok()),
                lopdf::Object::Array(a) => Some(a),
                _ => None,
            };
            assert!(
                arr.map(|a| a.is_empty()).unwrap_or(true),
                "expected page 1 /Annots to be flattened away"
            );
        }

        // Verify /Shading resource and `sh` operator preserved on both pages
        let (p1_res, p1_sh) = page_has_shading_and_sh_op(&out_doc, page1_id);
        let (p2_res, p2_sh) = page_has_shading_and_sh_op(&out_doc, page2_id);
        assert!(p1_res && p1_sh, "page 1 lost shading: res={p1_res}, sh={p1_sh}");
        assert!(p2_res && p2_sh, "page 2 lost shading: res={p2_res}, sh={p2_sh}");
    }

    #[test]
    fn flatten_native_annots_returns_unchanged_bytes_when_no_annots() {
        let _guard = TEST_PDFIUM_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let pdfium = bind_worker_pdfium().expect("bind pdfium for no-annot flatten test");
        let input_bytes = build_shading_page_pdf_for_flatten_test(false, false);

        let (out_bytes, changed) =
            flatten_native_annots_for_print_bytes(pdfium.bindings(), &input_bytes)
                .expect("flatten native annots without annots");
        assert!(!changed, "expected changed=false when no annotations exist");
        assert_eq!(out_bytes, input_bytes, "expected byte-for-byte identical output");
    }

    #[test]
    fn flat_edit_extract_embedded_font_and_font_key_behavior() {
        use crate::desktop_flat_edit_fonts::{
            compute_char_widths_em_from_bytes, repair_embedded_pdf_font_for_webview,
            subset_font_for_text,
        };
        use crate::desktop_render::DocSource;
        use lopdf::{dictionary, Document, Object, Stream};
        use std::sync::Arc;
        use ttf_parser::Face;

        let arial_path = std::path::Path::new(r"C:\Windows\Fonts\arial.ttf");
        if !arial_path.is_file() {
            return;
        }
        let arial_bytes = std::fs::read(arial_path).expect("read arial.ttf");

        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let f_helv = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let content_bytes = concat!(
            "BT /F1 12 Tf 72 720 Td (First Std Line) Tj ET\n",
            "BT /F1 12 Tf 72 690 Td (Second Std Line) Tj ET\n",
            "BT /F1 12 Tf 72 650 Td (Placeholder) Tj ET\n",
        )
        .as_bytes()
        .to_vec();
        let content_id = doc.add_object(Stream::new(dictionary! {}, content_bytes));
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => f_helv },
        });
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => resources_id,
            "Contents" => content_id,
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);

        let mut base_pdf_bytes = Vec::new();
        doc.save_to(&mut base_pdf_bytes).expect("save base PDF");

        let _guard = TEST_PDFIUM_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let pdfium = bind_worker_pdfium().expect("bind pdfium");
        let bindings = pdfium.bindings();

        fn make_entry<'a>(pdfium: &'a Pdfium, bytes: &'a [u8], rev: u32) -> CachedDoc<'a> {
            let raw_bytes: Box<[u8]> = bytes.to_vec().into_boxed_slice();
            let pdf_doc = pdfium.load_pdf_from_byte_slice(bytes, None).expect("load PDF");
            CachedDoc {
                revision: rev,
                _doc: pdf_doc,
                raw_doc: None,
                raw_source: RawDocSource::Bytes(raw_bytes),
                page_text_cache: Vec::new(),
                last_used: rev as u64,
            }
        }

        // Check unembedded Helvetica lines share the exact same font_key and return None on extract
        let mut entry1 = make_entry(&pdfium, &base_pdf_bytes, 1);
        let insp1 = flat_edit_inspect_page_internal(bindings, &mut entry1, 0).expect("inspect 1");
        let std1 = insp1
            .text_lines
            .iter()
            .find(|l| l.item.text.trim() == "First Std Line")
            .expect("first std line")
            .item
            .clone();
        let std2 = insp1
            .text_lines
            .iter()
            .find(|l| l.item.text.trim() == "Second Std Line")
            .expect("second std line")
            .item
            .clone();
        let placeholder = insp1
            .text_lines
            .iter()
            .find(|l| l.item.text.trim() == "Placeholder")
            .expect("placeholder line")
            .item
            .clone();

        assert!(std1.font_key.is_some());
        assert_eq!(std1.font_key, std2.font_key, "same Helvetica handle must share font_key");
        assert!(
            std1.font_key.as_deref().unwrap().starts_with("f0:"),
            "unexpected font_key format: {:?}",
            std1.font_key
        );
        let ext_std =
            flat_edit_extract_embedded_font_internal(bindings, &mut entry1, 0, &std1.object_paths[0])
                .expect("extract std14 font");
        assert!(ext_std.is_none(), "unembedded Standard 14 font must return None");

        // Embed a real subset TrueType font on the third line via flat_edit_update_text_line_internal
        let embedded_text = "Embedded Subset";
        let subset_bytes =
            subset_font_for_text(&arial_bytes, 0, embedded_text).expect("subset arial");
        let rep_widths = compute_char_widths_em_from_bytes(&arial_bytes, 0, embedded_text);
        let orig_widths = HashMap::new();
        let (embedded_pdf_bytes, _) = flat_edit_update_text_line_internal(
            bindings,
            &entry1,
            0,
            &placeholder.object_paths,
            embedded_text,
            "left",
            false,
            &[FlatTextRunSpec {
                text: embedded_text.to_string(),
                use_replacement_font: true,
            }],
            None,
            None,
            None,
            &rep_widths,
            &orig_widths,
            &subset_bytes,
            None,
            None,
            None,
        )
        .expect("embed subset font into PDF");

        let mut entry2 = make_entry(&pdfium, &embedded_pdf_bytes, 2);
        let insp2 = flat_edit_inspect_page_internal(bindings, &mut entry2, 0).expect("inspect 2");
        let std_after = insp2
            .text_lines
            .iter()
            .find(|l| l.item.text.trim() == "First Std Line")
            .expect("first std line after")
            .item
            .clone();
        let emb_line = insp2
            .text_lines
            .iter()
            .find(|l| l.item.text.trim() == embedded_text)
            .expect("embedded line")
            .item
            .clone();

        assert!(emb_line.is_embedded, "updated line must be embedded");
        assert!(emb_line.font_key.is_some());
        assert_ne!(
            emb_line.font_key, std_after.font_key,
            "embedded font must have distinct font_key from Helvetica"
        );

        let (meta, raw_font_bytes) = flat_edit_extract_embedded_font_internal(
            bindings,
            &mut entry2,
            0,
            &emb_line.object_paths[0],
        )
        .expect("extract embedded font call")
        .expect("expected Some(meta, bytes) for embedded subset");
        assert!(!raw_font_bytes.is_empty());
        assert!(meta.is_embedded);

        let repaired = repair_embedded_pdf_font_for_webview(
            &DocSource::InlineBytes(Arc::new(embedded_pdf_bytes.clone())),
            0,
            &meta,
            &raw_font_bytes,
        )
        .expect("repaired embedded SFNT bytes");
        let face = Face::parse(&repaired, 0).expect("parse repaired embedded Face");
        assert!(face.number_of_glyphs() > 0);
        for ch in meta.sample_text.chars().filter(|c| !c.is_whitespace()) {
            assert!(
                face.glyph_index(ch).is_some_and(|g| g.0 != 0),
                "Expected sample char '{ch}' to resolve to non-zero GID"
            );
        }
    }
}
