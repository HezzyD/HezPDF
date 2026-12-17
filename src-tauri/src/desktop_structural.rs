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

fn apply_delete_pages(doc: &mut Document, page_numbers: Vec<u32>) -> Result<usize, String> {
    if doc.is_encrypted() {
        return Err("encrypted-pdf".to_string());
    }

    let total = doc.get_pages().len();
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

    let deleted_count = targets.len();
    doc.delete_pages(&targets);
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

    state.register_doc(doc_key, next_revision, restored_source)?;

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
