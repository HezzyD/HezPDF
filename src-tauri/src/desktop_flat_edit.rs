use crate::desktop_flat_edit_fonts::{
    custom_fonts_dir_for_app, infer_source_bold_italic, plan_text_edit_fonts,
    unpack_worker_font_payload,
};
use crate::desktop_flat_edit_preserve::{
    apply_page_preservation_to_doc_source, capture_page_preservation_snapshot,
    prune_orphaned_fxf_fonts_in_doc_source, PagePreservationSnapshot, PreservationEdits,
};
use crate::desktop_render::{temp_render_dir, DocSource, RenderEngineState, INLINE_BYTES_THRESHOLD, NEXT_TEMP_DOC_ID};
pub use crate::pdfium_worker::{
    FlatBoundsNorm, FlatImageObject, FlatObjectTransformOp, FlatPageClassification, FlatPathObject,
    FlatTextLineObject,
};
use crate::pdfium_worker::{split_text_runs_by_scope, WorkerFlatPageInspection, WorkerRequest};
use lopdf::content::Content;
use lopdf::{Dictionary, Document, Object, ObjectId};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::State;

const MAX_FORM_SCAN_DEPTH: usize = 8;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatPageInspectionResult {
    pub page_index: usize,
    pub width_pt: f32,
    pub height_pt: f32,
    pub text_lines: Vec<FlatTextLineObject>,
    pub images: Vec<FlatImageObject>,
    pub paths: Vec<FlatPathObject>,
    pub paths_truncated: bool,
    pub total_path_count: usize,
    pub page_classification: FlatPageClassification,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatEditMutationResult {
    pub next_revision: u64,
    pub undo_snapshot_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_bounds_norm: Option<FlatBoundsNorm>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_line_count: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum PageSharedFormInfo {
    None,
    Specific {
        shared_ordinal_paths: HashSet<Vec<usize>>,
        expected_top_form_count: usize,
    },
    AllFormsShared,
}

fn is_form_ordinal_path_shared(
    info: &PageSharedFormInfo,
    ordinal_path: &[usize],
    worker_top_form_count: usize,
) -> bool {
    if ordinal_path.is_empty() {
        return false;
    }
    match info {
        PageSharedFormInfo::None => false,
        PageSharedFormInfo::AllFormsShared => true,
        PageSharedFormInfo::Specific {
            shared_ordinal_paths,
            expected_top_form_count,
        } => {
            if *expected_top_form_count != worker_top_form_count {
                return true;
            }
            for k in 1..=ordinal_path.len() {
                if shared_ordinal_paths.contains(&ordinal_path[..k]) {
                    return true;
                }
            }
            false
        }
    }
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

fn get_xobject_dict<'a>(
    doc: &'a Document,
    resources: &'a Dictionary,
) -> Option<&'a Dictionary> {
    let xobj_entry = resources.get(b"XObject").ok()?;
    match doc.dereference(xobj_entry) {
        Ok((_, Object::Dictionary(d))) => Some(d),
        _ => None,
    }
}

fn is_form_xobject_stream<'a>(
    doc: &'a Document,
    obj: &'a Object,
) -> Option<(ObjectId, &'a lopdf::Stream)> {
    let (resolved_id, resolved_obj) = doc.dereference(obj).ok()?;
    let obj_id = resolved_id?;
    let Object::Stream(stream) = resolved_obj else {
        return None;
    };
    let subtype = stream.dict.get(b"Subtype").ok()?;
    let Ok((_, Object::Name(name))) = doc.dereference(subtype) else {
        return None;
    };
    if name.as_slice() == b"Form" {
        Some((obj_id, stream))
    } else {
        None
    }
}

fn collect_page_form_xobject_ids(
    doc: &Document,
    resources: Option<&Dictionary>,
    visited: &mut HashSet<ObjectId>,
    out_ids: &mut HashSet<ObjectId>,
    depth: usize,
) {
    if depth >= MAX_FORM_SCAN_DEPTH {
        return;
    }
    let Some(res_dict) = resources else {
        return;
    };
    let Some(xobj_dict) = get_xobject_dict(doc, res_dict) else {
        return;
    };
    for (_, entry) in xobj_dict.iter() {
        if let Some((form_id, form_stream)) = is_form_xobject_stream(doc, entry) {
            out_ids.insert(form_id);
            if visited.insert(form_id) {
                let child_res = form_stream
                    .dict
                    .get(b"Resources")
                    .ok()
                    .and_then(|o| match doc.dereference(o) {
                        Ok((_, Object::Dictionary(d))) => Some(d),
                        _ => None,
                    });
                collect_page_form_xobject_ids(doc, child_res, visited, out_ids, depth + 1);
            }
        }
    }
}

fn walk_stream_for_shared_form_ordinals(
    doc: &Document,
    content_bytes: &[u8],
    resources: Option<&Dictionary>,
    shared_form_ids: &HashSet<ObjectId>,
    prefix: &[usize],
    shared_ordinal_paths: &mut HashSet<Vec<usize>>,
    active_forms: &mut HashSet<ObjectId>,
    depth: usize,
) -> Result<usize, ()> {
    if depth >= MAX_FORM_SCAN_DEPTH || content_bytes.is_empty() {
        return Ok(0);
    }
    let content = Content::decode(content_bytes).map_err(|_| ())?;
    let Some(res_dict) = resources else {
        return Ok(0);
    };
    let Some(xobj_dict) = get_xobject_dict(doc, res_dict) else {
        return Ok(0);
    };

    let mut form_ordinal: usize = 0;
    for op in &content.operations {
        if op.operator != "Do" {
            continue;
        }
        let Some(Object::Name(xobj_name)) = op.operands.first() else {
            continue;
        };
        let Ok(entry) = xobj_dict.get(xobj_name.as_slice()) else {
            continue;
        };
        let Some((form_id, form_stream)) = is_form_xobject_stream(doc, entry) else {
            continue;
        };

        let mut ord_path = Vec::with_capacity(prefix.len() + 1);
        ord_path.extend_from_slice(prefix);
        ord_path.push(form_ordinal);
        form_ordinal += 1;

        if shared_form_ids.contains(&form_id) {
            shared_ordinal_paths.insert(ord_path);
            // Any descendant inside a shared Form XObject is also treated as shared
            continue;
        }

        if active_forms.insert(form_id) {
            let child_bytes = form_stream
                .decompressed_content()
                .unwrap_or_else(|_| form_stream.content.clone());
            let child_res = form_stream
                .dict
                .get(b"Resources")
                .ok()
                .and_then(|o| match doc.dereference(o) {
                    Ok((_, Object::Dictionary(d))) => Some(d),
                    _ => None,
                })
                .or(Some(res_dict));
            let _ = walk_stream_for_shared_form_ordinals(
                doc,
                &child_bytes,
                child_res,
                shared_form_ids,
                &ord_path,
                shared_ordinal_paths,
                active_forms,
                depth + 1,
            );
            active_forms.remove(&form_id);
        }
    }

    Ok(form_ordinal)
}

fn detect_page_shared_forms_in_doc(doc: &Document, page_index: usize) -> PageSharedFormInfo {
    let pages = doc.get_pages();
    let target_page_num = match u32::try_from(page_index).ok().and_then(|i| i.checked_add(1)) {
        Some(n) => n,
        None => return PageSharedFormInfo::None,
    };
    let Some(&target_page_id) = pages.get(&target_page_num) else {
        return PageSharedFormInfo::None;
    };

    let mut form_ref_counts: HashMap<ObjectId, usize> = HashMap::new();
    let mut target_page_forms: HashSet<ObjectId> = HashSet::new();

    for (&page_num, &page_id) in &pages {
        let resources = resolve_inherited_page_resources(doc, page_id);
        let mut visited = HashSet::new();
        let mut page_forms = HashSet::new();
        collect_page_form_xobject_ids(doc, resources, &mut visited, &mut page_forms, 0);
        if page_num == target_page_num {
            target_page_forms = page_forms.clone();
        }
        for fid in page_forms {
            *form_ref_counts.entry(fid).or_insert(0) += 1;
        }
    }

    let shared_form_ids: HashSet<ObjectId> = target_page_forms
        .into_iter()
        .filter(|fid| form_ref_counts.get(fid).copied().unwrap_or(0) > 1)
        .collect();

    if shared_form_ids.is_empty() {
        return PageSharedFormInfo::None;
    }

    let content_bytes = doc.get_page_content(target_page_id);
    if content_bytes.is_empty() {
        return PageSharedFormInfo::AllFormsShared;
    }
    let resources = resolve_inherited_page_resources(doc, target_page_id);
    let mut shared_ordinal_paths = HashSet::new();
    let mut active_forms = HashSet::new();

    match walk_stream_for_shared_form_ordinals(
        doc,
        &content_bytes,
        resources,
        &shared_form_ids,
        &[],
        &mut shared_ordinal_paths,
        &mut active_forms,
        0,
    ) {
        Ok(expected_top_form_count) => PageSharedFormInfo::Specific {
            shared_ordinal_paths,
            expected_top_form_count,
        },
        Err(()) => PageSharedFormInfo::AllFormsShared,
    }
}

fn detect_page_shared_forms(source: &DocSource, page_index: usize) -> PageSharedFormInfo {
    let doc_res = match source {
        DocSource::Path(path) | DocSource::TempFile(path) => Document::load(path),
        DocSource::InlineBytes(bytes) => Document::load_mem(bytes),
    };
    let Ok(doc) = doc_res else {
        return PageSharedFormInfo::AllFormsShared;
    };
    detect_page_shared_forms_in_doc(&doc, page_index)
}

fn apply_shared_form_flags(
    worker: WorkerFlatPageInspection,
    shared_info: &PageSharedFormInfo,
) -> FlatPageInspectionResult {
    let top_count = worker.top_level_form_count;

    let text_lines = worker
        .text_lines
        .into_iter()
        .map(|mut w| {
            w.item.is_shared_form = w
                .form_ordinal_paths
                .iter()
                .any(|ord| is_form_ordinal_path_shared(shared_info, ord, top_count));
            w.item
        })
        .collect();

    let images = worker
        .images
        .into_iter()
        .map(|mut w| {
            w.item.is_shared_form =
                is_form_ordinal_path_shared(shared_info, &w.form_ordinal_path, top_count);
            w.item
        })
        .collect();

    let paths = worker
        .paths
        .into_iter()
        .map(|mut w| {
            w.item.is_shared_form =
                is_form_ordinal_path_shared(shared_info, &w.form_ordinal_path, top_count);
            w.item
        })
        .collect();

    FlatPageInspectionResult {
        page_index: worker.page_index,
        width_pt: worker.width_pt,
        height_pt: worker.height_pt,
        text_lines,
        images,
        paths,
        paths_truncated: worker.paths_truncated,
        total_path_count: worker.total_path_count,
        page_classification: worker.page_classification,
    }
}

async fn run_worker_inspect(
    state: &RenderEngineState,
    doc_key: &str,
    revision: u32,
    page_index: u32,
) -> Result<WorkerFlatPageInspection, String> {
    let req = WorkerRequest::FlatEditInspectPage {
        doc_key: doc_key.to_string(),
        revision,
        page_index,
    };
    let rx = state.enqueue_query(doc_key.to_string(), revision, 0, req)?;
    let bytes = rx
        .await
        .map_err(|_| "Worker dropped FlatEditInspectPage channel".to_string())??;
    serde_json::from_slice(&bytes)
        .map_err(|e| format!("Invalid FlatEditInspectPage worker JSON payload: {e}"))
}

async fn ensure_targets_not_in_shared_form(
    state: &RenderEngineState,
    doc_key: &str,
    revision: u32,
    page_index: usize,
    source: &DocSource,
    target_paths: &[Vec<usize>],
) -> Result<(), String> {
    let nested_paths: Vec<&[usize]> = target_paths
        .iter()
        .filter(|p| p.len() > 1)
        .map(|p| p.as_slice())
        .collect();
    if nested_paths.is_empty() {
        return Ok(());
    }

    let source_clone = source.clone();
    let shared_info = tauri::async_runtime::spawn_blocking(move || {
        detect_page_shared_forms(&source_clone, page_index)
    })
    .await
    .map_err(|e| format!("Shared Form XObject scan task failed: {e}"))?;

    match shared_info {
        PageSharedFormInfo::None => Ok(()),
        PageSharedFormInfo::AllFormsShared => Err(
            "SHARED_FORM_XOBJECT: Cannot edit objects inside a Form XObject shared across multiple pages"
                .to_string(),
        ),
        PageSharedFormInfo::Specific { .. } => {
            let page_idx_u32 = u32::try_from(page_index)
                .map_err(|_| format!("Page index {page_index} exceeds u32 range"))?;
            let worker_info = run_worker_inspect(state, doc_key, revision, page_idx_u32).await?;
            let top_count = worker_info.top_level_form_count;

            for target in nested_paths {
                // Find the deepest enclosing form mapping whose object_path is a strict prefix of target
                let matched_ord = worker_info
                    .form_mappings
                    .iter()
                    .filter(|m| {
                        m.object_path.len() < target.len()
                            && target.starts_with(&m.object_path)
                    })
                    .max_by_key(|m| m.object_path.len())
                    .map(|m| m.form_ordinal_path.as_slice());

                match matched_ord {
                    Some(ord) if is_form_ordinal_path_shared(&shared_info, ord, top_count) => {
                        return Err(
                            "SHARED_FORM_XOBJECT: Cannot edit objects inside a Form XObject shared across multiple pages"
                                .to_string(),
                        );
                    }
                    None => {
                        return Err(
                            "SHARED_FORM_XOBJECT: Unable to verify enclosing Form XObject ownership"
                                .to_string(),
                        );
                    }
                    Some(_) => {}
                }
            }
            Ok(())
        }
    }
}

fn allocate_mutation_output_path(
    current_source: &DocSource,
    next_rev_hint: u32,
) -> Result<Option<PathBuf>, String> {
    let use_temp_file = match current_source {
        DocSource::InlineBytes(bytes) => bytes.len() > INLINE_BYTES_THRESHOLD,
        DocSource::Path(path) | DocSource::TempFile(path) => std::fs::metadata(path)
            .map(|m| m.len() as usize > INLINE_BYTES_THRESHOLD)
            .unwrap_or(true),
    };
    if !use_temp_file {
        return Ok(None);
    }

    let dir = temp_render_dir();
    if !dir.exists() {
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create HezPDF-Render temp dir: {e}"))?;
    }
    let seq = NEXT_TEMP_DOC_ID.fetch_add(1, Ordering::Relaxed);
    Ok(Some(dir.join(format!("doc_{seq}_r{next_rev_hint}.pdf"))))
}

async fn capture_preservation_async(
    source: &DocSource,
    page_index: usize,
) -> Option<PagePreservationSnapshot> {
    let source_clone = source.clone();
    tauri::async_runtime::spawn_blocking(move || {
        capture_page_preservation_snapshot(&source_clone, page_index)
            .ok()
            .flatten()
    })
    .await
    .ok()
    .flatten()
}

async fn apply_preservation_async(
    new_source: DocSource,
    page_index: usize,
    snapshot: Option<PagePreservationSnapshot>,
    edits: PreservationEdits,
) -> Result<DocSource, String> {
    let snap = match snapshot {
        Some(s) => s,
        None if !edits.injected_tracking.is_empty() => PagePreservationSnapshot::empty(page_index),
        None => {
            return tauri::async_runtime::spawn_blocking(move || {
                prune_orphaned_fxf_fonts_in_doc_source(new_source, page_index)
            })
            .await
            .map_err(|e| format!("Orphan FXF font cleanup task failed: {e}"))?;
        }
    };
    tauri::async_runtime::spawn_blocking(move || {
        apply_page_preservation_to_doc_source(new_source, &snap, &edits)
    })
    .await
    .map_err(|e| format!("Type 3 / inline-image / text-tracking preservation task failed: {e}"))?
}

#[inline]
fn apply_affine6(m: [f64; 6], x: f64, y: f64) -> (f64, f64) {
    (
        m[4] + m[0] * x + m[2] * y,
        m[5] + m[1] * x + m[3] * y,
    )
}

#[inline]
fn mul_affine6(outer: [f64; 6], inner: [f64; 6]) -> [f64; 6] {
    [
        outer[0] * inner[0] + outer[2] * inner[1],
        outer[1] * inner[0] + outer[3] * inner[1],
        outer[0] * inner[2] + outer[2] * inner[3],
        outer[1] * inner[2] + outer[3] * inner[3],
        outer[0] * inner[4] + outer[2] * inner[5] + outer[4],
        outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
    ]
}

#[inline]
fn invert_affine6(m: [f64; 6]) -> Option<[f64; 6]> {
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

fn resolve_display_transform(worker_info: &WorkerFlatPageInspection) -> [f64; 6] {
    let m = worker_info.display_transform;
    if m.iter().all(|v| v.is_finite()) && invert_affine6(m).is_some() {
        m
    } else {
        [
            1.0,
            0.0,
            0.0,
            -1.0,
            0.0,
            (worker_info.height_pt as f64).max(1.0),
        ]
    }
}

fn match_type3_ordinals_for_paths(
    snapshot: &PagePreservationSnapshot,
    worker_info: &WorkerFlatPageInspection,
    target_paths: &[Vec<usize>],
) -> Vec<usize> {
    if snapshot.type3_blocks.is_empty() || target_paths.is_empty() {
        return Vec::new();
    }
    let disp = resolve_display_transform(worker_info);
    let page_w = (worker_info.width_pt as f64).max(1.0);
    let page_h = (worker_info.height_pt as f64).max(1.0);
    let target_set: HashSet<&[usize]> = target_paths.iter().map(|p| p.as_slice()).collect();
    let mut matched = Vec::new();

    for line in &worker_info.text_lines {
        if !line.item.raw_font_name.is_empty() {
            continue;
        }
        let targeted = line
            .item
            .object_paths
            .iter()
            .any(|p| target_set.contains(p.as_slice()));
        if !targeted {
            continue;
        }
        let b = &line.item.bounds_norm;
        let x0 = b.x * page_w;
        let x1 = (b.x + b.width) * page_w;
        let y0 = b.y * page_h;
        let y1 = (b.y + b.height) * page_h;
        let target_vx = if disp[0] + disp[2] >= 0.0 { x0 } else { x1 };
        let target_vy = if disp[1] + disp[3] >= 0.0 { y0 } else { y1 };

        let mut best_ord: Option<usize> = None;
        let mut best_dist = 24.0f64;
        for blk in &snapshot.type3_blocks {
            let (bx_vis, by_vis) = apply_affine6(disp, blk.eff_origin.0, blk.eff_origin.1);
            let d = (bx_vis - target_vx).hypot(by_vis - target_vy);
            if d < best_dist {
                best_dist = d;
                best_ord = Some(blk.ordinal);
            }
        }
        if let Some(ord) = best_ord {
            matched.push(ord);
        }
    }
    matched
}

fn match_tracked_ordinals_for_paths(
    snapshot: &PagePreservationSnapshot,
    worker_info: &WorkerFlatPageInspection,
    target_paths: &[Vec<usize>],
) -> Vec<usize> {
    if snapshot.tracked_text_blocks.is_empty() || target_paths.is_empty() {
        return Vec::new();
    }
    let disp = resolve_display_transform(worker_info);
    let page_w = (worker_info.width_pt as f64).max(1.0);
    let page_h = (worker_info.height_pt as f64).max(1.0);
    let target_set: HashSet<&[usize]> = target_paths.iter().map(|p| p.as_slice()).collect();
    let mut matched = HashSet::new();

    for line in &worker_info.text_lines {
        let targeted = line
            .item
            .object_paths
            .iter()
            .any(|p| target_set.contains(p.as_slice()));
        if !targeted {
            continue;
        }
        let b = &line.item.bounds_norm;
        let x0 = b.x * page_w;
        let x1 = (b.x + b.width) * page_w;
        let y0 = b.y * page_h;
        let y1 = (b.y + b.height) * page_h;
        let target_vx = if disp[0] + disp[2] >= 0.0 { x0 } else { x1 };
        let target_vy = if disp[1] + disp[3] >= 0.0 { y0 } else { y1 };

        for blk in &snapshot.tracked_text_blocks {
            let (bx_vis, by_vis) = apply_affine6(disp, blk.eff_origin.0, blk.eff_origin.1);
            let inside_expanded = bx_vis >= x0 - 8.0
                && bx_vis <= x1 + 8.0
                && by_vis >= y0 - 8.0
                && by_vis <= y1 + 8.0;
            let near_origin = (bx_vis - target_vx).hypot(by_vis - target_vy) <= 16.0;
            if inside_expanded || near_origin {
                matched.insert(blk.ordinal);
            }
        }
    }
    matched.into_iter().collect()
}

fn display_op_to_pdf_affine(
    op: &FlatObjectTransformOp,
    worker_info: &WorkerFlatPageInspection,
) -> [f64; 6] {
    let page_w = (worker_info.width_pt as f64).max(1.0);
    let page_h = (worker_info.height_pt as f64).max(1.0);
    let display_aff = resolve_display_transform(worker_info);
    let Some(display_inv) = invert_affine6(display_aff) else {
        return [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
    };

    let t_vis = if let Some(m) = op.display_matrix {
        if m.iter().all(|v| v.is_finite()) {
            m
        } else {
            [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]
        }
    } else {
        let sx = op.scale_x;
        let sy = op.scale_y;
        let dx = op.dx_norm * page_w;
        let dy = op.dy_norm * page_h;
        let (p_vx, p_vy) = match (op.pivot_x_norm, op.pivot_y_norm) {
            (Some(px), Some(py)) if px.is_finite() && py.is_finite() => {
                (px * page_w, py * page_h)
            }
            _ => {
                let target_set: HashSet<&[usize]> =
                    op.object_paths.iter().map(|p| p.as_slice()).collect();
                let mut min_x = f64::INFINITY;
                let mut min_y = f64::INFINITY;
                let mut max_x = f64::NEG_INFINITY;
                let mut max_y = f64::NEG_INFINITY;
                let mut extend = |b: &crate::pdfium_worker::FlatBoundsNorm| {
                    min_x = min_x.min(b.x * page_w);
                    min_y = min_y.min(b.y * page_h);
                    max_x = max_x.max((b.x + b.width) * page_w);
                    max_y = max_y.max((b.y + b.height) * page_h);
                };
                for line in &worker_info.text_lines {
                    if line
                        .item
                        .object_paths
                        .iter()
                        .any(|p| target_set.contains(p.as_slice()))
                    {
                        extend(&line.item.bounds_norm);
                    }
                }
                for img in &worker_info.images {
                    if target_set.contains(img.item.object_path.as_slice()) {
                        extend(&img.item.bounds_norm);
                    }
                }
                for path in &worker_info.paths {
                    if target_set.contains(path.item.object_path.as_slice()) {
                        extend(&path.item.bounds_norm);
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
        [
            sx,
            0.0,
            0.0,
            sy,
            dx + (1.0 - sx) * p_vx,
            dy + (1.0 - sy) * p_vy,
        ]
    };

    mul_affine6(display_inv, mul_affine6(t_vis, display_aff))
}

struct TempFileCleanupGuard {
    path: Option<PathBuf>,
}

impl TempFileCleanupGuard {
    fn new(path: Option<PathBuf>) -> Self {
        Self { path }
    }

    fn track_doc_source(&mut self, source: &DocSource) {
        if let DocSource::TempFile(p) = source {
            self.track(p.clone());
        }
    }

    fn track(&mut self, path: PathBuf) {
        if self.path.as_ref() == Some(&path) {
            return;
        }
        if let Some(prev) = self.path.replace(path) {
            let _ = std::fs::remove_file(prev);
        }
    }

    fn disarm(&mut self) {
        self.path = None;
    }
}

impl Drop for TempFileCleanupGuard {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

async fn finalize_mutation_doc_source(
    output_path: Option<PathBuf>,
    worker_bytes: Vec<u8>,
    next_rev_hint: u32,
) -> Result<DocSource, String> {
    if let Some(temp_path) = output_path {
        if !temp_path.is_file() {
            return Err("Flat-edit worker did not produce output temp file".to_string());
        }
        return Ok(DocSource::TempFile(temp_path));
    }

    if worker_bytes.is_empty() {
        return Err("Flat-edit worker returned empty PDF bytes".to_string());
    }

    if worker_bytes.len() <= INLINE_BYTES_THRESHOLD {
        Ok(DocSource::InlineBytes(Arc::new(worker_bytes)))
    } else {
        let seq = NEXT_TEMP_DOC_ID.fetch_add(1, Ordering::Relaxed);
        let temp_path = tauri::async_runtime::spawn_blocking(move || {
            let dir = temp_render_dir();
            if !dir.exists() {
                std::fs::create_dir_all(&dir)
                    .map_err(|e| format!("Failed to create HezPDF-Render temp dir: {e}"))?;
            }
            let file_path = dir.join(format!("doc_{seq}_r{next_rev_hint}.pdf"));
            std::fs::write(&file_path, &worker_bytes)
                .map_err(|e| format!("Failed to write flat-edit temp PDF: {e}"))?;
            Ok::<PathBuf, String>(file_path)
        })
        .await
        .map_err(|e| format!("Flat-edit temp PDF write task failed: {e}"))??;
        Ok(DocSource::TempFile(temp_path))
    }
}

#[tauri::command]
pub async fn desktop_flat_edit_inspect_page(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    page_index: usize,
) -> Result<FlatPageInspectionResult, String> {
    let page_idx_u32 = u32::try_from(page_index)
        .map_err(|_| format!("Page index {page_index} exceeds u32 range"))?;
    let (source, revision) = state.get_doc_source_and_revision(&doc_key)?;

    let shared_fut = tauri::async_runtime::spawn_blocking(move || {
        detect_page_shared_forms(&source, page_index)
    });
    let worker_info = run_worker_inspect(&state, &doc_key, revision, page_idx_u32).await?;
    let shared_info = shared_fut
        .await
        .unwrap_or(PageSharedFormInfo::AllFormsShared);

    Ok(apply_shared_form_flags(worker_info, &shared_info))
}

#[tauri::command]
pub async fn desktop_flat_edit_transform_objects(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    page_index: usize,
    ops: Vec<FlatObjectTransformOp>,
    coalesce_key: Option<String>,
) -> Result<FlatEditMutationResult, String> {
    if ops.is_empty() {
        return Err("No transform operations provided".to_string());
    }
    let page_idx_u32 = u32::try_from(page_index)
        .map_err(|_| format!("Page index {page_index} exceeds u32 range"))?;
    let (current_source, revision) = state.get_doc_source_and_revision(&doc_key)?;

    let all_target_paths: Vec<Vec<usize>> = ops
        .iter()
        .flat_map(|op| op.object_paths.iter().cloned())
        .collect();
    ensure_targets_not_in_shared_form(
        &state,
        &doc_key,
        revision,
        page_index,
        &current_source,
        &all_target_paths,
    )
    .await?;

    let preservation_snap = capture_preservation_async(&current_source, page_index).await;
    let mut preservation_edits = PreservationEdits::default();
    if let Some(ref snap) = preservation_snap {
        if !snap.type3_blocks.is_empty() || !snap.tracked_text_blocks.is_empty() {
            if let Ok(worker_info) = run_worker_inspect(&state, &doc_key, revision, page_idx_u32).await {
                for op in &ops {
                    let pdf_aff = display_op_to_pdf_affine(op, &worker_info);
                    for ord in match_type3_ordinals_for_paths(snap, &worker_info, &op.object_paths) {
                        preservation_edits.transformed_type3.insert(ord, pdf_aff);
                    }
                    for ord in match_tracked_ordinals_for_paths(snap, &worker_info, &op.object_paths) {
                        preservation_edits.transformed_tracked.insert(ord, pdf_aff);
                    }
                }
            }
        }
    }

    let next_rev_hint = revision.saturating_add(1);
    let output_path = allocate_mutation_output_path(&current_source, next_rev_hint)?;
    let mut temp_guard = TempFileCleanupGuard::new(output_path.clone());
    let req = WorkerRequest::FlatEditTransformObjects {
        doc_key: doc_key.clone(),
        revision,
        page_index: page_idx_u32,
        ops,
        output_path: output_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
    };
    let rx = state.enqueue_query(doc_key.clone(), revision, 0, req)?;
    let worker_bytes = rx
        .await
        .map_err(|_| "Worker dropped FlatEditTransformObjects channel".to_string())??;

    let new_source = finalize_mutation_doc_source(output_path, worker_bytes, next_rev_hint).await?;
    temp_guard.track_doc_source(&new_source);
    let new_source =
        apply_preservation_async(new_source, page_index, preservation_snap, preservation_edits)
            .await?;
    temp_guard.track_doc_source(&new_source);

    let (next_revision, undo_snapshot_key) = state.commit_flat_edit_mutation(
        &doc_key,
        revision,
        current_source,
        new_source,
        &[page_index],
        coalesce_key.as_deref(),
    )?;
    temp_guard.disarm();

    Ok(FlatEditMutationResult {
        next_revision,
        undo_snapshot_key,
        created_bounds_norm: None,
        created_line_count: None,
    })
}

#[tauri::command]
pub async fn desktop_flat_edit_delete_objects(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    page_index: usize,
    object_paths: Vec<Vec<usize>>,
) -> Result<FlatEditMutationResult, String> {
    if object_paths.is_empty() {
        return Err("No object paths provided for deletion".to_string());
    }
    let page_idx_u32 = u32::try_from(page_index)
        .map_err(|_| format!("Page index {page_index} exceeds u32 range"))?;
    let (current_source, revision) = state.get_doc_source_and_revision(&doc_key)?;

    ensure_targets_not_in_shared_form(
        &state,
        &doc_key,
        revision,
        page_index,
        &current_source,
        &object_paths,
    )
    .await?;

    let preservation_snap = capture_preservation_async(&current_source, page_index).await;
    let mut preservation_edits = PreservationEdits::default();
    if let Some(ref snap) = preservation_snap {
        if !snap.type3_blocks.is_empty() || !snap.tracked_text_blocks.is_empty() {
            if let Ok(worker_info) = run_worker_inspect(&state, &doc_key, revision, page_idx_u32).await {
                for ord in match_type3_ordinals_for_paths(snap, &worker_info, &object_paths) {
                    preservation_edits.deleted_type3_indices.insert(ord);
                }
                for ord in match_tracked_ordinals_for_paths(snap, &worker_info, &object_paths) {
                    preservation_edits.deleted_tracked_indices.insert(ord);
                }
            }
        }
    }

    let next_rev_hint = revision.saturating_add(1);
    let output_path = allocate_mutation_output_path(&current_source, next_rev_hint)?;
    let mut temp_guard = TempFileCleanupGuard::new(output_path.clone());
    let req = WorkerRequest::FlatEditDeleteObjects {
        doc_key: doc_key.clone(),
        revision,
        page_index: page_idx_u32,
        object_paths,
        output_path: output_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
    };
    let rx = state.enqueue_query(doc_key.clone(), revision, 0, req)?;
    let worker_bytes = rx
        .await
        .map_err(|_| "Worker dropped FlatEditDeleteObjects channel".to_string())??;

    let new_source = finalize_mutation_doc_source(output_path, worker_bytes, next_rev_hint).await?;
    temp_guard.track_doc_source(&new_source);
    let new_source =
        apply_preservation_async(new_source, page_index, preservation_snap, preservation_edits)
            .await?;
    temp_guard.track_doc_source(&new_source);

    let (next_revision, undo_snapshot_key) = state.commit_flat_edit_mutation(
        &doc_key,
        revision,
        current_source,
        new_source,
        &[page_index],
        None,
    )?;
    temp_guard.disarm();

    Ok(FlatEditMutationResult {
        next_revision,
        undo_snapshot_key,
        created_bounds_norm: None,
        created_line_count: None,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatUpdateTextLineRequest {
    pub object_paths: Vec<Vec<usize>>,
    pub new_text: String,
    #[serde(default)]
    pub align: Option<String>,
    #[serde(default)]
    pub font_id: Option<String>,
    #[serde(default)]
    pub replacement_scope: Option<String>,
    #[serde(default)]
    pub selection_start: Option<usize>,
    #[serde(default)]
    pub selection_end: Option<usize>,
    #[serde(default)]
    pub font_size_pt: Option<f32>,
    #[serde(default)]
    pub fill_color_hex: Option<String>,
    #[serde(default)]
    pub bold: Option<bool>,
    #[serde(default)]
    pub italic: Option<bool>,
    #[serde(default)]
    pub letter_spacing_pt: Option<f32>,
    #[serde(default)]
    pub coalesce_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatJoinParagraphRequest {
    pub line_object_paths: Vec<Vec<Vec<usize>>>,
    pub new_text: String,
    #[serde(default)]
    pub max_width_pt: Option<f32>,
    #[serde(default)]
    pub no_wrap: Option<bool>,
    #[serde(default)]
    pub line_height_pt: Option<f32>,
    #[serde(default)]
    pub align: Option<String>,
    #[serde(default)]
    pub font_id: Option<String>,
    #[serde(default)]
    pub font_size_pt: Option<f32>,
    #[serde(default)]
    pub fill_color_hex: Option<String>,
    #[serde(default)]
    pub bold: Option<bool>,
    #[serde(default)]
    pub italic: Option<bool>,
    #[serde(default)]
    pub letter_spacing_pt: Option<f32>,
}

fn normalize_align_str(raw: Option<&str>) -> String {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("center") => "center".to_string(),
        Some("right") => "right".to_string(),
        _ => "left".to_string(),
    }
}

fn parse_hex_rgb(hex: &str) -> Result<[u32; 4], String> {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() != 6 || !clean.is_ascii() {
        return Err(format!("Invalid fillColorHex '{hex}'; expected #RRGGBB"));
    }
    let r = u8::from_str_radix(&clean[0..2], 16)
        .map_err(|_| format!("Invalid red channel in '{hex}'"))?;
    let g = u8::from_str_radix(&clean[2..4], 16)
        .map_err(|_| format!("Invalid green channel in '{hex}'"))?;
    let b = u8::from_str_radix(&clean[4..6], 16)
        .map_err(|_| format!("Invalid blue channel in '{hex}'"))?;
    Ok([r as u32, g as u32, b as u32, 255])
}

async fn run_delete_objects_internal(
    state: &RenderEngineState,
    doc_key: &str,
    revision: u32,
    page_index: usize,
    current_source: DocSource,
    object_paths: Vec<Vec<usize>>,
    coalesce_key: Option<&str>,
) -> Result<FlatEditMutationResult, String> {
    let page_idx_u32 = u32::try_from(page_index)
        .map_err(|_| format!("Page index {page_index} exceeds u32 range"))?;
    let preservation_snap = capture_preservation_async(&current_source, page_index).await;
    let mut preservation_edits = PreservationEdits::default();
    if let Some(ref snap) = preservation_snap {
        if !snap.type3_blocks.is_empty() || !snap.tracked_text_blocks.is_empty() {
            if let Ok(worker_info) = run_worker_inspect(&state, doc_key, revision, page_idx_u32).await {
                for ord in match_type3_ordinals_for_paths(snap, &worker_info, &object_paths) {
                    preservation_edits.deleted_type3_indices.insert(ord);
                }
                for ord in match_tracked_ordinals_for_paths(snap, &worker_info, &object_paths) {
                    preservation_edits.deleted_tracked_indices.insert(ord);
                }
            }
        }
    }

    let next_rev_hint = revision.saturating_add(1);
    let output_path = allocate_mutation_output_path(&current_source, next_rev_hint)?;
    let mut temp_guard = TempFileCleanupGuard::new(output_path.clone());
    let req = WorkerRequest::FlatEditDeleteObjects {
        doc_key: doc_key.to_string(),
        revision,
        page_index: page_idx_u32,
        object_paths,
        output_path: output_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
    };
    let rx = state.enqueue_query(doc_key.to_string(), revision, 0, req)?;
    let worker_bytes = rx
        .await
        .map_err(|_| "Worker dropped FlatEditDeleteObjects channel".to_string())??;

    let new_source = finalize_mutation_doc_source(output_path, worker_bytes, next_rev_hint).await?;
    temp_guard.track_doc_source(&new_source);
    let new_source =
        apply_preservation_async(new_source, page_index, preservation_snap, preservation_edits)
            .await?;
    temp_guard.track_doc_source(&new_source);

    let (next_revision, undo_snapshot_key) = state.commit_flat_edit_mutation(
        doc_key,
        revision,
        current_source,
        new_source,
        &[page_index],
        coalesce_key,
    )?;
    temp_guard.disarm();
    Ok(FlatEditMutationResult {
        next_revision,
        undo_snapshot_key,
        created_bounds_norm: None,
        created_line_count: None,
    })
}

#[tauri::command]
pub async fn desktop_flat_edit_update_text_line(
    app: tauri::AppHandle,
    state: State<'_, RenderEngineState>,
    doc_key: String,
    page_index: usize,
    req: FlatUpdateTextLineRequest,
) -> Result<FlatEditMutationResult, String> {
    if req.object_paths.is_empty() {
        return Err("No object paths provided for text line update".to_string());
    }
    let page_idx_u32 = u32::try_from(page_index)
        .map_err(|_| format!("Page index {page_index} exceeds u32 range"))?;
    let (current_source, revision) = state.get_doc_source_and_revision(&doc_key)?;

    ensure_targets_not_in_shared_form(
        &state,
        &doc_key,
        revision,
        page_index,
        &current_source,
        &req.object_paths,
    )
    .await?;

    if req.new_text.is_empty() {
        return run_delete_objects_internal(
            &state,
            &doc_key,
            revision,
            page_index,
            current_source,
            req.object_paths,
            req.coalesce_key.as_deref(),
        )
        .await;
    }

    let fill_color_rgba = match req.fill_color_hex.as_deref() {
        Some(hex) if !hex.trim().is_empty() => Some(parse_hex_rgb(hex)?),
        _ => None,
    };
    let letter_spacing_pt = req.letter_spacing_pt;
    let align = normalize_align_str(req.align.as_deref());
    let scope = req
        .replacement_scope
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_else(|| "whole-block".to_string());

    // Inspect primary text object font
    let inspect_req = WorkerRequest::FlatEditInspectFont {
        doc_key: doc_key.clone(),
        revision,
        page_index: page_idx_u32,
        object_path: req.object_paths[0].clone(),
    };
    let inspect_rx = state.enqueue_query(doc_key.clone(), revision, 0, inspect_req)?;
    let raw_font_payload = inspect_rx
        .await
        .map_err(|_| "Worker dropped FlatEditInspectFont channel".to_string())??;
    let (meta, embedded_slice) = unpack_worker_font_payload(&raw_font_payload)?;
    let embedded_bytes = embedded_slice.to_vec();

    let has_font_override = req
        .font_id
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    let (src_bold, src_italic) = infer_source_bold_italic(&meta);
    let effective_bold = req.bold.filter(|&b| b != src_bold);
    let effective_italic = req.italic.filter(|&i| i != src_italic);
    let allow_original_font =
        !has_font_override && effective_bold.is_none() && effective_italic.is_none();
    let is_property_only_single_obj = allow_original_font
        && req.object_paths.len() == 1
        && !meta.existing_text.is_empty()
        && crate::pdfium_worker::flat_edit_roundtrip_text_matches(
            &meta.existing_text,
            &req.new_text,
        );

    let (
        runs,
        try_in_place_fast_path,
        replacement_char_widths_em,
        original_char_widths_em,
        standard_font_fallback,
        subset_font_bytes,
        reuse_page_font_target,
    ) = if is_property_only_single_obj {
        (
            vec![crate::pdfium_worker::FlatTextRunSpec {
                text: req.new_text.clone(),
                use_replacement_font: false,
            }],
            true,
            HashMap::new(),
            HashMap::new(),
            None,
            Vec::new(),
            None,
        )
    } else {
        let custom_dir = custom_fonts_dir_for_app(&app);
        let source_for_plan = current_source.clone();
        let new_text_for_plan = req.new_text.clone();
        let font_id_for_plan = req.font_id.clone();
        let bold_opt = effective_bold;
        let italic_opt = effective_italic;
        let sel_start = req.selection_start;
        let sel_end = req.selection_end;
        let scope_for_plan = scope.clone();

        let plan = tauri::async_runtime::spawn_blocking(move || {
            // For "missing-chars" / "selection", determine exact subset chars first by inspecting coverage
            let mut subset_hint = new_text_for_plan.clone();
            if scope_for_plan == "selection" {
                if let (Some(s), Some(e)) = (sel_start, sel_end) {
                    let chars: Vec<char> = new_text_for_plan.chars().collect();
                    let s_c = s.min(chars.len());
                    let e_c = e.min(chars.len()).max(s_c);
                    let sel_str: String = chars[s_c..e_c].iter().collect();
                    if !sel_str.is_empty() {
                        subset_hint = sel_str;
                    }
                }
            }
            plan_text_edit_fonts(
                &source_for_plan,
                page_index,
                &meta,
                &embedded_bytes,
                custom_dir.as_deref(),
                &new_text_for_plan,
                &subset_hint,
                font_id_for_plan.as_deref(),
                bold_opt,
                italic_opt,
                allow_original_font,
            )
        })
        .await
        .map_err(|e| format!("Text edit font planning task failed: {e}"))??;

        let runs = if allow_original_font && plan.can_edit_in_place {
            vec![crate::pdfium_worker::FlatTextRunSpec {
                text: req.new_text.clone(),
                use_replacement_font: false,
            }]
        } else {
            split_text_runs_by_scope(
                &req.new_text,
                &scope,
                &plan.covered_in_original,
                req.selection_start,
                req.selection_end,
            )
        };
        let try_in_place_fast_path = allow_original_font && plan.can_edit_in_place;
        let reuse_target = if plan.reuse_same_page_font {
            Some(crate::pdfium_worker::PageFontReuseTarget {
                base_family: plan.target_base_family,
                desired_bold: plan.target_bold,
                desired_italic: plan.target_italic,
            })
        } else {
            None
        };
        (
            runs,
            try_in_place_fast_path,
            plan.replacement_char_widths_em,
            plan.original_char_widths_em,
            plan.standard_font_fallback,
            plan.subset_font_bytes,
            reuse_target,
        )
    };

    let preservation_snap = capture_preservation_async(&current_source, page_index).await;
    let next_rev_hint = revision.saturating_add(1);
    let output_path = allocate_mutation_output_path(&current_source, next_rev_hint)?;
    let mut temp_guard = TempFileCleanupGuard::new(output_path.clone());
    let worker_req = WorkerRequest::FlatEditUpdateTextLine {
        doc_key: doc_key.clone(),
        revision,
        page_index: page_idx_u32,
        object_paths: req.object_paths,
        new_text: req.new_text,
        align,
        try_in_place_fast_path,
        runs,
        font_size_pt_override: req.font_size_pt,
        fill_color_rgba,
        letter_spacing_pt,
        replacement_char_widths_em,
        original_char_widths_em,
        standard_font_fallback,
        reuse_page_font_target,
        output_path: output_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
    };

    let rx = state.enqueue_query_with_payload(
        doc_key.clone(),
        revision,
        0,
        worker_req,
        subset_font_bytes,
    )?;
    let worker_bytes = rx
        .await
        .map_err(|_| "Worker dropped FlatEditUpdateTextLine channel".to_string())??;
    let (edit_meta, worker_pdf_bytes) =
        crate::pdfium_worker::unpack_text_edit_mutation_payload(&worker_bytes)?;

    let new_source =
        finalize_mutation_doc_source(output_path, worker_pdf_bytes, next_rev_hint).await?;
    temp_guard.track_doc_source(&new_source);
    let preservation_edits = PreservationEdits {
        injected_tracking: edit_meta.injected_tracking,
        excluded_tracked_origins: edit_meta.excluded_pre_origins,
        edited_origin_pairs: edit_meta.edited_origin_pairs,
        ..Default::default()
    };
    let new_source =
        apply_preservation_async(new_source, page_index, preservation_snap, preservation_edits)
            .await?;
    temp_guard.track_doc_source(&new_source);

    let (next_revision, undo_snapshot_key) = state.commit_flat_edit_mutation(
        &doc_key,
        revision,
        current_source,
        new_source,
        &[page_index],
        req.coalesce_key.as_deref(),
    )?;
    temp_guard.disarm();

    Ok(FlatEditMutationResult {
        next_revision,
        undo_snapshot_key,
        created_bounds_norm: None,
        created_line_count: None,
    })
}

#[tauri::command]
pub async fn desktop_flat_edit_join_paragraph(
    app: tauri::AppHandle,
    state: State<'_, RenderEngineState>,
    doc_key: String,
    page_index: usize,
    req: FlatJoinParagraphRequest,
) -> Result<FlatEditMutationResult, String> {
    if req.line_object_paths.is_empty() {
        return Err("Join into Paragraph requires at least 1 selected line".to_string());
    }
    let all_paths: Vec<Vec<usize>> = req
        .line_object_paths
        .iter()
        .flat_map(|line| line.iter().cloned())
        .collect();
    if all_paths.is_empty() {
        return Err("No object paths provided for Join into Paragraph".to_string());
    }
    let page_idx_u32 = u32::try_from(page_index)
        .map_err(|_| format!("Page index {page_index} exceeds u32 range"))?;
    let (current_source, revision) = state.get_doc_source_and_revision(&doc_key)?;

    ensure_targets_not_in_shared_form(
        &state,
        &doc_key,
        revision,
        page_index,
        &current_source,
        &all_paths,
    )
    .await?;

    if req.new_text.is_empty() {
        return run_delete_objects_internal(
            &state,
            &doc_key,
            revision,
            page_index,
            current_source,
            all_paths,
            None,
        )
        .await;
    }

    let fill_color_rgba = match req.fill_color_hex.as_deref() {
        Some(hex) if !hex.trim().is_empty() => Some(parse_hex_rgb(hex)?),
        _ => None,
    };
    let letter_spacing_pt = req.letter_spacing_pt;
    let align = normalize_align_str(req.align.as_deref());

    let inspect_req = WorkerRequest::FlatEditInspectFont {
        doc_key: doc_key.clone(),
        revision,
        page_index: page_idx_u32,
        object_path: all_paths[0].clone(),
    };
    let inspect_rx = state.enqueue_query(doc_key.clone(), revision, 0, inspect_req)?;
    let raw_font_payload = inspect_rx
        .await
        .map_err(|_| "Worker dropped FlatEditInspectFont channel".to_string())??;
    let (meta, embedded_slice) = unpack_worker_font_payload(&raw_font_payload)?;
    let embedded_bytes = embedded_slice.to_vec();

    let has_font_override = req
        .font_id
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    let (src_bold, src_italic) = infer_source_bold_italic(&meta);
    let effective_bold = req.bold.filter(|&b| b != src_bold);
    let effective_italic = req.italic.filter(|&i| i != src_italic);
    let has_style_override = effective_bold.is_some() || effective_italic.is_some();
    let allow_original_font = !has_font_override && !has_style_override;

    let custom_dir = custom_fonts_dir_for_app(&app);
    let source_for_plan = current_source.clone();
    let new_text_for_plan = req.new_text.clone();
    let font_id_for_plan = req.font_id.clone();
    let bold_opt = effective_bold;
    let italic_opt = effective_italic;

    let plan = tauri::async_runtime::spawn_blocking(move || {
        plan_text_edit_fonts(
            &source_for_plan,
            page_index,
            &meta,
            &embedded_bytes,
            custom_dir.as_deref(),
            &new_text_for_plan,
            &new_text_for_plan,
            font_id_for_plan.as_deref(),
            bold_opt,
            italic_opt,
            allow_original_font,
        )
    })
    .await
    .map_err(|e| format!("Paragraph font planning task failed: {e}"))??;

    let use_replacement_font = !plan.can_edit_in_place || !allow_original_font;
    let char_widths_em = if use_replacement_font {
        plan.replacement_char_widths_em
    } else {
        plan.original_char_widths_em
    };
    let font_payload = plan.subset_font_bytes;

    let preservation_snap = capture_preservation_async(&current_source, page_index).await;
    let next_rev_hint = revision.saturating_add(1);
    let output_path = allocate_mutation_output_path(&current_source, next_rev_hint)?;
    let mut temp_guard = TempFileCleanupGuard::new(output_path.clone());
    let worker_req = WorkerRequest::FlatEditJoinParagraph {
        doc_key: doc_key.clone(),
        revision,
        page_index: page_idx_u32,
        line_object_paths: req.line_object_paths,
        new_text: req.new_text,
        max_width_pt: req.max_width_pt,
        no_wrap: req.no_wrap.unwrap_or(false),
        line_height_pt: req.line_height_pt,
        align,
        use_replacement_font,
        font_size_pt_override: req.font_size_pt,
        fill_color_rgba,
        letter_spacing_pt,
        char_widths_em,
        standard_font_fallback: plan.standard_font_fallback,
        reuse_page_font_target: if plan.reuse_same_page_font {
            Some(crate::pdfium_worker::PageFontReuseTarget {
                base_family: plan.target_base_family,
                desired_bold: plan.target_bold,
                desired_italic: plan.target_italic,
            })
        } else {
            None
        },
        output_path: output_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
    };

    let rx = state.enqueue_query_with_payload(
        doc_key.clone(),
        revision,
        0,
        worker_req,
        font_payload,
    )?;
    let worker_bytes = rx
        .await
        .map_err(|_| "Worker dropped FlatEditJoinParagraph channel".to_string())??;
    let (edit_meta, worker_pdf_bytes) =
        crate::pdfium_worker::unpack_text_edit_mutation_payload(&worker_bytes)?;

    let new_source =
        finalize_mutation_doc_source(output_path, worker_pdf_bytes, next_rev_hint).await?;
    temp_guard.track_doc_source(&new_source);
    let preservation_edits = PreservationEdits {
        injected_tracking: edit_meta.injected_tracking,
        excluded_tracked_origins: edit_meta.excluded_pre_origins,
        edited_origin_pairs: edit_meta.edited_origin_pairs,
        ..Default::default()
    };
    let new_source =
        apply_preservation_async(new_source, page_index, preservation_snap, preservation_edits)
            .await?;
    temp_guard.track_doc_source(&new_source);

    let (next_revision, undo_snapshot_key) = state.commit_flat_edit_mutation(
        &doc_key,
        revision,
        current_source,
        new_source,
        &[page_index],
        None,
    )?;
    temp_guard.disarm();

    Ok(FlatEditMutationResult {
        next_revision,
        undo_snapshot_key,
        created_bounds_norm: edit_meta.created_bounds_norm,
        created_line_count: edit_meta.created_line_count,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatUpdatePathStyleRequest {
    pub object_paths: Vec<Vec<usize>>,
    #[serde(default)]
    pub stroke_color_hex: Option<String>,
    #[serde(default)]
    pub fill_color_hex: Option<String>,
    #[serde(default)]
    pub stroke_width_pt: Option<f32>,
    #[serde(default)]
    pub line_style: Option<String>,
    #[serde(default)]
    pub opacity: Option<f32>,
}

fn validate_optional_color_patch(raw: Option<&str>, label: &str) -> Result<Option<String>, String> {
    let Some(s) = raw else {
        return Ok(None);
    };
    let trimmed = s.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("none")
        || trimmed.eq_ignore_ascii_case("transparent")
    {
        return Ok(Some("none".to_string()));
    }
    let _ = parse_hex_rgb(trimmed).map_err(|_| format!("Invalid {label} '{trimmed}'; expected #RRGGBB or 'none'"))?;
    Ok(Some(trimmed.to_string()))
}

#[tauri::command]
pub async fn desktop_flat_edit_update_path_style(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    page_index: usize,
    req: FlatUpdatePathStyleRequest,
) -> Result<FlatEditMutationResult, String> {
    if req.object_paths.is_empty() {
        return Err("No object paths provided for path style update".to_string());
    }
    let stroke_color = validate_optional_color_patch(req.stroke_color_hex.as_deref(), "strokeColorHex")?;
    let fill_color = validate_optional_color_patch(req.fill_color_hex.as_deref(), "fillColorHex")?;
    let page_idx_u32 = u32::try_from(page_index)
        .map_err(|_| format!("Page index {page_index} exceeds u32 range"))?;
    let (current_source, revision) = state.get_doc_source_and_revision(&doc_key)?;

    ensure_targets_not_in_shared_form(
        &state,
        &doc_key,
        revision,
        page_index,
        &current_source,
        &req.object_paths,
    )
    .await?;

    let preservation_snap = capture_preservation_async(&current_source, page_index).await;
    let next_rev_hint = revision.saturating_add(1);
    let output_path = allocate_mutation_output_path(&current_source, next_rev_hint)?;
    let mut temp_guard = TempFileCleanupGuard::new(output_path.clone());
    let worker_req = WorkerRequest::FlatEditUpdatePathStyle {
        doc_key: doc_key.clone(),
        revision,
        page_index: page_idx_u32,
        object_paths: req.object_paths,
        stroke_color,
        fill_color,
        stroke_width_pt: req.stroke_width_pt,
        line_style: req.line_style,
        opacity: req.opacity,
        output_path: output_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
    };

    let rx = state.enqueue_query(doc_key.clone(), revision, 0, worker_req)?;
    let worker_bytes = rx
        .await
        .map_err(|_| "Worker dropped FlatEditUpdatePathStyle channel".to_string())??;

    let new_source = finalize_mutation_doc_source(output_path, worker_bytes, next_rev_hint).await?;
    temp_guard.track_doc_source(&new_source);
    let new_source = apply_preservation_async(
        new_source,
        page_index,
        preservation_snap,
        PreservationEdits::default(),
    )
    .await?;
    temp_guard.track_doc_source(&new_source);

    let (next_revision, undo_snapshot_key) = state.commit_flat_edit_mutation(
        &doc_key,
        revision,
        current_source,
        new_source,
        &[page_index],
        None,
    )?;
    temp_guard.disarm();

    Ok(FlatEditMutationResult {
        next_revision,
        undo_snapshot_key,
        created_bounds_norm: None,
        created_line_count: None,
    })
}

const MAX_REPLACE_IMAGE_FILE_BYTES: u64 = 64 * 1024 * 1024;

#[tauri::command]
pub async fn desktop_flat_edit_replace_image(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    page_index: usize,
    object_path: Vec<usize>,
    image_file_path: String,
) -> Result<FlatEditMutationResult, String> {
    if object_path.is_empty() {
        return Err("No object path provided for image replacement".to_string());
    }
    let page_idx_u32 = u32::try_from(page_index)
        .map_err(|_| format!("Page index {page_index} exceeds u32 range"))?;
    let (current_source, revision) = state.get_doc_source_and_revision(&doc_key)?;

    ensure_targets_not_in_shared_form(
        &state,
        &doc_key,
        revision,
        page_index,
        &current_source,
        std::slice::from_ref(&object_path),
    )
    .await?;

    let path_for_decode = image_file_path.trim().to_string();
    let (img_width, img_height, bgra_bytes) =
        tauri::async_runtime::spawn_blocking(move || -> Result<(u32, u32, Vec<u8>), String> {
            let meta = std::fs::metadata(&path_for_decode)
                .map_err(|e| format!("Failed to stat image file '{path_for_decode}': {e}"))?;
            if meta.len() > MAX_REPLACE_IMAGE_FILE_BYTES {
                return Err("Replacement image exceeds 64 MiB limit".to_string());
            }
            let raw = std::fs::read(&path_for_decode)
                .map_err(|e| format!("Failed to read image file '{path_for_decode}': {e}"))?;
            let decoded = image::load_from_memory(&raw)
                .map_err(|e| format!("Failed to decode replacement image: {e}"))?;
            let mut rgba = decoded.to_rgba8();
            let (w, h) = rgba.dimensions();
            if w == 0 || h == 0 {
                return Err("Replacement image has zero dimensions".to_string());
            }
            // Convert RGBA -> BGRA for PDFium FPDFBitmap_Create(..., alpha=1)
            for px in rgba.chunks_exact_mut(4) {
                px.swap(0, 2);
            }
            Ok((w, h, rgba.into_raw()))
        })
        .await
        .map_err(|e| format!("Image decode task failed: {e}"))??;

    let preservation_snap = capture_preservation_async(&current_source, page_index).await;
    let next_rev_hint = revision.saturating_add(1);
    let output_path = allocate_mutation_output_path(&current_source, next_rev_hint)?;
    let mut temp_guard = TempFileCleanupGuard::new(output_path.clone());
    let worker_req = WorkerRequest::FlatEditReplaceImage {
        doc_key: doc_key.clone(),
        revision,
        page_index: page_idx_u32,
        object_path,
        img_width,
        img_height,
        output_path: output_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
    };

    let rx = state.enqueue_query_with_payload(
        doc_key.clone(),
        revision,
        0,
        worker_req,
        bgra_bytes,
    )?;
    let worker_bytes = rx
        .await
        .map_err(|_| "Worker dropped FlatEditReplaceImage channel".to_string())??;

    let new_source = finalize_mutation_doc_source(output_path, worker_bytes, next_rev_hint).await?;
    temp_guard.track_doc_source(&new_source);
    let new_source = apply_preservation_async(
        new_source,
        page_index,
        preservation_snap,
        PreservationEdits::default(),
    )
    .await?;
    temp_guard.track_doc_source(&new_source);

    let (next_revision, undo_snapshot_key) = state.commit_flat_edit_mutation(
        &doc_key,
        revision,
        current_source,
        new_source,
        &[page_index],
        None,
    )?;
    temp_guard.disarm();

    Ok(FlatEditMutationResult {
        next_revision,
        undo_snapshot_key,
        created_bounds_norm: None,
        created_line_count: None,
    })
}

#[tauri::command]
pub async fn desktop_flat_edit_reorder_objects(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    page_index: usize,
    object_paths: Vec<Vec<usize>>,
    action: String,
) -> Result<FlatEditMutationResult, String> {
    if object_paths.is_empty() {
        return Err("No object paths provided for z-order reorder".to_string());
    }
    let norm_action = action.trim().to_ascii_lowercase();
    if !matches!(norm_action.as_str(), "front" | "back" | "forward" | "backward") {
        return Err(format!(
            "Invalid reorder action '{action}'; expected front, back, forward, or backward"
        ));
    }
    for p in &object_paths {
        if p.len() != 1 {
            return Err(
                "Z-order reordering is only supported for top-level page objects (not inside Form XObjects)"
                    .to_string(),
            );
        }
    }

    let page_idx_u32 = u32::try_from(page_index)
        .map_err(|_| format!("Page index {page_index} exceeds u32 range"))?;
    let (current_source, revision) = state.get_doc_source_and_revision(&doc_key)?;

    ensure_targets_not_in_shared_form(
        &state,
        &doc_key,
        revision,
        page_index,
        &current_source,
        &object_paths,
    )
    .await?;

    let preservation_snap = capture_preservation_async(&current_source, page_index).await;
    let next_rev_hint = revision.saturating_add(1);
    let output_path = allocate_mutation_output_path(&current_source, next_rev_hint)?;
    let mut temp_guard = TempFileCleanupGuard::new(output_path.clone());
    let worker_req = WorkerRequest::FlatEditReorderObjects {
        doc_key: doc_key.clone(),
        revision,
        page_index: page_idx_u32,
        object_paths,
        action: norm_action,
        output_path: output_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
    };

    let rx = state.enqueue_query(doc_key.clone(), revision, 0, worker_req)?;
    let worker_bytes = rx
        .await
        .map_err(|_| "Worker dropped FlatEditReorderObjects channel".to_string())??;

    let new_source = finalize_mutation_doc_source(output_path, worker_bytes, next_rev_hint).await?;
    temp_guard.track_doc_source(&new_source);
    let new_source = apply_preservation_async(
        new_source,
        page_index,
        preservation_snap,
        PreservationEdits::default(),
    )
    .await?;
    temp_guard.track_doc_source(&new_source);

    let (next_revision, undo_snapshot_key) = state.commit_flat_edit_mutation(
        &doc_key,
        revision,
        current_source,
        new_source,
        &[page_index],
        None,
    )?;
    temp_guard.disarm();

    Ok(FlatEditMutationResult {
        next_revision,
        undo_snapshot_key,
        created_bounds_norm: None,
        created_line_count: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Stream};

    #[test]
    fn detects_shared_vs_local_form_xobjects() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();

        let shared_form = Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Form",
                "BBox" => vec![0.into(), 0.into(), 100.into(), 100.into()],
            },
            b"q Q".to_vec(),
        );
        let shared_form_id = doc.add_object(shared_form);

        let local_form = Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Form",
                "BBox" => vec![0.into(), 0.into(), 50.into(), 50.into()],
            },
            b"q Q".to_vec(),
        );
        let local_form_id = doc.add_object(local_form);

        let p1_content_id = doc.add_object(Stream::new(
            dictionary! {},
            b"/FmLocal Do\n/FmShared Do\n".to_vec(),
        ));
        let p2_content_id =
            doc.add_object(Stream::new(dictionary! {}, b"/FmShared Do\n".to_vec()));

        let p1_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "XObject" => dictionary! {
                    "FmLocal" => local_form_id,
                    "FmShared" => shared_form_id,
                }
            },
            "Contents" => p1_content_id,
        });
        let p2_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "XObject" => dictionary! {
                    "FmShared" => shared_form_id,
                }
            },
            "Contents" => p2_content_id,
        });

        let pages = dictionary! {
            "Type" => "Pages",
            "Kids" => vec![p1_id.into(), p2_id.into()],
            "Count" => 2,
        };
        doc.objects.insert(pages_id, Object::Dictionary(pages));
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);

        let info_p0 = detect_page_shared_forms_in_doc(&doc, 0);
        match &info_p0 {
            PageSharedFormInfo::Specific {
                shared_ordinal_paths,
                expected_top_form_count,
            } => {
                assert_eq!(*expected_top_form_count, 2);
                assert!(!shared_ordinal_paths.contains(&vec![0])); // /FmLocal
                assert!(shared_ordinal_paths.contains(&vec![1])); // /FmShared
            }
            other => panic!("Expected Specific shared form info, got {other:?}"),
        }
        assert!(!is_form_ordinal_path_shared(&info_p0, &[0], 2));
        assert!(is_form_ordinal_path_shared(&info_p0, &[1], 2));
        assert!(is_form_ordinal_path_shared(&info_p0, &[1, 0], 2));
        assert!(!is_form_ordinal_path_shared(&info_p0, &[], 2));
        // Mismatched top-level form count falls back conservatively to shared
        assert!(is_form_ordinal_path_shared(&info_p0, &[0], 3));

        let info_p1 = detect_page_shared_forms_in_doc(&doc, 1);
        assert!(is_form_ordinal_path_shared(&info_p1, &[0], 1));
    }

    #[test]
    fn parse_hex_rgb_rejects_non_ascii_six_byte_strings() {
        assert!(parse_hex_rgb("€€").is_err());
        assert!(parse_hex_rgb("ééé").is_err());
        assert_eq!(parse_hex_rgb("#112233").unwrap(), [0x11, 0x22, 0x33, 255]);
    }

    #[test]
    fn type3_matching_and_transform_respect_rotations_and_cropbox_origin() {
        use crate::desktop_flat_edit_preserve::PreservedType3Block;
        use crate::pdfium_worker::{FlatBoundsNorm, FlatPageClassification, WorkerFlatTextLine};
        use lopdf::content::Operation;

        // Non-zero CropBox origin (50, 100), PDF size 600x800 across 90, 180, 270 rotations
        let cases: &[(f32, f32, [f64; 6], (f64, f64), (f64, f64))] = &[
            // 90 deg CW: display_x = pdf_y - 100, display_y = 650 - pdf_x (page 800x600)
            (800.0, 600.0, [0.0, -1.0, 1.0, 0.0, -100.0, 650.0], (150.0, 200.0), (190.0, 220.0)),
            // 180 deg: display_x = 650 - pdf_x, display_y = pdf_y - 100 (page 600x800)
            (600.0, 800.0, [-1.0, 0.0, 0.0, 1.0, 650.0, -100.0], (150.0, 200.0), (190.0, 220.0)),
            // 270 deg CW: display_x = 900 - pdf_y, display_y = pdf_x - 50 (page 800x600)
            (800.0, 600.0, [0.0, 1.0, -1.0, 0.0, 900.0, -50.0], (150.0, 200.0), (190.0, 220.0)),
        ];

        for &(page_w, page_h, disp, pdf_min, pdf_max) in cases {
            let (vx0, vy0) = apply_affine6(disp, pdf_min.0, pdf_min.1);
            let (vx1, vy1) = apply_affine6(disp, pdf_max.0, pdf_max.1);
            let min_vx = vx0.min(vx1);
            let max_vx = vx0.max(vx1);
            let min_vy = vy0.min(vy1);
            let max_vy = vy0.max(vy1);

            let worker_info = WorkerFlatPageInspection {
                page_index: 0,
                width_pt: page_w,
                height_pt: page_h,
                display_transform: disp,
                text_lines: vec![WorkerFlatTextLine {
                    item: FlatTextLineObject {
                        id: "t3_0".to_string(),
                        object_paths: vec![vec![0]],
                        text: "B".to_string(),
                        raw_font_name: String::new(),
                        font_name: String::new(),
                        is_embedded: false,
                        is_bold: false,
                        is_italic: false,
                        detected_align: "left".to_string(),
                        font_size_pt: 12.0,
                        fill_color_hex: None,
                        bounds_norm: FlatBoundsNorm {
                            x: min_vx / page_w as f64,
                            y: min_vy / page_h as f64,
                            width: (max_vx - min_vx) / page_w as f64,
                            height: (max_vy - min_vy) / page_h as f64,
                        },
                        baseline_y_norm: 0.5,
                        rotation_deg: 0.0,
                        letter_spacing_pt: None,
                        in_form_x_object: false,
                        is_shared_form: false,
                        font_key: None,
                    },
                    form_ordinal_paths: vec![vec![]],
                }],
                images: vec![],
                paths: vec![],
                paths_truncated: false,
                total_path_count: 0,
                page_classification: FlatPageClassification {
                    has_native_text: true,
                    is_likely_scan: false,
                    full_page_image_object_path: None,
                },
                top_level_form_count: 0,
                form_mappings: vec![],
            };

            let snap = PagePreservationSnapshot {
                page_index: 0,
                type3_fonts: HashMap::new(),
                shading_resources: HashMap::new(),
                ext_gstate_resources: HashMap::new(),
                properties_resources: HashMap::new(),
                tracked_text_blocks: vec![],
                shading_blocks: vec![],
                type3_blocks: vec![
                    PreservedType3Block {
                        ordinal: 0,
                        ctm: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                        tm: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                        eff_origin: (400.0, 500.0),
                        font_key: b"R27".to_vec(),
                        font_size: 12.0,
                        color_ops: vec![],
                        text_state_ops: vec![],
                        show_op: Operation::new("Tj", vec![Object::string_literal("X")]),
                        marked_content_ops: vec![],
                        z_anchor: Default::default(),
                    },
                    PreservedType3Block {
                        ordinal: 1,
                        ctm: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                        tm: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                        eff_origin: pdf_min,
                        font_key: b"R27".to_vec(),
                        font_size: 12.0,
                        color_ops: vec![],
                        text_state_ops: vec![],
                        show_op: Operation::new("Tj", vec![Object::string_literal("B")]),
                        marked_content_ops: vec![],
                        z_anchor: Default::default(),
                    },
                ],
                inline_images: vec![],
            };

            let matched = match_type3_ordinals_for_paths(&snap, &worker_info, &[vec![0]]);
            assert_eq!(matched, vec![1], "Expected ordinal 1 for disp={disp:?}");

            // Translate + scale around inferred bounds center (pivot = None)
            let op = FlatObjectTransformOp {
                object_paths: vec![vec![0]],
                dx_norm: 0.05,
                dy_norm: -0.025,
                scale_x: 1.5,
                scale_y: 2.0,
                pivot_x_norm: None,
                pivot_y_norm: None,
                display_matrix: None,
            };
            let t_pdf = display_op_to_pdf_affine(&op, &worker_info);
            let p_pdf = pdf_min;
            let (p_pdf_after_x, p_pdf_after_y) = apply_affine6(t_pdf, p_pdf.0, p_pdf.1);
            let (v_after_x, v_after_y) = apply_affine6(disp, p_pdf_after_x, p_pdf_after_y);

            let cx = 0.5 * (min_vx + max_vx);
            let cy = 0.5 * (min_vy + max_vy);
            let (v_before_x, v_before_y) = apply_affine6(disp, p_pdf.0, p_pdf.1);
            let expected_vx = cx + 1.5 * (v_before_x - cx) + 0.05 * page_w as f64;
            let expected_vy = cy + 2.0 * (v_before_y - cy) - 0.025 * page_h as f64;
            assert!((v_after_x - expected_vx).abs() < 1e-6);
            assert!((v_after_y - expected_vy).abs() < 1e-6);

            // Explicit display_matrix
            let dm = [1.0, 0.2, -0.1, 1.0, 12.0, -7.0];
            let op_dm = FlatObjectTransformOp {
                object_paths: vec![vec![0]],
                dx_norm: 0.0,
                dy_norm: 0.0,
                scale_x: 1.0,
                scale_y: 1.0,
                pivot_x_norm: None,
                pivot_y_norm: None,
                display_matrix: Some(dm),
            };
            let t_pdf_dm = display_op_to_pdf_affine(&op_dm, &worker_info);
            let (px2, py2) = apply_affine6(t_pdf_dm, p_pdf.0, p_pdf.1);
            let (vx2, vy2) = apply_affine6(disp, px2, py2);
            let (exp_vx2, exp_vy2) = apply_affine6(dm, v_before_x, v_before_y);
            assert!((vx2 - exp_vx2).abs() < 1e-6);
            assert!((vy2 - exp_vy2).abs() < 1e-6);
        }
    }

    #[test]
    fn temp_file_cleanup_guard_removes_unless_disarmed() {
        let base_dir = std::env::temp_dir().join(format!(
            "hezpdf_guard_test_{}_{}",
            std::process::id(),
            NEXT_TEMP_DOC_ID.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&base_dir).expect("create test temp dir");

        let p_drop = base_dir.join("drop_me.pdf");
        std::fs::write(&p_drop, b"test").expect("write drop_me.pdf");
        {
            let _guard = TempFileCleanupGuard::new(Some(p_drop.clone()));
        }
        assert!(!p_drop.exists(), "non-disarmed guard should remove file on drop");

        let p_keep = base_dir.join("keep_me.pdf");
        std::fs::write(&p_keep, b"test").expect("write keep_me.pdf");
        {
            let mut guard = TempFileCleanupGuard::new(Some(p_keep.clone()));
            guard.track(p_keep.clone());
            guard.disarm();
        }
        assert!(p_keep.exists(), "disarmed guard should keep file on drop");

        let p_old = base_dir.join("old.pdf");
        let p_new = base_dir.join("new.pdf");
        std::fs::write(&p_old, b"old").expect("write old.pdf");
        std::fs::write(&p_new, b"new").expect("write new.pdf");
        {
            let mut guard = TempFileCleanupGuard::new(Some(p_old.clone()));
            guard.track(p_new.clone());
            assert!(!p_old.exists(), "tracking a new path should remove the previous path");
            assert!(p_new.exists(), "newly tracked path should still exist");
        }
        assert!(!p_new.exists(), "dropping guard should remove newly tracked path");

        let _ = std::fs::remove_file(&p_keep);
        let _ = std::fs::remove_dir(&base_dir);
    }
}
