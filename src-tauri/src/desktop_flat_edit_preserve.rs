use crate::desktop_render::DocSource;
use crate::pdfium_worker::InjectedTextTrackingSpec;
use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

#[derive(Debug, Clone, Default)]
pub(crate) struct ZOrderAnchor {
    pub preceding_paint_count: usize,
    pub preceding_bt_count: usize,
    pub is_trailing: bool,
    pub prev_bt_origin: Option<(f64, f64)>,
    pub prev_do_name: Option<Vec<u8>>,
    pub next_bt_origin: Option<(f64, f64)>,
    pub capture_seq: usize,
}

#[derive(Debug, Clone)]
pub(crate) struct ClipLayer {
    pub ctm: [f64; 6],
    pub ops: Vec<Operation>,
}

#[derive(Debug, Clone)]
pub(crate) struct PreservedResourceObject {
    pub root: Object,
    pub objects: HashMap<ObjectId, Object>,
}

pub(crate) type PreservedType3Font = PreservedResourceObject;

#[derive(Debug, Clone)]
pub(crate) struct PreservedType3Block {
    pub ordinal: usize,
    pub ctm: [f64; 6],
    pub tm: [f64; 6],
    pub eff_origin: (f64, f64),
    pub font_key: Vec<u8>,
    pub font_size: f32,
    pub color_ops: Vec<Operation>,
    pub text_state_ops: Vec<Operation>,
    pub show_op: Operation,
    pub marked_content_ops: Vec<Operation>,
    pub z_anchor: ZOrderAnchor,
}

#[derive(Debug, Clone)]
pub(crate) struct PreservedTrackedTextBlock {
    pub ordinal: usize,
    pub eff_origin: (f64, f64),
    pub tc_pt: f64,
    pub tw_pt: f64,
    pub ts_pt: f64,
    pub font_key: Vec<u8>,
    pub text_fingerprint: Vec<u8>,
}

#[derive(Debug, Clone)]
pub(crate) struct PreservedInlineImage {
    pub raw_block: Vec<u8>,
    pub outer_ctm: [f64; 6],
    pub marked_content_ops: Vec<Operation>,
    pub z_anchor: ZOrderAnchor,
}

#[derive(Debug, Clone)]
pub(crate) struct PreservedShadingBlock {
    pub shading_key: Vec<u8>,
    pub ctm: [f64; 6],
    pub gs_ops: Vec<Operation>,
    pub clip_layers: Vec<ClipLayer>,
    pub marked_content_ops: Vec<Operation>,
    pub z_anchor: ZOrderAnchor,
}

#[derive(Debug, Clone)]
pub(crate) struct PagePreservationSnapshot {
    pub page_index: usize,
    pub type3_fonts: HashMap<Vec<u8>, PreservedType3Font>,
    pub shading_resources: HashMap<Vec<u8>, PreservedResourceObject>,
    pub ext_gstate_resources: HashMap<Vec<u8>, PreservedResourceObject>,
    pub properties_resources: HashMap<Vec<u8>, PreservedResourceObject>,
    pub type3_blocks: Vec<PreservedType3Block>,
    pub shading_blocks: Vec<PreservedShadingBlock>,
    pub inline_images: Vec<PreservedInlineImage>,
    pub tracked_text_blocks: Vec<PreservedTrackedTextBlock>,
}

impl PagePreservationSnapshot {
    pub(crate) fn empty(page_index: usize) -> Self {
        Self {
            page_index,
            type3_fonts: HashMap::new(),
            shading_resources: HashMap::new(),
            ext_gstate_resources: HashMap::new(),
            properties_resources: HashMap::new(),
            type3_blocks: Vec::new(),
            shading_blocks: Vec::new(),
            inline_images: Vec::new(),
            tracked_text_blocks: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct PreservationEdits {
    pub deleted_type3_indices: HashSet<usize>,
    pub transformed_type3: HashMap<usize, [f64; 6]>,
    pub injected_tracking: Vec<InjectedTextTrackingSpec>,
    pub excluded_tracked_origins: Vec<(f64, f64)>,
    pub edited_origin_pairs: Vec<((f64, f64), (f64, f64))>,
    pub deleted_tracked_indices: HashSet<usize>,
    pub transformed_tracked: HashMap<usize, [f64; 6]>,
}

const IDENTITY_MAT: [f64; 6] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

fn mul_affine(parent: [f64; 6], child: [f64; 6]) -> [f64; 6] {
    [
        child[0] * parent[0] + child[1] * parent[2],
        child[0] * parent[1] + child[1] * parent[3],
        child[2] * parent[0] + child[3] * parent[2],
        child[2] * parent[1] + child[3] * parent[3],
        child[4] * parent[0] + child[5] * parent[2] + parent[4],
        child[4] * parent[1] + child[5] * parent[3] + parent[5],
    ]
}

fn is_identity_mat(m: [f64; 6]) -> bool {
    (0..6).all(|i| (m[i] - IDENTITY_MAT[i]).abs() <= 1e-9)
}

fn invert_affine(m: [f64; 6]) -> Option<[f64; 6]> {
    let det = m[0] * m[3] - m[1] * m[2];
    if !det.is_finite() || det.abs() < 1e-12 {
        return None;
    }
    let inv_det = 1.0 / det;
    let m0 = m[3] * inv_det;
    let m1 = -m[1] * inv_det;
    let m2 = -m[2] * inv_det;
    let m3 = m[0] * inv_det;
    let m4 = -(m0 * m[4] + m2 * m[5]);
    let m5 = -(m1 * m[4] + m3 * m[5]);
    Some([m0, m1, m2, m3, m4, m5])
}

fn obj_to_f64(obj: &Object) -> Option<f64> {
    match obj {
        Object::Real(v) => Some(*v as f64),
        Object::Integer(v) => Some(*v as f64),
        _ => None,
    }
}

fn matrix_from_operands(operands: &[Object]) -> Option<[f64; 6]> {
    if operands.len() < 6 {
        return None;
    }
    Some([
        obj_to_f64(&operands[0])?,
        obj_to_f64(&operands[1])?,
        obj_to_f64(&operands[2])?,
        obj_to_f64(&operands[3])?,
        obj_to_f64(&operands[4])?,
        obj_to_f64(&operands[5])?,
    ])
}

fn is_pdf_whitespace(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n' | b'\x0c' | b'\0')
}

fn is_pdf_delimiter(b: u8) -> bool {
    is_pdf_whitespace(b) || matches!(b, b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%')
}

fn is_token_at(bytes: &[u8], pos: usize, token: &[u8]) -> bool {
    if pos + token.len() > bytes.len() {
        return false;
    }
    if &bytes[pos..pos + token.len()] != token {
        return false;
    }
    let before_ok = pos == 0 || is_pdf_delimiter(bytes[pos - 1]);
    let after_ok = pos + token.len() == bytes.len() || is_pdf_delimiter(bytes[pos + token.len()]);
    before_ok && after_ok
}

fn has_inline_image_bytes(bytes: &[u8]) -> bool {
    let mut i = 0usize;
    while i + 2 <= bytes.len() {
        if bytes[i] == b'%' {
            while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            continue;
        }
        if bytes[i] == b'(' {
            i += 1;
            let mut depth = 1usize;
            while i < bytes.len() && depth > 0 {
                if bytes[i] == b'\\' {
                    i = (i + 2).min(bytes.len());
                    continue;
                }
                if bytes[i] == b'(' {
                    depth += 1;
                } else if bytes[i] == b')' {
                    depth -= 1;
                }
                i += 1;
            }
            continue;
        }
        if is_token_at(bytes, i, b"BI") {
            let mut j = i + 2;
            while j + 2 <= bytes.len() {
                if bytes[j] == b'%' {
                    while j < bytes.len() && bytes[j] != b'\n' && bytes[j] != b'\r' {
                        j += 1;
                    }
                    continue;
                }
                if bytes[j] == b'(' {
                    j += 1;
                    let mut depth = 1usize;
                    while j < bytes.len() && depth > 0 {
                        if bytes[j] == b'\\' {
                            j = (j + 2).min(bytes.len());
                            continue;
                        }
                        if bytes[j] == b'(' {
                            depth += 1;
                        } else if bytes[j] == b')' {
                            depth -= 1;
                        }
                        j += 1;
                    }
                    continue;
                }
                if is_token_at(bytes, j, b"ID") {
                    return true;
                }
                j += 1;
            }
            return false;
        }
        i += 1;
    }
    false
}

/// Scans raw page content stream bytes for inline images (`BI ... ID ... EI`).
/// Captures each raw block (including an immediately wrapping `q ... cm ... Q` when present)
/// and replaces the inline image bytes with ASCII spaces so `lopdf::content::Content::decode`
/// does not fail on binary image payloads.
pub(crate) fn extract_and_blank_inline_images(bytes: &[u8]) -> (Vec<u8>, Vec<PreservedInlineImage>) {
    extract_inline_images_internal(bytes, None)
}

fn extract_inline_images_internal(
    bytes: &[u8],
    marker_prefix: Option<&str>,
) -> (Vec<u8>, Vec<PreservedInlineImage>) {
    if !has_inline_image_bytes(bytes) {
        return (bytes.to_vec(), Vec::new());
    }

    let mut clean = if marker_prefix.is_some() {
        Vec::with_capacity(bytes.len())
    } else {
        bytes.to_vec()
    };
    let mut copy_cursor = 0usize;
    let mut images = Vec::new();
    let mut i = 0usize;

    while i + 2 <= bytes.len() {
        if bytes[i] == b'%' {
            while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            continue;
        }
        if bytes[i] == b'(' {
            i += 1;
            let mut depth = 1usize;
            while i < bytes.len() && depth > 0 {
                if bytes[i] == b'\\' {
                    i = (i + 2).min(bytes.len());
                    continue;
                }
                if bytes[i] == b'(' {
                    depth += 1;
                } else if bytes[i] == b')' {
                    depth -= 1;
                }
                i += 1;
            }
            continue;
        }
        if !is_token_at(bytes, i, b"BI") {
            i += 1;
            continue;
        }

        let bi_start = i;
        let mut id_pos = None;
        let mut j = bi_start + 2;
        while j + 2 <= bytes.len() {
            if is_token_at(bytes, j, b"ID") {
                id_pos = Some(j);
                break;
            }
            j += 1;
        }
        let Some(id_start) = id_pos else {
            break;
        };

        // Per PDF spec, ID is followed by a single whitespace byte (or \r\n) before image data
        let mut data_start = id_start + 2;
        if data_start < bytes.len() && is_pdf_whitespace(bytes[data_start]) {
            if bytes[data_start] == b'\r'
                && data_start + 1 < bytes.len()
                && bytes[data_start + 1] == b'\n'
            {
                data_start += 2;
            } else {
                data_start += 1;
            }
        }

        // Find matching EI delimiter token followed by whitespace/delimiter/EOF
        let mut ei_end = None;
        let mut k = data_start;
        while k + 2 <= bytes.len() {
            if bytes[k] == b'E' && bytes[k + 1] == b'I' {
                let prev_ws = k > data_start && is_pdf_whitespace(bytes[k - 1]);
                let after_ok = k + 2 == bytes.len() || is_pdf_delimiter(bytes[k + 2]);
                if prev_ws && after_ok {
                    ei_end = Some(k + 2);
                    break;
                }
            }
            k += 1;
        }
        let Some(mut block_end) = ei_end else {
            break;
        };

        // Expand backward to capture an immediately wrapping `q <state+cm ops> ... Q`
        // only when a matching `Q` immediately follows `EI` and every token between
        // `q` and `BI` is purely graphics-state/matrix setup (including at least one `cm`).
        let mut block_start = bi_start;
        let prefix = &bytes[..bi_start];
        let trimmed_prefix_len = prefix
            .iter()
            .rposition(|&b| !is_pdf_whitespace(b))
            .map(|p| p + 1)
            .unwrap_or(0);
        let mut after = block_end;
        while after < bytes.len() && is_pdf_whitespace(bytes[after]) {
            after += 1;
        }
        let has_trailing_q = after < bytes.len() && is_token_at(bytes, after, b"Q");
        let mut captured_q_wrap = false;
        if has_trailing_q {
            if let Some(q_rel) = prefix[..trimmed_prefix_len]
                .iter()
                .rposition(|&b| b == b'q')
            {
                if is_token_at(prefix, q_rel, b"q") {
                    let between = &prefix[q_rel + 1..trimmed_prefix_len];
                    if between.len() < 128 {
                        if let Ok(decoded_between) = Content::decode(between) {
                            let ops = &decoded_between.operations;
                            let has_cm = ops.iter().any(|op| op.operator == "cm");
                            let all_state = !ops.is_empty()
                                && ops
                                    .iter()
                                    .all(|op| is_non_drawing_state_op(op.operator.as_str()));
                            if has_cm && all_state {
                                block_start = q_rel;
                                block_end = after + 1;
                                captured_q_wrap = true;
                            }
                        }
                    }
                }
            }
        }

        let raw_block = bytes[block_start..block_end].to_vec();
        // Blank/replace only the BI..EI portion unless the wrapping q/Q was captured.
        let blank_start = if captured_q_wrap { block_start } else { bi_start };
        let blank_end = block_end;
        if let Some(mp_prefix) = marker_prefix {
            clean.extend_from_slice(&bytes[copy_cursor..blank_start]);
            clean.extend_from_slice(format!(" /{mp_prefix}{} MP ", images.len()).as_bytes());
            copy_cursor = blank_end;
        } else {
            for b in &mut clean[blank_start..blank_end] {
                *b = b' ';
            }
        }
        images.push(PreservedInlineImage {
            raw_block,
            outer_ctm: IDENTITY_MAT,
            marked_content_ops: Vec::new(),
            z_anchor: ZOrderAnchor {
                is_trailing: true,
                ..Default::default()
            },
        });
        i = block_end;
    }

    if marker_prefix.is_some() {
        clean.extend_from_slice(&bytes[copy_cursor..]);
    }

    (clean, images)
}

fn resolve_inherited_page_resources<'a>(
    doc: &'a Document,
    page_id: ObjectId,
) -> Option<&'a Dictionary> {
    let mut visited = HashSet::new();
    let mut current = Some(page_id);
    while let Some(id) = current {
        if !visited.insert(id) {
            break;
        }
        let Ok(dict) = doc.get_dictionary(id) else {
            break;
        };
        if let Ok(res_obj) = dict.get(b"Resources") {
            if let Ok((_, Object::Dictionary(res_dict))) = doc.dereference(res_obj) {
                return Some(res_dict);
            }
        }
        current = dict
            .get(b"Parent")
            .ok()
            .and_then(|p| p.as_reference().ok());
    }
    None
}

fn collect_transitive_objects(
    doc: &Document,
    obj: &Object,
    out: &mut HashMap<ObjectId, Object>,
) {
    match obj {
        Object::Reference(id) => {
            if out.contains_key(id) {
                return;
            }
            if let Ok(resolved) = doc.get_object(*id) {
                let cloned = resolved.clone();
                out.insert(*id, cloned.clone());
                collect_transitive_objects(doc, &cloned, out);
            }
        }
        Object::Array(items) => {
            for item in items {
                collect_transitive_objects(doc, item, out);
            }
        }
        Object::Dictionary(dict) => {
            for (k, v) in dict.iter() {
                if k == b"Parent" {
                    continue;
                }
                collect_transitive_objects(doc, v, out);
            }
        }
        Object::Stream(stream) => {
            for (k, v) in stream.dict.iter() {
                if k == b"Parent" {
                    continue;
                }
                collect_transitive_objects(doc, v, out);
            }
        }
        _ => {}
    }
}

fn clone_object_into_doc(
    target_doc: &mut Document,
    obj: &Object,
    src_objects: &HashMap<ObjectId, Object>,
    id_map: &mut HashMap<ObjectId, ObjectId>,
) -> Object {
    match obj {
        Object::Reference(old_id) => {
            if let Some(&new_id) = id_map.get(old_id) {
                return Object::Reference(new_id);
            }
            let Some(src_obj) = src_objects.get(old_id) else {
                return Object::Null;
            };
            let new_id = target_doc.new_object_id();
            id_map.insert(*old_id, new_id);
            let cloned = clone_object_into_doc(target_doc, src_obj, src_objects, id_map);
            target_doc.objects.insert(new_id, cloned);
            Object::Reference(new_id)
        }
        Object::Array(items) => Object::Array(
            items
                .iter()
                .map(|item| clone_object_into_doc(target_doc, item, src_objects, id_map))
                .collect(),
        ),
        Object::Dictionary(dict) => {
            let mut new_dict = Dictionary::new();
            for (k, v) in dict.iter() {
                if k == b"Parent" {
                    continue;
                }
                let cloned_v = clone_object_into_doc(target_doc, v, src_objects, id_map);
                new_dict.set(k.clone(), cloned_v);
            }
            Object::Dictionary(new_dict)
        }
        Object::Stream(stream) => {
            let mut new_dict = Dictionary::new();
            for (k, v) in stream.dict.iter() {
                if k == b"Parent" {
                    continue;
                }
                let cloned_v = clone_object_into_doc(target_doc, v, src_objects, id_map);
                new_dict.set(k.clone(), cloned_v);
            }
            Object::Stream(Stream::new(new_dict, stream.content.clone()))
        }
        other => other.clone(),
    }
}

fn collect_type3_fonts(
    doc: &Document,
    resources: Option<&Dictionary>,
) -> HashMap<Vec<u8>, PreservedType3Font> {
    let mut out = HashMap::new();
    let Some(res_dict) = resources else {
        return out;
    };
    let Ok(fonts_obj) = res_dict.get(b"Font") else {
        return out;
    };
    let Ok((_, Object::Dictionary(fonts_dict))) = doc.dereference(fonts_obj) else {
        return out;
    };
    for (font_key, entry) in fonts_dict.iter() {
        if let Ok((_, Object::Dictionary(f_dict))) = doc.dereference(entry) {
            let is_type3 = f_dict
                .get(b"Subtype")
                .ok()
                .and_then(|o| doc.dereference(o).ok())
                .is_some_and(|(_, o)| matches!(o, Object::Name(n) if n.as_slice() == b"Type3"));
            if is_type3 {
                let mut objects = HashMap::new();
                collect_transitive_objects(doc, entry, &mut objects);
                out.insert(
                    font_key.clone(),
                    PreservedType3Font {
                        root: entry.clone(),
                        objects,
                    },
                );
            }
        }
    }
    out
}

fn collect_named_resources_from_subdict(
    doc: &Document,
    resources: Option<&Dictionary>,
    subdict_key: &[u8],
    wanted_keys: &HashSet<Vec<u8>>,
) -> HashMap<Vec<u8>, PreservedResourceObject> {
    let mut out = HashMap::new();
    if wanted_keys.is_empty() {
        return out;
    }
    let Some(res_dict) = resources else {
        return out;
    };
    let Ok(sub_obj) = res_dict.get(subdict_key) else {
        return out;
    };
    let Ok((_, Object::Dictionary(sub_dict))) = doc.dereference(sub_obj) else {
        return out;
    };
    for key in wanted_keys {
        if let Ok(entry) = sub_dict.get(key.as_slice()) {
            let mut objects = HashMap::new();
            collect_transitive_objects(doc, entry, &mut objects);
            out.insert(
                key.clone(),
                PreservedResourceObject {
                    root: entry.clone(),
                    objects,
                },
            );
        }
    }
    out
}

#[derive(Clone)]
struct GraphicsState {
    ctm: [f64; 6],
    fill_cs_op: Option<Operation>,
    stroke_cs_op: Option<Operation>,
    fill_color_op: Option<Operation>,
    stroke_color_op: Option<Operation>,
    gs_ops: Vec<Operation>,
    clip_layers: Vec<ClipLayer>,
    cur_font: Option<(Vec<u8>, f32)>,
    tl: f64,
    tc: f64,
    tw: f64,
    tz: f64,
    ts: f64,
    text_state_map: HashMap<String, Operation>,
}

impl Default for GraphicsState {
    fn default() -> Self {
        Self {
            ctm: IDENTITY_MAT,
            fill_cs_op: None,
            stroke_cs_op: None,
            fill_color_op: None,
            stroke_color_op: None,
            gs_ops: Vec::new(),
            clip_layers: Vec::new(),
            cur_font: None,
            tl: 0.0,
            tc: 0.0,
            tw: 0.0,
            tz: 100.0,
            ts: 0.0,
            text_state_map: HashMap::new(),
        }
    }
}

fn has_tracked_text_ops_bytes(bytes: &[u8]) -> bool {
    let mut i = 0usize;
    while i + 2 <= bytes.len() {
        if bytes[i] == b'%' {
            while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            continue;
        }
        if bytes[i] == b'(' {
            i += 1;
            let mut depth = 1usize;
            while i < bytes.len() && depth > 0 {
                if bytes[i] == b'\\' {
                    i = (i + 2).min(bytes.len());
                    continue;
                }
                if bytes[i] == b'(' {
                    depth += 1;
                } else if bytes[i] == b')' {
                    depth -= 1;
                }
                i += 1;
            }
            continue;
        }
        if is_token_at(bytes, i, b"Tc")
            || is_token_at(bytes, i, b"Tw")
            || is_token_at(bytes, i, b"Ts")
        {
            return true;
        }
        i += 1;
    }
    false
}

fn has_shading_op_bytes(bytes: &[u8]) -> bool {
    let mut i = 0usize;
    while i + 2 <= bytes.len() {
        if bytes[i] == b'%' {
            while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            continue;
        }
        if bytes[i] == b'(' {
            i += 1;
            let mut depth = 1usize;
            while i < bytes.len() && depth > 0 {
                if bytes[i] == b'\\' {
                    i = (i + 2).min(bytes.len());
                    continue;
                }
                if bytes[i] == b'(' {
                    depth += 1;
                } else if bytes[i] == b')' {
                    depth -= 1;
                }
                i += 1;
            }
            continue;
        }
        if is_token_at(bytes, i, b"sh") {
            return true;
        }
        i += 1;
    }
    false
}

fn extract_show_op_bytes(op: &Operation) -> Vec<u8> {
    let mut out = Vec::new();
    match op.operator.as_str() {
        "Tj" | "'" => {
            if let Some(Object::String(bytes, _)) = op.operands.first() {
                out.extend_from_slice(bytes);
            }
        }
        "\"" => {
            if let Some(Object::String(bytes, _)) = op.operands.get(2) {
                out.extend_from_slice(bytes);
            }
        }
        "TJ" => {
            if let Some(Object::Array(items)) = op.operands.first() {
                for item in items {
                    if let Object::String(bytes, _) = item {
                        out.extend_from_slice(bytes);
                    }
                }
            }
        }
        _ => {}
    }
    out
}

fn show_op_has_tj_kerning(op: &Operation) -> bool {
    if op.operator != "TJ" {
        return false;
    }
    if let Some(Object::Array(items)) = op.operands.first() {
        return items
            .iter()
            .any(|item| obj_to_f64(item).is_some_and(|v| v.abs() > 1e-4));
    }
    false
}

const INLINE_IMG_MARKER_PREFIX: &str = "__HezInlineImg_";
const POST_INLINE_IMG_MARKER_PREFIX: &str = "__HezPostInlineImg_";
const INJECT_INLINE_IMG_MARKER_PREFIX: &str = "__HezInjectInlineImg_";

fn extract_preserved_stream_items(
    ops: &[Operation],
    type3_font_keys: &HashSet<Vec<u8>>,
    inline_images: &mut [PreservedInlineImage],
    capture_tracked: bool,
    capture_shading: bool,
) -> (
    Vec<PreservedType3Block>,
    Vec<PreservedTrackedTextBlock>,
    Vec<PreservedShadingBlock>,
) {
    let mut stack: Vec<GraphicsState> = Vec::new();
    let mut gs = GraphicsState::default();
    let mut mc_stack: Vec<Operation> = Vec::new();
    let mut pending_path_ops: Vec<Operation> = Vec::new();
    let mut pending_clip_op: Option<Operation> = None;

    let mut in_bt = false;
    let mut tm = IDENTITY_MAT;
    let mut tlm = IDENTITY_MAT;
    let mut bt_has_non_type3_show = false;
    let mut bt_first_non_type3_origin: Option<(f64, f64)> = None;

    let mut surviving_paint_count = 0usize;
    let mut surviving_bt_count = 0usize;
    let mut last_bt_origin: Option<(f64, f64)> = None;
    let mut last_do_name: Option<Vec<u8>> = None;
    let mut last_anchor_was_do = false;
    let mut surviving_events: Vec<(usize, Option<(f64, f64)>)> = Vec::new();
    let mut capture_seq = 0usize;

    let mut type3_blocks = Vec::new();
    let mut tracked_blocks = Vec::new();
    let mut shading_blocks = Vec::new();
    let mut visited_inline_indices = Vec::new();

    let mut make_anchor = |paint_cnt: usize,
                           bt_cnt: usize,
                           prev_bt: Option<(f64, f64)>,
                           prev_do: &Option<Vec<u8>>,
                           prefer_do: bool| {
        let seq = capture_seq;
        capture_seq += 1;
        ZOrderAnchor {
            preceding_paint_count: paint_cnt,
            preceding_bt_count: bt_cnt,
            is_trailing: false,
            prev_bt_origin: if prefer_do { None } else { prev_bt },
            prev_do_name: if prefer_do { prev_do.clone() } else { None },
            next_bt_origin: None,
            capture_seq: seq,
        }
    };

    for op in ops {
        match op.operator.as_str() {
            "q" => stack.push(gs.clone()),
            "Q" => {
                if let Some(prev) = stack.pop() {
                    gs = prev;
                }
            }
            "cm" => {
                if let Some(m) = matrix_from_operands(&op.operands) {
                    gs.ctm = mul_affine(gs.ctm, m);
                }
            }
            "cs" => {
                gs.fill_cs_op = Some(op.clone());
                gs.fill_color_op = None;
            }
            "CS" => {
                gs.stroke_cs_op = Some(op.clone());
                gs.stroke_color_op = None;
            }
            "rg" | "g" | "k" => {
                gs.fill_cs_op = None;
                gs.fill_color_op = Some(op.clone());
            }
            "RG" | "G" | "K" => {
                gs.stroke_cs_op = None;
                gs.stroke_color_op = Some(op.clone());
            }
            "sc" | "scn" => gs.fill_color_op = Some(op.clone()),
            "SC" | "SCN" => gs.stroke_color_op = Some(op.clone()),
            "gs" => gs.gs_ops.push(op.clone()),
            "BMC" | "BDC" => mc_stack.push(op.clone()),
            "EMC" => {
                mc_stack.pop();
            }
            "m" | "l" | "c" | "v" | "y" | "h" | "re" => {
                pending_path_ops.push(op.clone());
            }
            "W" | "W*" => {
                pending_clip_op = Some(op.clone());
            }
            "n" | "S" | "s" | "f" | "F" | "f*" | "B" | "B*" | "b" | "b*" => {
                if let Some(clip_op) = pending_clip_op.take() {
                    if !pending_path_ops.is_empty() {
                        let mut layer_ops = pending_path_ops.clone();
                        layer_ops.push(clip_op);
                        layer_ops.push(Operation::new("n", vec![]));
                        gs.clip_layers.push(ClipLayer {
                            ctm: gs.ctm,
                            ops: layer_ops,
                        });
                    }
                }
                pending_path_ops.clear();
                if op.operator != "n" {
                    surviving_events.push((surviving_paint_count, None));
                    surviving_paint_count += 1;
                }
            }
            "Do" => {
                surviving_events.push((surviving_paint_count, None));
                surviving_paint_count += 1;
                if let Some(Object::Name(name)) = op.operands.first() {
                    last_do_name = Some(name.clone());
                    last_anchor_was_do = true;
                }
            }
            "MP" => {
                if let Some(Object::Name(name)) = op.operands.first() {
                    if let Some(suffix) = name.strip_prefix(INLINE_IMG_MARKER_PREFIX.as_bytes()) {
                        if let Ok(idx_str) = std::str::from_utf8(suffix) {
                            if let Ok(idx) = idx_str.parse::<usize>() {
                                if idx < inline_images.len() {
                                    inline_images[idx].outer_ctm = gs.ctm;
                                    inline_images[idx].marked_content_ops = mc_stack.clone();
                                    inline_images[idx].z_anchor = make_anchor(
                                        surviving_paint_count,
                                        surviving_bt_count,
                                        last_bt_origin,
                                        &last_do_name,
                                        last_anchor_was_do,
                                    );
                                    visited_inline_indices.push(idx);
                                }
                            }
                        }
                    }
                }
            }
            "sh" if capture_shading => {
                if let Some(Object::Name(shading_key)) = op.operands.first() {
                    shading_blocks.push(PreservedShadingBlock {
                        shading_key: shading_key.clone(),
                        ctm: gs.ctm,
                        gs_ops: gs.gs_ops.clone(),
                        clip_layers: gs.clip_layers.clone(),
                        marked_content_ops: mc_stack.clone(),
                        z_anchor: make_anchor(
                            surviving_paint_count,
                            surviving_bt_count,
                            last_bt_origin,
                            &last_do_name,
                            last_anchor_was_do,
                        ),
                    });
                }
            }
            "Tf" => {
                if op.operands.len() >= 2 {
                    if let (Object::Name(fname), Some(fs)) =
                        (&op.operands[0], obj_to_f64(&op.operands[1]))
                    {
                        gs.cur_font = Some((fname.clone(), fs as f32));
                    }
                }
            }
            "Tc" => {
                if let Some(v) = op.operands.first().and_then(obj_to_f64) {
                    gs.tc = v;
                }
                gs.text_state_map.insert(op.operator.clone(), op.clone());
            }
            "Tw" => {
                if let Some(v) = op.operands.first().and_then(obj_to_f64) {
                    gs.tw = v;
                }
                gs.text_state_map.insert(op.operator.clone(), op.clone());
            }
            "Tz" => {
                if let Some(v) = op.operands.first().and_then(obj_to_f64) {
                    gs.tz = v;
                }
                gs.text_state_map.insert(op.operator.clone(), op.clone());
            }
            "TL" => {
                if let Some(v) = op.operands.first().and_then(obj_to_f64) {
                    gs.tl = v;
                }
            }
            "Tr" => {
                gs.text_state_map.insert(op.operator.clone(), op.clone());
            }
            "Ts" => {
                if let Some(v) = op.operands.first().and_then(obj_to_f64) {
                    gs.ts = v;
                }
                gs.text_state_map.insert(op.operator.clone(), op.clone());
            }
            "BT" => {
                in_bt = true;
                tm = IDENTITY_MAT;
                tlm = IDENTITY_MAT;
                bt_has_non_type3_show = false;
                bt_first_non_type3_origin = None;
                pending_path_ops.clear();
                pending_clip_op = None;
            }
            "ET" => {
                if bt_has_non_type3_show {
                    surviving_events.push((surviving_paint_count, bt_first_non_type3_origin));
                    surviving_paint_count += 1;
                    surviving_bt_count += 1;
                    last_bt_origin = bt_first_non_type3_origin;
                    last_anchor_was_do = false;
                }
                in_bt = false;
            }
            "Tm" if in_bt => {
                if let Some(m) = matrix_from_operands(&op.operands) {
                    tm = m;
                    tlm = m;
                }
            }
            "Td" if in_bt => {
                if op.operands.len() >= 2 {
                    if let (Some(tx), Some(ty)) =
                        (obj_to_f64(&op.operands[0]), obj_to_f64(&op.operands[1]))
                    {
                        tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, tx, ty]);
                        tm = tlm;
                    }
                }
            }
            "TD" if in_bt => {
                if op.operands.len() >= 2 {
                    if let (Some(tx), Some(ty)) =
                        (obj_to_f64(&op.operands[0]), obj_to_f64(&op.operands[1]))
                    {
                        gs.tl = -ty;
                        tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, tx, ty]);
                        tm = tlm;
                    }
                }
            }
            "T*" if in_bt => {
                tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, 0.0, -gs.tl]);
                tm = tlm;
            }
            "Tj" | "TJ" | "'" | "\"" if in_bt => {
                if op.operator == "'" {
                    tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, 0.0, -gs.tl]);
                    tm = tlm;
                } else if op.operator == "\"" {
                    if op.operands.len() >= 3 {
                        if let Some(aw) = obj_to_f64(&op.operands[0]) {
                            gs.tw = aw;
                        }
                        if let Some(ac) = obj_to_f64(&op.operands[1]) {
                            gs.tc = ac;
                        }
                    }
                    tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, 0.0, -gs.tl]);
                    tm = tlm;
                }
                let eff = mul_affine(gs.ctm, tm);
                let is_type3 = gs
                    .cur_font
                    .as_ref()
                    .is_some_and(|(fk, _)| type3_font_keys.contains(fk));
                if is_type3 {
                    if let Some((ref fkey, fsize)) = gs.cur_font {
                        let mut color_ops = gs.gs_ops.clone();
                        if let Some(ref fcs) = gs.fill_cs_op {
                            color_ops.push(fcs.clone());
                        }
                        if let Some(ref fco) = gs.fill_color_op {
                            color_ops.push(fco.clone());
                        }
                        if let Some(ref scs) = gs.stroke_cs_op {
                            color_ops.push(scs.clone());
                        }
                        if let Some(ref sco) = gs.stroke_color_op {
                            color_ops.push(sco.clone());
                        }
                        let mut text_state_ops: Vec<Operation> =
                            gs.text_state_map.values().cloned().collect();
                        text_state_ops.sort_by(|a, b| a.operator.cmp(&b.operator));
                        type3_blocks.push(PreservedType3Block {
                            ordinal: type3_blocks.len(),
                            ctm: gs.ctm,
                            tm,
                            eff_origin: (eff[4], eff[5]),
                            font_key: fkey.clone(),
                            font_size: fsize,
                            color_ops,
                            text_state_ops,
                            show_op: op.clone(),
                            marked_content_ops: mc_stack.clone(),
                            z_anchor: make_anchor(
                                surviving_paint_count,
                                surviving_bt_count,
                                last_bt_origin,
                                &last_do_name,
                                last_anchor_was_do,
                            ),
                        });
                    }
                } else {
                    bt_has_non_type3_show = true;
                    if bt_first_non_type3_origin.is_none() {
                        bt_first_non_type3_origin = Some((eff[4], eff[5]));
                    }
                    if capture_tracked {
                        let pre_sx = eff[0].hypot(eff[1]) * (gs.tz / 100.0);
                        let pre_sy = eff[2].hypot(eff[3]);
                        let tc_pt = gs.tc * pre_sx;
                        let tw_pt = gs.tw * pre_sx;
                        let ts_pt = gs.ts * pre_sy;
                        if tc_pt.abs() > 1e-4 || tw_pt.abs() > 1e-4 || ts_pt.abs() > 1e-4 {
                            tracked_blocks.push(PreservedTrackedTextBlock {
                                ordinal: tracked_blocks.len(),
                                eff_origin: (eff[4], eff[5]),
                                tc_pt,
                                tw_pt,
                                ts_pt,
                                font_key: gs
                                    .cur_font
                                    .as_ref()
                                    .map(|(fk, _)| fk.clone())
                                    .unwrap_or_default(),
                                text_fingerprint: extract_show_op_bytes(op),
                            });
                        }
                    }
                }
            }
            _ => {}
        }
    }

    let total_surviving = surviving_paint_count;
    let finalize_anchor = |anchor: &mut ZOrderAnchor| {
        anchor.is_trailing = total_surviving > 0 && anchor.preceding_paint_count == total_surviving;
        anchor.next_bt_origin = surviving_events
            .iter()
            .find(|(p_idx, origin)| *p_idx >= anchor.preceding_paint_count && origin.is_some())
            .and_then(|(_, origin)| *origin);
    };

    for blk in &mut shading_blocks {
        finalize_anchor(&mut blk.z_anchor);
    }
    for blk in &mut type3_blocks {
        finalize_anchor(&mut blk.z_anchor);
    }
    for idx in visited_inline_indices {
        finalize_anchor(&mut inline_images[idx].z_anchor);
    }

    (type3_blocks, tracked_blocks, shading_blocks)
}

#[cfg(test)]
pub(crate) fn extract_type3_blocks_from_ops(
    ops: &[Operation],
    type3_font_keys: &HashSet<Vec<u8>>,
) -> Vec<PreservedType3Block> {
    extract_preserved_stream_items(ops, type3_font_keys, &mut [], false, false).0
}

fn is_non_drawing_state_op(op_name: &str) -> bool {
    matches!(
        op_name,
        "rg" | "RG"
            | "g"
            | "G"
            | "k"
            | "K"
            | "w"
            | "J"
            | "j"
            | "M"
            | "d"
            | "gs"
            | "cm"
            | "cs"
            | "CS"
            | "sc"
            | "SC"
            | "scn"
            | "SCN"
            | "ri"
            | "i"
    )
}

fn is_valid_inside_bt_op(op_name: &str) -> bool {
    matches!(
        op_name,
        "Tc" | "Tw"
            | "Tz"
            | "TL"
            | "Tf"
            | "Tr"
            | "Ts"
            | "Td"
            | "TD"
            | "Tm"
            | "T*"
            | "Tj"
            | "TJ"
            | "'"
            | "\""
            | "rg"
            | "RG"
            | "g"
            | "G"
            | "k"
            | "K"
            | "cs"
            | "CS"
            | "sc"
            | "SC"
            | "scn"
            | "SCN"
            | "gs"
            | "w"
            | "J"
            | "j"
            | "M"
            | "d"
            | "ri"
            | "i"
            | "BMC"
            | "BDC"
            | "EMC"
            | "MP"
            | "DP"
    )
}

/// Strips malformed unclosed `BT` stubs emitted by PDFium's `CPDF_PageContentGenerator`
/// when it encounters a Type 3 font (any `BT` that hits a non-text operator, `BT`, `q`, `Q`,
/// or EOF before `ET`). Drops an immediately preceding orphan `q <graphics-state-only ops>`
/// wrapper only when the stub terminates at EOF, `q`, or `BT` so trailing `Q`/`Do`/path ops
/// remain intact and balanced.
pub(crate) fn strip_malformed_unclosed_bt_stubs(ops: &[Operation]) -> Vec<Operation> {
    let mut out: Vec<Operation> = Vec::with_capacity(ops.len());
    let mut i = 0usize;

    while i < ops.len() {
        if ops[i].operator != "BT" {
            out.push(ops[i].clone());
            i += 1;
            continue;
        }

        // Look ahead for ET before any non-text-object operator or EOF
        let mut closed = false;
        let mut scan = i + 1;
        while scan < ops.len() {
            let op_name = ops[scan].operator.as_str();
            if op_name == "ET" {
                closed = true;
                break;
            }
            if !is_valid_inside_bt_op(op_name) {
                break;
            }
            scan += 1;
        }

        if closed {
            out.extend(ops[i..=scan].iter().cloned());
            i = scan + 1;
        } else {
            let drop_orphan_q =
                scan == ops.len() || matches!(ops[scan].operator.as_str(), "q" | "BT");
            if drop_orphan_q {
                if let Some(last_q_idx) = out.iter().rposition(|op| op.operator == "q") {
                    let only_state = out[last_q_idx + 1..]
                        .iter()
                        .all(|op| is_non_drawing_state_op(op.operator.as_str()));
                    if only_state {
                        out.truncate(last_q_idx);
                    }
                }
            }
            // Skip only the broken BT stub, preserving `ops[scan]`
            i = scan;
        }
    }

    out
}

fn load_lopdf_doc(source: &DocSource) -> Result<Document, String> {
    match source {
        DocSource::Path(path) | DocSource::TempFile(path) => {
            Document::load(path).map_err(|e| format!("lopdf load failed: {e}"))
        }
        DocSource::InlineBytes(bytes) => {
            Document::load_mem(bytes).map_err(|e| format!("lopdf load_mem failed: {e}"))
        }
    }
}

/// Fast-exit pre-pass: returns `Ok(None)` immediately when the page has no
/// `/Subtype /Type3` font, no inline `BI ... ID ... EI` image, no `sh` shading,
/// and no `Tc`/`Tw`/`Ts` tracking ops.
pub(crate) fn capture_page_preservation_snapshot(
    source: &DocSource,
    page_index: usize,
) -> Result<Option<PagePreservationSnapshot>, String> {
    let doc = load_lopdf_doc(source)?;
    let page_num = u32::try_from(page_index)
        .ok()
        .and_then(|i| i.checked_add(1))
        .ok_or_else(|| format!("Page index {page_index} out of range"))?;
    let Some(&page_id) = doc.get_pages().get(&page_num) else {
        return Ok(None);
    };

    let resources = resolve_inherited_page_resources(&doc, page_id);
    let type3_fonts = collect_type3_fonts(&doc, resources);
    let content_bytes = doc.get_page_content(page_id);
    let has_inline = has_inline_image_bytes(&content_bytes);
    let has_tracked = has_tracked_text_ops_bytes(&content_bytes);
    let has_shading = has_shading_op_bytes(&content_bytes);

    if type3_fonts.is_empty() && !has_inline && !has_tracked && !has_shading {
        return Ok(None);
    }

    let (analysis_bytes, mut inline_images) = if has_inline {
        extract_inline_images_internal(&content_bytes, Some(INLINE_IMG_MARKER_PREFIX))
    } else {
        (content_bytes, Vec::new())
    };

    let type3_keys: HashSet<Vec<u8>> = type3_fonts.keys().cloned().collect();
    let (type3_blocks, tracked_text_blocks, shading_blocks) =
        match Content::decode(&analysis_bytes) {
            Ok(content) => extract_preserved_stream_items(
                &content.operations,
                &type3_keys,
                &mut inline_images,
                has_tracked,
                has_shading,
            ),
            Err(_) => (Vec::new(), Vec::new(), Vec::new()),
        };

    if type3_blocks.is_empty()
        && inline_images.is_empty()
        && shading_blocks.is_empty()
        && tracked_text_blocks.is_empty()
    {
        return Ok(None);
    }

    let mut wanted_shadings: HashSet<Vec<u8>> = HashSet::new();
    let mut wanted_ext_gstates: HashSet<Vec<u8>> = HashSet::new();
    let mut wanted_properties: HashSet<Vec<u8>> = HashSet::new();

    let mut collect_mc_props = |mc_ops: &[Operation]| {
        for op in mc_ops {
            if op.operator == "BDC" {
                if let Some(Object::Name(prop_key)) = op.operands.get(1) {
                    wanted_properties.insert(prop_key.clone());
                }
            }
        }
    };
    let mut collect_gs_keys = |ops: &[Operation]| {
        for op in ops {
            if op.operator == "gs" {
                if let Some(Object::Name(gs_key)) = op.operands.first() {
                    wanted_ext_gstates.insert(gs_key.clone());
                }
            }
        }
    };

    for blk in &shading_blocks {
        wanted_shadings.insert(blk.shading_key.clone());
        collect_gs_keys(&blk.gs_ops);
        collect_mc_props(&blk.marked_content_ops);
    }
    for blk in &type3_blocks {
        collect_gs_keys(&blk.color_ops);
        collect_mc_props(&blk.marked_content_ops);
    }
    for img in &inline_images {
        collect_mc_props(&img.marked_content_ops);
    }

    let shading_resources =
        collect_named_resources_from_subdict(&doc, resources, b"Shading", &wanted_shadings);
    let ext_gstate_resources =
        collect_named_resources_from_subdict(&doc, resources, b"ExtGState", &wanted_ext_gstates);
    let properties_resources =
        collect_named_resources_from_subdict(&doc, resources, b"Properties", &wanted_properties);

    Ok(Some(PagePreservationSnapshot {
        page_index,
        type3_fonts,
        shading_resources,
        ext_gstate_resources,
        properties_resources,
        type3_blocks,
        shading_blocks,
        inline_images,
        tracked_text_blocks,
    }))
}

fn ensure_page_resources_have_type3_fonts(
    doc: &mut Document,
    page_id: ObjectId,
    type3_fonts: &HashMap<Vec<u8>, PreservedType3Font>,
) -> Result<(), String> {
    if type3_fonts.is_empty() {
        return Ok(());
    }
    let page_dict = doc
        .get_dictionary(page_id)
        .map_err(|e| format!("Failed to read page dictionary: {e}"))?
        .clone();

    let (res_ref_opt, mut res_dict, inherited_resources) = match page_dict.get(b"Resources") {
        Ok(Object::Reference(rid)) => {
            let d = doc
                .get_dictionary(*rid)
                .map_err(|e| format!("Failed to read Resources dict: {e}"))?
                .clone();
            (Some(*rid), d, false)
        }
        Ok(Object::Dictionary(d)) => (None, d.clone(), false),
        _ => (
            None,
            resolve_inherited_page_resources(doc, page_id)
                .cloned()
                .unwrap_or_default(),
            true,
        ),
    };

    let (font_ref_opt, mut font_dict) = match res_dict.get(b"Font") {
        Ok(Object::Reference(fid)) => {
            let d = doc
                .get_dictionary(*fid)
                .map_err(|e| format!("Failed to read Font dict: {e}"))?
                .clone();
            let target_fid = if inherited_resources { None } else { Some(*fid) };
            (target_fid, d)
        }
        Ok(Object::Dictionary(d)) => (None, d.clone()),
        _ => (None, Dictionary::new()),
    };

    let mut changed = false;
    let mut id_map: HashMap<ObjectId, ObjectId> = HashMap::new();
    for (k, preserved_font) in type3_fonts {
        let already_valid_type3 = font_dict.get(k.as_slice()).ok().is_some_and(|existing| {
            doc.dereference(existing).ok().is_some_and(|(_, o)| match o {
                Object::Dictionary(d) => d
                    .get(b"Subtype")
                    .ok()
                    .and_then(|s| doc.dereference(s).ok())
                    .is_some_and(|(_, s)| matches!(s, Object::Name(n) if n.as_slice() == b"Type3")),
                _ => false,
            })
        });
        if !already_valid_type3 {
            let cloned_root = clone_object_into_doc(
                doc,
                &preserved_font.root,
                &preserved_font.objects,
                &mut id_map,
            );
            font_dict.set(k.clone(), cloned_root);
            changed = true;
        }
    }
    if !changed {
        return Ok(());
    }

    if let Some(fid) = font_ref_opt {
        doc.objects.insert(fid, Object::Dictionary(font_dict));
    } else {
        res_dict.set("Font", Object::Dictionary(font_dict));
        if let Some(rid) = res_ref_opt {
            doc.objects.insert(rid, Object::Dictionary(res_dict));
        } else if let Ok(pd) = doc.get_dictionary_mut(page_id) {
            pd.set("Resources", Object::Dictionary(res_dict));
        }
    }
    Ok(())
}

fn ensure_page_resource_subdict_entries(
    doc: &mut Document,
    page_id: ObjectId,
    subdict_key: &[u8],
    entries: &HashMap<Vec<u8>, PreservedResourceObject>,
) -> Result<(), String> {
    if entries.is_empty() {
        return Ok(());
    }
    let page_dict = doc
        .get_dictionary(page_id)
        .map_err(|e| format!("Failed to read page dictionary: {e}"))?
        .clone();

    let (res_ref_opt, mut res_dict, inherited_resources) = match page_dict.get(b"Resources") {
        Ok(Object::Reference(rid)) => {
            let d = doc
                .get_dictionary(*rid)
                .map_err(|e| format!("Failed to read Resources dict: {e}"))?
                .clone();
            (Some(*rid), d, false)
        }
        Ok(Object::Dictionary(d)) => (None, d.clone(), false),
        _ => (
            None,
            resolve_inherited_page_resources(doc, page_id)
                .cloned()
                .unwrap_or_default(),
            true,
        ),
    };

    let (sub_ref_opt, mut sub_dict) = match res_dict.get(subdict_key) {
        Ok(Object::Reference(sid)) => {
            let d = doc
                .get_dictionary(*sid)
                .map_err(|e| format!("Failed to read resource subdict: {e}"))?
                .clone();
            let target_sid = if inherited_resources { None } else { Some(*sid) };
            (target_sid, d)
        }
        Ok(Object::Dictionary(d)) => (None, d.clone()),
        _ => (None, Dictionary::new()),
    };

    let mut changed = false;
    let mut id_map: HashMap<ObjectId, ObjectId> = HashMap::new();
    for (k, preserved) in entries {
        if !sub_dict.has(k.as_slice()) {
            let cloned_root =
                clone_object_into_doc(doc, &preserved.root, &preserved.objects, &mut id_map);
            sub_dict.set(k.clone(), cloned_root);
            changed = true;
        }
    }
    if !changed {
        return Ok(());
    }

    if let Some(sid) = sub_ref_opt {
        doc.objects.insert(sid, Object::Dictionary(sub_dict));
    } else {
        res_dict.set(subdict_key.to_vec(), Object::Dictionary(sub_dict));
        if let Some(rid) = res_ref_opt {
            doc.objects.insert(rid, Object::Dictionary(res_dict));
        } else if let Ok(pd) = doc.get_dictionary_mut(page_id) {
            pd.set("Resources", Object::Dictionary(res_dict));
        }
    }
    Ok(())
}

fn mat_to_operands(mat: [f64; 6]) -> Vec<Object> {
    mat.into_iter().map(Object::Real).collect()
}

fn wrap_with_marked_content(mc_ops: &[Operation], inner: Vec<Operation>) -> Vec<Operation> {
    if mc_ops.is_empty() {
        return inner;
    }
    let mut out = Vec::with_capacity(inner.len() + mc_ops.len() * 2);
    out.extend(mc_ops.iter().cloned());
    out.extend(inner);
    for _ in 0..mc_ops.len() {
        out.push(Operation::new("EMC", vec![]));
    }
    out
}

fn build_shading_block_ops(block: &PreservedShadingBlock) -> Vec<Operation> {
    let mut inner = Vec::new();
    inner.push(Operation::new("q", vec![]));

    let mut cur_ctm = IDENTITY_MAT;
    for layer in &block.clip_layers {
        if let Some(inv) = invert_affine(cur_ctm) {
            let delta = mul_affine(inv, layer.ctm);
            if !is_identity_mat(delta) {
                inner.push(Operation::new("cm", mat_to_operands(delta)));
                cur_ctm = layer.ctm;
            }
        }
        inner.extend(layer.ops.iter().cloned());
    }
    if let Some(inv) = invert_affine(cur_ctm) {
        let delta_final = mul_affine(inv, block.ctm);
        if !is_identity_mat(delta_final) {
            inner.push(Operation::new("cm", mat_to_operands(delta_final)));
        }
    }
    inner.extend(block.gs_ops.iter().cloned());
    inner.push(Operation::new(
        "sh",
        vec![Object::Name(block.shading_key.clone())],
    ));
    inner.push(Operation::new("Q", vec![]));

    wrap_with_marked_content(&block.marked_content_ops, inner)
}

fn build_type3_block_ops(block: &PreservedType3Block, final_ctm: [f64; 6]) -> Vec<Operation> {
    let mut inner = Vec::new();
    inner.push(Operation::new("q", vec![]));
    inner.push(Operation::new("cm", mat_to_operands(final_ctm)));
    inner.extend(block.color_ops.iter().cloned());
    inner.push(Operation::new("BT", vec![]));
    inner.push(Operation::new("Tm", mat_to_operands(block.tm)));
    inner.push(Operation::new(
        "Tf",
        vec![
            Object::Name(block.font_key.clone()),
            Object::Real(block.font_size as f64),
        ],
    ));
    inner.extend(block.text_state_ops.iter().cloned());
    inner.push(block.show_op.clone());
    inner.push(Operation::new("ET", vec![]));
    inner.push(Operation::new("Q", vec![]));

    wrap_with_marked_content(&block.marked_content_ops, inner)
}

fn build_inline_image_placeholder_ops(idx: usize, img: &PreservedInlineImage) -> Vec<Operation> {
    let mp = Operation::new(
        "MP",
        vec![Object::Name(
            format!("{INJECT_INLINE_IMG_MARKER_PREFIX}{idx}").into_bytes(),
        )],
    );
    let inner = if !is_identity_mat(img.outer_ctm) {
        vec![
            Operation::new("q", vec![]),
            Operation::new("cm", mat_to_operands(img.outer_ctm)),
            mp,
            Operation::new("Q", vec![]),
        ]
    } else {
        vec![mp]
    };
    wrap_with_marked_content(&img.marked_content_ops, inner)
}

struct SpliceEntry {
    anchor: ZOrderAnchor,
    ops: Vec<Operation>,
}

fn splice_preserved_blocks_into_ops(
    ops: Vec<Operation>,
    entries: Vec<SpliceEntry>,
    edited_origin_pairs: &[((f64, f64), (f64, f64))],
) -> Vec<Operation> {
    const ORIGIN_TOL_PT: f64 = 2.0;

    if entries.is_empty() {
        return ops;
    }

    struct Segment {
        before_idx: usize,
        after_idx: usize,
        bt_origins: Vec<(f64, f64)>,
        do_names: Vec<Vec<u8>>,
        has_paint: bool,
    }

    let mut segments: Vec<Segment> = Vec::new();
    let mut stack: Vec<[f64; 6]> = Vec::new();
    let mut ctm = IDENTITY_MAT;
    let mut mc_depth = 0usize;
    let mut in_bt = false;
    let mut in_path = false;
    let mut tm = IDENTITY_MAT;
    let mut tlm = IDENTITY_MAT;
    let mut tl = 0.0f64;

    let mut seg_start = 0usize;
    let mut seg_bt_origins: Vec<(f64, f64)> = Vec::new();
    let mut seg_do_names: Vec<Vec<u8>> = Vec::new();
    let mut seg_has_paint = false;

    for (idx, op) in ops.iter().enumerate() {
        let name = op.operator.as_str();
        match name {
            "q" => stack.push(ctm),
            "Q" => {
                if let Some(prev) = stack.pop() {
                    ctm = prev;
                }
            }
            "cm" => {
                if let Some(m) = matrix_from_operands(&op.operands) {
                    ctm = mul_affine(ctm, m);
                }
            }
            "BMC" | "BDC" => mc_depth += 1,
            "EMC" => {
                mc_depth = mc_depth.saturating_sub(1);
            }
            "m" | "l" | "c" | "v" | "y" | "h" | "re" => {
                in_path = true;
            }
            "n" => {
                in_path = false;
            }
            "S" | "s" | "f" | "F" | "f*" | "B" | "B*" | "b" | "b*" => {
                in_path = false;
                seg_has_paint = true;
            }
            "Do" => {
                seg_has_paint = true;
                if let Some(Object::Name(do_name)) = op.operands.first() {
                    seg_do_names.push(do_name.clone());
                }
            }
            "BT" => {
                in_bt = true;
                tm = IDENTITY_MAT;
                tlm = IDENTITY_MAT;
            }
            "ET" => {
                in_bt = false;
            }
            "TL" => {
                if let Some(v) = op.operands.first().and_then(obj_to_f64) {
                    tl = v;
                }
            }
            "Tm" if in_bt => {
                if let Some(m) = matrix_from_operands(&op.operands) {
                    tm = m;
                    tlm = m;
                }
            }
            "Td" if in_bt => {
                if op.operands.len() >= 2 {
                    if let (Some(tx), Some(ty)) =
                        (obj_to_f64(&op.operands[0]), obj_to_f64(&op.operands[1]))
                    {
                        tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, tx, ty]);
                        tm = tlm;
                    }
                }
            }
            "TD" if in_bt => {
                if op.operands.len() >= 2 {
                    if let (Some(tx), Some(ty)) =
                        (obj_to_f64(&op.operands[0]), obj_to_f64(&op.operands[1]))
                    {
                        tl = -ty;
                        tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, tx, ty]);
                        tm = tlm;
                    }
                }
            }
            "T*" if in_bt => {
                tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, 0.0, -tl]);
                tm = tlm;
            }
            "Tj" | "TJ" | "'" | "\"" if in_bt => {
                if name == "'" || name == "\"" {
                    tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, 0.0, -tl]);
                    tm = tlm;
                }
                let eff = mul_affine(ctm, tm);
                seg_bt_origins.push((eff[4], eff[5]));
                seg_has_paint = true;
            }
            _ => {}
        }

        if stack.is_empty() && mc_depth == 0 && !in_bt && !in_path {
            if seg_has_paint || !seg_bt_origins.is_empty() || !seg_do_names.is_empty() {
                segments.push(Segment {
                    before_idx: seg_start,
                    after_idx: idx + 1,
                    bt_origins: std::mem::take(&mut seg_bt_origins),
                    do_names: std::mem::take(&mut seg_do_names),
                    has_paint: seg_has_paint,
                });
                seg_has_paint = false;
            }
            seg_start = idx + 1;
        }
    }

    let map_origin = |orig: (f64, f64)| -> (f64, f64) {
        for &(pre_o, post_o) in edited_origin_pairs {
            if (orig.0 - pre_o.0).hypot(orig.1 - pre_o.1) <= ORIGIN_TOL_PT {
                return post_o;
            }
        }
        orig
    };

    let mut by_slot: HashMap<usize, Vec<(usize, Vec<Operation>)>> = HashMap::new();
    let paint_segments: Vec<&Segment> = segments.iter().filter(|s| s.has_paint).collect();

    for entry in entries {
        let a = &entry.anchor;
        let splice_idx = if a.preceding_paint_count == 0 {
            0
        } else if a.is_trailing {
            ops.len()
        } else if let Some(prev_bt) = a.prev_bt_origin {
            let mapped = map_origin(prev_bt);
            if let Some(seg) = segments.iter().rev().find(|s| {
                s.bt_origins
                    .iter()
                    .any(|o| (o.0 - mapped.0).hypot(o.1 - mapped.1) <= ORIGIN_TOL_PT)
            }) {
                seg.after_idx
            } else if let Some(next_bt) = a.next_bt_origin {
                let mapped_next = map_origin(next_bt);
                segments
                    .iter()
                    .find(|s| {
                        s.bt_origins.iter().any(|o| {
                            (o.0 - mapped_next.0).hypot(o.1 - mapped_next.1) <= ORIGIN_TOL_PT
                        })
                    })
                    .map(|s| s.before_idx)
                    .unwrap_or(ops.len())
            } else {
                paint_segments
                    .get(a.preceding_paint_count.saturating_sub(1))
                    .map(|s| s.after_idx)
                    .unwrap_or(ops.len())
            }
        } else if let Some(ref prev_do) = a.prev_do_name {
            if let Some(seg) = segments
                .iter()
                .rev()
                .find(|s| s.do_names.iter().any(|d| d == prev_do))
            {
                seg.after_idx
            } else {
                paint_segments
                    .get(a.preceding_paint_count.saturating_sub(1))
                    .map(|s| s.after_idx)
                    .unwrap_or(ops.len())
            }
        } else if let Some(next_bt) = a.next_bt_origin {
            let mapped_next = map_origin(next_bt);
            if let Some(seg) = segments.iter().find(|s| {
                s.bt_origins
                    .iter()
                    .any(|o| (o.0 - mapped_next.0).hypot(o.1 - mapped_next.1) <= ORIGIN_TOL_PT)
            }) {
                seg.before_idx
            } else if a.preceding_bt_count == 0 {
                segments
                    .iter()
                    .find(|s| !s.bt_origins.is_empty())
                    .map(|s| s.before_idx)
                    .unwrap_or(0)
            } else {
                paint_segments
                    .get(a.preceding_paint_count.saturating_sub(1))
                    .map(|s| s.after_idx)
                    .unwrap_or(ops.len())
            }
        } else if a.preceding_bt_count == 0 {
            segments
                .iter()
                .find(|s| !s.bt_origins.is_empty())
                .map(|s| s.before_idx)
                .unwrap_or(0)
        } else {
            paint_segments
                .get(a.preceding_paint_count.saturating_sub(1))
                .map(|s| s.after_idx)
                .unwrap_or(ops.len())
        };

        by_slot
            .entry(splice_idx.min(ops.len()))
            .or_default()
            .push((a.capture_seq, entry.ops));
    }

    for list in by_slot.values_mut() {
        list.sort_by_key(|(seq, _)| *seq);
    }

    let orig_len = ops.len();
    let mut out = Vec::with_capacity(orig_len + by_slot.len() * 8);
    for (idx, op) in ops.into_iter().enumerate() {
        if let Some(list) = by_slot.remove(&idx) {
            for (_, blk_ops) in list {
                out.extend(blk_ops);
            }
        }
        out.push(op);
    }
    if let Some(list) = by_slot.remove(&orig_len) {
        for (_, blk_ops) in list {
            out.extend(blk_ops);
        }
    }
    if !by_slot.is_empty() {
        let mut remaining: Vec<(usize, Vec<Operation>)> =
            by_slot.into_values().flatten().collect();
        remaining.sort_by_key(|(seq, _)| *seq);
        for (_, blk_ops) in remaining {
            out.extend(blk_ops);
        }
    }
    out
}

fn replace_mp_placeholder_in_bytes(encoded: &mut Vec<u8>, marker_name: &[u8], replacement: &[u8]) {
    let mut i = 0usize;
    while i < encoded.len() {
        if encoded[i] == b'%' {
            while i < encoded.len() && encoded[i] != b'\n' && encoded[i] != b'\r' {
                i += 1;
            }
            continue;
        }
        if encoded[i] == b'(' {
            i += 1;
            let mut depth = 1usize;
            while i < encoded.len() && depth > 0 {
                if encoded[i] == b'\\' {
                    i = (i + 2).min(encoded.len());
                    continue;
                }
                if encoded[i] == b'(' {
                    depth += 1;
                } else if encoded[i] == b')' {
                    depth -= 1;
                }
                i += 1;
            }
            continue;
        }
        if encoded[i] == b'/'
            && i + 1 + marker_name.len() <= encoded.len()
            && &encoded[i + 1..i + 1 + marker_name.len()] == marker_name
        {
            let mut j = i + 1 + marker_name.len();
            if j < encoded.len() && is_pdf_whitespace(encoded[j]) {
                while j < encoded.len() && is_pdf_whitespace(encoded[j]) {
                    j += 1;
                }
                if is_token_at(encoded, j, b"MP") {
                    let end = j + 2;
                    let mut wrapped = Vec::with_capacity(replacement.len() + 2);
                    wrapped.push(b'\n');
                    wrapped.extend_from_slice(replacement);
                    wrapped.push(b'\n');
                    encoded.splice(i..end, wrapped);
                    return;
                }
            }
        }
        i += 1;
    }
}

fn is_pdfium_synthetic_fxf_font_key(key: &[u8]) -> bool {
    key.len() > 3 && key.starts_with(b"FXF") && key[3..].iter().all(|b| b.is_ascii_digit())
}

fn collect_tf_font_keys_from_bytes(
    bytes: &[u8],
    out: &mut HashSet<Vec<u8>>,
) -> Result<(), ()> {
    let clean = if has_inline_image_bytes(bytes) {
        extract_and_blank_inline_images(bytes).0
    } else {
        bytes.to_vec()
    };
    let content = Content::decode(&clean).map_err(|_| ())?;
    for op in &content.operations {
        if op.operator == "Tf" {
            if let Some(Object::Name(name)) = op.operands.first() {
                out.insert(name.clone());
            }
        }
    }
    Ok(())
}

fn decode_stream_bytes_conservative(stream: &Stream) -> Result<Vec<u8>, ()> {
    if stream.dict.has(b"Filter") {
        stream.decompressed_content().map_err(|_| ())
    } else {
        Ok(stream.content.clone())
    }
}

fn collect_tf_font_keys_from_resources_xobjects_and_patterns(
    doc: &Document,
    res_dict: &Dictionary,
    visited: &mut HashSet<ObjectId>,
    out: &mut HashSet<Vec<u8>>,
) -> Result<(), ()> {
    if let Ok(xobj_entry) = res_dict.get(b"XObject") {
        if let Ok((_, Object::Dictionary(xobjs))) = doc.dereference(xobj_entry) {
            for (_, v) in xobjs.iter() {
                let Ok((obj_id_opt, obj)) = doc.dereference(v) else {
                    continue;
                };
                if let Some(oid) = obj_id_opt {
                    if !visited.insert(oid) {
                        continue;
                    }
                }
                if let Object::Stream(stream) = obj {
                    let is_form = stream
                        .dict
                        .get(b"Subtype")
                        .ok()
                        .and_then(|s| doc.dereference(s).ok())
                        .is_some_and(|(_, o)| matches!(o, Object::Name(n) if n.as_slice() == b"Form"));
                    if !is_form {
                        continue;
                    }
                    let data = decode_stream_bytes_conservative(stream)?;
                    collect_tf_font_keys_from_bytes(&data, out)?;
                    if let Ok(inner_res) = stream.dict.get(b"Resources") {
                        if let Ok((_, Object::Dictionary(inner_res_dict))) =
                            doc.dereference(inner_res)
                        {
                            collect_tf_font_keys_from_resources_xobjects_and_patterns(
                                doc,
                                inner_res_dict,
                                visited,
                                out,
                            )?;
                        }
                    }
                }
            }
        }
    }

    if let Ok(pat_entry) = res_dict.get(b"Pattern") {
        if let Ok((_, Object::Dictionary(pats))) = doc.dereference(pat_entry) {
            for (_, v) in pats.iter() {
                let Ok((obj_id_opt, obj)) = doc.dereference(v) else {
                    continue;
                };
                if let Some(oid) = obj_id_opt {
                    if !visited.insert(oid) {
                        continue;
                    }
                }
                if let Object::Stream(stream) = obj {
                    let is_tiling = stream
                        .dict
                        .get(b"PatternType")
                        .ok()
                        .and_then(|p| doc.dereference(p).ok())
                        .is_some_and(|(_, o)| matches!(o, Object::Integer(1)));
                    if !is_tiling {
                        continue;
                    }
                    let data = decode_stream_bytes_conservative(stream)?;
                    collect_tf_font_keys_from_bytes(&data, out)?;
                    if let Ok(inner_res) = stream.dict.get(b"Resources") {
                        if let Ok((_, Object::Dictionary(inner_res_dict))) =
                            doc.dereference(inner_res)
                        {
                            collect_tf_font_keys_from_resources_xobjects_and_patterns(
                                doc,
                                inner_res_dict,
                                visited,
                                out,
                            )?;
                        }
                    }
                }
            }
        }
    }

    Ok(())
}

/// Removes unreferenced PDFium-synthetic `FXF<digits>` font entries from the edited
/// page's directly owned, unshared `/Resources /Font` dictionary.
/// Returns `true` only if at least one orphaned key was removed.
pub(crate) fn prune_orphaned_fxf_fonts_in_doc(doc: &mut Document, page_id: ObjectId) -> bool {
    let Ok(page_dict) = doc.get_dictionary(page_id).cloned() else {
        return false;
    };
    let (res_ref_opt, mut res_dict) = match page_dict.get(b"Resources") {
        Ok(Object::Reference(rid)) => {
            let other_shares_res = doc.get_pages().values().any(|&pid| {
                pid != page_id
                    && doc
                        .get_dictionary(pid)
                        .ok()
                        .and_then(|d| d.get(b"Resources").ok())
                        .and_then(|r| r.as_reference().ok())
                        == Some(*rid)
            });
            if other_shares_res {
                return false;
            }
            let Ok(d) = doc.get_dictionary(*rid).cloned() else {
                return false;
            };
            (Some(*rid), d)
        }
        Ok(Object::Dictionary(d)) => (None, d.clone()),
        _ => return false,
    };

    let (font_ref_opt, mut font_dict) = match res_dict.get(b"Font") {
        Ok(Object::Reference(fid)) => {
            let other_shares_font = doc.get_pages().values().any(|&pid| {
                if pid == page_id {
                    return false;
                }
                let other_res = doc
                    .get_dictionary(pid)
                    .ok()
                    .and_then(|d| d.get(b"Resources").ok())
                    .and_then(|r| doc.dereference(r).ok())
                    .and_then(|(_, o)| match o {
                        Object::Dictionary(rd) => Some(rd),
                        _ => None,
                    });
                other_res
                    .and_then(|rd| rd.get(b"Font").ok())
                    .and_then(|f| f.as_reference().ok())
                    == Some(*fid)
            });
            if other_shares_font {
                return false;
            }
            let Ok(d) = doc.get_dictionary(*fid).cloned() else {
                return false;
            };
            (Some(*fid), d)
        }
        Ok(Object::Dictionary(d)) => (None, d.clone()),
        _ => return false,
    };

    let candidate_keys: Vec<Vec<u8>> = font_dict
        .iter()
        .map(|(k, _)| k.clone())
        .filter(|k| is_pdfium_synthetic_fxf_font_key(k))
        .collect();
    if candidate_keys.is_empty() {
        return false;
    }

    let mut referenced = HashSet::new();
    let page_bytes = doc.get_page_content(page_id);
    if collect_tf_font_keys_from_bytes(&page_bytes, &mut referenced).is_err() {
        return false;
    }
    let mut visited = HashSet::new();
    if collect_tf_font_keys_from_resources_xobjects_and_patterns(
        doc,
        &res_dict,
        &mut visited,
        &mut referenced,
    )
    .is_err()
    {
        return false;
    }

    let mut removed_any = false;
    for key in candidate_keys {
        if !referenced.contains(&key) {
            font_dict.remove(&key);
            removed_any = true;
        }
    }
    if !removed_any {
        return false;
    }

    if let Some(fid) = font_ref_opt {
        doc.objects.insert(fid, Object::Dictionary(font_dict));
    } else {
        res_dict.set("Font", Object::Dictionary(font_dict));
        if let Some(rid) = res_ref_opt {
            doc.objects.insert(rid, Object::Dictionary(res_dict));
        } else if let Ok(pd) = doc.get_dictionary_mut(page_id) {
            pd.set("Resources", Object::Dictionary(res_dict));
        }
    }
    true
}

fn may_contain_fxf_font_bytes(pdf_bytes: &[u8]) -> bool {
    pdf_bytes.windows(3).any(|w| w == b"FXF") || pdf_bytes.windows(7).any(|w| w == b"/ObjStm")
}

pub(crate) fn prune_orphaned_fxf_fonts_in_doc_source(
    source: DocSource,
    page_index: usize,
) -> Result<DocSource, String> {
    let raw_bytes = match &source {
        DocSource::InlineBytes(bytes) => bytes.to_vec(),
        DocSource::Path(path) | DocSource::TempFile(path) => std::fs::read(path)
            .map_err(|e| format!("Failed to read PDF for orphan FXF cleanup: {e}"))?,
    };
    if !may_contain_fxf_font_bytes(&raw_bytes) {
        return Ok(source);
    }
    let Ok(mut doc) = Document::load_mem(&raw_bytes) else {
        return Ok(source);
    };
    let Some(page_num) = u32::try_from(page_index).ok().and_then(|i| i.checked_add(1)) else {
        return Ok(source);
    };
    let Some(&page_id) = doc.get_pages().get(&page_num) else {
        return Ok(source);
    };
    if !prune_orphaned_fxf_fonts_in_doc(&mut doc, page_id) {
        return Ok(source);
    }
    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|e| format!("Failed to save PDF after orphan FXF cleanup: {e}"))?;
    match source {
        DocSource::InlineBytes(_) => Ok(DocSource::InlineBytes(Arc::new(out))),
        DocSource::TempFile(path) => {
            std::fs::write(&path, &out)
                .map_err(|e| format!("Failed to write PDF after orphan FXF cleanup: {e}"))?;
            Ok(DocSource::TempFile(path))
        }
        DocSource::Path(path) => Ok(DocSource::Path(path)),
    }
}

fn inject_tracking_into_ops(
    ops: Vec<Operation>,
    snapshot: &PagePreservationSnapshot,
    edits: &PreservationEdits,
) -> (Vec<Operation>, bool) {
    const ORIGIN_TOL_PT: f64 = 2.0;

    if snapshot.tracked_text_blocks.is_empty() && edits.injected_tracking.is_empty() {
        return (ops, false);
    }

    struct ActiveTrackedCandidate<'a> {
        eff_origin: (f64, f64),
        tc_pt: f64,
        tw_pt: f64,
        ts_pt: f64,
        font_key: &'a [u8],
        text_fingerprint: &'a [u8],
        used: bool,
    }

    let mut preserved_candidates: Vec<ActiveTrackedCandidate<'_>> = snapshot
        .tracked_text_blocks
        .iter()
        .filter(|blk| {
            if edits.deleted_tracked_indices.contains(&blk.ordinal) {
                return false;
            }
            !edits.excluded_tracked_origins.iter().any(|&(ex, ey)| {
                (blk.eff_origin.0 - ex).hypot(blk.eff_origin.1 - ey) <= ORIGIN_TOL_PT
            })
        })
        .map(|blk| {
            let (eff_origin, tc_pt, tw_pt, ts_pt) =
                if let Some(t) = edits.transformed_tracked.get(&blk.ordinal) {
                    let nx = t[4] + t[0] * blk.eff_origin.0 + t[2] * blk.eff_origin.1;
                    let ny = t[5] + t[1] * blk.eff_origin.0 + t[3] * blk.eff_origin.1;
                    let sx = t[0].hypot(t[1]);
                    let sy = t[2].hypot(t[3]);
                    ((nx, ny), blk.tc_pt * sx, blk.tw_pt * sx, blk.ts_pt * sy)
                } else {
                    (blk.eff_origin, blk.tc_pt, blk.tw_pt, blk.ts_pt)
                };
            ActiveTrackedCandidate {
                eff_origin,
                tc_pt,
                tw_pt,
                ts_pt,
                font_key: &blk.font_key,
                text_fingerprint: &blk.text_fingerprint,
                used: false,
            }
        })
        .collect();

    // Keep pre-edit Tw/Ts values even for excluded (edited) lines so plain typo fixes
    // and Tc-only updates never silently drop word spacing or vertical text rise.
    let pre_tw_ts_by_origin: Vec<((f64, f64), f64, f64)> = snapshot
        .tracked_text_blocks
        .iter()
        .filter(|blk| {
            !edits.deleted_tracked_indices.contains(&blk.ordinal)
                && (blk.tw_pt.abs() > 1e-4 || blk.ts_pt.abs() > 1e-4)
        })
        .map(|blk| (blk.eff_origin, blk.tw_pt, blk.ts_pt))
        .collect();
    let lookup_preserved_tw_ts_for_post_origin = |post_origin: (f64, f64)| -> Option<(f64, f64)> {
        if pre_tw_ts_by_origin.is_empty() || edits.edited_origin_pairs.is_empty() {
            return None;
        }
        let mut best_pair: Option<((f64, f64), f64)> = None;
        for &(pre_o, post_o) in &edits.edited_origin_pairs {
            let d = (post_o.0 - post_origin.0).hypot(post_o.1 - post_origin.1);
            if d <= ORIGIN_TOL_PT && best_pair.is_none_or(|(_, bd)| d < bd) {
                best_pair = Some((pre_o, d));
            }
        }
        let (pre_o, _) = best_pair?;
        let mut best_val: Option<(f64, f64, f64)> = None;
        for &(orig, tw_pt, ts_pt) in &pre_tw_ts_by_origin {
            let d = (orig.0 - pre_o.0).hypot(orig.1 - pre_o.1);
            if d <= ORIGIN_TOL_PT && best_val.is_none_or(|(_, _, bd)| d < bd) {
                best_val = Some((tw_pt, ts_pt, d));
            }
        }
        best_val.map(|(tw, ts, _)| (tw, ts))
    };

    let mut injected_used: Vec<bool> = vec![false; edits.injected_tracking.len()];

    let mut out: Vec<Operation> = Vec::with_capacity(ops.len() + 8);
    let mut stack: Vec<GraphicsState> = Vec::new();
    let mut gs = GraphicsState::default();
    let mut in_bt = false;
    let mut tm = IDENTITY_MAT;
    let mut tlm = IDENTITY_MAT;
    let mut need_reset_tc = false;
    let mut need_reset_tw = false;
    let mut need_reset_ts = false;
    let mut any_tracking_injected = false;

    for op in ops {
        match op.operator.as_str() {
            "q" => {
                stack.push(gs.clone());
                out.push(op);
            }
            "Q" => {
                if let Some(prev) = stack.pop() {
                    gs = prev;
                }
                out.push(op);
            }
            "cm" => {
                if let Some(m) = matrix_from_operands(&op.operands) {
                    gs.ctm = mul_affine(gs.ctm, m);
                }
                out.push(op);
            }
            "Tf" => {
                if op.operands.len() >= 2 {
                    if let (Object::Name(fname), Some(fs)) =
                        (&op.operands[0], obj_to_f64(&op.operands[1]))
                    {
                        gs.cur_font = Some((fname.clone(), fs as f32));
                    }
                }
                out.push(op);
            }
            "Tc" => {
                if let Some(v) = op.operands.first().and_then(obj_to_f64) {
                    gs.tc = v;
                    need_reset_tc = false;
                }
                out.push(op);
            }
            "Tw" => {
                if let Some(v) = op.operands.first().and_then(obj_to_f64) {
                    gs.tw = v;
                    need_reset_tw = false;
                }
                out.push(op);
            }
            "Tz" => {
                if let Some(v) = op.operands.first().and_then(obj_to_f64) {
                    gs.tz = v;
                }
                out.push(op);
            }
            "Ts" => {
                if let Some(v) = op.operands.first().and_then(obj_to_f64) {
                    gs.ts = v;
                    need_reset_ts = false;
                }
                out.push(op);
            }
            "TL" => {
                if let Some(v) = op.operands.first().and_then(obj_to_f64) {
                    gs.tl = v;
                }
                out.push(op);
            }
            "BT" => {
                in_bt = true;
                tm = IDENTITY_MAT;
                tlm = IDENTITY_MAT;
                need_reset_tc = false;
                need_reset_tw = false;
                need_reset_ts = false;
                out.push(op);
            }
            "ET" => {
                if need_reset_tc {
                    out.push(Operation::new("Tc", vec![Object::Real(0.0)]));
                    need_reset_tc = false;
                }
                if need_reset_tw {
                    out.push(Operation::new("Tw", vec![Object::Real(0.0)]));
                    need_reset_tw = false;
                }
                if need_reset_ts {
                    out.push(Operation::new("Ts", vec![Object::Real(0.0)]));
                    need_reset_ts = false;
                }
                in_bt = false;
                out.push(op);
            }
            "Tm" if in_bt => {
                if let Some(m) = matrix_from_operands(&op.operands) {
                    tm = m;
                    tlm = m;
                }
                out.push(op);
            }
            "Td" if in_bt => {
                if op.operands.len() >= 2 {
                    if let (Some(tx), Some(ty)) =
                        (obj_to_f64(&op.operands[0]), obj_to_f64(&op.operands[1]))
                    {
                        tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, tx, ty]);
                        tm = tlm;
                    }
                }
                out.push(op);
            }
            "TD" if in_bt => {
                if op.operands.len() >= 2 {
                    if let (Some(tx), Some(ty)) =
                        (obj_to_f64(&op.operands[0]), obj_to_f64(&op.operands[1]))
                    {
                        gs.tl = -ty;
                        tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, tx, ty]);
                        tm = tlm;
                    }
                }
                out.push(op);
            }
            "T*" if in_bt => {
                tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, 0.0, -gs.tl]);
                tm = tlm;
                out.push(op);
            }
            "Tj" | "TJ" | "'" | "\"" if in_bt => {
                if op.operator == "'" {
                    tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, 0.0, -gs.tl]);
                    tm = tlm;
                } else if op.operator == "\"" {
                    if op.operands.len() >= 3 {
                        if let Some(aw) = obj_to_f64(&op.operands[0]) {
                            gs.tw = aw;
                            need_reset_tw = false;
                        }
                        if let Some(ac) = obj_to_f64(&op.operands[1]) {
                            gs.tc = ac;
                            need_reset_tc = false;
                        }
                    }
                    tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, 0.0, -gs.tl]);
                    tm = tlm;
                }

                let eff = mul_affine(gs.ctm, tm);
                let post_origin = (eff[4], eff[5]);
                let post_sx = eff[0].hypot(eff[1]) * (gs.tz / 100.0);
                let post_sy = eff[2].hypot(eff[3]);
                let has_tj_kern = show_op_has_tj_kerning(&op);

                // 1. Check newly injected tracking specs first (exact origin match).
                let mut matched_tracking: Option<(f64, f64, f64)> = None;
                let mut best_inj: Option<(usize, f64)> = None;
                for (idx, spec) in edits.injected_tracking.iter().enumerate() {
                    if injected_used[idx] {
                        continue;
                    }
                    let d = (spec.origin_x - post_origin.0).hypot(spec.origin_y - post_origin.1);
                    if d <= ORIGIN_TOL_PT && best_inj.is_none_or(|(_, bd)| d < bd) {
                        best_inj = Some((idx, d));
                    }
                }
                if let Some((idx, _)) = best_inj {
                    injected_used[idx] = true;
                    let spec = &edits.injected_tracking[idx];
                    let (preserved_tw, preserved_ts) =
                        lookup_preserved_tw_ts_for_post_origin(post_origin).unwrap_or((0.0, 0.0));
                    let tw = spec.tw_pt.map(|v| v as f64).unwrap_or(preserved_tw);
                    let ts = if gs.ts.abs() <= 1e-4 {
                        preserved_ts
                    } else {
                        0.0
                    };
                    matched_tracking = Some((spec.letter_spacing_pt as f64, tw, ts));
                } else if (gs.tc.abs() <= 1e-4 && gs.tw.abs() <= 1e-4 && !has_tj_kern)
                    || gs.ts.abs() <= 1e-4
                {
                    // 2. Restore untouched pre-edit Tc/Tw/Ts blocks. Note TJ kerning only
                    // bakes horizontal spacing (Tc/Tw), never vertical Ts.
                    let post_bytes = extract_show_op_bytes(&op);
                    let post_font_key = gs
                        .cur_font
                        .as_ref()
                        .map(|(fk, _)| fk.as_slice())
                        .unwrap_or(&[]);
                    let mut best_cand: Option<(usize, bool, bool, f64)> = None;
                    for (idx, cand) in preserved_candidates.iter().enumerate() {
                        if cand.used {
                            continue;
                        }
                        let d = (cand.eff_origin.0 - post_origin.0)
                            .hypot(cand.eff_origin.1 - post_origin.1);
                        if d > ORIGIN_TOL_PT {
                            continue;
                        }
                        let text_eq =
                            !post_bytes.is_empty() && cand.text_fingerprint == post_bytes.as_slice();
                        let font_eq = !post_font_key.is_empty() && cand.font_key == post_font_key;
                        let better = match best_cand {
                            None => true,
                            Some((_, b_text, b_font, b_dist)) => {
                                (text_eq, font_eq, -d) > (b_text, b_font, -b_dist)
                            }
                        };
                        if better {
                            best_cand = Some((idx, text_eq, font_eq, d));
                        }
                    }
                    if let Some((idx, _, _, _)) = best_cand {
                        let cand = &mut preserved_candidates[idx];
                        let desired_tc = if gs.tc.abs() <= 1e-4 && !has_tj_kern {
                            cand.tc_pt
                        } else {
                            0.0
                        };
                        let desired_tw = if gs.tw.abs() <= 1e-4 && !has_tj_kern {
                            cand.tw_pt
                        } else {
                            0.0
                        };
                        let desired_ts = if gs.ts.abs() <= 1e-4 {
                            cand.ts_pt
                        } else {
                            0.0
                        };
                        if desired_tc.abs() > 1e-4
                            || desired_tw.abs() > 1e-4
                            || desired_ts.abs() > 1e-4
                        {
                            cand.used = true;
                            matched_tracking = Some((desired_tc, desired_tw, desired_ts));
                        }
                    } else if let Some((tw_pt, ts_pt)) =
                        lookup_preserved_tw_ts_for_post_origin(post_origin)
                    {
                        let desired_tw = if gs.tw.abs() <= 1e-4 && !has_tj_kern {
                            tw_pt
                        } else {
                            0.0
                        };
                        let desired_ts = if gs.ts.abs() <= 1e-4 { ts_pt } else { 0.0 };
                        if desired_tw.abs() > 1e-4 || desired_ts.abs() > 1e-4 {
                            matched_tracking = Some((0.0, desired_tw, desired_ts));
                        }
                    }
                }

                if let Some((desired_tc_pt, desired_tw_pt, desired_ts_pt)) = matched_tracking {
                    if post_sx > 1e-6 {
                        if desired_tc_pt.abs() > 1e-4 {
                            out.push(Operation::new(
                                "Tc",
                                vec![Object::Real(desired_tc_pt / post_sx)],
                            ));
                            need_reset_tc = true;
                            any_tracking_injected = true;
                        } else if need_reset_tc {
                            out.push(Operation::new("Tc", vec![Object::Real(0.0)]));
                            need_reset_tc = false;
                        }
                        if desired_tw_pt.abs() > 1e-4 {
                            out.push(Operation::new(
                                "Tw",
                                vec![Object::Real(desired_tw_pt / post_sx)],
                            ));
                            need_reset_tw = true;
                            any_tracking_injected = true;
                        } else if need_reset_tw {
                            out.push(Operation::new("Tw", vec![Object::Real(0.0)]));
                            need_reset_tw = false;
                        }
                    }
                    if post_sy > 1e-6 {
                        if desired_ts_pt.abs() > 1e-4 {
                            out.push(Operation::new(
                                "Ts",
                                vec![Object::Real(desired_ts_pt / post_sy)],
                            ));
                            need_reset_ts = true;
                            any_tracking_injected = true;
                        } else if need_reset_ts {
                            out.push(Operation::new("Ts", vec![Object::Real(0.0)]));
                            need_reset_ts = false;
                        }
                    }
                } else {
                    if need_reset_tc {
                        out.push(Operation::new("Tc", vec![Object::Real(0.0)]));
                        need_reset_tc = false;
                    }
                    if need_reset_tw {
                        out.push(Operation::new("Tw", vec![Object::Real(0.0)]));
                        need_reset_tw = false;
                    }
                    if need_reset_ts {
                        out.push(Operation::new("Ts", vec![Object::Real(0.0)]));
                        need_reset_ts = false;
                    }
                }

                out.push(op);
            }
            _ => out.push(op),
        }
    }

    // Safety net if a malformed stream omitted ET.
    if need_reset_tc {
        out.push(Operation::new("Tc", vec![Object::Real(0.0)]));
    }
    if need_reset_tw {
        out.push(Operation::new("Tw", vec![Object::Real(0.0)]));
    }
    if need_reset_ts {
        out.push(Operation::new("Ts", vec![Object::Real(0.0)]));
    }

    (out, any_tracking_injected)
}

/// Re-injects preserved Type 3 `BT...ET` blocks (stripping broken PDFium stubs first),
/// `sh` shadings, dropped inline `BI...ID...EI` images (with z-order anchors and `BDC`/`EMC`
/// wrappers), and untouched or newly requested `Tc`/`Tw`/`Ts` text state operators, then
/// prunes any orphaned synthetic `FXF*` font entries on the edited page.
pub(crate) fn apply_page_preservation_to_bytes(
    pdf_bytes: &[u8],
    snapshot: &PagePreservationSnapshot,
    edits: &PreservationEdits,
) -> Result<Vec<u8>, String> {
    let nothing_to_preserve = snapshot.type3_blocks.is_empty()
        && snapshot.inline_images.is_empty()
        && snapshot.shading_blocks.is_empty()
        && snapshot.tracked_text_blocks.is_empty()
        && edits.injected_tracking.is_empty();

    if nothing_to_preserve {
        if !may_contain_fxf_font_bytes(pdf_bytes) {
            return Ok(pdf_bytes.to_vec());
        }
        let Ok(mut doc) = Document::load_mem(pdf_bytes) else {
            return Ok(pdf_bytes.to_vec());
        };
        let Some(page_num) = u32::try_from(snapshot.page_index)
            .ok()
            .and_then(|i| i.checked_add(1))
        else {
            return Ok(pdf_bytes.to_vec());
        };
        let Some(&page_id) = doc.get_pages().get(&page_num) else {
            return Ok(pdf_bytes.to_vec());
        };
        if !prune_orphaned_fxf_fonts_in_doc(&mut doc, page_id) {
            return Ok(pdf_bytes.to_vec());
        }
        let mut out = Vec::new();
        doc.save_to(&mut out)
            .map_err(|e| format!("Failed to save PDF after orphan FXF cleanup: {e}"))?;
        return Ok(out);
    }

    let mut doc = Document::load_mem(pdf_bytes)
        .map_err(|e| format!("lopdf load_mem failed during page preservation: {e}"))?;
    let page_num = u32::try_from(snapshot.page_index)
        .ok()
        .and_then(|i| i.checked_add(1))
        .ok_or_else(|| format!("Page index {} out of range", snapshot.page_index))?;
    let Some(&page_id) = doc.get_pages().get(&page_num) else {
        return Ok(pdf_bytes.to_vec());
    };

    let post_content_bytes = doc.get_page_content(page_id);
    let post_has_inline = has_inline_image_bytes(&post_content_bytes);
    if snapshot.type3_blocks.is_empty()
        && snapshot.shading_blocks.is_empty()
        && post_has_inline
        && snapshot.tracked_text_blocks.is_empty()
        && edits.injected_tracking.is_empty()
    {
        if prune_orphaned_fxf_fonts_in_doc(&mut doc, page_id) {
            let mut out = Vec::new();
            doc.save_to(&mut out)
                .map_err(|e| format!("Failed to save PDF after orphan FXF cleanup: {e}"))?;
            return Ok(out);
        }
        return Ok(pdf_bytes.to_vec());
    }

    ensure_page_resources_have_type3_fonts(&mut doc, page_id, &snapshot.type3_fonts)?;
    ensure_page_resource_subdict_entries(
        &mut doc,
        page_id,
        b"Shading",
        &snapshot.shading_resources,
    )?;
    ensure_page_resource_subdict_entries(
        &mut doc,
        page_id,
        b"ExtGState",
        &snapshot.ext_gstate_resources,
    )?;
    ensure_page_resource_subdict_entries(
        &mut doc,
        page_id,
        b"Properties",
        &snapshot.properties_resources,
    )?;

    let (clean_post, post_inline_images) = if post_has_inline {
        extract_inline_images_internal(&post_content_bytes, Some(POST_INLINE_IMG_MARKER_PREFIX))
    } else {
        (post_content_bytes.clone(), Vec::new())
    };

    let decoded = Content::decode(&clean_post)
        .map_err(|e| format!("Failed to decode post-edit content stream: {e}"))?;
    let stripped_ops = strip_malformed_unclosed_bt_stubs(&decoded.operations);
    let (tracked_ops, any_tracking_injected) =
        inject_tracking_into_ops(stripped_ops, snapshot, edits);

    let need_reinject_inline = post_inline_images.is_empty() && !snapshot.inline_images.is_empty();
    let need_reinject_shading = !snapshot.shading_blocks.is_empty();
    let need_reinject_type3 = snapshot
        .type3_blocks
        .iter()
        .any(|b| !edits.deleted_type3_indices.contains(&b.ordinal));

    if !need_reinject_type3 && !need_reinject_shading && !need_reinject_inline && !any_tracking_injected {
        if prune_orphaned_fxf_fonts_in_doc(&mut doc, page_id) {
            let mut out = Vec::new();
            doc.save_to(&mut out)
                .map_err(|e| format!("Failed to save PDF after orphan FXF cleanup: {e}"))?;
            return Ok(out);
        }
        return Ok(pdf_bytes.to_vec());
    }

    let mut splice_entries: Vec<SpliceEntry> = Vec::new();
    for block in &snapshot.shading_blocks {
        splice_entries.push(SpliceEntry {
            anchor: block.z_anchor.clone(),
            ops: build_shading_block_ops(block),
        });
    }
    for block in &snapshot.type3_blocks {
        if edits.deleted_type3_indices.contains(&block.ordinal) {
            continue;
        }
        let final_ctm = edits
            .transformed_type3
            .get(&block.ordinal)
            .map(|t| mul_affine(*t, block.ctm))
            .unwrap_or(block.ctm);
        splice_entries.push(SpliceEntry {
            anchor: block.z_anchor.clone(),
            ops: build_type3_block_ops(block, final_ctm),
        });
    }
    if need_reinject_inline {
        for (idx, img) in snapshot.inline_images.iter().enumerate() {
            splice_entries.push(SpliceEntry {
                anchor: img.z_anchor.clone(),
                ops: build_inline_image_placeholder_ops(idx, img),
            });
        }
    }

    let final_ops =
        splice_preserved_blocks_into_ops(tracked_ops, splice_entries, &edits.edited_origin_pairs);

    let mut encoded = Content {
        operations: final_ops,
    }
    .encode()
    .map_err(|e| format!("Failed to encode preserved content stream: {e}"))?;

    for (idx, img) in post_inline_images.iter().enumerate() {
        let marker = format!("{POST_INLINE_IMG_MARKER_PREFIX}{idx}");
        replace_mp_placeholder_in_bytes(&mut encoded, marker.as_bytes(), &img.raw_block);
    }
    if need_reinject_inline {
        for (idx, img) in snapshot.inline_images.iter().enumerate() {
            let marker = format!("{INJECT_INLINE_IMG_MARKER_PREFIX}{idx}");
            replace_mp_placeholder_in_bytes(&mut encoded, marker.as_bytes(), &img.raw_block);
        }
    }

    let mut new_stream = Stream::new(Dictionary::new(), encoded);
    let _ = new_stream.compress();
    let new_stream_id = doc.add_object(new_stream);
    let page_dict = doc
        .get_dictionary_mut(page_id)
        .map_err(|e| format!("Failed to access page dict for Contents update: {e}"))?;
    page_dict.set("Contents", Object::Reference(new_stream_id));

    prune_orphaned_fxf_fonts_in_doc(&mut doc, page_id);

    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|e| format!("Failed to save preserved PDF: {e}"))?;
    Ok(out)
}

pub(crate) fn apply_page_preservation_to_doc_source(
    new_source: DocSource,
    snapshot: &PagePreservationSnapshot,
    edits: &PreservationEdits,
) -> Result<DocSource, String> {
    let raw_bytes = match &new_source {
        DocSource::InlineBytes(bytes) => bytes.to_vec(),
        DocSource::Path(path) | DocSource::TempFile(path) => std::fs::read(path)
            .map_err(|e| format!("Failed to read PDF for Type 3 preservation: {e}"))?,
    };

    let preserved = apply_page_preservation_to_bytes(&raw_bytes, snapshot, edits)?;

    match new_source {
        DocSource::InlineBytes(_) => Ok(DocSource::InlineBytes(Arc::new(preserved))),
        DocSource::TempFile(path) => {
            std::fs::write(&path, &preserved)
                .map_err(|e| format!("Failed to write preserved temp PDF: {e}"))?;
            Ok(DocSource::TempFile(path))
        }
        DocSource::Path(path) => Ok(DocSource::Path(path)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::dictionary;

    #[test]
    fn extracts_type3_blocks_strips_broken_stubs_and_reinjects() {
        let mut raw_stream = Vec::new();
        raw_stream.extend_from_slice(
            b"q 0 0 0 rg BT 1 0 0 1 20 700 Tm /F1 12 Tf (Normal) Tj ET Q\n",
        );
        raw_stream.extend_from_slice(
            b"q 0.03 0 0 1 30 50 cm 0 0 0 rg BT 1 0 0 1 0 0 Tm /R27 35 Tf [(A)] TJ ET Q\n",
        );
        raw_stream.extend_from_slice(
            b"q 0.04 0 0 1 260 80 cm 0 0 0 rg BT 1 0 0 1 0 0 Tm /R27 31 Tf [(B)] TJ ET Q\n",
        );

        let content = Content::decode(&raw_stream).expect("decode test stream");
        let mut t3_keys = HashSet::new();
        t3_keys.insert(b"R27".to_vec());

        let blocks = extract_type3_blocks_from_ops(&content.operations, &t3_keys);
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0].font_key, b"R27");
        assert!((blocks[0].eff_origin.0 - 30.0).abs() < 1e-4);
        assert!((blocks[1].eff_origin.0 - 260.0).abs() < 1e-4);

        // Simulate PDFium's broken output with an unclosed `q ... BT ... Tm` stub
        let broken_stream = b"q 0 0 0 rg BT 1 0 0 1 20 700 Tm /F1 12 Tf (Normal) Tj ET Q\n\
q 0 0 0 rg 5 w BT 0.03 0 0 1 30 50 Tm \
q 0 0 0 rg BT 1 0 0 1 20 680 Tm /F1 12 Tf (After) Tj ET Q\n";
        let broken = Content::decode(broken_stream).expect("decode broken stream");
        let stripped = strip_malformed_unclosed_bt_stubs(&broken.operations);

        // Only the two valid BT..ET blocks should remain (no orphan BT)
        let bt_count = stripped.iter().filter(|op| op.operator == "BT").count();
        let et_count = stripped.iter().filter(|op| op.operator == "ET").count();
        assert_eq!(bt_count, 2);
        assert_eq!(et_count, 2);

        // Build a minimal PDF containing the Type 3 font and broken stream, then run full pass
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let t3_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type3",
            "FontBBox" => vec![0.into(), 0.into(), 10.into(), 10.into()],
            "FontMatrix" => vec![1.into(), 0.into(), 0.into(), 1.into(), 0.into(), 0.into()],
        });
        let f1_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let content_id = doc.add_object(Stream::new(Dictionary::new(), broken_stream.to_vec()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "Font" => dictionary! {
                    "F1" => f1_id,
                    "R27" => t3_id,
                }
            },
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
        doc.save_to(&mut pdf_bytes).expect("save synthetic pdf");

        let mut t3_objects = HashMap::new();
        collect_transitive_objects(&doc, &Object::Reference(t3_id), &mut t3_objects);
        let mut t3_fonts = HashMap::new();
        t3_fonts.insert(
            b"R27".to_vec(),
            PreservedType3Font {
                root: Object::Reference(t3_id),
                objects: t3_objects,
            },
        );
        let snap = PagePreservationSnapshot {
            page_index: 0,
            type3_fonts: t3_fonts,
            shading_resources: HashMap::new(),
            ext_gstate_resources: HashMap::new(),
            properties_resources: HashMap::new(),
            type3_blocks: blocks,
            shading_blocks: vec![],
            inline_images: vec![],
            tracked_text_blocks: vec![],
        };

        // Delete ordinal 0, translate ordinal 1 by (+10, +5)
        let mut edits = PreservationEdits::default();
        edits.deleted_type3_indices.insert(0);
        edits.transformed_type3.insert(1, [1.0, 0.0, 0.0, 1.0, 10.0, 5.0]);

        let preserved_bytes =
            apply_page_preservation_to_bytes(&pdf_bytes, &snap, &edits).expect("apply preservation");
        let reloaded = Document::load_mem(&preserved_bytes).expect("reload preserved pdf");
        let p_id = *reloaded.get_pages().get(&1).expect("page 1");
        let re_content = Content::decode(&reloaded.get_page_content(p_id)).expect("decode final");
        let re_blocks = extract_type3_blocks_from_ops(&re_content.operations, &t3_keys);

        assert_eq!(re_blocks.len(), 1, "Deleted block 0 should stay removed");
        assert!((re_blocks[0].eff_origin.0 - 270.0).abs() < 1e-2);
        assert!((re_blocks[0].eff_origin.1 - 85.0).abs() < 1e-2);

        // No unclosed BT remains
        let bt = re_content.operations.iter().filter(|o| o.operator == "BT").count();
        let et = re_content.operations.iter().filter(|o| o.operator == "ET").count();
        assert_eq!(bt, et);
    }

    #[test]
    fn extracts_and_preserves_inline_image_blocks() {
        let stream = b"q 1 0 0 1 0 0 cm BI /CS /RGB /BPC 8 /W 2 /H 1 ID \x01\x02\x03\x04\x05\x06 EI Q\n";
        let (clean, imgs) = extract_and_blank_inline_images(stream);
        assert_eq!(imgs.len(), 1);
        assert!(!has_inline_image_bytes(&clean));
        assert!(has_inline_image_bytes(&imgs[0].raw_block));
    }

    #[test]
    fn preserved_inline_image_survives_and_ignores_literal_text() {
        assert!(!has_inline_image_bytes(b"BT (BI foo ID bar) Tj ET\n"));
        assert!(!has_inline_image_bytes(b"% BI /W 1 ID abc EI\n"));
        assert!(!has_inline_image_bytes(b"BT (escaped \\( BI ID) Tj ET\n"));

        let inline_stream =
            b"q 1 0 0 1 0 0 cm BI /CS /RGB /BPC 8 /W 2 /H 1 ID \x01\x02\x03\x04\x05\x06 EI Q\n";
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let content_id = doc.add_object(Stream::new(Dictionary::new(), inline_stream.to_vec()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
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
        doc.save_to(&mut pdf_bytes).expect("save inline image pdf");

        let snap = capture_page_preservation_snapshot(
            &DocSource::InlineBytes(Arc::new(pdf_bytes.clone())),
            0,
        )
        .expect("capture snap")
        .expect("should detect inline image");
        assert_eq!(snap.inline_images.len(), 1);

        // Case 1: inline-only page where PDFium preserved BI..ID..EI
        let out_inline_only =
            apply_page_preservation_to_bytes(&pdf_bytes, &snap, &PreservationEdits::default())
                .expect("apply preservation inline only");
        let reloaded_only = Document::load_mem(&out_inline_only).expect("reload inline only");
        let p_only = *reloaded_only.get_pages().get(&1).expect("page 1");
        assert!(
            has_inline_image_bytes(&reloaded_only.get_page_content(p_only)),
            "Expected inline image to survive when PDFium preserves it"
        );

        // Case 2: inline image alongside a Type 3 block where PDFium also preserved BI..ID..EI
        let mut snap_with_t3 = snap;
        snap_with_t3.type3_blocks.push(PreservedType3Block {
            ordinal: 0,
            ctm: IDENTITY_MAT,
            tm: IDENTITY_MAT,
            eff_origin: (0.0, 0.0),
            font_key: b"R27".to_vec(),
            font_size: 12.0,
            color_ops: vec![],
            text_state_ops: vec![],
            show_op: Operation::new("Tj", vec![Object::string_literal("a")]),
            marked_content_ops: vec![],
            z_anchor: ZOrderAnchor::default(),
        });
        let out_both = apply_page_preservation_to_bytes(
            &pdf_bytes,
            &snap_with_t3,
            &PreservationEdits::default(),
        )
        .expect("apply preservation with type3");
        let reloaded_both = Document::load_mem(&out_both).expect("reload with type3");
        let p_both = *reloaded_both.get_pages().get(&1).expect("page 1");
        assert!(
            has_inline_image_bytes(&reloaded_both.get_page_content(p_both)),
            "Expected post-edit inline image to be re-injected alongside Type 3 block"
        );
    }

    #[test]
    fn type3_font_deep_clones_and_preserves_inherited_resources() {
        let char_proc_data = b"100 0 d0 0 0 50 50 re f".to_vec();

        // Source PDF with inherited /Resources containing /F1 and Type 3 /R27 -> indirect /CharProcs /a
        let mut src_doc = Document::with_version("1.5");
        let src_pages_id = src_doc.new_object_id();
        let glyph_stream_id =
            src_doc.add_object(Stream::new(Dictionary::new(), char_proc_data.clone()));
        let char_procs_id = src_doc.add_object(dictionary! {
            "a" => glyph_stream_id,
        });
        let t3_id = src_doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type3",
            "FontBBox" => vec![0.into(), 0.into(), 100.into(), 100.into()],
            "FontMatrix" => vec![1.into(), 0.into(), 0.into(), 1.into(), 0.into(), 0.into()],
            "CharProcs" => char_procs_id,
        });
        let src_f1_id = src_doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let src_content_id = src_doc.add_object(Stream::new(
            Dictionary::new(),
            b"BT 1 0 0 1 10 10 Tm /R27 12 Tf (a) Tj ET\n".to_vec(),
        ));
        let src_page_id = src_doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => src_pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Contents" => src_content_id,
        });
        src_doc.objects.insert(
            src_pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![src_page_id.into()],
                "Count" => 1,
                "Resources" => dictionary! {
                    "Font" => dictionary! {
                        "F1" => src_f1_id,
                        "R27" => t3_id,
                    }
                },
            }),
        );
        let src_catalog_id = src_doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => src_pages_id,
        });
        src_doc.trailer.set("Root", src_catalog_id);

        let mut src_bytes = Vec::new();
        src_doc.save_to(&mut src_bytes).expect("save src pdf");

        let snap = capture_page_preservation_snapshot(
            &DocSource::InlineBytes(Arc::new(src_bytes)),
            0,
        )
        .expect("capture t3 snap")
        .expect("expected t3 snapshot");
        assert!(snap.type3_fonts.contains_key(b"R27".as_slice()));

        // Post-edit PDF: Type 3 font and its CharProcs objects are completely gone;
        // page still inherits /Resources with /F1 from /Pages.
        let mut post_doc = Document::with_version("1.5");
        let post_pages_id = post_doc.new_object_id();
        let post_f1_id = post_doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let post_content_id = post_doc.add_object(Stream::new(
            Dictionary::new(),
            b"BT 1 0 0 1 10 20 Tm /F1 12 Tf (Edited) Tj ET\n".to_vec(),
        ));
        let post_page_id = post_doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => post_pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Contents" => post_content_id,
        });
        post_doc.objects.insert(
            post_pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![post_page_id.into()],
                "Count" => 1,
                "Resources" => dictionary! {
                    "Font" => dictionary! {
                        "F1" => post_f1_id,
                    }
                },
            }),
        );
        let post_catalog_id = post_doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => post_pages_id,
        });
        post_doc.trailer.set("Root", post_catalog_id);

        let mut post_bytes = Vec::new();
        post_doc.save_to(&mut post_bytes).expect("save post pdf");

        let preserved_bytes = apply_page_preservation_to_bytes(
            &post_bytes,
            &snap,
            &PreservationEdits::default(),
        )
        .expect("apply preservation");
        let reloaded = Document::load_mem(&preserved_bytes).expect("reload preserved pdf");
        let p_id = *reloaded.get_pages().get(&1).expect("page 1");
        let res = resolve_inherited_page_resources(&reloaded, p_id).expect("page resources");
        let fonts_obj = res.get(b"Font").expect("Font dict");
        let (_, Object::Dictionary(fonts_dict)) = reloaded.dereference(fonts_obj).expect("deref Font")
        else {
            panic!("Expected Font dictionary");
        };

        // Inherited /F1 must survive
        assert!(fonts_dict.has(b"F1"), "Inherited /F1 font must be preserved");
        // /R27 must resolve to a valid deep-cloned Type3 dict with intact /CharProcs /a stream
        let r27_ref = fonts_dict.get(b"R27").expect("/R27 entry");
        let (_, Object::Dictionary(r27_dict)) = reloaded.dereference(r27_ref).expect("deref /R27")
        else {
            panic!("Expected /R27 dictionary");
        };
        let subtype = r27_dict.get(b"Subtype").expect("Subtype");
        assert!(matches!(subtype, Object::Name(n) if n.as_slice() == b"Type3"));
        let cp_ref = r27_dict.get(b"CharProcs").expect("CharProcs");
        let (_, Object::Dictionary(cp_dict)) = reloaded.dereference(cp_ref).expect("deref CharProcs")
        else {
            panic!("Expected CharProcs dictionary");
        };
        let glyph_ref = cp_dict.get(b"a").expect("CharProcs /a");
        let (_, Object::Stream(glyph_stream)) =
            reloaded.dereference(glyph_ref).expect("deref glyph stream")
        else {
            panic!("Expected glyph stream");
        };
        assert_eq!(glyph_stream.content, char_proc_data);

        // Parent /Pages /Resources must remain untouched (no /R27 leaked onto parent)
        let page_parent = reloaded
            .get_dictionary(p_id)
            .unwrap()
            .get(b"Parent")
            .unwrap()
            .as_reference()
            .unwrap();
        let parent_res = reloaded
            .get_dictionary(page_parent)
            .unwrap()
            .get(b"Resources")
            .unwrap();
        let (_, Object::Dictionary(parent_res_dict)) = reloaded.dereference(parent_res).unwrap()
        else {
            panic!("Expected parent Resources dict");
        };
        let (_, Object::Dictionary(parent_fonts)) = reloaded
            .dereference(parent_res_dict.get(b"Font").unwrap())
            .unwrap()
        else {
            panic!("Expected parent Font dict");
        };
        assert!(
            !parent_fonts.has(b"R27"),
            "Parent /Pages /Resources should not be mutated"
        );
    }

    #[test]
    fn unclosed_bt_stub_preserves_trailing_q_do_and_path_ops() {
        let stream = b"q 0 0 0 rg BT 1 0 0 1 10 20 Tm /Im1 Do 0 0 50 50 re f Q\n";
        let decoded = Content::decode(stream).expect("decode");
        let stripped = strip_malformed_unclosed_bt_stubs(&decoded.operations);
        let ops: Vec<&str> = stripped.iter().map(|o| o.operator.as_str()).collect();
        assert!(ops.contains(&"Do"), "Expected /Im1 Do to survive: {ops:?}");
        assert!(ops.contains(&"re"), "Expected path re to survive: {ops:?}");
        assert!(ops.contains(&"f"), "Expected path f to survive: {ops:?}");
        assert_eq!(
            ops.iter().filter(|&&o| o == "q").count(),
            ops.iter().filter(|&&o| o == "Q").count(),
            "q/Q must stay balanced: {ops:?}"
        );
        assert!(
            !ops.contains(&"BT"),
            "Expected unclosed BT stub to be stripped: {ops:?}"
        );
    }

    #[test]
    fn inline_image_does_not_swallow_unrelated_bt_or_unbalanced_q() {
        // Case 1: unrelated BT..ET within 128 bytes between q..cm and BI..EI Q
        let stream1 = b"q 1 0 0 1 0 0 cm BT /F1 12 Tf (Keep) Tj ET BI /CS /RGB /BPC 8 /W 1 /H 1 ID \x01\x02\x03 EI Q\n";
        let (clean1, imgs1) = extract_and_blank_inline_images(stream1);
        assert_eq!(imgs1.len(), 1);
        assert!(!has_inline_image_bytes(&clean1));
        assert!(
            !imgs1[0].raw_block.windows(2).any(|w| w == b"BT"),
            "Inline image block must not swallow unrelated BT..ET"
        );
        let decoded1 = Content::decode(&clean1).expect("decode clean1");
        assert!(decoded1.operations.iter().any(|o| o.operator == "BT"));
        assert!(decoded1.operations.iter().any(|o| o.operator == "ET"));
        assert_eq!(
            decoded1.operations.iter().filter(|o| o.operator == "q").count(),
            decoded1.operations.iter().filter(|o| o.operator == "Q").count()
        );

        // Case 2: q..cm without matching trailing Q after EI
        let stream2 = b"q 1 0 0 1 10 20 cm BI /CS /RGB /BPC 8 /W 1 /H 1 ID \x01\x02\x03 EI 0 0 5 5 re f Q\n";
        let (clean2, imgs2) = extract_and_blank_inline_images(stream2);
        assert_eq!(imgs2.len(), 1);
        assert!(
            imgs2[0].raw_block.starts_with(b"BI"),
            "Must not capture wrapping q..cm without immediate trailing Q"
        );
        let decoded2 = Content::decode(&clean2).expect("decode clean2");
        assert_eq!(
            decoded2.operations.iter().filter(|o| o.operator == "q").count(),
            decoded2.operations.iter().filter(|o| o.operator == "Q").count()
        );
    }

    #[test]
    fn type3_graphics_state_scopes_tr_and_preserves_colorspace_ops() {
        let stream = b"\
q 3 Tr BT 1 0 0 1 10 700 Tm /F1 12 Tf (OCR) Tj ET Q\n\
q /CS1 cs 0.5 scn /CS2 CS 0.2 SCN BT 1 0 0 1 20 100 Tm /R27 14 Tf (B) Tj ET Q\n";
        let decoded = Content::decode(stream).expect("decode");
        let mut t3_keys = HashSet::new();
        t3_keys.insert(b"R27".to_vec());

        let blocks = extract_type3_blocks_from_ops(&decoded.operations, &t3_keys);
        assert_eq!(blocks.len(), 1);
        assert!(
            !blocks[0].text_state_ops.iter().any(|op| op.operator == "Tr"),
            "3 Tr from earlier q..Q must not leak into later Type 3 block: {:?}",
            blocks[0].text_state_ops
        );
        let color_names: Vec<&str> = blocks[0]
            .color_ops
            .iter()
            .map(|op| op.operator.as_str())
            .collect();
        assert_eq!(
            color_names,
            vec!["cs", "scn", "CS", "SCN"],
            "Expected cs/CS immediately before scn/SCN"
        );
    }

    #[test]
    fn preserves_tc_tw_with_non_unit_scale_and_resets_before_et() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let pre_stream = concat!(
            "q BT /F1 24 Tf 0.5 0 0 0.5 72 700 Tm 4 Tc 2 Tw (Scaled Track) Tj ET Q\n",
            "BT /F1 12 Tf 1 0 0 1 72 640 Tm (Plain Next) Tj ET\n",
        )
        .as_bytes()
        .to_vec();
        let content_id = doc.add_object(Stream::new(dictionary! {}, pre_stream));
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => font_id },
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

        let mut pre_bytes = Vec::new();
        doc.save_to(&mut pre_bytes).expect("save pre pdf");

        let snap = capture_page_preservation_snapshot(
            &DocSource::InlineBytes(Arc::new(pre_bytes)),
            0,
        )
        .expect("capture snap")
        .expect("should capture tracked block");
        assert_eq!(snap.tracked_text_blocks.len(), 1);
        assert!((snap.tracked_text_blocks[0].tc_pt - 2.0).abs() < 1e-4);
        assert!((snap.tracked_text_blocks[0].tw_pt - 1.0).abs() < 1e-4);

        // Simulate PDFium regenerating the stream without Tc/Tw and with a different Tm scale (0.25)
        let post_stream = concat!(
            "BT /F1 48 Tf 0.25 0 0 0.25 72 700 Tm (Scaled Track) Tj ET\n",
            "BT /F1 12 Tf 1 0 0 1 72 640 Tm (Plain Next) Tj ET\n",
        )
        .as_bytes()
        .to_vec();
        let post_content_id = doc.add_object(Stream::new(dictionary! {}, post_stream));
        doc.get_dictionary_mut(page_id)
            .unwrap()
            .set("Contents", Object::Reference(post_content_id));
        let mut post_bytes = Vec::new();
        doc.save_to(&mut post_bytes).expect("save post pdf");

        let preserved =
            apply_page_preservation_to_bytes(&post_bytes, &snap, &PreservationEdits::default())
                .expect("apply preservation");
        let reloaded = Document::load_mem(&preserved).expect("reload preserved pdf");
        let p_id = *reloaded.get_pages().get(&1).expect("page 1");
        let ops = Content::decode(&reloaded.get_page_content(p_id))
            .expect("decode preserved")
            .operations;

        let tc_vals: Vec<f64> = ops
            .iter()
            .filter(|op| op.operator == "Tc")
            .filter_map(|op| op.operands.first().and_then(obj_to_f64))
            .collect();
        let tw_vals: Vec<f64> = ops
            .iter()
            .filter(|op| op.operator == "Tw")
            .filter_map(|op| op.operands.first().and_then(obj_to_f64))
            .collect();
        assert_eq!(tc_vals.len(), 2, "Expected inject + reset Tc ops: {:?}", ops);
        assert!((tc_vals[0] - 8.0).abs() < 1e-4, "2.0 / 0.25 = 8.0 Tc");
        assert!((tc_vals[1] - 0.0).abs() < 1e-4, "Expected 0 Tc reset before ET");
        assert_eq!(tw_vals.len(), 2, "Expected inject + reset Tw ops: {:?}", ops);
        assert!((tw_vals[0] - 4.0).abs() < 1e-4, "1.0 / 0.25 = 4.0 Tw");
        assert!((tw_vals[1] - 0.0).abs() < 1e-4, "Expected 0 Tw reset before ET");

        // Verify 0 Tc and 0 Tw occur before the first ET
        let first_et = ops.iter().position(|op| op.operator == "ET").unwrap();
        assert!(ops[..first_et]
            .iter()
            .any(|op| op.operator == "Tc" && op.operands.first().and_then(obj_to_f64) == Some(0.0)));
        assert!(ops[..first_et]
            .iter()
            .any(|op| op.operator == "Tw" && op.operands.first().and_then(obj_to_f64) == Some(0.0)));
    }

    #[test]
    fn skips_untouched_tc_restore_when_post_tj_has_kerning_offsets() {
        let mut snap = PagePreservationSnapshot::empty(0);
        snap.tracked_text_blocks.push(PreservedTrackedTextBlock {
            ordinal: 0,
            eff_origin: (72.0, 700.0),
            tc_pt: 2.0,
            tw_pt: 0.0,
            ts_pt: 0.0,
            font_key: b"F1".to_vec(),
            text_fingerprint: b"He".to_vec(),
        });
        snap.tracked_text_blocks.push(PreservedTrackedTextBlock {
            ordinal: 1,
            eff_origin: (72.0, 660.0),
            tc_pt: 3.0,
            tw_pt: 0.0,
            ts_pt: 0.0,
            font_key: b"F1".to_vec(),
            text_fingerprint: b"Hello".to_vec(),
        });

        let post_stream = concat!(
            "BT /F1 12 Tf 1 0 0 1 72 700 Tm [(H) -167 (e)] TJ ET\n",
            "BT /F1 12 Tf 1 0 0 1 72 660 Tm [(Hello)] TJ ET\n",
        )
        .as_bytes();
        let ops = Content::decode(post_stream).expect("decode").operations;
        let (out_ops, injected) = inject_tracking_into_ops(ops, &snap, &PreservationEdits::default());
        assert!(injected);

        let tc_vals: Vec<f64> = out_ops
            .iter()
            .filter(|op| op.operator == "Tc")
            .filter_map(|op| op.operands.first().and_then(obj_to_f64))
            .collect();
        // Only the second block (no numeric TJ kerning offsets) should receive 3 Tc + 0 Tc reset.
        assert_eq!(tc_vals, vec![3.0, 0.0]);
    }

    #[test]
    fn preserves_user_space_tc_on_rotated_nonzero_cropbox_page() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let pre_stream = b"BT /F1 12 Tf 2 Tc 100 200 Td (Rotated) Tj ET\n".to_vec();
        let content_id = doc.add_object(Stream::new(dictionary! {}, pre_stream));
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => font_id },
        });
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "CropBox" => vec![50.into(), 100.into(), 550.into(), 700.into()],
            "Rotate" => 90,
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

        let mut pre_bytes = Vec::new();
        doc.save_to(&mut pre_bytes).expect("save rotated pre pdf");
        let snap = capture_page_preservation_snapshot(
            &DocSource::InlineBytes(Arc::new(pre_bytes)),
            0,
        )
        .expect("capture snap")
        .expect("should capture tracked block");
        assert_eq!(snap.tracked_text_blocks.len(), 1);
        assert_eq!(snap.tracked_text_blocks[0].eff_origin, (100.0, 200.0));

        // Regenerated stream omits Tc
        let post_content_id = doc.add_object(Stream::new(
            dictionary! {},
            b"BT /F1 12 Tf 1 0 0 1 100 200 Tm (Rotated) Tj ET\n".to_vec(),
        ));
        doc.get_dictionary_mut(page_id)
            .unwrap()
            .set("Contents", Object::Reference(post_content_id));
        let mut post_bytes = Vec::new();
        doc.save_to(&mut post_bytes).expect("save rotated post pdf");

        let preserved =
            apply_page_preservation_to_bytes(&post_bytes, &snap, &PreservationEdits::default())
                .expect("apply preservation");
        let reloaded = Document::load_mem(&preserved).expect("reload");
        let p_id = *reloaded.get_pages().get(&1).expect("page 1");
        let ops = Content::decode(&reloaded.get_page_content(p_id))
            .expect("decode")
            .operations;
        let tc_vals: Vec<f64> = ops
            .iter()
            .filter(|op| op.operator == "Tc")
            .filter_map(|op| op.operands.first().and_then(obj_to_f64))
            .collect();
        assert_eq!(tc_vals, vec![2.0, 0.0]);
    }

    #[test]
    fn preserves_ts_text_rise_with_non_unit_scale_and_resets_before_et() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        // 4 Ts with vertical Tm scale 0.5 => effective visual ts_pt = 2.0
        let pre_stream = concat!(
            "q BT /F1 24 Tf 0.5 0 0 0.5 72 700 Tm 4 Ts (Sup) Tj ET Q\n",
            "BT /F1 12 Tf 1 0 0 1 72 640 Tm (Plain Next) Tj ET\n",
        )
        .as_bytes()
        .to_vec();
        let content_id = doc.add_object(Stream::new(dictionary! {}, pre_stream));
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => font_id },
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

        let mut pre_bytes = Vec::new();
        doc.save_to(&mut pre_bytes).expect("save pre ts pdf");

        let snap = capture_page_preservation_snapshot(
            &DocSource::InlineBytes(Arc::new(pre_bytes)),
            0,
        )
        .expect("capture ts snap")
        .expect("should capture Ts block");
        assert_eq!(snap.tracked_text_blocks.len(), 1);
        assert!((snap.tracked_text_blocks[0].ts_pt - 2.0).abs() < 1e-4);

        // Regenerated stream omits Ts and changes vertical Tm scale to 0.25 => 2.0 / 0.25 = 8.0 Ts
        let post_stream = concat!(
            "BT /F1 48 Tf 0.25 0 0 0.25 72 700 Tm (Sup) Tj ET\n",
            "BT /F1 12 Tf 1 0 0 1 72 640 Tm (Plain Next) Tj ET\n",
        )
        .as_bytes()
        .to_vec();
        let post_content_id = doc.add_object(Stream::new(dictionary! {}, post_stream));
        doc.get_dictionary_mut(page_id)
            .unwrap()
            .set("Contents", Object::Reference(post_content_id));
        let mut post_bytes = Vec::new();
        doc.save_to(&mut post_bytes).expect("save post ts pdf");

        let preserved =
            apply_page_preservation_to_bytes(&post_bytes, &snap, &PreservationEdits::default())
                .expect("apply ts preservation");
        let reloaded = Document::load_mem(&preserved).expect("reload ts pdf");
        let p_id = *reloaded.get_pages().get(&1).expect("page 1");
        let ops = Content::decode(&reloaded.get_page_content(p_id))
            .expect("decode ts pdf")
            .operations;

        let ts_vals: Vec<f64> = ops
            .iter()
            .filter(|op| op.operator == "Ts")
            .filter_map(|op| op.operands.first().and_then(obj_to_f64))
            .collect();
        assert_eq!(ts_vals.len(), 2, "Expected inject + reset Ts ops: {ops:?}");
        assert!((ts_vals[0] - 8.0).abs() < 1e-4, "2.0 / 0.25 = 8.0 Ts");
        assert!((ts_vals[1] - 0.0).abs() < 1e-4, "Expected 0 Ts reset before ET");

        let first_et = ops.iter().position(|op| op.operator == "ET").unwrap();
        assert!(ops[..first_et]
            .iter()
            .any(|op| op.operator == "Ts" && op.operands.first().and_then(obj_to_f64) == Some(0.0)));
        assert!(
            ops[first_et + 1..].iter().all(|op| op.operator != "Ts"),
            "Ts must not leak into following text block"
        );

        // Typo fix via edited_origin_pairs on excluded raised run preserves Ts too
        let mut typo_edits = PreservationEdits::default();
        typo_edits.excluded_tracked_origins.push((72.0, 700.0));
        typo_edits.edited_origin_pairs.push(((72.0, 700.0), (74.0, 700.0)));
        let post_typo_stream = concat!(
            "BT /F1 48 Tf 0.25 0 0 0.25 74 700 Tm (Sub) Tj ET\n",
            "BT /F1 12 Tf 1 0 0 1 72 640 Tm (Plain Next) Tj ET\n",
        )
        .as_bytes()
        .to_vec();
        let post_typo_id = doc.add_object(Stream::new(dictionary! {}, post_typo_stream));
        doc.get_dictionary_mut(page_id)
            .unwrap()
            .set("Contents", Object::Reference(post_typo_id));
        let mut post_typo_bytes = Vec::new();
        doc.save_to(&mut post_typo_bytes).expect("save typo ts pdf");

        let preserved_typo =
            apply_page_preservation_to_bytes(&post_typo_bytes, &snap, &typo_edits)
                .expect("apply typo ts preservation");
        let reloaded_typo = Document::load_mem(&preserved_typo).expect("reload typo ts");
        let p_typo = *reloaded_typo.get_pages().get(&1).expect("page 1");
        let typo_ops = Content::decode(&reloaded_typo.get_page_content(p_typo))
            .expect("decode typo ts")
            .operations;
        let typo_ts: Vec<f64> = typo_ops
            .iter()
            .filter(|op| op.operator == "Ts")
            .filter_map(|op| op.operands.first().and_then(obj_to_f64))
            .collect();
        assert_eq!(typo_ts, vec![8.0, 0.0]);
    }

    #[test]
    fn preserves_sh_shading_resource_and_background_z_order() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let shading_id = doc.add_object(dictionary! {
            "ShadingType" => 2,
            "ColorSpace" => "DeviceRGB",
            "Coords" => vec![0.into(), 0.into(), 200.into(), 0.into()],
            "Function" => dictionary! {
                "FunctionType" => 2,
                "Domain" => vec![0.into(), 1.into()],
                "C0" => vec![1.into(), 0.into(), 0.into()],
                "C1" => vec![0.into(), 0.into(), 1.into()],
                "N" => 1,
            },
        });
        let pre_stream = concat!(
            "q 0 0 200 200 re W n /Sh1 sh Q\n",
            "BT /F1 12 Tf 1 0 0 1 72 700 Tm (Hello) Tj ET\n",
        )
        .as_bytes()
        .to_vec();
        let content_id = doc.add_object(Stream::new(dictionary! {}, pre_stream));
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => font_id },
            "Shading" => dictionary! { "Sh1" => shading_id },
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

        let mut pre_bytes = Vec::new();
        doc.save_to(&mut pre_bytes).expect("save pre sh pdf");

        let snap = capture_page_preservation_snapshot(
            &DocSource::InlineBytes(Arc::new(pre_bytes)),
            0,
        )
        .expect("capture sh snap")
        .expect("should capture shading");
        assert_eq!(snap.shading_blocks.len(), 1);
        assert!(snap.shading_resources.contains_key(b"Sh1".as_slice()));
        assert_eq!(snap.shading_blocks[0].clip_layers.len(), 1);
        assert_eq!(snap.shading_blocks[0].z_anchor.preceding_paint_count, 0);

        // Post-edit PDF drops both `/Sh1 sh` and `/Resources /Shading`
        let post_content_id = doc.add_object(Stream::new(
            dictionary! {},
            b"BT /F1 12 Tf 1 0 0 1 72 700 Tm (Hello) Tj ET\n".to_vec(),
        ));
        let post_res_id = doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => font_id },
        });
        {
            let pd = doc.get_dictionary_mut(page_id).unwrap();
            pd.set("Contents", Object::Reference(post_content_id));
            pd.set("Resources", Object::Reference(post_res_id));
        }
        let mut post_bytes = Vec::new();
        doc.save_to(&mut post_bytes).expect("save post sh pdf");

        let preserved =
            apply_page_preservation_to_bytes(&post_bytes, &snap, &PreservationEdits::default())
                .expect("apply sh preservation");
        let reloaded = Document::load_mem(&preserved).expect("reload sh pdf");
        let p_id = *reloaded.get_pages().get(&1).expect("page 1");

        // /Resources /Shading /Sh1 must be restored
        let res = resolve_inherited_page_resources(&reloaded, p_id).expect("resources");
        let (_, Object::Dictionary(sh_dict)) = reloaded
            .dereference(res.get(b"Shading").expect("Shading subdict"))
            .expect("deref Shading")
        else {
            panic!("Expected Shading dictionary");
        };
        assert!(sh_dict.has(b"Sh1"), "Expected /Sh1 to be restored");

        // `sh` (with clip path) must appear strictly BEFORE `BT`
        let ops = Content::decode(&reloaded.get_page_content(p_id))
            .expect("decode sh pdf")
            .operations;
        let sh_idx = ops
            .iter()
            .position(|o| o.operator == "sh")
            .expect("sh op present");
        let w_idx = ops
            .iter()
            .position(|o| o.operator == "W")
            .expect("clip W op present");
        let bt_idx = ops
            .iter()
            .position(|o| o.operator == "BT")
            .expect("BT op present");
        assert!(w_idx < sh_idx, "clip path must precede sh op: {ops:?}");
        assert!(sh_idx < bt_idx, "background sh must precede BT text: {ops:?}");
    }

    #[test]
    fn preserves_inline_image_background_z_order_and_bdc_emc_wrapper() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let ocg_id = doc.add_object(dictionary! {
            "Type" => "OCG",
            "Name" => "Background",
        });
        let pre_stream = b"/OC /MC0 BDC q 1 0 0 1 0 0 cm BI /CS /RGB /BPC 8 /W 1 /H 1 ID \x01\x02\x03 EI Q EMC\nBT /F1 12 Tf 1 0 0 1 72 700 Tm (Foreground) Tj ET\n".to_vec();
        let content_id = doc.add_object(Stream::new(dictionary! {}, pre_stream));
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => font_id },
            "Properties" => dictionary! { "MC0" => ocg_id },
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

        let mut pre_bytes = Vec::new();
        doc.save_to(&mut pre_bytes).expect("save pre inline ocg pdf");

        let snap = capture_page_preservation_snapshot(
            &DocSource::InlineBytes(Arc::new(pre_bytes)),
            0,
        )
        .expect("capture inline ocg snap")
        .expect("should capture inline image");
        assert_eq!(snap.inline_images.len(), 1);
        assert_eq!(snap.inline_images[0].marked_content_ops.len(), 1);
        assert_eq!(snap.inline_images[0].z_anchor.preceding_paint_count, 0);
        assert!(snap.properties_resources.contains_key(b"MC0".as_slice()));

        // Post-edit PDF drops both the inline image and /Resources /Properties
        let post_content_id = doc.add_object(Stream::new(
            dictionary! {},
            b"BT /F1 12 Tf 1 0 0 1 72 700 Tm (Foreground) Tj ET\n".to_vec(),
        ));
        let post_res_id = doc.add_object(dictionary! {
            "Font" => dictionary! { "F1" => font_id },
        });
        {
            let pd = doc.get_dictionary_mut(page_id).unwrap();
            pd.set("Contents", Object::Reference(post_content_id));
            pd.set("Resources", Object::Reference(post_res_id));
        }
        let mut post_bytes = Vec::new();
        doc.save_to(&mut post_bytes).expect("save post inline ocg pdf");

        let preserved =
            apply_page_preservation_to_bytes(&post_bytes, &snap, &PreservationEdits::default())
                .expect("apply inline ocg preservation");
        let reloaded = Document::load_mem(&preserved).expect("reload inline ocg pdf");
        let p_id = *reloaded.get_pages().get(&1).expect("page 1");
        let content_bytes = reloaded.get_page_content(p_id);

        assert!(
            has_inline_image_bytes(&content_bytes),
            "Inline image must be re-injected"
        );
        let bdc_pos = content_bytes
            .windows(3)
            .position(|w| w == b"BDC")
            .expect("BDC wrapper present");
        let bi_pos = content_bytes
            .windows(2)
            .position(|w| w == b"BI")
            .expect("BI inline image present");
        let emc_pos = content_bytes
            .windows(3)
            .position(|w| w == b"EMC")
            .expect("EMC wrapper present");
        let bt_pos = content_bytes
            .windows(2)
            .position(|w| w == b"BT")
            .expect("BT text present");
        assert!(bdc_pos < bi_pos && bi_pos < emc_pos && emc_pos < bt_pos);

        // /Resources /Properties /MC0 must be restored
        let res = resolve_inherited_page_resources(&reloaded, p_id).expect("resources");
        let (_, Object::Dictionary(props)) = reloaded
            .dereference(res.get(b"Properties").expect("Properties subdict"))
            .expect("deref Properties")
        else {
            panic!("Expected Properties dictionary");
        };
        assert!(props.has(b"MC0"), "Expected /MC0 to be restored");
    }

    #[test]
    fn prunes_orphaned_fxf_fonts_while_keeping_active_xobject_and_non_fxf_fonts() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let make_font = |d: &mut Document, base: &str| {
            d.add_object(dictionary! {
                "Type" => "Font",
                "Subtype" => "Type1",
                "BaseFont" => base,
            })
        };
        let f1_id = make_font(&mut doc, "Helvetica");
        let fxf1_id = make_font(&mut doc, "FXF-Orphan");
        let fxf2_id = make_font(&mut doc, "FXF-PageActive");
        let fxf3_id = make_font(&mut doc, "FXF-FormActive");
        let fxf4_id = make_font(&mut doc, "FXF-NestedFormActive");

        let nested_form_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Form",
                "BBox" => vec![0.into(), 0.into(), 100.into(), 100.into()],
            },
            b"BT /FXF4 10 Tf (Nested) Tj ET\n".to_vec(),
        ));
        let outer_form_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Form",
                "BBox" => vec![0.into(), 0.into(), 200.into(), 200.into()],
                "Resources" => dictionary! {
                    "XObject" => dictionary! { "FmNested" => nested_form_id },
                },
            },
            b"BT /FXF3 10 Tf (Form) Tj ET /FmNested Do\n".to_vec(),
        ));
        let content_id = doc.add_object(Stream::new(
            dictionary! {},
            b"BT /FXF2 12 Tf 1 0 0 1 72 700 Tm (Active) Tj ET /FmOuter Do\n".to_vec(),
        ));
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! {
                "F1" => f1_id,
                "FXF1" => fxf1_id,
                "FXF2" => fxf2_id,
                "FXF3" => fxf3_id,
                "FXF4" => fxf4_id,
            },
            "XObject" => dictionary! {
                "FmOuter" => outer_form_id,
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
        doc.save_to(&mut pdf_bytes).expect("save fxf pdf");

        let out_bytes = apply_page_preservation_to_bytes(
            &pdf_bytes,
            &PagePreservationSnapshot::empty(0),
            &PreservationEdits::default(),
        )
        .expect("prune fxf fonts");
        let reloaded = Document::load_mem(&out_bytes).expect("reload pruned pdf");
        let p_id = *reloaded.get_pages().get(&1).expect("page 1");
        let res = resolve_inherited_page_resources(&reloaded, p_id).expect("resources");
        let (_, Object::Dictionary(fonts)) = reloaded
            .dereference(res.get(b"Font").expect("Font dict"))
            .expect("deref Font")
        else {
            panic!("Expected Font dictionary");
        };

        assert!(!fonts.has(b"FXF1"), "Orphaned /FXF1 must be pruned");
        assert!(fonts.has(b"F1"), "Non-FXF /F1 must be kept");
        assert!(fonts.has(b"FXF2"), "Page-referenced /FXF2 must be kept");
        assert!(fonts.has(b"FXF3"), "Form XObject-referenced /FXF3 must be kept");
        assert!(
            fonts.has(b"FXF4"),
            "Nested Form XObject-referenced /FXF4 must be kept"
        );
    }
}
