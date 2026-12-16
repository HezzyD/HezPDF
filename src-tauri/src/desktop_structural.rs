use lopdf::{Document, Object, ObjectId};
use std::collections::{BTreeSet, HashSet};
#[cfg(debug_assertions)]
use std::time::Instant;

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
            let cur: i64 = resolve_inherited_page_attr(&doc, page_id, b"Rotate")
                .and_then(|obj| match resolve_object(&doc, &obj)? {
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

        let result = save_doc_to_vec(&mut doc)?;

        #[cfg(debug_assertions)]
        eprintln!(
            "[HezPDF][Structural] rotate pages={} in {}ms",
            rotated_count,
            start.elapsed().as_millis()
        );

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

        doc.delete_pages(&targets);
        doc.prune_objects();

        let result = save_doc_to_vec(&mut doc)?;

        #[cfg(debug_assertions)]
        eprintln!(
            "[HezPDF][Structural] delete pages={} in {}ms",
            targets.len(),
            start.elapsed().as_millis()
        );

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
                    if let Some(inherited) = resolve_inherited_page_attr(&doc, page_id, key) {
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

        let result = save_doc_to_vec(&mut doc)?;

        #[cfg(debug_assertions)]
        eprintln!(
            "[HezPDF][Structural] reorder pages={} in {}ms",
            total,
            start.elapsed().as_millis()
        );

        Ok(result)
    })
    .await
    .map_err(|e| format!("Failed to join reorder task: {e}"))??;

    Ok(tauri::ipc::Response::new(out))
}
