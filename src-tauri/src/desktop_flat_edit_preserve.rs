use crate::desktop_render::DocSource;
use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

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
}

#[derive(Debug, Clone)]
pub(crate) struct PreservedInlineImage {
    pub raw_block: Vec<u8>,
}

#[derive(Debug, Clone)]
pub(crate) struct PreservedType3Font {
    pub root: Object,
    pub objects: HashMap<ObjectId, Object>,
}

#[derive(Debug, Clone)]
pub(crate) struct PagePreservationSnapshot {
    pub page_index: usize,
    pub type3_fonts: HashMap<Vec<u8>, PreservedType3Font>,
    pub type3_blocks: Vec<PreservedType3Block>,
    pub inline_images: Vec<PreservedInlineImage>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct PreservationEdits {
    pub deleted_type3_indices: HashSet<usize>,
    pub transformed_type3: HashMap<usize, [f64; 6]>,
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
    if !has_inline_image_bytes(bytes) {
        return (bytes.to_vec(), Vec::new());
    }

    let mut clean = bytes.to_vec();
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
        // Blank only the BI..EI portion in `clean` (leave wrapping q/Q balanced if present)
        let blank_start = if captured_q_wrap { block_start } else { bi_start };
        let blank_end = block_end;
        for b in &mut clean[blank_start..blank_end] {
            *b = b' ';
        }
        images.push(PreservedInlineImage { raw_block });
        i = block_end;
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

#[derive(Clone)]
struct GraphicsState {
    ctm: [f64; 6],
    fill_cs_op: Option<Operation>,
    stroke_cs_op: Option<Operation>,
    fill_color_op: Option<Operation>,
    stroke_color_op: Option<Operation>,
    gs_op: Option<Operation>,
    cur_font: Option<(Vec<u8>, f32)>,
    tl: f64,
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
            gs_op: None,
            cur_font: None,
            tl: 0.0,
            text_state_map: HashMap::new(),
        }
    }
}

pub(crate) fn extract_type3_blocks_from_ops(
    ops: &[Operation],
    type3_font_keys: &HashSet<Vec<u8>>,
) -> Vec<PreservedType3Block> {
    if type3_font_keys.is_empty() {
        return Vec::new();
    }

    let mut stack: Vec<GraphicsState> = Vec::new();
    let mut gs = GraphicsState::default();
    let mut in_bt = false;
    let mut tm = IDENTITY_MAT;
    let mut tlm = IDENTITY_MAT;
    let mut blocks = Vec::new();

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
            "gs" => gs.gs_op = Some(op.clone()),
            "Tf" => {
                if op.operands.len() >= 2 {
                    if let (Object::Name(fname), Some(fs)) =
                        (&op.operands[0], obj_to_f64(&op.operands[1]))
                    {
                        gs.cur_font = Some((fname.clone(), fs as f32));
                    }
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
            "TL" => {
                if let Some(v) = op.operands.first().and_then(obj_to_f64) {
                    gs.tl = v;
                }
            }
            "T*" if in_bt => {
                tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, 0.0, -gs.tl]);
                tm = tlm;
            }
            "Tc" | "Tw" | "Tz" | "Tr" | "Ts" => {
                gs.text_state_map.insert(op.operator.clone(), op.clone());
            }
            "Tj" | "TJ" | "'" | "\"" if in_bt => {
                if op.operator == "'" || op.operator == "\"" {
                    tlm = mul_affine(tlm, [1.0, 0.0, 0.0, 1.0, 0.0, -gs.tl]);
                    tm = tlm;
                }
                if let Some((ref fkey, fsize)) = gs.cur_font {
                    if type3_font_keys.contains(fkey) {
                        let eff = mul_affine(gs.ctm, tm);
                        let mut color_ops = Vec::new();
                        if let Some(ref gso) = gs.gs_op {
                            color_ops.push(gso.clone());
                        }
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
                        blocks.push(PreservedType3Block {
                            ordinal: blocks.len(),
                            ctm: gs.ctm,
                            tm,
                            eff_origin: (eff[4], eff[5]),
                            font_key: fkey.clone(),
                            font_size: fsize,
                            color_ops,
                            text_state_ops,
                            show_op: op.clone(),
                        });
                    }
                }
            }
            _ => {}
        }
    }

    blocks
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

/// Fast-exit pre-pass: returns `Ok(None)` immediately when the page has neither
/// any `/Subtype /Type3` font nor any inline `BI ... ID ... EI` image.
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

    if type3_fonts.is_empty() && !has_inline {
        return Ok(None);
    }

    let (clean_bytes, inline_images) = if has_inline {
        extract_and_blank_inline_images(&content_bytes)
    } else {
        (content_bytes, Vec::new())
    };

    let type3_blocks = if !type3_fonts.is_empty() {
        let type3_keys: HashSet<Vec<u8>> = type3_fonts.keys().cloned().collect();
        match Content::decode(&clean_bytes) {
            Ok(content) => extract_type3_blocks_from_ops(&content.operations, &type3_keys),
            Err(_) => Vec::new(),
        }
    } else {
        Vec::new()
    };

    if type3_blocks.is_empty() && inline_images.is_empty() {
        return Ok(None);
    }

    Ok(Some(PagePreservationSnapshot {
        page_index,
        type3_fonts,
        type3_blocks,
        inline_images,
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

fn mat_to_operands(mat: [f64; 6]) -> Vec<Object> {
    mat.into_iter().map(Object::Real).collect()
}

/// Re-injects preserved Type 3 `BT...ET` blocks (stripping broken PDFium stubs first)
/// and any dropped inline `BI...ID...EI` images back into the page content stream.
pub(crate) fn apply_page_preservation_to_bytes(
    pdf_bytes: &[u8],
    snapshot: &PagePreservationSnapshot,
    edits: &PreservationEdits,
) -> Result<Vec<u8>, String> {
    let mut doc = Document::load_mem(pdf_bytes)
        .map_err(|e| format!("lopdf load_mem failed during Type 3 preservation: {e}"))?;
    let page_num = u32::try_from(snapshot.page_index)
        .ok()
        .and_then(|i| i.checked_add(1))
        .ok_or_else(|| format!("Page index {} out of range", snapshot.page_index))?;
    let Some(&page_id) = doc.get_pages().get(&page_num) else {
        return Ok(pdf_bytes.to_vec());
    };

    let post_content_bytes = doc.get_page_content(page_id);
    let post_has_inline = has_inline_image_bytes(&post_content_bytes);
    if snapshot.type3_blocks.is_empty() && post_has_inline {
        return Ok(pdf_bytes.to_vec());
    }

    ensure_page_resources_have_type3_fonts(&mut doc, page_id, &snapshot.type3_fonts)?;

    let (clean_post, post_inline_images) = if post_has_inline {
        extract_and_blank_inline_images(&post_content_bytes)
    } else {
        (post_content_bytes.clone(), Vec::new())
    };

    let decoded = Content::decode(&clean_post)
        .map_err(|e| format!("Failed to decode post-edit content stream: {e}"))?;
    let mut final_ops = strip_malformed_unclosed_bt_stubs(&decoded.operations);

    for block in &snapshot.type3_blocks {
        if edits.deleted_type3_indices.contains(&block.ordinal) {
            continue;
        }
        let final_ctm = edits
            .transformed_type3
            .get(&block.ordinal)
            .map(|t| mul_affine(*t, block.ctm))
            .unwrap_or(block.ctm);

        final_ops.push(Operation::new("q", vec![]));
        final_ops.push(Operation::new("cm", mat_to_operands(final_ctm)));
        final_ops.extend(block.color_ops.iter().cloned());
        final_ops.push(Operation::new("BT", vec![]));
        final_ops.push(Operation::new("Tm", mat_to_operands(block.tm)));
        final_ops.push(Operation::new(
            "Tf",
            vec![
                Object::Name(block.font_key.clone()),
                Object::Real(block.font_size as f64),
            ],
        ));
        final_ops.extend(block.text_state_ops.iter().cloned());
        final_ops.push(block.show_op.clone());
        final_ops.push(Operation::new("ET", vec![]));
        final_ops.push(Operation::new("Q", vec![]));
    }

    let mut encoded = Content {
        operations: final_ops,
    }
    .encode()
    .map_err(|e| format!("Failed to encode preserved content stream: {e}"))?;

    let images_to_inject = if !post_inline_images.is_empty() {
        &post_inline_images
    } else {
        &snapshot.inline_images
    };
    for img in images_to_inject {
        encoded.push(b'\n');
        encoded.extend_from_slice(&img.raw_block);
    }

    let mut new_stream = Stream::new(Dictionary::new(), encoded);
    let _ = new_stream.compress();
    let new_stream_id = doc.add_object(new_stream);
    let page_dict = doc
        .get_dictionary_mut(page_id)
        .map_err(|e| format!("Failed to access page dict for Contents update: {e}"))?;
    page_dict.set("Contents", Object::Reference(new_stream_id));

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
            type3_blocks: blocks,
            inline_images: vec![],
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
}
