use crate::desktop_render::{DocSource, RenderEngineState};
use fast_image_resize::images::{Image, ImageRef};
use fast_image_resize::{FilterType as FirFilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use image::ImageFormat;
use jpeg_encoder::{ColorType, Encoder as JpegEncoder};
use lopdf::content::Content;
use lopdf::{Dictionary, Document, Object, ObjectId, Stream};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
#[cfg(debug_assertions)]
use std::time::Instant;
use tauri::State;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressOptions {
    pub level: String,
    pub grayscale: bool,
    pub remove_attachments: bool,
    pub original_size: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SizeBreakdown {
    pub images: u64,
    pub fonts: u64,
    pub content_streams: u64,
    pub attachments: u64,
    pub metadata: u64,
    pub other: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressResultMeta {
    pub original_size: u64,
    pub compressed_size: u64,
    pub max_input_ppi: f64,
    pub target_ppi: Option<u32>,
    pub jpeg_quality: Option<f64>,
    pub grayscale_applied: bool,
    pub images_evaluated: u32,
    pub images_compressed: u32,
    pub hez_project_bytes_removed: u64,
    pub metadata_removed: Vec<String>,
    pub attachments_count_before: u32,
    pub attachments_bytes_before: u64,
    pub attachments_removed_count: u32,
    pub attachments_removed_bytes: u64,
    pub size_breakdown: SizeBreakdown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CompressLevel {
    Lossless,
    Basic,
    Strong,
}

impl CompressLevel {
    fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "lossless" => Ok(Self::Lossless),
            "basic" => Ok(Self::Basic),
            "strong" => Ok(Self::Strong),
            other => Err(format!("Unsupported compression level: '{other}'")),
        }
    }

    fn thresholds(self) -> Option<(f64, u32, u8, f64)> {
        match self {
            Self::Lossless => None,
            Self::Basic => Some((190.0, 175, 82, 0.82)),
            Self::Strong => Some((150.0, 125, 70, 0.70)),
        }
    }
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

fn has_non_empty_acroform(doc: &Document) -> bool {
    let Ok(catalog) = doc.catalog() else {
        return false;
    };
    let Ok(acro_obj) = catalog.get(b"AcroForm") else {
        return false;
    };
    let Some(Object::Dictionary(acro_dict)) = resolve_object(doc, acro_obj) else {
        return false;
    };
    let Ok(fields_obj) = acro_dict.get(b"Fields") else {
        return false;
    };
    matches!(resolve_object(doc, fields_obj), Some(Object::Array(arr)) if !arr.is_empty())
}

fn pdf_bytes_to_string(bytes: &[u8]) -> String {
    if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        let utf16: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&utf16);
    }
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        let utf16: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&utf16);
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => bytes.iter().map(|&b| b as char).collect(),
    }
}

fn object_as_string(doc: &Document, obj: &Object) -> Option<String> {
    match resolve_object(doc, obj)? {
        Object::String(bytes, _) => Some(pdf_bytes_to_string(bytes)),
        Object::Name(bytes) => Some(String::from_utf8_lossy(bytes).into_owned()),
        _ => None,
    }
}

fn is_hez_attachment_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    lower.starts_with("hezpdf_")
        || lower.ends_with(".hez.json")
        || lower.contains("hez_project")
}

fn measure_filespec_bytes(doc: &Document, filespec_obj: &Object) -> u64 {
    let Some(fs_dict) = resolve_dict(doc, filespec_obj) else {
        return 0;
    };
    let Ok(ef_obj) = fs_dict.get(b"EF") else {
        return 0;
    };
    let Some(ef_dict) = resolve_dict(doc, ef_obj) else {
        return 0;
    };

    let mut seen_ids = HashSet::new();
    let mut total = 0u64;
    for key in [b"UF".as_slice(), b"F".as_slice()] {
        if let Ok(entry) = ef_dict.get(key) {
            if let Ok(id) = entry.as_reference() {
                if !seen_ids.insert(id) {
                    continue;
                }
            }
            if let Some(Object::Stream(stream)) = resolve_object(doc, entry) {
                total = total.saturating_add(stream.content.len() as u64);
            }
        }
    }
    total
}

fn extract_filespec_filename(doc: &Document, filespec_obj: &Object) -> Option<String> {
    let fs_dict = resolve_dict(doc, filespec_obj)?;
    if let Ok(uf) = fs_dict.get(b"UF") {
        if let Some(s) = object_as_string(doc, uf) {
            if !s.is_empty() {
                return Some(s);
            }
        }
    }
    if let Ok(f) = fs_dict.get(b"F") {
        if let Some(s) = object_as_string(doc, f) {
            if !s.is_empty() {
                return Some(s);
            }
        }
    }
    None
}

fn collect_name_tree_entries(
    doc: &Document,
    node_obj: &Object,
    out: &mut Vec<(Object, Object)>,
    visited: &mut HashSet<ObjectId>,
    depth: usize,
) {
    if depth > 32 {
        return;
    }
    if let Ok(id) = node_obj.as_reference() {
        if !visited.insert(id) {
            return;
        }
    }
    let Some(dict) = resolve_dict(doc, node_obj) else {
        return;
    };

    if let Ok(names_obj) = dict.get(b"Names") {
        if let Some(Object::Array(arr)) = resolve_object(doc, names_obj) {
            let mut i = 0;
            while i + 1 < arr.len() {
                out.push((arr[i].clone(), arr[i + 1].clone()));
                i += 2;
            }
        }
    }

    if let Ok(kids_obj) = dict.get(b"Kids") {
        if let Some(Object::Array(kids)) = resolve_object(doc, kids_obj) {
            for kid in kids {
                collect_name_tree_entries(doc, kid, out, visited, depth + 1);
            }
        }
    }
}

fn estimate_object_bytes(doc: &Document, obj: &Object, visited: &mut HashSet<ObjectId>, depth: usize) -> u64 {
    if depth > 16 {
        return 0;
    }
    match obj {
        Object::Reference(id) => {
            if !visited.insert(*id) {
                return 0;
            }
            if let Ok(target) = doc.get_object(*id) {
                estimate_object_bytes(doc, target, visited, depth + 1)
            } else {
                0
            }
        }
        Object::Stream(s) => s.content.len() as u64,
        Object::String(bytes, _) => bytes.len() as u64,
        Object::Name(bytes) => bytes.len() as u64 + 1,
        Object::Array(arr) => arr
            .iter()
            .map(|item| estimate_object_bytes(doc, item, visited, depth + 1))
            .sum(),
        Object::Dictionary(dict) => dict
            .iter()
            .map(|(k, v)| k.len() as u64 + 2 + estimate_object_bytes(doc, v, visited, depth + 1))
            .sum(),
        _ => 8,
    }
}

struct AttachmentCleanupStats {
    hez_project_bytes_removed: u64,
    attachments_count_before: u32,
    attachments_bytes_before: u64,
    attachments_removed_count: u32,
    attachments_removed_bytes: u64,
}

fn step1_strip_hez_and_attachments(
    doc: &mut Document,
    remove_attachments: bool,
) -> AttachmentCleanupStats {
    let mut stats = AttachmentCleanupStats {
        hez_project_bytes_removed: 0,
        attachments_count_before: 0,
        attachments_bytes_before: 0,
        attachments_removed_count: 0,
        attachments_removed_bytes: 0,
    };

    // 1a. Check Catalog /HezProject and /HezMetadata
    let catalog_id = doc
        .trailer
        .get(b"Root")
        .ok()
        .and_then(|o| o.as_reference().ok());

    if let Some(cat_id) = catalog_id {
        let mut hez_keys_to_remove: Vec<&'static [u8]> = Vec::new();
        if let Ok(cat_dict) = doc.get_dictionary(cat_id) {
            for &key in &[b"HezProject".as_slice(), b"HezMetadata".as_slice()] {
                if let Ok(val) = cat_dict.get(key) {
                    let mut visited = HashSet::new();
                    stats.hez_project_bytes_removed = stats
                        .hez_project_bytes_removed
                        .saturating_add(estimate_object_bytes(doc, val, &mut visited, 0));
                    hez_keys_to_remove.push(key);
                }
            }
        }
        if !hez_keys_to_remove.is_empty() {
            if let Ok(cat_dict) = doc.get_dictionary_mut(cat_id) {
                for key in hez_keys_to_remove {
                    cat_dict.remove(key);
                }
            }
        }
    }

    // 1b. Inspect /Names -> /EmbeddedFiles
    let Some(cat_id) = catalog_id else {
        return stats;
    };

    let names_obj_opt = doc
        .get_dictionary(cat_id)
        .ok()
        .and_then(|c| c.get(b"Names").ok().cloned());
    let Some(names_obj) = names_obj_opt else {
        return stats;
    };

    let names_ref_id = names_obj.as_reference().ok();
    let ef_root_opt = resolve_dict(doc, &names_obj)
        .and_then(|names_dict| names_dict.get(b"EmbeddedFiles").ok().cloned());

    let Some(ef_root) = ef_root_opt else {
        return stats;
    };

    let mut entries: Vec<(Object, Object)> = Vec::new();
    let mut visited = HashSet::new();
    collect_name_tree_entries(doc, &ef_root, &mut entries, &mut visited, 0);

    if entries.is_empty() {
        return stats;
    }

    let mut kept_entries: Vec<(Object, Object)> = Vec::with_capacity(entries.len());
    let mut any_removed = false;

    for (name_obj, filespec_obj) in entries {
        let key_name = object_as_string(doc, &name_obj).unwrap_or_default();
        let fs_name = extract_filespec_filename(doc, &filespec_obj).unwrap_or_default();
        let bytes = measure_filespec_bytes(doc, &filespec_obj);

        if is_hez_attachment_name(&key_name) || is_hez_attachment_name(&fs_name) {
            stats.hez_project_bytes_removed =
                stats.hez_project_bytes_removed.saturating_add(bytes);
            any_removed = true;
            continue;
        }

        stats.attachments_count_before = stats.attachments_count_before.saturating_add(1);
        stats.attachments_bytes_before = stats.attachments_bytes_before.saturating_add(bytes);

        if remove_attachments {
            stats.attachments_removed_count = stats.attachments_removed_count.saturating_add(1);
            stats.attachments_removed_bytes =
                stats.attachments_removed_bytes.saturating_add(bytes);
            any_removed = true;
        } else {
            kept_entries.push((name_obj, filespec_obj));
        }
    }

    if !any_removed {
        return stats;
    }

    if kept_entries.is_empty() {
        // Remove /EmbeddedFiles from /Names, and remove /Names from Catalog if empty
        let names_now_empty = if let Some(names_id) = names_ref_id {
            if let Ok(names_dict) = doc.get_dictionary_mut(names_id) {
                names_dict.remove(b"EmbeddedFiles");
                names_dict.is_empty()
            } else {
                false
            }
        } else if let Ok(cat_dict) = doc.get_dictionary_mut(cat_id) {
            if let Ok(Object::Dictionary(ref mut inline_names)) = cat_dict.get_mut(b"Names") {
                inline_names.remove(b"EmbeddedFiles");
                inline_names.is_empty()
            } else {
                false
            }
        } else {
            false
        };

        if names_now_empty {
            if let Ok(cat_dict) = doc.get_dictionary_mut(cat_id) {
                cat_dict.remove(b"Names");
            }
        }
    } else {
        // Rebuild a flat /Names array for /EmbeddedFiles
        let mut flat_arr = Vec::with_capacity(kept_entries.len() * 2);
        for (k, v) in kept_entries {
            flat_arr.push(k);
            flat_arr.push(v);
        }
        let mut new_ef_dict = Dictionary::new();
        new_ef_dict.set("Names", Object::Array(flat_arr));
        let new_ef_id = doc.add_object(Object::Dictionary(new_ef_dict));

        if let Some(names_id) = names_ref_id {
            if let Ok(names_dict) = doc.get_dictionary_mut(names_id) {
                names_dict.set("EmbeddedFiles", Object::Reference(new_ef_id));
            }
        } else if let Ok(cat_dict) = doc.get_dictionary_mut(cat_id) {
            if let Ok(Object::Dictionary(ref mut inline_names)) = cat_dict.get_mut(b"Names") {
                inline_names.set("EmbeddedFiles", Object::Reference(new_ef_id));
            }
        }
    }

    stats
}

fn step2_structural_cleanup(doc: &mut Document, level: CompressLevel) -> Vec<String> {
    let mut removed_labels: Vec<String> = Vec::new();
    let mut removed_thumbs = false;
    let mut removed_piece_info = false;

    let page_ids: Vec<ObjectId> = doc.get_pages().into_values().collect();
    for page_id in page_ids {
        if let Ok(page_dict) = doc.get_dictionary_mut(page_id) {
            if page_dict.remove(b"Thumb").is_some() {
                removed_thumbs = true;
            }
            if page_dict.remove(b"PieceInfo").is_some() {
                removed_piece_info = true;
            }
        }
    }

    if let Ok(catalog) = doc.catalog_mut() {
        if catalog.remove(b"PieceInfo").is_some() {
            removed_piece_info = true;
        }
    }

    if removed_thumbs {
        removed_labels.push("Page Thumbnails".to_string());
    }
    if removed_piece_info {
        removed_labels.push("Application PieceInfo".to_string());
    }

    if level == CompressLevel::Strong {
        if let Ok(catalog) = doc.catalog_mut() {
            if catalog.remove(b"Outlines").is_some() {
                removed_labels.push("Document Outlines".to_string());
            }
            if catalog.remove(b"StructTreeRoot").is_some() {
                removed_labels.push("Structure Tree".to_string());
            }
            if catalog.remove(b"MarkInfo").is_some() {
                removed_labels.push("MarkInfo".to_string());
            }
            if catalog.remove(b"Metadata").is_some() {
                removed_labels.push("XMP Metadata".to_string());
            }
        }
        if doc.trailer.remove(b"Info").is_some() {
            removed_labels.push("Document Info".to_string());
        }
    }

    removed_labels
}

fn get_icc_components(doc: &Document, cs_obj: &Object) -> Option<i64> {
    let resolved = resolve_object(doc, cs_obj)?;
    let Object::Array(arr) = resolved else {
        return None;
    };
    if arr.len() < 2 {
        return None;
    }
    if arr[0].as_name().ok() != Some(b"ICCBased") {
        return None;
    }
    let icc_stream = match resolve_object(doc, &arr[1])? {
        Object::Stream(s) => s,
        _ => return None,
    };
    icc_stream.dict.get(b"N").ok()?.as_i64().ok()
}

fn collect_icc_stream_ids_from_object(obj: &Object, out: &mut Vec<ObjectId>, depth: usize) {
    if depth > 24 {
        return;
    }
    match obj {
        Object::Array(arr) => {
            if arr.len() >= 2 && arr[0].as_name().ok() == Some(b"ICCBased") {
                if let Ok(id) = arr[1].as_reference() {
                    out.push(id);
                }
            }
            for item in arr {
                collect_icc_stream_ids_from_object(item, out, depth + 1);
            }
        }
        Object::Dictionary(dict) => {
            for (_, v) in dict.iter() {
                collect_icc_stream_ids_from_object(v, out, depth + 1);
            }
        }
        Object::Stream(stream) => {
            for (_, v) in stream.dict.iter() {
                collect_icc_stream_ids_from_object(v, out, depth + 1);
            }
        }
        _ => {}
    }
}

fn rewrite_references_in_object(
    obj: &mut Object,
    remap: &HashMap<ObjectId, ObjectId>,
    depth: usize,
) {
    if depth > 24 {
        return;
    }
    match obj {
        Object::Reference(id) => {
            if let Some(&canonical) = remap.get(id) {
                *id = canonical;
            }
        }
        Object::Array(arr) => {
            for item in arr.iter_mut() {
                rewrite_references_in_object(item, remap, depth + 1);
            }
        }
        Object::Dictionary(dict) => {
            for (_, v) in dict.iter_mut() {
                rewrite_references_in_object(v, remap, depth + 1);
            }
        }
        Object::Stream(stream) => {
            for (_, v) in stream.dict.iter_mut() {
                rewrite_references_in_object(v, remap, depth + 1);
            }
        }
        _ => {}
    }
}

fn step3_icc_profile_handling(doc: &mut Document, level: CompressLevel) {
    // On Basic and Strong, replace 1- and 3-component /ICCBased ColorSpaces on Image XObjects
    // with /DeviceGray or /DeviceRGB.
    if matches!(level, CompressLevel::Basic | CompressLevel::Strong) {
        let mut replacements: Vec<(ObjectId, &'static [u8])> = Vec::new();
        for (&obj_id, obj) in &doc.objects {
            let Object::Stream(stream) = obj else {
                continue;
            };
            if stream
                .dict
                .get(b"Subtype")
                .ok()
                .and_then(|o| o.as_name().ok())
                != Some(b"Image")
            {
                continue;
            }
            if let Ok(cs_obj) = stream.dict.get(b"ColorSpace") {
                match get_icc_components(doc, cs_obj) {
                    Some(1) => replacements.push((obj_id, b"DeviceGray")),
                    Some(3) => replacements.push((obj_id, b"DeviceRGB")),
                    _ => {}
                }
            }
        }
        for (obj_id, device_cs) in replacements {
            if let Some(Object::Stream(stream)) = doc.objects.get_mut(&obj_id) {
                stream
                    .dict
                    .set("ColorSpace", Object::Name(device_cs.to_vec()));
            }
        }
    }

    // On all levels, deduplicate identical /ICCBased stream objects by content bytes + /N
    let mut icc_ids: Vec<ObjectId> = Vec::new();
    for obj in doc.objects.values() {
        collect_icc_stream_ids_from_object(obj, &mut icc_ids, 0);
    }
    if icc_ids.is_empty() {
        return;
    }

    // Sort for deterministic canonical selection
    icc_ids.sort_unstable();
    icc_ids.dedup();

    let mut canonical_by_content: HashMap<(Option<i64>, Vec<u8>), ObjectId> = HashMap::new();
    let mut remap: HashMap<ObjectId, ObjectId> = HashMap::new();

    for id in icc_ids {
        let Some(Object::Stream(stream)) = doc.objects.get(&id) else {
            continue;
        };
        let n_val = stream.dict.get(b"N").ok().and_then(|o| o.as_i64().ok());
        let key = (n_val, stream.content.clone());
        if let Some(&canonical_id) = canonical_by_content.get(&key) {
            if canonical_id != id {
                remap.insert(id, canonical_id);
            }
        } else {
            canonical_by_content.insert(key, id);
        }
    }

    if !remap.is_empty() {
        for obj in doc.objects.values_mut() {
            rewrite_references_in_object(obj, &remap, 0);
        }
        for (_, v) in doc.trailer.iter_mut() {
            rewrite_references_in_object(v, &remap, 0);
        }
    }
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

fn obj_as_f64(obj: &Object) -> Option<f64> {
    match obj {
        Object::Real(r) => Some(*r as f64),
        Object::Integer(i) => Some(*i as f64),
        _ => None,
    }
}

fn resolve_inherited_page_resources(doc: &Document, page_id: ObjectId) -> Option<Dictionary> {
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
            if let Some(res_dict) = resolve_dict(doc, res_obj) {
                return Some(res_dict.clone());
            }
        }
        current = dict
            .get(b"Parent")
            .ok()
            .and_then(|p| p.as_reference().ok());
    }
    None
}

fn walk_content_stream_for_image_sizes(
    doc: &Document,
    content_bytes: &[u8],
    resources: &Dictionary,
    initial_ctm: [f64; 6],
    max_rendered_pts: &mut HashMap<ObjectId, (f64, f64)>,
    visited_forms: &mut HashSet<ObjectId>,
    depth: usize,
) {
    if depth > 16 || content_bytes.is_empty() {
        return;
    }
    let Ok(content) = Content::decode(content_bytes) else {
        return;
    };

    let xobjects_dict = resources
        .get(b"XObject")
        .ok()
        .and_then(|o| resolve_dict(doc, o));

    let mut ctm = initial_ctm;
    let mut stack: Vec<[f64; 6]> = Vec::with_capacity(16);

    for op in &content.operations {
        match op.operator.as_str() {
            "q" => {
                if stack.len() < 64 {
                    stack.push(ctm);
                }
            }
            "Q" => {
                if let Some(prev) = stack.pop() {
                    ctm = prev;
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
                        ctm = concat_matrix([a, b, c, d, e, f], ctm);
                    }
                }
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
                    Some(b"Image") => {
                        let pts_w = ctm[0].hypot(ctm[1]);
                        let pts_h = ctm[2].hypot(ctm[3]);
                        if pts_w.is_finite() && pts_h.is_finite() && pts_w > 0.0 && pts_h > 0.0 {
                            let entry = max_rendered_pts.entry(xobj_id).or_insert((0.0, 0.0));
                            if pts_w > entry.0 {
                                entry.0 = pts_w;
                            }
                            if pts_h > entry.1 {
                                entry.1 = pts_h;
                            }
                        }
                    }
                    Some(b"Form") => {
                        if !visited_forms.insert(xobj_id) {
                            continue;
                        }
                        let form_ctm = if let Ok(mat_obj) = stream.dict.get(b"Matrix") {
                            if let Some(Object::Array(arr)) = resolve_object(doc, mat_obj) {
                                if arr.len() == 6 {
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
                                        concat_matrix([a, b, c, d, e, f], ctm)
                                    } else {
                                        ctm
                                    }
                                } else {
                                    ctm
                                }
                            } else {
                                ctm
                            }
                        } else {
                            ctm
                        };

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

                        walk_content_stream_for_image_sizes(
                            doc,
                            &decoded_form,
                            &form_resources,
                            form_ctm,
                            max_rendered_pts,
                            visited_forms,
                            depth + 1,
                        );
                        visited_forms.remove(&xobj_id);
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
}

fn compute_image_rendered_sizes(doc: &Document) -> HashMap<ObjectId, (f64, f64)> {
    let mut max_rendered_pts: HashMap<ObjectId, (f64, f64)> = HashMap::new();
    let pages = doc.get_pages();

    for page_id in pages.into_values() {
        let Some(resources) = resolve_inherited_page_resources(doc, page_id) else {
            continue;
        };
        let content_bytes = doc.get_page_content(page_id);
        if content_bytes.is_empty() {
            continue;
        }
        let mut visited_forms = HashSet::new();
        walk_content_stream_for_image_sizes(
            doc,
            &content_bytes,
            &resources,
            [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            &mut max_rendered_pts,
            &mut visited_forms,
            0,
        );
    }

    max_rendered_pts
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ImageFilterKind {
    Raw,
    Flate,
    Dct,
}

#[derive(Debug, Clone, Copy)]
struct FlateDecodeParms {
    predictor: i64,
    colors: usize,
    columns: usize,
}

fn parse_supported_filter(doc: &Document, dict: &Dictionary) -> Option<ImageFilterKind> {
    let Ok(filter_obj) = dict.get(b"Filter") else {
        return Some(ImageFilterKind::Raw);
    };
    let resolved = resolve_object(doc, filter_obj)?;
    let filter_name = match resolved {
        Object::Name(n) => n.as_slice(),
        Object::Array(arr) => {
            if arr.is_empty() {
                return Some(ImageFilterKind::Raw);
            }
            if arr.len() != 1 {
                return None;
            }
            resolve_object(doc, &arr[0])?.as_name().ok()?
        }
        _ => return None,
    };

    match filter_name {
        b"DCTDecode" => Some(ImageFilterKind::Dct),
        b"FlateDecode" => Some(ImageFilterKind::Flate),
        _ => None,
    }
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
            match arr[0].as_name().ok()? {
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
        // TIFF horizontal differencing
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
        // PNG predictors: 1 filter byte + row_bytes per row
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

fn deflate_zlib(data: &[u8], level: u32) -> Result<Vec<u8>, String> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::new(level));
    encoder
        .write_all(data)
        .map_err(|e| format!("Zlib compression write failed: {e}"))?;
    encoder
        .finish()
        .map_err(|e| format!("Zlib compression finish failed: {e}"))
}

struct SmaskCandidate {
    obj_id: ObjectId,
    shared: bool,
    width: u32,
    height: u32,
    filter: ImageFilterKind,
    flate_parms: Option<FlateDecodeParms>,
    content: Vec<u8>,
}

struct ImageCandidate {
    obj_id: ObjectId,
    width: u32,
    height: u32,
    channels: usize,
    filter: ImageFilterKind,
    flate_parms: Option<FlateDecodeParms>,
    content: Vec<u8>,
    effective_ppi: f64,
    smask: Option<SmaskCandidate>,
}

struct ImageReplacement {
    obj_id: ObjectId,
    new_width: u32,
    new_height: u32,
    is_grayscale: bool,
    jpeg_bytes: Vec<u8>,
    smask_update: Option<(ObjectId, bool, Vec<u8>)>,
}

fn resize_raw_pixels(
    src: &[u8],
    src_w: u32,
    src_h: u32,
    dst_w: u32,
    dst_h: u32,
    channels: usize,
) -> Result<Vec<u8>, String> {
    let pixel_type = match channels {
        1 => PixelType::U8,
        3 => PixelType::U8x3,
        other => return Err(format!("Unsupported channel count for resize: {other}")),
    };
    let expected = (src_w as usize)
        .checked_mul(src_h as usize)
        .and_then(|px| px.checked_mul(channels))
        .ok_or_else(|| "Source image dimensions overflow".to_string())?;
    if src.len() < expected {
        return Err("Source pixel buffer shorter than expected".to_string());
    }
    let src_image = ImageRef::new(src_w, src_h, &src[..expected], pixel_type)
        .map_err(|e| format!("Failed to create source ImageRef: {e}"))?;
    let mut dst_image = Image::new(dst_w, dst_h, pixel_type);
    let mut resizer = Resizer::new();
    let options =
        ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FirFilterType::Bilinear));
    resizer
        .resize(&src_image, &mut dst_image, Some(&options))
        .map_err(|e| format!("SIMD resize failed: {e}"))?;
    Ok(dst_image.into_vec())
}

fn rgb_to_luma(rgb: &[u8]) -> Vec<u8> {
    let px_count = rgb.len() / 3;
    let mut out = Vec::with_capacity(px_count);
    for chunk in rgb.chunks_exact(3) {
        let r = chunk[0] as u32;
        let g = chunk[1] as u32;
        let b = chunk[2] as u32;
        out.push(((77 * r + 150 * g + 29 * b + 128) >> 8) as u8);
    }
    out
}

fn process_image_candidate(
    cand: &ImageCandidate,
    threshold_ppi: f64,
    target_ppi: u32,
    jpeg_quality: u8,
    force_grayscale: bool,
) -> Option<ImageReplacement> {
    let w = cand.width;
    let h = cand.height;
    if w == 0 || h == 0 || w > 32768 || h > 32768 {
        return None;
    }

    let mut target_w = w;
    let mut target_h = h;
    let mut did_downsample = false;

    if cand.effective_ppi > threshold_ppi {
        let scale = (target_ppi as f64 / cand.effective_ppi).min(1.0);
        let nw = ((w as f64 * scale).round() as u32).max(1);
        let nh = ((h as f64 * scale).round() as u32).max(1);
        if nw < w || nh < h {
            target_w = nw;
            target_h = nh;
            did_downsample = true;
        }
    }

    if target_w > u16::MAX as u32 || target_h > u16::MAX as u32 {
        return None;
    }

    let out_grayscale = force_grayscale || cand.channels == 1;
    let out_channels: usize = if out_grayscale { 1 } else { 3 };
    let was_color = cand.channels == 3;

    // Decode main image pixels and convert RGB -> 1-channel luma BEFORE resizing
    let (mut raw_pixels, mut cur_w, mut cur_h): (Vec<u8>, u32, u32) = match cand.filter {
        ImageFilterKind::Dct => {
            let dyn_img =
                image::load_from_memory_with_format(&cand.content, ImageFormat::Jpeg).ok()?;
            let dw = dyn_img.width();
            let dh = dyn_img.height();
            if dw == 0 || dh == 0 {
                return None;
            }
            if out_grayscale {
                (dyn_img.to_luma8().into_raw(), dw, dh)
            } else {
                (dyn_img.to_rgb8().into_raw(), dw, dh)
            }
        }
        ImageFilterKind::Flate => {
            let inflated = inflate_zlib(&cand.content).ok()?;
            let parms = cand.flate_parms?;
            let pixels = undo_predictor(inflated, parms, h as usize).ok()?;
            if cand.channels == 3 && out_grayscale {
                (rgb_to_luma(&pixels), w, h)
            } else {
                (pixels, w, h)
            }
        }
        ImageFilterKind::Raw => {
            let expected = (w as usize)
                .checked_mul(h as usize)?
                .checked_mul(cand.channels)?;
            if cand.content.len() < expected {
                return None;
            }
            let slice = &cand.content[..expected];
            if cand.channels == 3 && out_grayscale {
                (rgb_to_luma(slice), w, h)
            } else {
                (slice.to_vec(), w, h)
            }
        }
    };

    // If downsampling, check if paired SMask needs resizing too
    let mut smask_update: Option<(ObjectId, bool, Vec<u8>)> = None;
    let mut orig_smask_len = 0usize;

    if did_downsample {
        if let Some(ref smask) = cand.smask {
            let smask_pixels = match smask.filter {
                ImageFilterKind::Flate => {
                    let inflated = inflate_zlib(&smask.content).ok();
                    inflated.and_then(|inf| {
                        smask
                            .flate_parms
                            .and_then(|p| undo_predictor(inf, p, smask.height as usize).ok())
                    })
                }
                ImageFilterKind::Raw => {
                    let expected = (smask.width as usize).checked_mul(smask.height as usize)?;
                    if smask.content.len() >= expected {
                        Some(smask.content[..expected].to_vec())
                    } else {
                        None
                    }
                }
                ImageFilterKind::Dct => None,
            };

            if let Some(pixels) = smask_pixels {
                if let Ok(resized_smask) =
                    resize_raw_pixels(&pixels, smask.width, smask.height, target_w, target_h, 1)
                {
                    if let Ok(compressed_smask) = deflate_zlib(&resized_smask, 4) {
                        orig_smask_len = smask.content.len();
                        smask_update = Some((smask.obj_id, smask.shared, compressed_smask));
                    } else {
                        did_downsample = false;
                        target_w = cur_w;
                        target_h = cur_h;
                    }
                } else {
                    did_downsample = false;
                    target_w = cur_w;
                    target_h = cur_h;
                }
            } else {
                // Unsupported SMask: do not downsample main image
                did_downsample = false;
                target_w = cur_w;
                target_h = cur_h;
            }
        }
    }

    // Resize main image via SIMD fast_image_resize if still downsampling
    if did_downsample && (target_w != cur_w || target_h != cur_h) {
        raw_pixels =
            resize_raw_pixels(&raw_pixels, cur_w, cur_h, target_w, target_h, out_channels).ok()?;
        cur_w = target_w;
        cur_h = target_h;
    }

    if cur_w > u16::MAX as u32 || cur_h > u16::MAX as u32 {
        return None;
    }

    // Encode to JPEG via jpeg_encoder
    let mut jpeg_bytes = Vec::new();
    let encoder = JpegEncoder::new(&mut jpeg_bytes, jpeg_quality);
    let color_type = if out_grayscale {
        ColorType::Luma
    } else {
        ColorType::Rgb
    };
    if encoder
        .encode(&raw_pixels, cur_w as u16, cur_h as u16, color_type)
        .is_err()
        || jpeg_bytes.is_empty()
    {
        return None;
    }

    let orig_total = cand.content.len().saturating_add(orig_smask_len);
    let new_smask_len = smask_update.as_ref().map(|(_, _, b)| b.len()).unwrap_or(0);
    let new_total = jpeg_bytes.len().saturating_add(new_smask_len);

    // Only accept if smaller, or if grayscale conversion was explicitly requested on a color image
    if new_total >= orig_total && !(force_grayscale && was_color) {
        return None;
    }

    Some(ImageReplacement {
        obj_id: cand.obj_id,
        new_width: cur_w,
        new_height: cur_h,
        is_grayscale: out_grayscale,
        jpeg_bytes,
        smask_update,
    })
}

struct ImageStepStats {
    max_input_ppi: f64,
    images_evaluated: u32,
    images_compressed: u32,
}

fn step4_evaluate_and_compress_images(
    doc: &mut Document,
    level: CompressLevel,
    force_grayscale: bool,
) -> ImageStepStats {
    let Some((threshold_ppi, target_ppi, jpeg_quality, _)) = level.thresholds() else {
        return ImageStepStats {
            max_input_ppi: 0.0,
            images_evaluated: 0,
            images_compressed: 0,
        };
    };

    let max_rendered_pts = compute_image_rendered_sizes(doc);

    // Count references to /SMask and /Mask objects so we don't treat masks as standalone images
    let mut smask_ref_counts: HashMap<ObjectId, usize> = HashMap::new();
    let mut mask_ids: HashSet<ObjectId> = HashSet::new();
    for obj in doc.objects.values() {
        let Object::Stream(stream) = obj else {
            continue;
        };
        if stream
            .dict
            .get(b"Subtype")
            .ok()
            .and_then(|o| o.as_name().ok())
            != Some(b"Image")
        {
            continue;
        }
        if let Ok(smask_ref) = stream.dict.get(b"SMask").and_then(|o| o.as_reference()) {
            *smask_ref_counts.entry(smask_ref).or_insert(0) += 1;
            mask_ids.insert(smask_ref);
        }
        if let Ok(mask_ref) = stream.dict.get(b"Mask").and_then(|o| o.as_reference()) {
            mask_ids.insert(mask_ref);
        }
    }

    let mut candidates: Vec<ImageCandidate> = Vec::new();
    let mut max_input_ppi = 0.0f64;

    for (&obj_id, obj) in &doc.objects {
        if mask_ids.contains(&obj_id) {
            continue;
        }
        let Object::Stream(stream) = obj else {
            continue;
        };
        if stream
            .dict
            .get(b"Subtype")
            .ok()
            .and_then(|o| o.as_name().ok())
            != Some(b"Image")
        {
            continue;
        }
        // Skip image masks
        if matches!(stream.dict.get(b"ImageMask"), Ok(Object::Boolean(true))) {
            continue;
        }
        // Skip custom /Decode arrays
        if stream.dict.has(b"Decode") {
            continue;
        }
        // Require 8-bit per component
        let bpc = stream
            .dict
            .get(b"BitsPerComponent")
            .ok()
            .and_then(|o| o.as_i64().ok())
            .unwrap_or(8);
        if bpc != 8 {
            continue;
        }

        let Some(width) = stream
            .dict
            .get(b"Width")
            .ok()
            .and_then(|o| o.as_i64().ok())
            .filter(|&v| v > 0 && v <= 32768)
            .map(|v| v as u32)
        else {
            continue;
        };
        let Some(height) = stream
            .dict
            .get(b"Height")
            .ok()
            .and_then(|o| o.as_i64().ok())
            .filter(|&v| v > 0 && v <= 32768)
            .map(|v| v as u32)
        else {
            continue;
        };

        let Some(channels) = parse_supported_channels(doc, &stream.dict) else {
            continue;
        };
        let Some(filter) = parse_supported_filter(doc, &stream.dict) else {
            continue;
        };

        let flate_parms = if filter == ImageFilterKind::Flate {
            match parse_flate_decode_parms(doc, &stream.dict, channels, width as usize) {
                Some(p) => Some(p),
                None => continue,
            }
        } else {
            None
        };

        let effective_ppi = if let Some(&(pts_w, pts_h)) = max_rendered_pts.get(&obj_id) {
            if pts_w > 0.5 && pts_h > 0.5 {
                let ppi_x = (width as f64) / (pts_w / 72.0);
                let ppi_y = (height as f64) / (pts_h / 72.0);
                ppi_x.max(ppi_y)
            } else {
                0.0
            }
        } else {
            0.0
        };

        if effective_ppi > max_input_ppi {
            max_input_ppi = effective_ppi;
        }

        // Inspect paired /SMask if present
        let smask = if let Ok(smask_id) = stream.dict.get(b"SMask").and_then(|o| o.as_reference()) {
            if let Some(Object::Stream(sm_stream)) = doc.objects.get(&smask_id) {
                let sm_bpc = sm_stream
                    .dict
                    .get(b"BitsPerComponent")
                    .ok()
                    .and_then(|o| o.as_i64().ok())
                    .unwrap_or(8);
                let sm_w = sm_stream
                    .dict
                    .get(b"Width")
                    .ok()
                    .and_then(|o| o.as_i64().ok())
                    .filter(|&v| v > 0 && v <= 32768)
                    .map(|v| v as u32);
                let sm_h = sm_stream
                    .dict
                    .get(b"Height")
                    .ok()
                    .and_then(|o| o.as_i64().ok())
                    .filter(|&v| v > 0 && v <= 32768)
                    .map(|v| v as u32);
                let sm_filter = parse_supported_filter(doc, &sm_stream.dict);
                let shared = smask_ref_counts.get(&smask_id).copied().unwrap_or(0) > 1;

                match (sm_bpc, sm_w, sm_h, sm_filter) {
                    (8, Some(sw), Some(sh), Some(sf))
                        if matches!(sf, ImageFilterKind::Flate | ImageFilterKind::Raw) =>
                    {
                        let sm_parms = if sf == ImageFilterKind::Flate {
                            parse_flate_decode_parms(doc, &sm_stream.dict, 1, sw as usize)
                        } else {
                            None
                        };
                        if sf == ImageFilterKind::Flate && sm_parms.is_none() {
                            // Keep a sentinel with Dct filter so downsampling is blocked
                            Some(SmaskCandidate {
                                obj_id: smask_id,
                                shared,
                                width: sw,
                                height: sh,
                                filter: ImageFilterKind::Dct,
                                flate_parms: None,
                                content: Vec::new(),
                            })
                        } else {
                            Some(SmaskCandidate {
                                obj_id: smask_id,
                                shared,
                                width: sw,
                                height: sh,
                                filter: sf,
                                flate_parms: sm_parms,
                                content: sm_stream.content.clone(),
                            })
                        }
                    }
                    _ => Some(SmaskCandidate {
                        obj_id: smask_id,
                        shared,
                        width: 0,
                        height: 0,
                        filter: ImageFilterKind::Dct,
                        flate_parms: None,
                        content: Vec::new(),
                    }),
                }
            } else {
                None
            }
        } else {
            None
        };

        candidates.push(ImageCandidate {
            obj_id,
            width,
            height,
            channels,
            filter,
            flate_parms,
            content: stream.content.clone(),
            effective_ppi,
            smask,
        });
    }

    let images_evaluated = candidates.len() as u32;
    if candidates.is_empty() {
        return ImageStepStats {
            max_input_ppi,
            images_evaluated: 0,
            images_compressed: 0,
        };
    }

    // Sort largest images first (LPT scheduling) so dynamic work-stealing doesn't tail-stall
    candidates.sort_unstable_by(|a, b| {
        let area_a = (a.width as u64).saturating_mul(a.height as u64);
        let area_b = (b.width as u64).saturating_mul(b.height as u64);
        area_b.cmp(&area_a)
    });

    let max_threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .min(candidates.len())
        .max(1);

    let next_idx = AtomicUsize::new(0);
    let mut results: Vec<Option<ImageReplacement>> = std::thread::scope(|s| {
        let mut handles = Vec::with_capacity(max_threads);
        for _ in 0..max_threads {
            let candidates_ref = &candidates;
            let next_idx_ref = &next_idx;
            handles.push(s.spawn(move || {
                let mut local_out: Vec<Option<ImageReplacement>> = Vec::new();
                loop {
                    let idx = next_idx_ref.fetch_add(1, Ordering::Relaxed);
                    if idx >= candidates_ref.len() {
                        break;
                    }
                    let res = process_image_candidate(
                        &candidates_ref[idx],
                        threshold_ppi,
                        target_ppi,
                        jpeg_quality,
                        force_grayscale,
                    );
                    if res.is_some() {
                        local_out.push(res);
                    }
                }
                local_out
            }));
        }

        let mut all = Vec::new();
        for h in handles {
            if let Ok(part) = h.join() {
                all.extend(part);
            }
        }
        all
    });

    let mut images_compressed = 0u32;
    for repl in results.drain(..).flatten() {
        let new_smask_id_override = if let Some((smask_id, shared, new_smask_bytes)) = repl.smask_update {
            if shared {
                let mut sm_dict = Dictionary::new();
                sm_dict.set("Type", Object::Name(b"XObject".to_vec()));
                sm_dict.set("Subtype", Object::Name(b"Image".to_vec()));
                sm_dict.set("Width", Object::Integer(repl.new_width as i64));
                sm_dict.set("Height", Object::Integer(repl.new_height as i64));
                sm_dict.set("ColorSpace", Object::Name(b"DeviceGray".to_vec()));
                sm_dict.set("BitsPerComponent", Object::Integer(8));
                sm_dict.set("Filter", Object::Name(b"FlateDecode".to_vec()));
                sm_dict.set("Length", Object::Integer(new_smask_bytes.len() as i64));
                let new_id = doc.add_object(Object::Stream(Stream::new(sm_dict, new_smask_bytes)));
                Some(new_id)
            } else {
                if let Some(Object::Stream(sm_stream)) = doc.objects.get_mut(&smask_id) {
                    sm_stream.dict.set("Width", Object::Integer(repl.new_width as i64));
                    sm_stream.dict.set("Height", Object::Integer(repl.new_height as i64));
                    sm_stream
                        .dict
                        .set("ColorSpace", Object::Name(b"DeviceGray".to_vec()));
                    sm_stream.dict.set("BitsPerComponent", Object::Integer(8));
                    sm_stream
                        .dict
                        .set("Filter", Object::Name(b"FlateDecode".to_vec()));
                    sm_stream.dict.remove(b"DecodeParms");
                    sm_stream
                        .dict
                        .set("Length", Object::Integer(new_smask_bytes.len() as i64));
                    sm_stream.content = new_smask_bytes;
                }
                None
            }
        } else {
            None
        };

        if let Some(Object::Stream(stream)) = doc.objects.get_mut(&repl.obj_id) {
            stream
                .dict
                .set("Width", Object::Integer(repl.new_width as i64));
            stream
                .dict
                .set("Height", Object::Integer(repl.new_height as i64));
            stream.dict.set(
                "ColorSpace",
                Object::Name(if repl.is_grayscale {
                    b"DeviceGray".to_vec()
                } else {
                    b"DeviceRGB".to_vec()
                }),
            );
            stream.dict.set("BitsPerComponent", Object::Integer(8));
            stream
                .dict
                .set("Filter", Object::Name(b"DCTDecode".to_vec()));
            stream.dict.remove(b"DecodeParms");
            if let Some(new_smask_id) = new_smask_id_override {
                stream.dict.set("SMask", Object::Reference(new_smask_id));
            }
            stream
                .dict
                .set("Length", Object::Integer(repl.jpeg_bytes.len() as i64));
            stream.content = repl.jpeg_bytes;
            images_compressed = images_compressed.saturating_add(1);
        }
    }

    ImageStepStats {
        max_input_ppi,
        images_evaluated,
        images_compressed,
    }
}

fn compute_size_breakdown(doc: &Document) -> SizeBreakdown {
    let mut content_stream_ids: HashSet<ObjectId> = HashSet::new();
    for page_id in doc.get_pages().into_values() {
        if let Ok(page_dict) = doc.get_dictionary(page_id) {
            if let Ok(contents_obj) = page_dict.get(b"Contents") {
                match contents_obj {
                    Object::Reference(id) => {
                        content_stream_ids.insert(*id);
                    }
                    Object::Array(arr) => {
                        for item in arr {
                            if let Ok(id) = item.as_reference() {
                                content_stream_ids.insert(id);
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    let mut font_related_ids: HashSet<ObjectId> = HashSet::new();
    let mut metadata_ids: HashSet<ObjectId> = HashSet::new();
    let mut attachment_ids: HashSet<ObjectId> = HashSet::new();

    if let Ok(info_id) = doc.trailer.get(b"Info").and_then(|o| o.as_reference()) {
        metadata_ids.insert(info_id);
    }
    if let Ok(catalog) = doc.catalog() {
        if let Ok(meta_id) = catalog.get(b"Metadata").and_then(|o| o.as_reference()) {
            metadata_ids.insert(meta_id);
        }
        if let Ok(names_obj) = catalog.get(b"Names") {
            if let Some(names_dict) = resolve_dict(doc, names_obj) {
                if let Ok(ef_root) = names_dict.get(b"EmbeddedFiles") {
                    let mut entries = Vec::new();
                    let mut visited = HashSet::new();
                    collect_name_tree_entries(doc, ef_root, &mut entries, &mut visited, 0);
                    for (_, fs_obj) in entries {
                        if let Ok(fs_id) = fs_obj.as_reference() {
                            attachment_ids.insert(fs_id);
                        }
                        if let Some(fs_dict) = resolve_dict(doc, &fs_obj) {
                            if let Ok(ef_obj) = fs_dict.get(b"EF") {
                                if let Some(ef_dict) = resolve_dict(doc, ef_obj) {
                                    for key in [b"UF".as_slice(), b"F".as_slice()] {
                                        if let Ok(stream_id) =
                                            ef_dict.get(key).and_then(|o| o.as_reference())
                                        {
                                            attachment_ids.insert(stream_id);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    for (&obj_id, obj) in &doc.objects {
        let dict = match obj {
            Object::Dictionary(d) => d,
            Object::Stream(s) => &s.dict,
            _ => continue,
        };
        let obj_type = dict.get(b"Type").ok().and_then(|o| o.as_name().ok());
        let obj_subtype = dict.get(b"Subtype").ok().and_then(|o| o.as_name().ok());
        if matches!(obj, Object::Stream(_)) && obj_subtype == Some(b"Form") {
            content_stream_ids.insert(obj_id);
        }
        match obj_type {
            Some(b"Font") => {
                font_related_ids.insert(obj_id);
                for key in [
                    b"FontDescriptor".as_slice(),
                    b"ToUnicode".as_slice(),
                    b"Encoding".as_slice(),
                ] {
                    if let Ok(ref_id) = dict.get(key).and_then(|o| o.as_reference()) {
                        font_related_ids.insert(ref_id);
                    }
                }
            }
            Some(b"FontDescriptor") => {
                font_related_ids.insert(obj_id);
                for key in [
                    b"FontFile".as_slice(),
                    b"FontFile2".as_slice(),
                    b"FontFile3".as_slice(),
                ] {
                    if let Ok(ref_id) = dict.get(key).and_then(|o| o.as_reference()) {
                        font_related_ids.insert(ref_id);
                    }
                }
            }
            Some(b"EmbeddedFile") => {
                attachment_ids.insert(obj_id);
            }
            Some(b"Metadata") => {
                metadata_ids.insert(obj_id);
            }
            _ => {}
        }
    }

    let mut breakdown = SizeBreakdown::default();

    for (&obj_id, obj) in &doc.objects {
        let bytes = match obj {
            Object::Stream(s) => s.content.len() as u64,
            Object::String(b, _) => b.len() as u64,
            Object::Dictionary(d) => (d.len() as u64) * 24,
            Object::Array(a) => (a.len() as u64) * 12,
            _ => 8,
        };

        let is_image = matches!(
            obj,
            Object::Stream(s)
                if s.dict.get(b"Subtype").ok().and_then(|o| o.as_name().ok()) == Some(b"Image")
        );

        if is_image {
            breakdown.images = breakdown.images.saturating_add(bytes);
        } else if attachment_ids.contains(&obj_id) {
            breakdown.attachments = breakdown.attachments.saturating_add(bytes);
        } else if font_related_ids.contains(&obj_id) {
            breakdown.fonts = breakdown.fonts.saturating_add(bytes);
        } else if content_stream_ids.contains(&obj_id) {
            breakdown.content_streams = breakdown.content_streams.saturating_add(bytes);
        } else if metadata_ids.contains(&obj_id) {
            breakdown.metadata = breakdown.metadata.saturating_add(bytes);
        } else {
            breakdown.other = breakdown.other.saturating_add(bytes);
        }
    }

    breakdown
}

struct CompressStageTimings {
    imgs_ms: u128,
    save_ms: u128,
}

fn compress_lopdf_document_inner(
    mut doc: Document,
    opts: CompressOptions,
    fallback_original_size: u64,
) -> Result<(Vec<u8>, CompressResultMeta, CompressStageTimings), String> {
    if doc.is_encrypted() {
        return Err("encrypted-pdf".to_string());
    }
    if has_non_empty_acroform(&doc) {
        return Err("has-acroform".to_string());
    }

    let level = CompressLevel::parse(&opts.level)?;
    let (target_ppi, jpeg_quality) = match level.thresholds() {
        Some((_, t_ppi, _, q_f64)) => (Some(t_ppi), Some(q_f64)),
        None => (None, None),
    };

    // Step 1: Strip .hez project data & inspect/remove attachments
    let att_stats = step1_strip_hez_and_attachments(&mut doc, opts.remove_attachments);

    // Step 2: Structural cleanup
    let metadata_removed = step2_structural_cleanup(&mut doc, level);

    // Step 3: ICC profile handling
    step3_icc_profile_handling(&mut doc, level);

    // Step 4: SMask-aware image evaluation & downsampling (Basic & Strong only)
    #[cfg(debug_assertions)]
    let imgs_start = Instant::now();
    let img_stats = step4_evaluate_and_compress_images(&mut doc, level, opts.grayscale);
    #[cfg(debug_assertions)]
    let imgs_ms = imgs_start.elapsed().as_millis();
    #[cfg(not(debug_assertions))]
    let imgs_ms = 0u128;

    // Step 5: Prune, compress streams, tally sizeBreakdown BEFORE save_modern, then pack
    #[cfg(debug_assertions)]
    let save_start = Instant::now();
    doc.prune_objects();
    doc.compress();

    let size_breakdown = compute_size_breakdown(&doc);

    let mut out = Vec::new();
    if doc.save_modern(&mut out).is_err() {
        out.clear();
        doc.save_to(&mut out)
            .map_err(|e| format!("Failed to serialize compressed PDF: {e}"))?;
    }
    #[cfg(debug_assertions)]
    let save_ms = save_start.elapsed().as_millis();
    #[cfg(not(debug_assertions))]
    let save_ms = 0u128;

    let original_size = opts.original_size.unwrap_or(fallback_original_size);
    let compressed_size = out.len() as u64;

    let meta = CompressResultMeta {
        original_size,
        compressed_size,
        max_input_ppi: img_stats.max_input_ppi.round(),
        target_ppi,
        jpeg_quality,
        grayscale_applied: opts.grayscale && level != CompressLevel::Lossless,
        images_evaluated: img_stats.images_evaluated,
        images_compressed: img_stats.images_compressed,
        hez_project_bytes_removed: att_stats.hez_project_bytes_removed,
        metadata_removed,
        attachments_count_before: att_stats.attachments_count_before,
        attachments_bytes_before: att_stats.attachments_bytes_before,
        attachments_removed_count: att_stats.attachments_removed_count,
        attachments_removed_bytes: att_stats.attachments_removed_bytes,
        size_breakdown,
    };

    Ok((out, meta, CompressStageTimings { imgs_ms, save_ms }))
}

#[allow(dead_code)]
pub fn compress_lopdf_document(
    doc: Document,
    opts: CompressOptions,
    fallback_original_size: u64,
) -> Result<(Vec<u8>, CompressResultMeta), String> {
    let (out, meta, _) = compress_lopdf_document_inner(doc, opts, fallback_original_size)?;
    Ok((out, meta))
}

fn frame_compress_response(
    meta: &CompressResultMeta,
    pdf_bytes: Vec<u8>,
) -> Result<tauri::ipc::Response, String> {
    let meta_json = serde_json::to_vec(meta)
        .map_err(|e| format!("Failed to serialize compression metadata: {e}"))?;
    let json_len = u32::try_from(meta_json.len())
        .map_err(|_| "Compression metadata JSON exceeds u32 length".to_string())?;

    let mut framed = Vec::with_capacity(4 + meta_json.len() + pdf_bytes.len());
    framed.extend_from_slice(&json_len.to_le_bytes());
    framed.extend_from_slice(&meta_json);
    framed.extend_from_slice(&pdf_bytes);

    Ok(tauri::ipc::Response::new(framed))
}

fn load_lopdf_and_size_from_source(source: &DocSource) -> Result<(Document, u64), String> {
    match source {
        DocSource::Path(path) | DocSource::TempFile(path) => {
            let file_size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
            let doc = Document::load(path)
                .map_err(|e| format!("Failed to load PDF from '{}': {e}", path.display()))?;
            Ok((doc, file_size))
        }
        DocSource::InlineBytes(bytes) => {
            let size = bytes.len() as u64;
            let doc = Document::load_mem(bytes)
                .map_err(|e| format!("Failed to load PDF from memory: {e}"))?;
            Ok((doc, size))
        }
    }
}

fn parse_bool_header(request: &tauri::ipc::Request<'_>, name: &str) -> bool {
    request
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(|s| {
            let trimmed = s.trim();
            trimmed.eq_ignore_ascii_case("true") || trimmed == "1"
        })
        .unwrap_or(false)
}

#[tauri::command]
pub async fn desktop_compress_pdf_doc(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    level: String,
    grayscale: bool,
    remove_attachments: bool,
    original_size: Option<u64>,
) -> Result<tauri::ipc::Response, String> {
    #[cfg(debug_assertions)]
    let start = Instant::now();

    let source = state.get_doc_source(&doc_key)?;
    let opts = CompressOptions {
        level: level.clone(),
        grayscale,
        remove_attachments,
        original_size,
    };

    let (pdf_bytes, meta, load_ms, timings) = tauri::async_runtime::spawn_blocking(move || {
        #[cfg(debug_assertions)]
        let load_start = Instant::now();
        let (doc, fallback_size) = load_lopdf_and_size_from_source(&source)?;
        #[cfg(debug_assertions)]
        let load_ms = load_start.elapsed().as_millis();
        #[cfg(not(debug_assertions))]
        let load_ms = 0u128;

        let (out, meta, timings) = compress_lopdf_document_inner(doc, opts, fallback_size)?;
        Ok::<_, String>((out, meta, load_ms, timings))
    })
    .await
    .map_err(|e| format!("Failed to join compress_pdf_doc task: {e}"))??;

    #[cfg(debug_assertions)]
    eprintln!(
        "[HezPDF][Compress] doc level={} orig={:.2}MB -> out={:.2}MB ({}/{} imgs) total={}ms (load={}ms imgs={}ms save={}ms)",
        level,
        meta.original_size as f64 / (1024.0 * 1024.0),
        meta.compressed_size as f64 / (1024.0 * 1024.0),
        meta.images_compressed,
        meta.images_evaluated,
        start.elapsed().as_millis(),
        load_ms,
        timings.imgs_ms,
        timings.save_ms,
    );
    #[cfg(not(debug_assertions))]
    let _ = (load_ms, timings.imgs_ms, timings.save_ms);

    frame_compress_response(&meta, pdf_bytes)
}

#[tauri::command]
pub async fn desktop_compress_pdf_bytes(
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    #[cfg(debug_assertions)]
    let start = Instant::now();

    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(data) => data.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("Expected raw binary body for desktop_compress_pdf_bytes".to_string());
        }
    };

    let level = request
        .headers()
        .get("x-compress-level")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "basic".to_string());

    let grayscale = parse_bool_header(&request, "x-grayscale");
    let remove_attachments = parse_bool_header(&request, "x-remove-attachments");
    let original_size = request
        .headers()
        .get("x-original-size")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok());

    let opts = CompressOptions {
        level: level.clone(),
        grayscale,
        remove_attachments,
        original_size,
    };

    let fallback_size = bytes.len() as u64;
    let (pdf_bytes, meta, load_ms, timings) = tauri::async_runtime::spawn_blocking(move || {
        #[cfg(debug_assertions)]
        let load_start = Instant::now();
        let doc = Document::load_mem(&bytes)
            .map_err(|e| format!("Failed to load PDF bytes: {e}"))?;
        #[cfg(debug_assertions)]
        let load_ms = load_start.elapsed().as_millis();
        #[cfg(not(debug_assertions))]
        let load_ms = 0u128;

        let (out, meta, timings) = compress_lopdf_document_inner(doc, opts, fallback_size)?;
        Ok::<_, String>((out, meta, load_ms, timings))
    })
    .await
    .map_err(|e| format!("Failed to join compress_pdf_bytes task: {e}"))??;

    #[cfg(debug_assertions)]
    eprintln!(
        "[HezPDF][Compress] bytes level={} orig={:.2}MB -> out={:.2}MB ({}/{} imgs) total={}ms (load={}ms imgs={}ms save={}ms)",
        level,
        meta.original_size as f64 / (1024.0 * 1024.0),
        meta.compressed_size as f64 / (1024.0 * 1024.0),
        meta.images_compressed,
        meta.images_evaluated,
        start.elapsed().as_millis(),
        load_ms,
        timings.imgs_ms,
        timings.save_ms,
    );
    #[cfg(not(debug_assertions))]
    let _ = (load_ms, timings.imgs_ms, timings.save_ms);

    frame_compress_response(&meta, pdf_bytes)
}
