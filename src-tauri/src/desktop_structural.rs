use crate::desktop_render::{temp_render_dir, DocSource, RenderEngineState, NEXT_TEMP_DOC_ID};
use lopdf::{Dictionary, Document, Object, ObjectId};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashSet, VecDeque};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
#[cfg(debug_assertions)]
use std::time::Instant;
use tauri::State;

const INHERITABLE_PAGE_KEYS: [&[u8]; 4] = [b"MediaBox", b"CropBox", b"Rotate", b"Resources"];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StructuralInsertResult {
    pub byte_len: u64,
    pub total_pages: u32,
    pub inserted_page_count: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchExportEntry {
    pub file_name: String,
    pub pages: Vec<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchExportResult {
    pub exported_count: u32,
    pub total_bytes_written: u64,
}

fn percent_decode_header(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("Incomplete percent-encoding in header".to_string());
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
    String::from_utf8(out).map_err(|e| format!("Decoded header is not valid UTF-8: {e}"))
}

fn parse_length_prefixed_pdfs(payload: &[u8]) -> Result<Vec<&[u8]>, String> {
    if payload.len() < 4 {
        return Err("Incoming PDF payload too short for count header".to_string());
    }
    let count = u32::from_le_bytes(payload[0..4].try_into().unwrap()) as usize;
    if count == 0 {
        return Err("No incoming PDFs provided".to_string());
    }
    let mut offset = 4usize;
    let mut buffers = Vec::with_capacity(count);
    for idx in 0..count {
        if offset + 4 > payload.len() {
            return Err(format!("Truncated length prefix for incoming PDF #{idx}"));
        }
        let len = u32::from_le_bytes(payload[offset..offset + 4].try_into().unwrap()) as usize;
        offset += 4;
        let end = offset
            .checked_add(len)
            .ok_or_else(|| format!("Length overflow for incoming PDF #{idx}"))?;
        if end > payload.len() {
            return Err(format!("Truncated bytes for incoming PDF #{idx}"));
        }
        buffers.push(&payload[offset..end]);
        offset = end;
    }
    Ok(buffers)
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

fn extract_raw_bytes(request: &tauri::ipc::Request<'_>, cmd_name: &str) -> Result<Vec<u8>, String> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(data) => Ok(data.clone()),
        tauri::ipc::InvokeBody::Json(_) => {
            Err(format!("Expected raw binary body for {cmd_name}"))
        }
    }
}

fn read_header_str<'a>(
    request: &'a tauri::ipc::Request<'_>,
    name: &str,
) -> Result<&'a str, String> {
    request
        .headers()
        .get(name)
        .ok_or_else(|| format!("Missing {name} header"))?
        .to_str()
        .map_err(|e| format!("Invalid {name} header: {e}"))
}

fn parse_u32_csv(raw: &str, header_name: &str) -> Result<Vec<u32>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for part in trimmed.split(',') {
        let token = part.trim();
        if token.is_empty() {
            continue;
        }
        let val = token
            .parse::<u32>()
            .map_err(|e| format!("Invalid {header_name} entry '{token}': {e}"))?;
        out.push(val);
    }
    Ok(out)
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

/// Walks up `/Parent` `/Pages` nodes when a page attribute (`/Rotate`, `/MediaBox`,
/// `/CropBox`, `/Resources`) is inherited rather than set directly on the page dictionary.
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

/// Materializes any inherited `/MediaBox`, `/CropBox`, `/Rotate`, or `/Resources` directly
/// onto `page_id` so subsequent `/Pages` tree flattening or page deletion preserves them.
fn materialize_page_inherited_attrs(doc: &mut Document, page_id: ObjectId) -> Result<(), String> {
    let mut missing_attrs: Vec<(&'static [u8], Object)> = Vec::new();
    {
        let page_dict = doc
            .get_dictionary(page_id)
            .map_err(|e| format!("Failed to read page dictionary {:?}: {e}", page_id))?;
        for &key in &INHERITABLE_PAGE_KEYS {
            if !page_dict.has(key) {
                if let Some(inherited) = resolve_inherited_page_attr(doc, page_id, key) {
                    missing_attrs.push((key, inherited));
                }
            }
        }
    }
    if !missing_attrs.is_empty() {
        let page_dict = doc
            .get_dictionary_mut(page_id)
            .map_err(|e| format!("Failed to mutate page dictionary {:?}: {e}", page_id))?;
        for (key, val) in missing_attrs {
            page_dict.set(key, val);
        }
    }
    Ok(())
}

fn save_doc_to_vec(doc: &mut Document) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|e| format!("Failed to serialize PDF document: {e}"))?;
    Ok(out)
}

fn load_lopdf_from_source(source: &DocSource) -> Result<Document, String> {
    match source {
        DocSource::Path(path) | DocSource::TempFile(path) => Document::load(path)
            .map_err(|e| format!("Failed to load PDF from '{}': {e}", path.display())),
        DocSource::InlineBytes(bytes) => Document::load_mem(bytes)
            .map_err(|e| format!("Failed to load PDF from memory: {e}")),
    }
}

fn persist_lopdf_to_source(doc: &mut Document, revision: u32) -> Result<(DocSource, usize), String> {
    let dir = temp_render_dir();
    if !dir.exists() {
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create HezPDF-Render temp dir: {e}"))?;
    }

    let seq = NEXT_TEMP_DOC_ID.fetch_add(1, Ordering::Relaxed);
    let temp_path = dir.join(format!("doc_{seq}_r{revision}.pdf"));

    let write_res = (|| -> Result<usize, String> {
        let file = File::create(&temp_path)
            .map_err(|e| format!("Failed to create temp PDF '{}': {e}", temp_path.display()))?;
        let mut writer = BufWriter::new(file);
        doc.save_to(&mut writer)
            .map_err(|e| format!("Failed to write temp PDF '{}': {e}", temp_path.display()))?;
        writer
            .flush()
            .map_err(|e| format!("Failed to flush temp PDF '{}': {e}", temp_path.display()))?;
        let file = writer
            .into_inner()
            .map_err(|e| format!("Failed to finalize temp PDF writer: {e}"))?;
        let byte_len = file
            .metadata()
            .map_err(|e| format!("Failed to stat temp PDF '{}': {e}", temp_path.display()))?
            .len() as usize;
        Ok(byte_len)
    })();

    match write_res {
        Ok(byte_len) => Ok((DocSource::TempFile(temp_path), byte_len)),
        Err(err) => {
            let _ = std::fs::remove_file(&temp_path);
            Err(err)
        }
    }
}

fn apply_rotate_pages(
    doc: &mut Document,
    page_numbers: Vec<u32>,
    delta_degrees: i32,
) -> Result<usize, String> {
    if doc.is_encrypted() {
        return Err("encrypted-pdf".to_string());
    }

    let pages = doc.get_pages();
    let unique_targets: BTreeSet<u32> = page_numbers.into_iter().collect();
    let mut rotated_count: usize = 0;

    for page_num in unique_targets {
        let Some(&page_id) = pages.get(&page_num) else {
            continue;
        };
        let cur: i64 = resolve_inherited_page_attr(doc, page_id, b"Rotate")
            .and_then(|obj| match resolve_object(doc, &obj)? {
                Object::Integer(v) => Some(*v),
                Object::Real(v) => Some(v.round() as i64),
                _ => None,
            })
            .unwrap_or(0);

        let next = (((cur + delta_degrees as i64) % 360) + 360) % 360;
        let page_dict = doc
            .get_dictionary_mut(page_id)
            .map_err(|e| format!("Failed to access page {page_num} dictionary: {e}"))?;
        page_dict.set("Rotate", Object::Integer(next));
        rotated_count += 1;
    }

    Ok(rotated_count)
}

fn dest_targets_deleted_inner(
    obj: &Object,
    doc: &Document,
    deleted_page_ids: &HashSet<ObjectId>,
    deleted_dest_names: &HashSet<Vec<u8>>,
    depth: u8,
) -> bool {
    if depth >= 8 {
        return false;
    }
    let Some(resolved) = resolve_object(doc, obj) else {
        return false;
    };
    match resolved {
        Object::Array(arr) => matches!(
            arr.first(),
            Some(Object::Reference(page_id)) if deleted_page_ids.contains(page_id)
        ),
        Object::Name(name) => deleted_dest_names.contains(name),
        Object::String(bytes, _) => deleted_dest_names.contains(bytes),
        Object::Dictionary(dict) => dict
            .get(b"D")
            .ok()
            .map(|d| {
                dest_targets_deleted_inner(d, doc, deleted_page_ids, deleted_dest_names, depth + 1)
            })
            .unwrap_or(false),
        _ => false,
    }
}

fn dest_targets_deleted(
    obj: &Object,
    doc: &Document,
    deleted_page_ids: &HashSet<ObjectId>,
    deleted_dest_names: &HashSet<Vec<u8>>,
) -> bool {
    dest_targets_deleted_inner(obj, doc, deleted_page_ids, deleted_dest_names, 0)
}

fn action_targets_deleted(
    action_obj: &Object,
    doc: &Document,
    deleted_page_ids: &HashSet<ObjectId>,
    deleted_dest_names: &HashSet<Vec<u8>>,
) -> bool {
    let Some(Object::Dictionary(action_dict)) = resolve_object(doc, action_obj) else {
        return false;
    };
    let is_goto = action_dict
        .get(b"S")
        .ok()
        .and_then(|s| resolve_object(doc, s))
        .map(|s| matches!(s, Object::Name(name) if name.as_slice() == b"GoTo"))
        .unwrap_or(false);
    if !is_goto {
        return false;
    }
    action_dict
        .get(b"D")
        .ok()
        .map(|d| dest_targets_deleted(d, doc, deleted_page_ids, deleted_dest_names))
        .unwrap_or(false)
}

fn name_tree_key_bytes(obj: &Object) -> Option<Vec<u8>> {
    match obj {
        Object::String(bytes, _) => Some(bytes.clone()),
        Object::Name(name) => Some(name.clone()),
        _ => None,
    }
}

/// Recursively prunes a PDF `/Names /Dests` name tree node (indirect or inline).
/// Returns `Some((first_key, last_key))` if the node retains at least one surviving entry,
/// or `None` if the node became completely empty.
fn prune_dest_name_tree_node_dict(
    doc: &mut Document,
    node_id: Option<ObjectId>,
    inline_dict: Option<&mut Dictionary>,
    deleted_page_ids: &HashSet<ObjectId>,
    deleted_dest_names: &mut HashSet<Vec<u8>>,
    visited: &mut HashSet<ObjectId>,
) -> Option<(Object, Object)> {
    let empty_names = HashSet::new();

    // Snapshot the node's /Names, /Kids, and /Limits presence before mutating.
    let (names_val, kids_val, had_limits) = if let Some(id) = node_id {
        if !visited.insert(id) {
            eprintln!("[HezPDF][DeleteCleanup] Cycle detected in /Names /Dests node {:?}", id);
            return None;
        }
        let Ok(dict) = doc.get_dictionary(id) else {
            eprintln!("[HezPDF][DeleteCleanup] Malformed /Names /Dests node {:?}", id);
            return None;
        };
        (
            dict.get(b"Names").ok().cloned(),
            dict.get(b"Kids").ok().cloned(),
            dict.has(b"Limits"),
        )
    } else if let Some(dict) = inline_dict.as_deref() {
        (
            dict.get(b"Names").ok().cloned(),
            dict.get(b"Kids").ok().cloned(),
            dict.has(b"Limits"),
        )
    } else {
        return None;
    };

    let mut first_key: Option<Object> = None;
    let mut last_key: Option<Object> = None;

    // 1. Prune /Names leaf array ([k0, v0, k1, v1, ...])
    let mut new_names_arr: Option<(Option<ObjectId>, Vec<Object>)> = None;
    let mut remove_names_key = false;
    if let Some(names_obj) = names_val {
        let (arr_ref_id, resolved_arr) = match &names_obj {
            Object::Reference(arr_id) => match doc.get_object(*arr_id) {
                Ok(Object::Array(a)) => (Some(*arr_id), Some(a.clone())),
                _ => {
                    eprintln!(
                        "[HezPDF][DeleteCleanup] Malformed indirect /Names array {:?}",
                        arr_id
                    );
                    (None, None)
                }
            },
            Object::Array(a) => (None, Some(a.clone())),
            _ => {
                eprintln!("[HezPDF][DeleteCleanup] Malformed /Names entry in /Dests tree");
                (None, None)
            }
        };

        if let Some(arr) = resolved_arr {
            if arr.len() % 2 != 0 {
                eprintln!(
                    "[HezPDF][DeleteCleanup] Odd-length /Names array ({}) in /Dests tree; skipping",
                    arr.len()
                );
                if let (Some(f), Some(l)) = (arr.first(), arr.get(arr.len().saturating_sub(2))) {
                    first_key = Some(f.clone());
                    last_key = Some(l.clone());
                }
            } else {
                let mut kept = Vec::with_capacity(arr.len());
                let mut changed = false;
                for pair in arr.chunks_exact(2) {
                    let k = &pair[0];
                    let v = &pair[1];
                    if dest_targets_deleted(v, doc, deleted_page_ids, &empty_names) {
                        if let Some(key_bytes) = name_tree_key_bytes(k) {
                            deleted_dest_names.insert(key_bytes);
                        }
                        changed = true;
                    } else {
                        if first_key.is_none() {
                            first_key = Some(k.clone());
                        }
                        last_key = Some(k.clone());
                        kept.push(k.clone());
                        kept.push(v.clone());
                    }
                }
                if changed {
                    if kept.is_empty() {
                        remove_names_key = true;
                    } else {
                        new_names_arr = Some((arr_ref_id, kept));
                    }
                } else if kept.is_empty() {
                    remove_names_key = true;
                }
            }
        }
    }

    // 2. Prune /Kids array recursively
    let mut new_kids_arr: Option<(Option<ObjectId>, Vec<Object>)> = None;
    let mut remove_kids_key = false;
    if let Some(kids_obj) = kids_val {
        let (arr_ref_id, resolved_arr) = match &kids_obj {
            Object::Reference(arr_id) => match doc.get_object(*arr_id) {
                Ok(Object::Array(a)) => (Some(*arr_id), Some(a.clone())),
                _ => {
                    eprintln!(
                        "[HezPDF][DeleteCleanup] Malformed indirect /Kids array {:?}",
                        arr_id
                    );
                    (None, None)
                }
            },
            Object::Array(a) => (None, Some(a.clone())),
            _ => {
                eprintln!("[HezPDF][DeleteCleanup] Malformed /Kids entry in /Dests tree");
                (None, None)
            }
        };

        if let Some(arr) = resolved_arr {
            let mut kept_kids = Vec::with_capacity(arr.len());
            let mut changed = false;
            for kid in arr {
                if let Object::Reference(kid_id) = kid {
                    if let Some((kid_first, kid_last)) = prune_dest_name_tree_node_dict(
                        doc,
                        Some(kid_id),
                        None,
                        deleted_page_ids,
                        deleted_dest_names,
                        visited,
                    ) {
                        if first_key.is_none() {
                            first_key = Some(kid_first);
                        }
                        last_key = Some(kid_last);
                        kept_kids.push(Object::Reference(kid_id));
                    } else {
                        changed = true;
                    }
                } else {
                    changed = true;
                }
            }
            if changed {
                if kept_kids.is_empty() {
                    remove_kids_key = true;
                } else {
                    new_kids_arr = Some((arr_ref_id, kept_kids));
                }
            } else if kept_kids.is_empty() {
                remove_kids_key = true;
            }
        }
    }

    let limits = match (first_key, last_key) {
        (Some(f), Some(l)) => Some((f, l)),
        _ => None,
    };

    // Apply mutations to indirect /Names or /Kids arrays first.
    if let Some((Some(arr_id), kept)) = new_names_arr.take() {
        doc.objects.insert(arr_id, Object::Array(kept));
    } else if let Some((None, kept)) = new_names_arr.take() {
        new_names_arr = Some((None, kept));
    }
    if let Some((Some(arr_id), kept)) = new_kids_arr.take() {
        doc.objects.insert(arr_id, Object::Array(kept));
    } else if let Some((None, kept)) = new_kids_arr.take() {
        new_kids_arr = Some((None, kept));
    }

    let apply_to_dict = |dict: &mut Dictionary| {
        if remove_names_key {
            dict.remove(b"Names");
        } else if let Some((None, kept)) = new_names_arr {
            dict.set("Names", Object::Array(kept));
        }
        if remove_kids_key {
            dict.remove(b"Kids");
        } else if let Some((None, kept)) = new_kids_arr {
            dict.set("Kids", Object::Array(kept));
        }
        if had_limits {
            if let Some((ref f, ref l)) = limits {
                dict.set("Limits", Object::Array(vec![f.clone(), l.clone()]));
            } else {
                dict.remove(b"Limits");
            }
        }
    };

    if let Some(id) = node_id {
        if let Ok(dict) = doc.get_dictionary_mut(id) {
            apply_to_dict(dict);
        }
    } else if let Some(dict) = inline_dict {
        apply_to_dict(dict);
    }

    limits
}

/// Prunes named destinations targeting deleted pages from `/Catalog /Dests` and `/Catalog /Names /Dests`.
/// Returns the set of removed destination names so `/Link`, `/Widget`, and `/Outlines` referencing them
/// can also be cleaned up.
fn prune_named_destinations(
    doc: &mut Document,
    deleted_page_ids: &HashSet<ObjectId>,
) -> HashSet<Vec<u8>> {
    let mut deleted_dest_names = HashSet::new();
    let empty_names = HashSet::new();

    // 1. Top-level /Catalog /Dests (PDF 1.1 dictionary)
    let top_dests_obj = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"Dests").ok().cloned());
    if let Some(dests_obj) = top_dests_obj {
        match dests_obj {
            Object::Reference(dests_id) => {
                let keys_to_remove: Option<Vec<Vec<u8>>> = match doc.get_dictionary(dests_id) {
                    Ok(dict) => Some(
                        dict.iter()
                            .filter(|(_, val)| {
                                dest_targets_deleted(val, doc, deleted_page_ids, &empty_names)
                            })
                            .map(|(k, _)| k.clone())
                            .collect(),
                    ),
                    Err(_) => {
                        eprintln!(
                            "[HezPDF][DeleteCleanup] Malformed indirect /Catalog /Dests {:?}",
                            dests_id
                        );
                        None
                    }
                };
                if let Some(keys) = keys_to_remove {
                    if !keys.is_empty() {
                        let mut became_empty = false;
                        if let Ok(dict) = doc.get_dictionary_mut(dests_id) {
                            for k in &keys {
                                dict.remove(k);
                                deleted_dest_names.insert(k.clone());
                            }
                            became_empty = dict.is_empty();
                        }
                        if became_empty {
                            if let Ok(cat) = doc.catalog_mut() {
                                cat.remove(b"Dests");
                            }
                        }
                    }
                }
            }
            Object::Dictionary(dict) => {
                let keys: Vec<Vec<u8>> = dict
                    .iter()
                    .filter(|(_, val)| {
                        dest_targets_deleted(val, doc, deleted_page_ids, &empty_names)
                    })
                    .map(|(k, _)| k.clone())
                    .collect();
                if !keys.is_empty() {
                    let mut updated = dict;
                    for k in &keys {
                        updated.remove(k);
                        deleted_dest_names.insert(k.clone());
                    }
                    if let Ok(cat) = doc.catalog_mut() {
                        if updated.is_empty() {
                            cat.remove(b"Dests");
                        } else {
                            cat.set("Dests", Object::Dictionary(updated));
                        }
                    }
                }
            }
            _ => {
                eprintln!("[HezPDF][DeleteCleanup] Malformed /Catalog /Dests entry; skipping");
            }
        }
    }

    // 2. /Catalog /Names /Dests (PDF 1.2+ name tree)
    let names_obj = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"Names").ok().cloned());
    if let Some(names_obj) = names_obj {
        match names_obj {
            Object::Reference(names_id) => {
                let dests_entry = match doc.get_dictionary(names_id) {
                    Ok(dict) => dict.get(b"Dests").ok().cloned(),
                    Err(_) => {
                        eprintln!(
                            "[HezPDF][DeleteCleanup] Malformed indirect /Catalog /Names {:?}",
                            names_id
                        );
                        None
                    }
                };
                if let Some(dests_entry) = dests_entry {
                    let mut visited = HashSet::new();
                    let dests_empty = match dests_entry {
                        Object::Reference(dests_id) => prune_dest_name_tree_node_dict(
                            doc,
                            Some(dests_id),
                            None,
                            deleted_page_ids,
                            &mut deleted_dest_names,
                            &mut visited,
                        )
                        .is_none(),
                        Object::Dictionary(mut dests_dict) => {
                            let is_empty = prune_dest_name_tree_node_dict(
                                doc,
                                None,
                                Some(&mut dests_dict),
                                deleted_page_ids,
                                &mut deleted_dest_names,
                                &mut visited,
                            )
                            .is_none();
                            if !is_empty {
                                if let Ok(names_dict) = doc.get_dictionary_mut(names_id) {
                                    names_dict.set("Dests", Object::Dictionary(dests_dict));
                                }
                            }
                            is_empty
                        }
                        _ => {
                            eprintln!(
                                "[HezPDF][DeleteCleanup] Malformed /Names /Dests entry; skipping"
                            );
                            false
                        }
                    };
                    if dests_empty {
                        let mut names_became_empty = false;
                        if let Ok(names_dict) = doc.get_dictionary_mut(names_id) {
                            names_dict.remove(b"Dests");
                            names_became_empty = names_dict.is_empty();
                        }
                        if names_became_empty {
                            if let Ok(cat) = doc.catalog_mut() {
                                cat.remove(b"Names");
                            }
                        }
                    }
                }
            }
            Object::Dictionary(mut names_dict) => {
                if let Some(dests_entry) = names_dict.get(b"Dests").ok().cloned() {
                    let mut visited = HashSet::new();
                    let dests_empty = match dests_entry {
                        Object::Reference(dests_id) => prune_dest_name_tree_node_dict(
                            doc,
                            Some(dests_id),
                            None,
                            deleted_page_ids,
                            &mut deleted_dest_names,
                            &mut visited,
                        )
                        .is_none(),
                        Object::Dictionary(mut dests_dict) => {
                            let is_empty = prune_dest_name_tree_node_dict(
                                doc,
                                None,
                                Some(&mut dests_dict),
                                deleted_page_ids,
                                &mut deleted_dest_names,
                                &mut visited,
                            )
                            .is_none();
                            if !is_empty {
                                names_dict.set("Dests", Object::Dictionary(dests_dict));
                            }
                            is_empty
                        }
                        _ => {
                            eprintln!(
                                "[HezPDF][DeleteCleanup] Malformed inline /Names /Dests; skipping"
                            );
                            false
                        }
                    };
                    if dests_empty {
                        names_dict.remove(b"Dests");
                    }
                    if let Ok(cat) = doc.catalog_mut() {
                        if names_dict.is_empty() {
                            cat.remove(b"Names");
                        } else {
                            cat.set("Names", Object::Dictionary(names_dict));
                        }
                    }
                }
            }
            _ => {
                eprintln!("[HezPDF][DeleteCleanup] Malformed /Catalog /Names entry; skipping");
            }
        }
    }

    deleted_dest_names
}

/// Removes `/Link` annotations (and `/Widget` push-button `/GoTo` annotations) on surviving pages
/// that target a deleted page or a pruned named destination.
fn prune_surviving_page_annots(
    doc: &mut Document,
    deleted_page_ids: &HashSet<ObjectId>,
    deleted_dest_names: &HashSet<Vec<u8>>,
) {
    let surviving_page_ids: Vec<ObjectId> = doc.get_pages().into_values().collect();
    for page_id in surviving_page_ids {
        let annots_obj = match doc.get_dictionary(page_id) {
            Ok(dict) => match dict.get(b"Annots") {
                Ok(obj) => obj.clone(),
                Err(_) => continue,
            },
            Err(_) => continue,
        };

        let (annots_arr_ref_id, annots_arr) = match &annots_obj {
            Object::Reference(arr_id) => match doc.get_object(*arr_id) {
                Ok(Object::Array(a)) => (Some(*arr_id), a.clone()),
                _ => {
                    eprintln!(
                        "[HezPDF][DeleteCleanup] Malformed indirect /Annots {:?} on page {:?}; skipping",
                        arr_id, page_id
                    );
                    continue;
                }
            },
            Object::Array(a) => (None, a.clone()),
            _ => {
                eprintln!(
                    "[HezPDF][DeleteCleanup] Malformed /Annots on page {:?}; skipping",
                    page_id
                );
                continue;
            }
        };

        let mut kept = Vec::with_capacity(annots_arr.len());
        let mut changed = false;

        for entry in annots_arr {
            let should_remove = match resolve_object(doc, &entry) {
                Some(Object::Dictionary(annot_dict)) => {
                    let subtype = annot_dict
                        .get(b"Subtype")
                        .ok()
                        .and_then(|s| resolve_object(doc, s))
                        .and_then(|s| match s {
                            Object::Name(n) => Some(n.as_slice()),
                            _ => None,
                        });
                    match subtype {
                        Some(b"Link") => {
                            let dead_dest = annot_dict
                                .get(b"Dest")
                                .ok()
                                .map(|d| {
                                    dest_targets_deleted(
                                        d,
                                        doc,
                                        deleted_page_ids,
                                        deleted_dest_names,
                                    )
                                })
                                .unwrap_or(false);
                            let dead_action = annot_dict
                                .get(b"A")
                                .ok()
                                .map(|a| {
                                    action_targets_deleted(
                                        a,
                                        doc,
                                        deleted_page_ids,
                                        deleted_dest_names,
                                    )
                                })
                                .unwrap_or(false);
                            dead_dest || dead_action
                        }
                        Some(b"Widget") => annot_dict
                            .get(b"A")
                            .ok()
                            .map(|a| {
                                action_targets_deleted(
                                    a,
                                    doc,
                                    deleted_page_ids,
                                    deleted_dest_names,
                                )
                            })
                            .unwrap_or(false),
                        _ => false,
                    }
                }
                _ => false,
            };

            if should_remove {
                changed = true;
            } else {
                kept.push(entry);
            }
        }

        if changed {
            if kept.is_empty() {
                if let Ok(page_dict) = doc.get_dictionary_mut(page_id) {
                    page_dict.remove(b"Annots");
                }
            } else if let Some(arr_id) = annots_arr_ref_id {
                doc.objects.insert(arr_id, Object::Array(kept));
            } else if let Ok(page_dict) = doc.get_dictionary_mut(page_id) {
                page_dict.set("Annots", Object::Array(kept));
            }
        }
    }
}

/// Recursively prunes an outline sibling list under `parent_id`, preserving subtrees whose
/// parent targeted a deleted page (stripping `/Dest` and `/A` from such parents).
/// Returns `(surviving_children_ids, visible_descendants_sum)`.
fn prune_outline_children(
    doc: &mut Document,
    parent_id: ObjectId,
    first_child_id: ObjectId,
    deleted_page_ids: &HashSet<ObjectId>,
    deleted_dest_names: &HashSet<Vec<u8>>,
    visited: &mut HashSet<ObjectId>,
) -> (Vec<ObjectId>, i64) {
    // 1. Collect sibling chain defensively with cycle detection
    let mut siblings = Vec::new();
    let mut cur = Some(first_child_id);
    while let Some(item_id) = cur {
        if !visited.insert(item_id) {
            eprintln!(
                "[HezPDF][DeleteCleanup] Cycle detected in /Outlines at {:?}; stopping sibling walk",
                item_id
            );
            break;
        }
        let Ok(dict) = doc.get_dictionary(item_id) else {
            eprintln!(
                "[HezPDF][DeleteCleanup] Malformed outline item {:?}; stopping sibling walk",
                item_id
            );
            break;
        };
        siblings.push(item_id);
        cur = dict
            .get(b"Next")
            .ok()
            .and_then(|n| n.as_reference().ok());
    }

    let mut kept_siblings: Vec<ObjectId> = Vec::with_capacity(siblings.len());
    let mut total_visible: i64 = 0;

    for item_id in siblings {
        let (child_first, orig_count, targets_deleted) = {
            let Ok(dict) = doc.get_dictionary(item_id) else {
                continue;
            };
            let child_first = dict
                .get(b"First")
                .ok()
                .and_then(|f| f.as_reference().ok());
            let orig_count = dict
                .get(b"Count")
                .ok()
                .and_then(|c| resolve_object(doc, c))
                .and_then(|c| c.as_i64().ok())
                .unwrap_or(0);
            let dead_dest = dict
                .get(b"Dest")
                .ok()
                .map(|d| dest_targets_deleted(d, doc, deleted_page_ids, deleted_dest_names))
                .unwrap_or(false);
            let dead_action = dict
                .get(b"A")
                .ok()
                .map(|a| action_targets_deleted(a, doc, deleted_page_ids, deleted_dest_names))
                .unwrap_or(false);
            (child_first, orig_count, dead_dest || dead_action)
        };

        let (kept_children, child_visible_sum) = if let Some(cf) = child_first {
            prune_outline_children(
                doc,
                item_id,
                cf,
                deleted_page_ids,
                deleted_dest_names,
                visited,
            )
        } else {
            (Vec::new(), 0)
        };

        if targets_deleted && kept_children.is_empty() {
            // Leaf (or all-pruned subtree) targeting deleted page: unlink from sibling list.
            continue;
        }

        if let Ok(dict) = doc.get_dictionary_mut(item_id) {
            if targets_deleted {
                // Parent has surviving descendants: strip /Dest & /A to keep it as a folder node.
                dict.remove(b"Dest");
                dict.remove(b"A");
            }
            if kept_children.is_empty() {
                dict.remove(b"First");
                dict.remove(b"Last");
                dict.remove(b"Count");
            } else {
                dict.set("First", Object::Reference(kept_children[0]));
                dict.set(
                    "Last",
                    Object::Reference(*kept_children.last().unwrap()),
                );
                let signed_count = if orig_count < 0 {
                    -child_visible_sum
                } else {
                    child_visible_sum
                };
                dict.set("Count", Object::Integer(signed_count));
            }
        }

        kept_siblings.push(item_id);
        total_visible += 1;
        if !kept_children.is_empty() && orig_count >= 0 {
            total_visible += child_visible_sum;
        }
    }

    // Relink /Parent, /Prev, /Next for surviving siblings
    for (idx, &item_id) in kept_siblings.iter().enumerate() {
        if let Ok(dict) = doc.get_dictionary_mut(item_id) {
            dict.set("Parent", Object::Reference(parent_id));
            if idx > 0 {
                dict.set("Prev", Object::Reference(kept_siblings[idx - 1]));
            } else {
                dict.remove(b"Prev");
            }
            if idx + 1 < kept_siblings.len() {
                dict.set("Next", Object::Reference(kept_siblings[idx + 1]));
            } else {
                dict.remove(b"Next");
            }
        }
    }

    (kept_siblings, total_visible)
}

fn prune_outlines(
    doc: &mut Document,
    deleted_page_ids: &HashSet<ObjectId>,
    deleted_dest_names: &HashSet<Vec<u8>>,
) {
    let outlines_ref = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"Outlines").ok().cloned());
    let Some(outlines_obj) = outlines_ref else {
        return;
    };
    let Ok(outlines_id) = outlines_obj.as_reference() else {
        eprintln!("[HezPDF][DeleteCleanup] Non-indirect /Catalog /Outlines; skipping");
        return;
    };
    let first_id = match doc.get_dictionary(outlines_id) {
        Ok(dict) => match dict.get(b"First").ok().and_then(|f| f.as_reference().ok()) {
            Some(id) => id,
            None => return,
        },
        Err(_) => {
            eprintln!(
                "[HezPDF][DeleteCleanup] Malformed /Outlines dictionary {:?}; skipping",
                outlines_id
            );
            return;
        }
    };

    let mut visited = HashSet::new();
    visited.insert(outlines_id);
    let (kept_top, total_visible) = prune_outline_children(
        doc,
        outlines_id,
        first_id,
        deleted_page_ids,
        deleted_dest_names,
        &mut visited,
    );

    if kept_top.is_empty() {
        if let Ok(cat) = doc.catalog_mut() {
            cat.remove(b"Outlines");
        }
    } else if let Ok(outlines_dict) = doc.get_dictionary_mut(outlines_id) {
        outlines_dict.set("First", Object::Reference(kept_top[0]));
        outlines_dict.set("Last", Object::Reference(*kept_top.last().unwrap()));
        outlines_dict.set("Count", Object::Integer(total_visible));
    }
}

fn field_dict_targets_deleted(
    dict: &Dictionary,
    doc: &Document,
    deleted_page_ids: &HashSet<ObjectId>,
    deleted_dest_names: &HashSet<Vec<u8>>,
) -> bool {
    let on_deleted_page = matches!(
        dict.get(b"P"),
        Ok(Object::Reference(pid)) if deleted_page_ids.contains(pid)
    );
    if on_deleted_page {
        return true;
    }
    dict.get(b"A")
        .ok()
        .map(|a| action_targets_deleted(a, doc, deleted_page_ids, deleted_dest_names))
        .unwrap_or(false)
}

fn prune_acroform_field_entry(
    doc: &mut Document,
    entry: &Object,
    deleted_page_ids: &HashSet<ObjectId>,
    deleted_dest_names: &HashSet<Vec<u8>>,
    visited: &mut HashSet<ObjectId>,
) -> bool {
    match entry {
        Object::Reference(field_id) => {
            if !visited.insert(*field_id) {
                return true;
            }
            let (kids_val, self_dead, is_widget) = match doc.get_dictionary(*field_id) {
                Ok(dict) => {
                    let kids_val = dict.get(b"Kids").ok().cloned();
                    let self_dead = field_dict_targets_deleted(
                        dict,
                        doc,
                        deleted_page_ids,
                        deleted_dest_names,
                    );
                    let is_widget = dict
                        .get(b"Subtype")
                        .ok()
                        .and_then(|s| resolve_object(doc, s))
                        .map(|s| matches!(s, Object::Name(n) if n.as_slice() == b"Widget"))
                        .unwrap_or(false);
                    (kids_val, self_dead, is_widget)
                }
                Err(_) => {
                    // Missing/corrupt field object — drop dangling reference.
                    return false;
                }
            };

            if let Some(kids_obj) = kids_val {
                let (arr_ref_id, resolved_kids) = match &kids_obj {
                    Object::Reference(arr_id) => match doc.get_object(*arr_id) {
                        Ok(Object::Array(a)) => (Some(*arr_id), Some(a.clone())),
                        _ => {
                            eprintln!(
                                "[HezPDF][DeleteCleanup] Malformed indirect /Kids {:?} in AcroForm field {:?}; skipping",
                                arr_id, field_id
                            );
                            (None, None)
                        }
                    },
                    Object::Array(a) => (None, Some(a.clone())),
                    _ => {
                        eprintln!(
                            "[HezPDF][DeleteCleanup] Malformed /Kids in AcroForm field {:?}; skipping",
                            field_id
                        );
                        (None, None)
                    }
                };

                if let Some(kids_arr) = resolved_kids {
                    let orig_len = kids_arr.len();
                    let mut kept_kids = Vec::with_capacity(orig_len);
                    for kid in kids_arr {
                        if prune_acroform_field_entry(
                            doc,
                            &kid,
                            deleted_page_ids,
                            deleted_dest_names,
                            visited,
                        ) {
                            kept_kids.push(kid);
                        }
                    }

                    if kept_kids.len() != orig_len {
                        if kept_kids.is_empty() {
                            if let Ok(dict) = doc.get_dictionary_mut(*field_id) {
                                dict.remove(b"Kids");
                            }
                            // Remove parent unless it is itself a surviving Widget on a surviving page.
                            return is_widget && !self_dead;
                        } else if let Some(arr_id) = arr_ref_id {
                            doc.objects.insert(arr_id, Object::Array(kept_kids));
                            return true;
                        } else if let Ok(dict) = doc.get_dictionary_mut(*field_id) {
                            dict.set("Kids", Object::Array(kept_kids));
                            return true;
                        }
                    }
                    return true;
                }
            }

            !self_dead
        }
        Object::Dictionary(dict) => {
            !field_dict_targets_deleted(dict, doc, deleted_page_ids, deleted_dest_names)
        }
        _ => true,
    }
}

fn prune_acroform_fields(
    doc: &mut Document,
    deleted_page_ids: &HashSet<ObjectId>,
    deleted_dest_names: &HashSet<Vec<u8>>,
) {
    let acro_obj = match doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"AcroForm").ok().cloned())
    {
        Some(obj) => obj,
        None => return,
    };

    let (acro_ref_id, fields_obj) = match &acro_obj {
        Object::Reference(acro_id) => match doc.get_dictionary(*acro_id) {
            Ok(dict) => match dict.get(b"Fields").ok().cloned() {
                Some(f) => (Some(*acro_id), f),
                None => return,
            },
            Err(_) => {
                eprintln!(
                    "[HezPDF][DeleteCleanup] Malformed indirect /AcroForm {:?}; skipping",
                    acro_id
                );
                return;
            }
        },
        Object::Dictionary(dict) => match dict.get(b"Fields").ok().cloned() {
            Some(f) => (None, f),
            None => return,
        },
        _ => {
            eprintln!("[HezPDF][DeleteCleanup] Malformed /Catalog /AcroForm; skipping");
            return;
        }
    };

    let (fields_arr_ref_id, fields_arr) = match &fields_obj {
        Object::Reference(arr_id) => match doc.get_object(*arr_id) {
            Ok(Object::Array(a)) => (Some(*arr_id), a.clone()),
            _ => {
                eprintln!(
                    "[HezPDF][DeleteCleanup] Malformed indirect /AcroForm /Fields {:?}; skipping",
                    arr_id
                );
                return;
            }
        },
        Object::Array(a) => (None, a.clone()),
        _ => {
            eprintln!("[HezPDF][DeleteCleanup] Malformed /AcroForm /Fields; skipping");
            return;
        }
    };

    let mut visited = HashSet::new();
    let orig_len = fields_arr.len();
    let mut kept_fields = Vec::with_capacity(orig_len);
    for entry in fields_arr {
        if prune_acroform_field_entry(
            doc,
            &entry,
            deleted_page_ids,
            deleted_dest_names,
            &mut visited,
        ) {
            kept_fields.push(entry);
        }
    }

    if kept_fields.len() != orig_len {
        if let Some(arr_id) = fields_arr_ref_id {
            doc.objects.insert(arr_id, Object::Array(kept_fields));
        } else if let Some(acro_id) = acro_ref_id {
            if let Ok(acro_dict) = doc.get_dictionary_mut(acro_id) {
                acro_dict.set("Fields", Object::Array(kept_fields));
            }
        } else if let Object::Dictionary(mut acro_dict) = acro_obj {
            acro_dict.set("Fields", Object::Array(kept_fields));
            if let Ok(cat) = doc.catalog_mut() {
                cat.set("AcroForm", Object::Dictionary(acro_dict));
            }
        }
    }
}

fn cleanup_dangling_refs_after_page_delete(
    doc: &mut Document,
    deleted_page_ids: &HashSet<ObjectId>,
) {
    if deleted_page_ids.is_empty() {
        return;
    }
    let deleted_dest_names = prune_named_destinations(doc, deleted_page_ids);
    prune_surviving_page_annots(doc, deleted_page_ids, &deleted_dest_names);
    prune_outlines(doc, deleted_page_ids, &deleted_dest_names);
    prune_acroform_fields(doc, deleted_page_ids, &deleted_dest_names);
}

fn apply_delete_pages(doc: &mut Document, page_numbers: Vec<u32>) -> Result<usize, String> {
    if doc.is_encrypted() {
        return Err("encrypted-pdf".to_string());
    }

    let pages_before = doc.get_pages();
    let total = pages_before.len();
    if total == 0 {
        return Err("PDF document has no pages".to_string());
    }

    let targets: Vec<u32> = page_numbers
        .into_iter()
        .filter(|&p| p >= 1 && (p as usize) <= total)
        .collect::<BTreeSet<u32>>()
        .into_iter()
        .collect();

    if targets.is_empty() {
        return Err("No valid pages specified to delete".to_string());
    }
    if targets.len() >= total {
        return Err("Cannot delete all pages from PDF document".to_string());
    }

    let deleted_page_ids: HashSet<ObjectId> = targets
        .iter()
        .filter_map(|p| pages_before.get(p).copied())
        .collect();

    let deleted_count = targets.len();
    doc.delete_pages(&targets);
    cleanup_dangling_refs_after_page_delete(doc, &deleted_page_ids);
    doc.prune_objects();
    Ok(deleted_count)
}

fn apply_reorder_pages(doc: &mut Document, new_order: Vec<u32>) -> Result<usize, String> {
    if doc.is_encrypted() {
        return Err("encrypted-pdf".to_string());
    }

    let pages = doc.get_pages();
    let total = pages.len();
    if new_order.len() != total {
        return Err(format!(
            "Invalid reorder permutation length: expected {total}, got {}",
            new_order.len()
        ));
    }

    let mut seen = vec![false; total];
    let mut ordered_page_ids = Vec::with_capacity(total);
    for &old_page_num in &new_order {
        if old_page_num < 1 || (old_page_num as usize) > total {
            return Err(format!(
                "Reorder page number {old_page_num} out of bounds 1..={total}"
            ));
        }
        let idx = (old_page_num - 1) as usize;
        if seen[idx] {
            return Err(format!(
                "Duplicate page number {old_page_num} in reorder permutation"
            ));
        }
        seen[idx] = true;
        let page_id = *pages
            .get(&old_page_num)
            .ok_or_else(|| format!("Missing page object for page {old_page_num}"))?;
        ordered_page_ids.push(page_id);
    }

    let root_pages_id = doc
        .catalog()
        .map_err(|e| format!("Failed to read PDF catalog: {e}"))?
        .get(b"Pages")
        .and_then(|obj| obj.as_reference())
        .map_err(|e| format!("Failed to resolve root /Pages reference: {e}"))?;

    // Materialize inherited attributes before flattening intermediate /Pages nodes.
    let mut materialized: Vec<(ObjectId, Vec<(&'static [u8], Object)>)> =
        Vec::with_capacity(total);
    for &page_id in &ordered_page_ids {
        let mut attrs = Vec::new();
        let page_dict = doc
            .get_dictionary(page_id)
            .map_err(|e| format!("Failed to read page dictionary {:?}: {e}", page_id))?;
        for &key in &INHERITABLE_PAGE_KEYS {
            if !page_dict.has(key) {
                if let Some(inherited) = resolve_inherited_page_attr(doc, page_id, key) {
                    attrs.push((key, inherited));
                }
            }
        }
        materialized.push((page_id, attrs));
    }

    for (page_id, attrs) in materialized {
        let page_dict = doc
            .get_dictionary_mut(page_id)
            .map_err(|e| format!("Failed to mutate page dictionary {:?}: {e}", page_id))?;
        for (key, val) in attrs {
            page_dict.set(key, val);
        }
        page_dict.set("Parent", Object::Reference(root_pages_id));
    }

    let kids: Vec<Object> = ordered_page_ids
        .iter()
        .map(|&id| Object::Reference(id))
        .collect();
    let root_pages_dict = doc
        .get_dictionary_mut(root_pages_id)
        .map_err(|e| format!("Failed to mutate root /Pages dictionary: {e}"))?;
    root_pages_dict.set("Kids", Object::Array(kids));
    root_pages_dict.set("Count", Object::Integer(total as i64));

    Ok(total)
}

#[tauri::command]
pub async fn desktop_rotate_pdf_pages(
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let page_numbers = parse_u32_csv(
        read_header_str(&request, "x-page-numbers")?,
        "x-page-numbers",
    )?;
    let delta_degrees: i32 = read_header_str(&request, "x-delta-degrees")?
        .trim()
        .parse()
        .map_err(|e| format!("Invalid x-delta-degrees header: {e}"))?;
    let bytes = extract_raw_bytes(&request, "desktop_rotate_pdf_pages")?;

    let out = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        #[cfg(debug_assertions)]
        let start = Instant::now();

        let mut doc = Document::load_mem(&bytes)
            .map_err(|e| format!("Failed to load PDF document: {e}"))?;
        let rotated_count = apply_rotate_pages(&mut doc, page_numbers, delta_degrees)?;
        let result = save_doc_to_vec(&mut doc)?;

        #[cfg(debug_assertions)]
        eprintln!(
            "[HezPDF][Structural] rotate pages={} in {}ms",
            rotated_count,
            start.elapsed().as_millis()
        );
        #[cfg(not(debug_assertions))]
        let _ = rotated_count;

        Ok(result)
    })
    .await
    .map_err(|e| format!("Failed to join rotate task: {e}"))??;

    Ok(tauri::ipc::Response::new(out))
}

#[tauri::command]
pub async fn desktop_delete_pdf_pages(
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let page_numbers = parse_u32_csv(
        read_header_str(&request, "x-page-numbers")?,
        "x-page-numbers",
    )?;
    let bytes = extract_raw_bytes(&request, "desktop_delete_pdf_pages")?;

    let out = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        #[cfg(debug_assertions)]
        let start = Instant::now();

        let mut doc = Document::load_mem(&bytes)
            .map_err(|e| format!("Failed to load PDF document: {e}"))?;
        let deleted_count = apply_delete_pages(&mut doc, page_numbers)?;
        let result = save_doc_to_vec(&mut doc)?;

        #[cfg(debug_assertions)]
        eprintln!(
            "[HezPDF][Structural] delete pages={} in {}ms",
            deleted_count,
            start.elapsed().as_millis()
        );
        #[cfg(not(debug_assertions))]
        let _ = deleted_count;

        Ok(result)
    })
    .await
    .map_err(|e| format!("Failed to join delete task: {e}"))??;

    Ok(tauri::ipc::Response::new(out))
}

#[tauri::command]
pub async fn desktop_reorder_pdf_pages(
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let new_order = parse_u32_csv(read_header_str(&request, "x-new-order")?, "x-new-order")?;
    let bytes = extract_raw_bytes(&request, "desktop_reorder_pdf_pages")?;

    let out = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        #[cfg(debug_assertions)]
        let start = Instant::now();

        let mut doc = Document::load_mem(&bytes)
            .map_err(|e| format!("Failed to load PDF document: {e}"))?;
        let total = apply_reorder_pages(&mut doc, new_order)?;
        let result = save_doc_to_vec(&mut doc)?;

        #[cfg(debug_assertions)]
        eprintln!(
            "[HezPDF][Structural] reorder pages={} in {}ms",
            total,
            start.elapsed().as_millis()
        );
        #[cfg(not(debug_assertions))]
        let _ = total;

        Ok(result)
    })
    .await
    .map_err(|e| format!("Failed to join reorder task: {e}"))??;

    Ok(tauri::ipc::Response::new(out))
}

#[tauri::command]
pub async fn desktop_structural_rotate_doc(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    next_revision: u32,
    undo_snapshot_key: Option<String>,
    page_numbers: Vec<u32>,
    delta_degrees: i32,
) -> Result<u64, String> {
    #[cfg(debug_assertions)]
    let start = Instant::now();

    let current_source = state.get_doc_source(&doc_key)?;
    let source_for_work = current_source.clone();

    let (new_source, byte_len) =
        tauri::async_runtime::spawn_blocking(move || -> Result<(DocSource, usize), String> {
            let mut doc = load_lopdf_from_source(&source_for_work)?;
            let _ = apply_rotate_pages(&mut doc, page_numbers, delta_degrees)?;
            persist_lopdf_to_source(&mut doc, next_revision)
        })
        .await
        .map_err(|e| format!("Failed to join in-place rotate task: {e}"))??;

    if let Some(snapshot_key) = undo_snapshot_key {
        state.save_undo_snapshot(snapshot_key, doc_key.clone(), current_source)?;
    }
    state.register_doc(doc_key, next_revision, new_source)?;

    #[cfg(debug_assertions)]
    eprintln!(
        "[HezPDF][StructuralInPlace] rotate in {}ms",
        start.elapsed().as_millis()
    );

    Ok(byte_len as u64)
}

#[tauri::command]
pub async fn desktop_structural_delete_doc(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    next_revision: u32,
    undo_snapshot_key: Option<String>,
    page_numbers: Vec<u32>,
) -> Result<u64, String> {
    #[cfg(debug_assertions)]
    let start = Instant::now();

    let current_source = state.get_doc_source(&doc_key)?;
    let source_for_work = current_source.clone();

    let (new_source, byte_len) =
        tauri::async_runtime::spawn_blocking(move || -> Result<(DocSource, usize), String> {
            let mut doc = load_lopdf_from_source(&source_for_work)?;
            let _ = apply_delete_pages(&mut doc, page_numbers)?;
            persist_lopdf_to_source(&mut doc, next_revision)
        })
        .await
        .map_err(|e| format!("Failed to join in-place delete task: {e}"))??;

    if let Some(snapshot_key) = undo_snapshot_key {
        state.save_undo_snapshot(snapshot_key, doc_key.clone(), current_source)?;
    }
    state.register_doc(doc_key, next_revision, new_source)?;

    #[cfg(debug_assertions)]
    eprintln!(
        "[HezPDF][StructuralInPlace] delete in {}ms",
        start.elapsed().as_millis()
    );

    Ok(byte_len as u64)
}

#[tauri::command]
pub async fn desktop_structural_reorder_doc(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    next_revision: u32,
    undo_snapshot_key: Option<String>,
    new_order: Vec<u32>,
) -> Result<u64, String> {
    #[cfg(debug_assertions)]
    let start = Instant::now();

    let current_source = state.get_doc_source(&doc_key)?;
    let source_for_work = current_source.clone();

    let (new_source, byte_len) =
        tauri::async_runtime::spawn_blocking(move || -> Result<(DocSource, usize), String> {
            let mut doc = load_lopdf_from_source(&source_for_work)?;
            let _ = apply_reorder_pages(&mut doc, new_order)?;
            persist_lopdf_to_source(&mut doc, next_revision)
        })
        .await
        .map_err(|e| format!("Failed to join in-place reorder task: {e}"))??;

    if let Some(snapshot_key) = undo_snapshot_key {
        state.save_undo_snapshot(snapshot_key, doc_key.clone(), current_source)?;
    }
    state.register_doc(doc_key, next_revision, new_source)?;

    #[cfg(debug_assertions)]
    eprintln!(
        "[HezPDF][StructuralInPlace] reorder in {}ms",
        start.elapsed().as_millis()
    );

    Ok(byte_len as u64)
}

#[tauri::command]
pub async fn desktop_structural_restore_snapshot(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    next_revision: u32,
    restore_snapshot_key: String,
    save_current_as_key: Option<String>,
) -> Result<bool, String> {
    #[cfg(debug_assertions)]
    let start = Instant::now();

    let Some(restored_source) = state.take_or_get_undo_snapshot(&restore_snapshot_key)? else {
        return Ok(false);
    };

    if let Some(current_key) = save_current_as_key {
        let current_source = state.get_doc_source(&doc_key)?;
        state.save_undo_snapshot(current_key, doc_key.clone(), current_source)?;
    }

    state.force_register_doc_snapshot(doc_key, next_revision, restored_source)?;

    #[cfg(debug_assertions)]
    eprintln!(
        "[HezPDF][StructuralInPlace] restore_snapshot in {}ms",
        start.elapsed().as_millis()
    );

    Ok(true)
}

#[tauri::command]
pub async fn desktop_structural_get_doc_bytes(
    state: State<'_, RenderEngineState>,
    doc_key: String,
) -> Result<tauri::ipc::Response, String> {
    #[cfg(debug_assertions)]
    let start = Instant::now();

    let source = state.get_doc_source(&doc_key)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        match source {
            DocSource::Path(path) | DocSource::TempFile(path) => std::fs::read(&path)
                .map_err(|e| format!("Failed to read PDF bytes from '{}': {e}", path.display())),
            DocSource::InlineBytes(bytes) => Ok(bytes.as_ref().clone()),
        }
    })
    .await
    .map_err(|e| format!("Failed to join get_doc_bytes task: {e}"))??;

    #[cfg(debug_assertions)]
    eprintln!(
        "[HezPDF][StructuralInPlace] get_doc_bytes in {}ms",
        start.elapsed().as_millis()
    );

    Ok(tauri::ipc::Response::new(bytes))
}

static NEXT_ATOMIC_SAVE_ID: AtomicU64 = AtomicU64::new(1);

pub(crate) fn write_bytes_atomically(target: &Path, bytes: &[u8]) -> Result<usize, String> {
    if target.as_os_str().is_empty() {
        return Err("Target path is empty".to_string());
    }

    let parent = match target.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    if !parent.exists() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent directory '{}': {e}", parent.display()))?;
    }

    let seq = NEXT_ATOMIC_SAVE_ID.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!(".hezpdf_save_{}_{}.tmp", std::process::id(), seq));

    let write_res: Result<(), String> = (|| {
        let mut file = File::create(&tmp_path).map_err(|e| {
            format!(
                "Failed to create temporary save file '{}': {e}",
                tmp_path.display()
            )
        })?;
        file.write_all(bytes).map_err(|e| {
            format!(
                "Failed to write temporary save file '{}': {e}",
                tmp_path.display()
            )
        })?;
        file.sync_all().map_err(|e| {
            format!(
                "Failed to sync temporary save file '{}': {e}",
                tmp_path.display()
            )
        })?;
        drop(file);
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err);
    }

    let replaced = {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::ffi::OsStrExt;
            use windows::core::PCWSTR;
            use windows::Win32::Storage::FileSystem::{
                MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
            };

            let src_wide: Vec<u16> = tmp_path
                .as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let dst_wide: Vec<u16> = target
                .as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            unsafe {
                MoveFileExW(
                    PCWSTR(src_wide.as_ptr()),
                    PCWSTR(dst_wide.as_ptr()),
                    MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
                )
            }
            .map_err(|e| e.to_string())
        }
        #[cfg(not(target_os = "windows"))]
        {
            std::fs::rename(&tmp_path, target).map_err(|e| e.to_string())
        }
    };

    if let Err(_rename_err) = replaced {
        let fallback_res = std::fs::write(target, bytes);
        let _ = std::fs::remove_file(&tmp_path);
        fallback_res.map_err(|e| {
            format!(
                "Failed to save PDF to '{}': {e} (atomic replace error: {_rename_err})",
                target.display()
            )
        })?;
    }

    Ok(bytes.len())
}

#[tauri::command]
pub async fn desktop_save_doc_source_to_path(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    target_path: String,
) -> Result<usize, String> {
    let trimmed_target = target_path.trim().to_string();
    if trimmed_target.is_empty() {
        return Err("Target path is empty".to_string());
    }

    let source = state.get_doc_source(&doc_key)?;
    state.detach_path_snapshots_before_overwrite(Path::new(&trimmed_target));

    tauri::async_runtime::spawn_blocking(move || -> Result<usize, String> {
        let bytes = match source {
            DocSource::Path(path) | DocSource::TempFile(path) => std::fs::read(&path)
                .map_err(|e| format!("Failed to read PDF bytes from '{}': {e}", path.display()))?,
            DocSource::InlineBytes(bytes) => bytes.as_ref().clone(),
        };
        write_bytes_atomically(Path::new(&trimmed_target), &bytes)
    })
    .await
    .map_err(|e| format!("Failed to join save_doc_source_to_path task: {e}"))?
}

#[tauri::command]
pub async fn desktop_structural_delete_snapshots(
    state: State<'_, RenderEngineState>,
    snapshot_keys: Vec<String>,
) -> Result<(), String> {
    #[cfg(debug_assertions)]
    let start = Instant::now();

    state.delete_undo_snapshots(&snapshot_keys);

    #[cfg(debug_assertions)]
    eprintln!(
        "[HezPDF][StructuralInPlace] delete_snapshots in {}ms",
        start.elapsed().as_millis()
    );

    Ok(())
}

#[tauri::command]
pub async fn desktop_structural_extract_doc(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    page_numbers: Vec<u32>,
) -> Result<tauri::ipc::Response, String> {
    #[cfg(debug_assertions)]
    let start = Instant::now();

    let current_source = state.get_doc_source(&doc_key)?;

    let (out, kept_count) =
        tauri::async_runtime::spawn_blocking(move || -> Result<(Vec<u8>, usize), String> {
            let mut doc = load_lopdf_from_source(&current_source)?;
            if doc.is_encrypted() {
                return Err("encrypted-pdf".to_string());
            }

            let pages = doc.get_pages();
            let total = pages.len();
            if total == 0 {
                return Err("PDF document has no pages".to_string());
            }

            let mut kept_ordered: Vec<u32> = Vec::new();
            let mut kept_set: HashSet<u32> = HashSet::new();
            for p in page_numbers {
                if p >= 1 && (p as usize) <= total && kept_set.insert(p) {
                    kept_ordered.push(p);
                }
            }
            if kept_ordered.is_empty() {
                return Err("No valid pages specified to extract".to_string());
            }

            for &p in &kept_ordered {
                if let Some(&page_id) = pages.get(&p) {
                    materialize_page_inherited_attrs(&mut doc, page_id)?;
                }
            }

            let to_delete: Vec<u32> = (1..=(total as u32))
                .filter(|p| !kept_set.contains(p))
                .collect();

            if !to_delete.is_empty() {
                let any_kept_has_annots = kept_ordered.iter().any(|&p| {
                    pages
                        .get(&p)
                        .and_then(|&pid| doc.get_dictionary(pid).ok())
                        .map(|d| d.has(b"Annots"))
                        .unwrap_or(false)
                });

                if let Ok(catalog) = doc.catalog_mut() {
                    catalog.remove(b"Outlines");
                    catalog.remove(b"StructTreeRoot");
                    if !any_kept_has_annots {
                        catalog.remove(b"AcroForm");
                    }
                }

                doc.delete_pages(&to_delete);
            }

            let is_strictly_ascending = kept_ordered.windows(2).all(|w| w[0] < w[1]);
            if !is_strictly_ascending {
                let mut kept_sorted = kept_ordered.clone();
                kept_sorted.sort_unstable();
                let reorder_perm: Vec<u32> = kept_ordered
                    .iter()
                    .map(|orig_p| {
                        let pos = kept_sorted
                            .binary_search(orig_p)
                            .expect("kept page present in sorted list");
                        (pos + 1) as u32
                    })
                    .collect();
                let _ = apply_reorder_pages(&mut doc, reorder_perm)?;
            }

            doc.prune_objects();
            let out = save_doc_to_vec(&mut doc)?;
            Ok((out, kept_ordered.len()))
        })
        .await
        .map_err(|e| format!("Failed to join extract task: {e}"))??;

    #[cfg(debug_assertions)]
    eprintln!(
        "[HezPDF][StructuralInPlace] extract pages={} out_bytes={} in {}ms",
        kept_count,
        out.len(),
        start.elapsed().as_millis()
    );
    #[cfg(not(debug_assertions))]
    let _ = kept_count;

    Ok(tauri::ipc::Response::new(out))
}

#[tauri::command]
pub async fn desktop_structural_insert_blank_doc(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    next_revision: u32,
    undo_snapshot_key: Option<String>,
    insert_at_page: u32,
    width_pt: f64,
    height_pt: f64,
) -> Result<StructuralInsertResult, String> {
    #[cfg(debug_assertions)]
    let start = Instant::now();

    let current_source = state.get_doc_source(&doc_key)?;
    let source_for_work = current_source.clone();

    let (new_source, byte_len, total_pages) = tauri::async_runtime::spawn_blocking(
        move || -> Result<(DocSource, usize, u32), String> {
            let mut doc = load_lopdf_from_source(&source_for_work)?;
            if doc.is_encrypted() {
                return Err("encrypted-pdf".to_string());
            }

            let root_pages_id = doc
                .catalog()
                .map_err(|e| format!("Failed to read PDF catalog: {e}"))?
                .get(b"Pages")
                .and_then(|obj| obj.as_reference())
                .map_err(|e| format!("Failed to resolve root /Pages reference: {e}"))?;

            let mut existing_page_ids: Vec<ObjectId> = doc.get_pages().into_values().collect();
            for &page_id in &existing_page_ids {
                materialize_page_inherited_attrs(&mut doc, page_id)?;
            }
            for &page_id in &existing_page_ids {
                let page_dict = doc
                    .get_dictionary_mut(page_id)
                    .map_err(|e| format!("Failed to mutate page dictionary {:?}: {e}", page_id))?;
                page_dict.set("Parent", Object::Reference(root_pages_id));
            }

            let w = if width_pt.is_finite() && width_pt > 0.0 {
                width_pt
            } else {
                612.0
            };
            let h = if height_pt.is_finite() && height_pt > 0.0 {
                height_pt
            } else {
                792.0
            };

            let mut blank_dict = Dictionary::new();
            blank_dict.set("Type", Object::Name(b"Page".to_vec()));
            blank_dict.set("Parent", Object::Reference(root_pages_id));
            blank_dict.set(
                "MediaBox",
                Object::Array(vec![
                    Object::Real(0.0),
                    Object::Real(0.0),
                    Object::Real(w),
                    Object::Real(h),
                ]),
            );
            blank_dict.set("Resources", Object::Dictionary(Dictionary::new()));
            blank_dict.set("Rotate", Object::Integer(0));
            let blank_page_id = doc.add_object(Object::Dictionary(blank_dict));

            let insert_idx =
                ((insert_at_page.saturating_sub(1)) as usize).min(existing_page_ids.len());
            existing_page_ids.insert(insert_idx, blank_page_id);

            let total_pages = existing_page_ids.len() as u32;
            let kids: Vec<Object> = existing_page_ids
                .into_iter()
                .map(Object::Reference)
                .collect();
            let root_pages_dict = doc
                .get_dictionary_mut(root_pages_id)
                .map_err(|e| format!("Failed to mutate root /Pages dictionary: {e}"))?;
            root_pages_dict.set("Kids", Object::Array(kids));
            root_pages_dict.set("Count", Object::Integer(total_pages as i64));

            let (new_source, byte_len) = persist_lopdf_to_source(&mut doc, next_revision)?;
            Ok((new_source, byte_len, total_pages))
        },
    )
    .await
    .map_err(|e| format!("Failed to join insert_blank task: {e}"))??;

    if let Some(snapshot_key) = undo_snapshot_key {
        state.save_undo_snapshot(snapshot_key, doc_key.clone(), current_source)?;
    }
    state.register_doc(doc_key, next_revision, new_source)?;

    #[cfg(debug_assertions)]
    eprintln!(
        "[HezPDF][StructuralInPlace] insert_blank total_pages={} in {}ms",
        total_pages,
        start.elapsed().as_millis()
    );

    Ok(StructuralInsertResult {
        byte_len: byte_len as u64,
        total_pages,
        inserted_page_count: 1,
    })
}

#[tauri::command]
pub async fn desktop_structural_insert_doc(
    state: State<'_, RenderEngineState>,
    request: tauri::ipc::Request<'_>,
) -> Result<StructuralInsertResult, String> {
    #[cfg(debug_assertions)]
    let start = Instant::now();

    let doc_key = percent_decode_header(read_header_str(&request, "x-doc-key")?)?;
    let next_revision: u32 = read_header_str(&request, "x-next-revision")?
        .trim()
        .parse()
        .map_err(|e| format!("Invalid x-next-revision header: {e}"))?;
    let insert_at_page: u32 = read_header_str(&request, "x-insert-at-page")?
        .trim()
        .parse()
        .map_err(|e| format!("Invalid x-insert-at-page header: {e}"))?;
    let undo_snapshot_key: Option<String> = match request.headers().get("x-undo-snapshot-key") {
        Some(val) => {
            let s = val
                .to_str()
                .map_err(|e| format!("Invalid x-undo-snapshot-key header: {e}"))?;
            let decoded = percent_decode_header(s)?;
            if decoded.is_empty() {
                None
            } else {
                Some(decoded)
            }
        }
        None => None,
    };

    let payload = extract_raw_bytes(&request, "desktop_structural_insert_doc")?;
    let current_source = state.get_doc_source(&doc_key)?;
    let source_for_work = current_source.clone();

    let (new_source, byte_len, total_pages, inserted_page_count) =
        tauri::async_runtime::spawn_blocking(
            move || -> Result<(DocSource, usize, u32, u32), String> {
                let incoming_buffers = parse_length_prefixed_pdfs(&payload)?;

                let mut base_doc = load_lopdf_from_source(&source_for_work)?;
                if base_doc.is_encrypted() {
                    return Err("encrypted-pdf".to_string());
                }

                let base_root_pages_id = base_doc
                    .catalog()
                    .map_err(|e| format!("Failed to read base PDF catalog: {e}"))?
                    .get(b"Pages")
                    .and_then(|obj| obj.as_reference())
                    .map_err(|e| format!("Failed to resolve base root /Pages reference: {e}"))?;

                let mut base_kids: Vec<ObjectId> = base_doc.get_pages().into_values().collect();
                for &page_id in &base_kids {
                    materialize_page_inherited_attrs(&mut base_doc, page_id)?;
                }
                for &page_id in &base_kids {
                    let page_dict = base_doc.get_dictionary_mut(page_id).map_err(|e| {
                        format!("Failed to mutate base page dictionary {:?}: {e}", page_id)
                    })?;
                    page_dict.set("Parent", Object::Reference(base_root_pages_id));
                }

                let mut inserted_page_ids: Vec<ObjectId> = Vec::new();

                for buf in incoming_buffers {
                    let mut src_doc = Document::load_mem(buf)
                        .map_err(|e| format!("Failed to load incoming PDF: {e}"))?;
                    if src_doc.is_encrypted() {
                        return Err("encrypted-pdf".to_string());
                    }
                    if has_non_empty_acroform(&src_doc) {
                        return Err("incoming-has-acroform".to_string());
                    }

                    let pre_pages: Vec<ObjectId> = src_doc.get_pages().into_values().collect();
                    for page_id in pre_pages {
                        materialize_page_inherited_attrs(&mut src_doc, page_id)?;
                    }

                    let start_id = base_doc.max_id.saturating_add(1);
                    src_doc.renumber_objects_with(start_id);

                    let src_max_id = src_doc
                        .objects
                        .keys()
                        .map(|(id, _)| *id)
                        .max()
                        .unwrap_or(src_doc.max_id);
                    base_doc.max_id = base_doc.max_id.max(src_doc.max_id).max(src_max_id);

                    let renumbered_pages: Vec<ObjectId> =
                        src_doc.get_pages().into_values().collect();

                    let mut skip_ids: HashSet<ObjectId> = HashSet::new();
                    if let Ok(root_id) = src_doc
                        .trailer
                        .get(b"Root")
                        .and_then(|obj| obj.as_reference())
                    {
                        skip_ids.insert(root_id);
                    }
                    for (&obj_id, obj) in &src_doc.objects {
                        if let Object::Dictionary(dict) = obj {
                            if dict
                                .get(b"Type")
                                .ok()
                                .and_then(|t| t.as_name().ok())
                                == Some(b"Pages")
                            {
                                skip_ids.insert(obj_id);
                            }
                        }
                    }

                    for (obj_id, obj) in src_doc.objects {
                        if !skip_ids.contains(&obj_id) {
                            base_doc.objects.insert(obj_id, obj);
                        }
                    }

                    for page_id in renumbered_pages {
                        let page_dict = base_doc.get_dictionary_mut(page_id).map_err(|e| {
                            format!(
                                "Failed to mutate inserted page dictionary {:?}: {e}",
                                page_id
                            )
                        })?;
                        page_dict.set("Parent", Object::Reference(base_root_pages_id));
                        inserted_page_ids.push(page_id);
                    }
                }

                let inserted_page_count = inserted_page_ids.len() as u32;
                let insert_idx =
                    ((insert_at_page.saturating_sub(1)) as usize).min(base_kids.len());
                base_kids.splice(insert_idx..insert_idx, inserted_page_ids);

                let total_pages = base_kids.len() as u32;
                let kids_objects: Vec<Object> =
                    base_kids.into_iter().map(Object::Reference).collect();
                let root_pages_dict = base_doc
                    .get_dictionary_mut(base_root_pages_id)
                    .map_err(|e| format!("Failed to mutate base root /Pages dictionary: {e}"))?;
                root_pages_dict.set("Kids", Object::Array(kids_objects));
                root_pages_dict.set("Count", Object::Integer(total_pages as i64));

                let (new_source, byte_len) = persist_lopdf_to_source(&mut base_doc, next_revision)?;
                Ok((new_source, byte_len, total_pages, inserted_page_count))
            },
        )
        .await
        .map_err(|e| format!("Failed to join insert_doc task: {e}"))??;

    if let Some(snapshot_key) = undo_snapshot_key {
        state.save_undo_snapshot(snapshot_key, doc_key.clone(), current_source)?;
    }
    state.register_doc(doc_key, next_revision, new_source)?;

    #[cfg(debug_assertions)]
    eprintln!(
        "[HezPDF][StructuralInPlace] insert inserted={} total_pages={} in {}ms",
        inserted_page_count,
        total_pages,
        start.elapsed().as_millis()
    );

    Ok(StructuralInsertResult {
        byte_len: byte_len as u64,
        total_pages,
        inserted_page_count,
    })
}

fn sanitize_batch_export_file_name(raw: &str) -> Result<String, String> {
    let stripped = raw.trim().replace(['/', '\\', '\0'], "_");
    let cleaned = stripped.trim_matches(|c| c == '.' || c == ' ').to_string();
    if cleaned.is_empty() {
        return Err(format!("Invalid batch export file name: '{raw}'"));
    }
    Ok(cleaned)
}

fn is_forbidden_external_type(obj: &Object) -> bool {
    let Object::Dictionary(dict) = obj else {
        return false;
    };
    matches!(
        dict.get(b"Type").ok().and_then(|o| o.as_name().ok()),
        Some(b"Page" | b"Pages" | b"Catalog" | b"Outlines" | b"StructTreeRoot")
    )
}

fn collect_refs_from_object(obj: &Object, is_kept_page_root: bool, out_refs: &mut Vec<ObjectId>) {
    match obj {
        Object::Reference(id) => out_refs.push(*id),
        Object::Array(arr) => {
            for item in arr {
                collect_refs_from_object(item, false, out_refs);
            }
        }
        Object::Dictionary(dict) => {
            for (k, v) in dict.iter() {
                if is_kept_page_root
                    && matches!(k.as_slice(), b"Parent" | b"StructParents" | b"B")
                {
                    continue;
                }
                collect_refs_from_object(v, false, out_refs);
            }
        }
        Object::Stream(stream) => {
            for (_, v) in stream.dict.iter() {
                collect_refs_from_object(v, false, out_refs);
            }
        }
        _ => {}
    }
}

fn extract_pages_subset_to_file(
    base_doc: &Document,
    all_pages: &BTreeMap<u32, ObjectId>,
    requested_pages: &[u32],
    out_path: &Path,
) -> Result<u64, String> {
    if requested_pages.is_empty() {
        return Err(format!(
            "Batch export entry '{}' has no pages",
            out_path.display()
        ));
    }

    let mut kept_page_ids: Vec<ObjectId> = Vec::with_capacity(requested_pages.len());
    for &page_num in requested_pages {
        let Some(&page_id) = all_pages.get(&page_num) else {
            return Err(format!(
                "Requested page {page_num} is out of range (document has {} pages)",
                all_pages.len()
            ));
        };
        kept_page_ids.push(page_id);
    }

    let kept_page_set: HashSet<ObjectId> = kept_page_ids.iter().copied().collect();
    let mut out_doc = Document::with_version(base_doc.version.clone());

    let mut visited: HashSet<ObjectId> = HashSet::new();
    let mut queue: VecDeque<ObjectId> = VecDeque::new();
    for &page_id in &kept_page_ids {
        if visited.insert(page_id) {
            queue.push_back(page_id);
        }
    }

    let mut child_refs: Vec<ObjectId> = Vec::new();
    while let Some(obj_id) = queue.pop_front() {
        let Some(obj) = base_doc.objects.get(&obj_id) else {
            continue;
        };
        let is_kept_page = kept_page_set.contains(&obj_id);
        if !is_kept_page && is_forbidden_external_type(obj) {
            continue;
        }

        let cloned_obj = if is_kept_page {
            if let Object::Dictionary(dict) = obj {
                let mut page_dict = dict.clone();
                page_dict.remove(b"Parent");
                page_dict.remove(b"StructParents");
                page_dict.remove(b"B");
                Object::Dictionary(page_dict)
            } else {
                obj.clone()
            }
        } else {
            obj.clone()
        };

        out_doc.objects.insert(obj_id, cloned_obj);
        if obj_id.0 > out_doc.max_id {
            out_doc.max_id = obj_id.0;
        }

        child_refs.clear();
        collect_refs_from_object(obj, is_kept_page, &mut child_refs);
        for &ref_id in &child_refs {
            if visited.insert(ref_id) {
                queue.push_back(ref_id);
            }
        }
    }

    let root_pages_id = out_doc.new_object_id();
    for &page_id in &kept_page_set {
        if let Some(Object::Dictionary(page_dict)) = out_doc.objects.get_mut(&page_id) {
            page_dict.set("Parent", Object::Reference(root_pages_id));
        }
    }

    let mut root_pages_dict = Dictionary::new();
    root_pages_dict.set("Type", Object::Name(b"Pages".to_vec()));
    root_pages_dict.set(
        "Kids",
        Object::Array(kept_page_ids.iter().copied().map(Object::Reference).collect()),
    );
    root_pages_dict.set("Count", Object::Integer(kept_page_ids.len() as i64));
    out_doc
        .objects
        .insert(root_pages_id, Object::Dictionary(root_pages_dict));

    let mut catalog_dict = Dictionary::new();
    catalog_dict.set("Type", Object::Name(b"Catalog".to_vec()));
    catalog_dict.set("Pages", Object::Reference(root_pages_id));
    let catalog_id = out_doc.add_object(Object::Dictionary(catalog_dict));
    out_doc.trailer.set("Root", Object::Reference(catalog_id));

    let write_res = (|| -> Result<u64, String> {
        let file = File::create(out_path)
            .map_err(|e| format!("Failed to create '{}': {e}", out_path.display()))?;
        let mut writer = BufWriter::new(file);
        out_doc
            .save_to(&mut writer)
            .map_err(|e| format!("Failed to write '{}': {e}", out_path.display()))?;
        writer
            .flush()
            .map_err(|e| format!("Failed to flush '{}': {e}", out_path.display()))?;
        let file = writer
            .into_inner()
            .map_err(|e| format!("Failed to finalize writer for '{}': {e}", out_path.display()))?;
        let byte_len = file
            .metadata()
            .map_err(|e| format!("Failed to stat '{}': {e}", out_path.display()))?
            .len();
        Ok(byte_len)
    })();

    if write_res.is_err() {
        let _ = std::fs::remove_file(out_path);
    }
    write_res
}

#[tauri::command]
pub async fn desktop_structural_batch_export_to_dir(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    output_dir: String,
    entries: Vec<BatchExportEntry>,
) -> Result<BatchExportResult, String> {
    #[cfg(debug_assertions)]
    let start = Instant::now();

    if entries.is_empty() {
        return Ok(BatchExportResult {
            exported_count: 0,
            total_bytes_written: 0,
        });
    }

    let current_source = state.get_doc_source(&doc_key)?;

    let result = tauri::async_runtime::spawn_blocking(move || -> Result<BatchExportResult, String> {
        let trimmed_dir = output_dir.trim();
        if trimmed_dir.is_empty() {
            return Err("Output directory cannot be empty".to_string());
        }
        let out_dir_path = PathBuf::from(trimmed_dir);
        if !out_dir_path.exists() {
            std::fs::create_dir_all(&out_dir_path).map_err(|e| {
                format!(
                    "Failed to create output directory '{}': {e}",
                    out_dir_path.display()
                )
            })?;
        } else if !out_dir_path.is_dir() {
            return Err(format!(
                "Output path '{}' is not a directory",
                out_dir_path.display()
            ));
        }

        let mut base_doc = load_lopdf_from_source(&current_source)?;
        if base_doc.is_encrypted() {
            return Err("encrypted-pdf".to_string());
        }
        if has_non_empty_acroform(&base_doc) {
            return Err("has-acroform".to_string());
        }

        let all_pages: BTreeMap<u32, ObjectId> = base_doc.get_pages();
        for &page_id in all_pages.values() {
            materialize_page_inherited_attrs(&mut base_doc, page_id)?;
        }

        // Pre-sanitize file names and build full output paths
        let tasks: Vec<(PathBuf, Vec<u32>)> = entries
            .into_iter()
            .map(|entry| {
                let safe_name = sanitize_batch_export_file_name(&entry.file_name)?;
                Ok((out_dir_path.join(safe_name), entry.pages))
            })
            .collect::<Result<Vec<_>, String>>()?;

        let max_threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .min(tasks.len())
            .max(1);

        let next_idx = AtomicUsize::new(0);
        let aborted = AtomicBool::new(false);
        let exported_count = AtomicU32::new(0);
        let total_bytes_written = AtomicU64::new(0);
        let first_error: Mutex<Option<String>> = Mutex::new(None);

        std::thread::scope(|s| {
            for _ in 0..max_threads {
                let base_doc_ref = &base_doc;
                let all_pages_ref = &all_pages;
                let tasks_ref = &tasks;
                let next_idx_ref = &next_idx;
                let aborted_ref = &aborted;
                let exported_count_ref = &exported_count;
                let total_bytes_ref = &total_bytes_written;
                let first_error_ref = &first_error;

                s.spawn(move || loop {
                    if aborted_ref.load(Ordering::Relaxed) {
                        break;
                    }
                    let idx = next_idx_ref.fetch_add(1, Ordering::Relaxed);
                    if idx >= tasks_ref.len() {
                        break;
                    }
                    let (ref out_path, ref pages) = tasks_ref[idx];
                    match extract_pages_subset_to_file(base_doc_ref, all_pages_ref, pages, out_path)
                    {
                        Ok(written) => {
                            exported_count_ref.fetch_add(1, Ordering::Relaxed);
                            total_bytes_ref.fetch_add(written, Ordering::Relaxed);
                        }
                        Err(err) => {
                            aborted_ref.store(true, Ordering::Relaxed);
                            if let Ok(mut guard) = first_error_ref.lock() {
                                if guard.is_none() {
                                    *guard = Some(err);
                                }
                            }
                            break;
                        }
                    }
                });
            }
        });

        if let Some(err) = first_error.into_inner().ok().flatten() {
            return Err(err);
        }

        Ok(BatchExportResult {
            exported_count: exported_count.load(Ordering::Relaxed),
            total_bytes_written: total_bytes_written.load(Ordering::Relaxed),
        })
    })
    .await
    .map_err(|e| format!("Failed to join batch_export task: {e}"))??;

    #[cfg(debug_assertions)]
    eprintln!(
        "[HezPDF][StructuralInPlace] batch_export files={} total={:.2}MB in {}ms",
        result.exported_count,
        result.total_bytes_written as f64 / (1024.0 * 1024.0),
        start.elapsed().as_millis()
    );

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_bytes_atomically_creates_and_overwrites_without_temp_leftovers() {
        let unique = format!(
            "hezpdf_atomic_save_test_{}_{}",
            std::process::id(),
            NEXT_ATOMIC_SAVE_ID.fetch_add(1, Ordering::Relaxed)
        );
        let dir = std::env::temp_dir().join(unique);
        let target = dir.join("nested").join("output.pdf");

        let payload_v1 = b"%PDF-1.7\n%v1-initial-content\n%%EOF\n";
        let written_v1 = write_bytes_atomically(&target, payload_v1).expect("initial atomic write");
        assert_eq!(written_v1, payload_v1.len());
        assert_eq!(std::fs::read(&target).expect("read v1"), payload_v1);

        let payload_v2 = b"%PDF-1.7\n%v2-updated-content-longer-bytes\n%%EOF\n";
        let written_v2 = write_bytes_atomically(&target, payload_v2).expect("overwrite atomic write");
        assert_eq!(written_v2, payload_v2.len());
        assert_eq!(std::fs::read(&target).expect("read v2"), payload_v2);

        let parent = target.parent().expect("parent dir");
        let leftovers: Vec<String> = std::fs::read_dir(parent)
            .expect("read parent dir")
            .filter_map(|e| e.ok())
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|name| name.starts_with(".hezpdf_save_"))
            .collect();
        assert!(leftovers.is_empty(), "Expected no temp leftovers, found: {leftovers:?}");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
