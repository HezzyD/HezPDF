use crate::desktop_render::{temp_render_dir, DocSource, RenderEngineState, NEXT_TEMP_DOC_ID};
use lopdf::{Document, Object, ObjectId};
use std::collections::{BTreeSet, HashSet};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::sync::atomic::Ordering;
#[cfg(debug_assertions)]
use std::time::Instant;
use tauri::State;

const INHERITABLE_PAGE_KEYS: [&[u8]; 4] = [b"MediaBox", b"CropBox", b"Rotate", b"Resources"];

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
