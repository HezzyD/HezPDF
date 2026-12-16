use lopdf::xref::XrefType;
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, StringFormat};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Instant, SystemTime};

const STARTXREF_TAIL_SCAN_BYTES: u64 = 65_536;

struct CachedIncrementalDoc {
    path: PathBuf,
    file_len: u64,
    modified: Option<SystemTime>,
    doc: Document,
}

static CACHED_INCREMENTAL_DOC: OnceLock<Mutex<Option<CachedIncrementalDoc>>> = OnceLock::new();

fn take_cached_doc(
    path: &PathBuf,
    file_len: u64,
    modified: Option<SystemTime>,
) -> Option<Document> {
    let lock = CACHED_INCREMENTAL_DOC.get_or_init(|| Mutex::new(None));
    let mut guard = lock.lock().ok()?;
    let matches = guard.as_ref().is_some_and(|cached| {
        cached.path == *path && cached.file_len == file_len && cached.modified == modified
    });
    if matches {
        guard.take().map(|cached| cached.doc)
    } else {
        None
    }
}

fn store_cached_doc(
    path: PathBuf,
    file_len: u64,
    modified: Option<SystemTime>,
    doc: Document,
) {
    let lock = CACHED_INCREMENTAL_DOC.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = lock.lock() {
        *guard = Some(CachedIncrementalDoc {
            path,
            file_len,
            modified,
            doc,
        });
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DonorPageMapping {
    #[serde(alias = "target_page_number")]
    pub target_page_number: u32,
    #[serde(alias = "donor_page_index")]
    pub donor_page_index: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum DonorPdfBytesInput {
    Base64(String),
    Bytes(Vec<u8>),
}

impl DonorPdfBytesInput {
    fn into_bytes(self) -> Result<Vec<u8>, String> {
        match self {
            DonorPdfBytesInput::Bytes(b) => Ok(b),
            DonorPdfBytesInput::Base64(s) => decode_base64(&s),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IncrementalSaveResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes_appended: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elapsed_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
}

impl IncrementalSaveResult {
    fn success(bytes_appended: u64, start: Instant) -> Self {
        Self {
            ok: true,
            bytes_appended: Some(bytes_appended),
            elapsed_ms: Some(round_ms(start)),
            fallback_reason: None,
        }
    }

    fn fallback(reason: impl Into<String>) -> Self {
        Self {
            ok: false,
            bytes_appended: None,
            elapsed_ms: None,
            fallback_reason: Some(reason.into()),
        }
    }
}

fn round_ms(start: Instant) -> f64 {
    (start.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity((bytes.len() / 4) * 3);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    let mut saw_pad = false;

    for &b in bytes {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            saw_pad = true;
            continue;
        }
        if saw_pad {
            return Err("invalid-base64-padding".to_string());
        }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("invalid-base64-char".to_string()),
        };
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }

    Ok(out)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DiskXrefKind {
    Table,
    Stream,
}

struct BaseTailInfo {
    orig_len: u64,
    modified: Option<SystemTime>,
    ends_with_newline: bool,
    prev_startxref: u64,
    disk_xref_kind: DiskXrefKind,
}

fn inspect_base_file_tail(path: &PathBuf) -> Result<BaseTailInfo, String> {
    let meta = std::fs::metadata(path).map_err(|_| "file-not-accessible".to_string())?;
    if !meta.is_file() {
        return Err("target-not-a-file".to_string());
    }
    let orig_len = meta.len();
    let modified = meta.modified().ok();
    if orig_len < 16 {
        return Err("file-too-small".to_string());
    }

    let mut file = File::open(path).map_err(|_| "file-open-read-failed".to_string())?;
    let scan_len = orig_len.min(STARTXREF_TAIL_SCAN_BYTES) as usize;
    let scan_start = orig_len - scan_len as u64;
    file.seek(SeekFrom::Start(scan_start))
        .map_err(|_| "file-seek-failed".to_string())?;
    let mut tail = vec![0u8; scan_len];
    file.read_exact(&mut tail)
        .map_err(|_| "file-read-tail-failed".to_string())?;

    let ends_with_newline = tail.last().copied() == Some(b'\n');

    // Find the last occurrence of `startxref` in the tail.
    let needle = b"startxref";
    let pos = tail
        .windows(needle.len())
        .rposition(|w| w == needle)
        .ok_or_else(|| "missing-startxref".to_string())?;

    let mut idx = pos + needle.len();
    while idx < tail.len() && tail[idx].is_ascii_whitespace() {
        idx += 1;
    }
    let num_start = idx;
    while idx < tail.len() && tail[idx].is_ascii_digit() {
        idx += 1;
    }
    if idx == num_start {
        return Err("invalid-startxref-offset".to_string());
    }
    let offset_str = std::str::from_utf8(&tail[num_start..idx])
        .map_err(|_| "invalid-startxref-utf8".to_string())?;
    let prev_startxref: u64 = offset_str
        .parse()
        .map_err(|_| "invalid-startxref-number".to_string())?;

    if prev_startxref >= orig_len {
        return Err("startxref-out-of-bounds".to_string());
    }

    // Verify the bytes at prev_startxref to classify classic xref table vs XRef stream.
    let probe_len = (orig_len - prev_startxref).min(64) as usize;
    file.seek(SeekFrom::Start(prev_startxref))
        .map_err(|_| "startxref-seek-failed".to_string())?;
    let mut probe = vec![0u8; probe_len];
    file.read_exact(&mut probe)
        .map_err(|_| "startxref-read-failed".to_string())?;

    let trimmed = trim_leading_pdf_ws(&probe);
    let disk_xref_kind = if trimmed.starts_with(b"xref")
        && (trimmed.len() == 4 || trimmed[4].is_ascii_whitespace())
    {
        DiskXrefKind::Table
    } else if looks_like_indirect_obj_header(trimmed) {
        DiskXrefKind::Stream
    } else {
        return Err("unrecognized-startxref-target".to_string());
    };

    Ok(BaseTailInfo {
        orig_len,
        modified,
        ends_with_newline,
        prev_startxref,
        disk_xref_kind,
    })
}

fn trim_leading_pdf_ws(bytes: &[u8]) -> &[u8] {
    let mut i = 0;
    while i < bytes.len() && matches!(bytes[i], b' ' | b'\t' | b'\r' | b'\n' | 0x00 | 0x0C) {
        i += 1;
    }
    &bytes[i..]
}

fn looks_like_indirect_obj_header(bytes: &[u8]) -> bool {
    let mut i = 0;
    let d1 = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == d1 {
        return false;
    }
    let ws1 = i;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i == ws1 {
        return false;
    }
    let d2 = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == d2 {
        return false;
    }
    let ws2 = i;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i == ws2 {
        return false;
    }
    bytes[i..].starts_with(b"obj")
        && (i + 3 == bytes.len()
            || bytes[i + 3].is_ascii_whitespace()
            || bytes[i + 3] == b'<')
}

/// Same `/HezOverlay true` detection logic as `desktop_render.rs`.
fn is_hez_overlay_object(doc: &Document, item: &Object) -> Option<Option<ObjectId>> {
    let Ok((resolved_id, Object::Stream(stream))) = doc.dereference(item) else {
        return None;
    };
    let Ok(flag_obj) = stream.dict.get(b"HezOverlay") else {
        return None;
    };
    if matches!(doc.dereference(flag_obj), Ok((_, Object::Boolean(true)))) {
        Some(resolved_id)
    } else {
        None
    }
}

/// Deep-clones `obj` from `donor_doc`, remapping every indirect `Object::Reference`
/// to freshly allocated `(new_id, 0)` IDs stored in `new_objects`.
fn deep_clone_object(
    donor_doc: &Document,
    obj: &Object,
    id_map: &mut HashMap<ObjectId, ObjectId>,
    next_obj_num: &mut u32,
    new_objects: &mut BTreeMap<u32, Object>,
) -> Result<Object, String> {
    match obj {
        Object::Reference(old_id) => {
            if let Some(&mapped) = id_map.get(old_id) {
                return Ok(Object::Reference(mapped));
            }
            let target = donor_doc
                .get_object(*old_id)
                .map_err(|_| "donor-dangling-reference".to_string())?;
            let new_id = (*next_obj_num, 0);
            *next_obj_num = next_obj_num
                .checked_add(1)
                .ok_or_else(|| "object-id-overflow".to_string())?;
            id_map.insert(*old_id, new_id);
            let cloned = deep_clone_object(donor_doc, target, id_map, next_obj_num, new_objects)?;
            new_objects.insert(new_id.0, cloned);
            Ok(Object::Reference(new_id))
        }
        Object::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                out.push(deep_clone_object(
                    donor_doc,
                    item,
                    id_map,
                    next_obj_num,
                    new_objects,
                )?);
            }
            Ok(Object::Array(out))
        }
        Object::Dictionary(dict) => {
            let mut out = Dictionary::new();
            for (k, v) in dict.iter() {
                let cloned_v =
                    deep_clone_object(donor_doc, v, id_map, next_obj_num, new_objects)?;
                out.set(k.clone(), cloned_v);
            }
            Ok(Object::Dictionary(out))
        }
        Object::Stream(stream) => {
            let mut out_dict = Dictionary::new();
            for (k, v) in stream.dict.iter() {
                if k.as_slice() == b"Length" {
                    continue;
                }
                let cloned_v =
                    deep_clone_object(donor_doc, v, id_map, next_obj_num, new_objects)?;
                out_dict.set(k.clone(), cloned_v);
            }
            out_dict.set(b"Length", Object::Integer(stream.content.len() as i64));
            Ok(Object::Stream(Stream::new(
                out_dict,
                stream.content.clone(),
            )))
        }
        _ => Ok(obj.clone()),
    }
}

/// Resolves a page's `/Resources` dictionary, walking `/Parent` nodes if inherited.
fn resolve_page_resources_dict(doc: &Document, page_dict: &Dictionary) -> Result<Dictionary, String> {
    if let Ok(res_obj) = page_dict.get(b"Resources") {
        let (_, resolved) = doc
            .dereference(res_obj)
            .map_err(|_| "invalid-page-resources".to_string())?;
        return match resolved {
            Object::Dictionary(d) => Ok(d.clone()),
            Object::Null => Ok(Dictionary::new()),
            _ => Err("unsupported-page-resources-type".to_string()),
        };
    }

    // Check inherited /Resources from /Parent chain (bounded to avoid cycles).
    let mut current_parent = page_dict.get(b"Parent").ok().cloned();
    for _ in 0..32 {
        let Some(parent_ref) = current_parent else {
            break;
        };
        let Ok((_, Object::Dictionary(parent_dict))) = doc.dereference(&parent_ref) else {
            break;
        };
        if let Ok(res_obj) = parent_dict.get(b"Resources") {
            let (_, resolved) = doc
                .dereference(res_obj)
                .map_err(|_| "invalid-inherited-resources".to_string())?;
            return match resolved {
                Object::Dictionary(d) => Ok(d.clone()),
                Object::Null => Ok(Dictionary::new()),
                _ => Err("unsupported-inherited-resources-type".to_string()),
            };
        }
        current_parent = parent_dict.get(b"Parent").ok().cloned();
    }

    Ok(Dictionary::new())
}

/// Resolves a page's `/MediaBox` array, walking `/Parent` nodes if inherited.
fn resolve_page_media_box(doc: &Document, page_dict: &Dictionary) -> Option<Object> {
    if let Ok(mb_obj) = page_dict.get(b"MediaBox") {
        if let Ok((_, Object::Array(arr))) = doc.dereference(mb_obj) {
            if arr.len() == 4 {
                return Some(Object::Array(arr.clone()));
            }
        }
    }

    let mut current_parent = page_dict.get(b"Parent").ok().cloned();
    for _ in 0..32 {
        let Some(parent_ref) = current_parent else {
            break;
        };
        let Ok((_, Object::Dictionary(parent_dict))) = doc.dereference(&parent_ref) else {
            break;
        };
        if let Ok(mb_obj) = parent_dict.get(b"MediaBox") {
            if let Ok((_, Object::Array(arr))) = doc.dereference(mb_obj) {
                if arr.len() == 4 {
                    return Some(Object::Array(arr.clone()));
                }
            }
        }
        current_parent = parent_dict.get(b"Parent").ok().cloned();
    }

    None
}

/// Extracts non-overlay content items from a target page's `/Contents` entry.
fn strip_hez_overlays_from_contents(doc: &Document, page_dict: &Dictionary) -> Result<Vec<Object>, String> {
    let Ok(contents_obj) = page_dict.get(b"Contents") else {
        return Ok(Vec::new());
    };

    match contents_obj {
        Object::Array(items) => {
            let mut kept = Vec::with_capacity(items.len());
            for item in items {
                if is_hez_overlay_object(doc, item).is_none() {
                    kept.push(item.clone());
                }
            }
            Ok(kept)
        }
        Object::Reference(_) => {
            if is_hez_overlay_object(doc, contents_obj).is_some() {
                Ok(Vec::new())
            } else if let Ok((_, Object::Array(items))) = doc.dereference(contents_obj) {
                let mut kept = Vec::with_capacity(items.len());
                for item in items {
                    if is_hez_overlay_object(doc, item).is_none() {
                        kept.push(item.clone());
                    }
                }
                Ok(kept)
            } else {
                Ok(vec![contents_obj.clone()])
            }
        }
        Object::Stream(_) => {
            if is_hez_overlay_object(doc, contents_obj).is_some() {
                Ok(Vec::new())
            } else {
                Ok(vec![contents_obj.clone()])
            }
        }
        Object::Null => Ok(Vec::new()),
        _ => Err("unsupported-page-contents".to_string()),
    }
}

/// Collects the donor page's overlay content streams (preferring streams marked `/HezOverlay true`,
/// falling back to all content streams on the blank donor page).
fn collect_donor_content_items(donor_doc: &Document, donor_page_dict: &Dictionary) -> Result<Vec<Object>, String> {
    let Ok(contents_obj) = donor_page_dict.get(b"Contents") else {
        return Ok(Vec::new());
    };

    let all_items: Vec<Object> = match contents_obj {
        Object::Array(items) => items.clone(),
        Object::Reference(_) => {
            if let Ok((_, Object::Array(items))) = donor_doc.dereference(contents_obj) {
                items.clone()
            } else {
                vec![contents_obj.clone()]
            }
        }
        Object::Stream(_) => vec![contents_obj.clone()],
        Object::Null => Vec::new(),
        _ => return Err("unsupported-donor-contents".to_string()),
    };

    let marked: Vec<Object> = all_items
        .iter()
        .filter(|item| is_hez_overlay_object(donor_doc, item).is_some())
        .cloned()
        .collect();

    if !marked.is_empty() {
        Ok(marked)
    } else {
        Ok(all_items)
    }
}

// ============================================================================
// PDF Object Serialization (PDF 1.7 spec compliant)
// ============================================================================

fn write_pdf_name(buf: &mut Vec<u8>, name: &[u8]) {
    buf.push(b'/');
    for &b in name {
        if !(0x21..=0x7E).contains(&b)
            || matches!(
                b,
                b'#' | b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%'
            )
        {
            let _ = write!(buf, "#{:02X}", b);
        } else {
            buf.push(b);
        }
    }
}

fn write_pdf_real(buf: &mut Vec<u8>, value: f64) {
    if !value.is_finite() {
        buf.extend_from_slice(b"0");
        return;
    }
    if value == 0.0 {
        buf.extend_from_slice(b"0");
        return;
    }
    // PDF does not permit scientific notation in numbers.
    let s = format!("{:.6}", value);
    let trimmed = s.trim_end_matches('0').trim_end_matches('.');
    if trimmed == "-0" || trimmed.is_empty() {
        buf.extend_from_slice(b"0");
    } else {
        buf.extend_from_slice(trimmed.as_bytes());
    }
}

fn write_pdf_string(buf: &mut Vec<u8>, bytes: &[u8], format: StringFormat) {
    match format {
        StringFormat::Hexadecimal => {
            buf.push(b'<');
            for &b in bytes {
                let _ = write!(buf, "{:02X}", b);
            }
            buf.push(b'>');
        }
        StringFormat::Literal => {
            buf.push(b'(');
            for &b in bytes {
                match b {
                    b'\\' => buf.extend_from_slice(b"\\\\"),
                    b'(' => buf.extend_from_slice(b"\\("),
                    b')' => buf.extend_from_slice(b"\\)"),
                    b'\r' => buf.extend_from_slice(b"\\r"),
                    b'\n' => buf.extend_from_slice(b"\\n"),
                    _ => buf.push(b),
                }
            }
            buf.push(b')');
        }
    }
}

fn write_pdf_dict(buf: &mut Vec<u8>, dict: &Dictionary) {
    buf.extend_from_slice(b"<<");
    for (k, v) in dict.iter() {
        write_pdf_name(buf, k);
        buf.push(b' ');
        write_pdf_object(buf, v);
        buf.push(b'\n');
    }
    buf.extend_from_slice(b">>");
}

fn write_pdf_object(buf: &mut Vec<u8>, obj: &Object) {
    match obj {
        Object::Null => buf.extend_from_slice(b"null"),
        Object::Boolean(true) => buf.extend_from_slice(b"true"),
        Object::Boolean(false) => buf.extend_from_slice(b"false"),
        Object::Integer(i) => {
            let _ = write!(buf, "{i}");
        }
        Object::Real(f) => write_pdf_real(buf, *f),
        Object::Name(n) => write_pdf_name(buf, n),
        Object::String(bytes, fmt) => write_pdf_string(buf, bytes, *fmt),
        Object::Array(items) => {
            buf.push(b'[');
            for (idx, item) in items.iter().enumerate() {
                if idx > 0 {
                    buf.push(b' ');
                }
                write_pdf_object(buf, item);
            }
            buf.push(b']');
        }
        Object::Dictionary(dict) => write_pdf_dict(buf, dict),
        Object::Stream(stream) => {
            let mut dict = stream.dict.clone();
            dict.set(b"Length", Object::Integer(stream.content.len() as i64));
            write_pdf_dict(buf, &dict);
            buf.extend_from_slice(b"\nstream\n");
            buf.extend_from_slice(&stream.content);
            buf.extend_from_slice(b"\nendstream");
        }
        Object::Reference((id, gen)) => {
            let _ = write!(buf, "{id} {gen} R");
        }
    }
}

fn group_contiguous_runs(offsets: &BTreeMap<u32, u64>) -> Vec<(u32, Vec<u64>)> {
    let mut runs: Vec<(u32, Vec<u64>)> = Vec::new();
    for (&id, &offset) in offsets {
        if let Some((start_id, ref mut list)) = runs.last_mut() {
            if *start_id + list.len() as u32 == id {
                list.push(offset);
                continue;
            }
        }
        runs.push((id, vec![offset]));
    }
    runs
}

fn is_windows_lock_or_sharing_error(err: &std::io::Error) -> bool {
    if err.kind() == std::io::ErrorKind::PermissionDenied {
        return true;
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(code) = err.raw_os_error() {
            // ERROR_SHARING_VIOLATION (32), ERROR_LOCK_VIOLATION (33), ERROR_ACCESS_DENIED (5)
            return matches!(code, 5 | 32 | 33);
        }
    }
    false
}

fn run_incremental_save(
    file_path: String,
    expected_page_count: u32,
    dirty_page_numbers: Vec<u32>,
    donor_page_map: Vec<DonorPageMapping>,
    donor_pdf_bytes: Vec<u8>,
    hez_project_json: String,
    clear_acro_form: bool,
) -> IncrementalSaveResult {
    let start = Instant::now();
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return IncrementalSaveResult::fallback("empty-file-path");
    }
    let path = PathBuf::from(trimmed);

    // 1. Inspect base file tail & startxref
    let tail_info = match inspect_base_file_tail(&path) {
        Ok(info) => info,
        Err(reason) => return IncrementalSaveResult::fallback(reason),
    };

    // 2. Reuse cached lopdf::Document if file metadata matches, otherwise load from disk
    let mut doc = match take_cached_doc(&path, tail_info.orig_len, tail_info.modified) {
        Some(cached) => cached,
        None => match Document::load(&path) {
            Ok(d) => d,
            Err(_) => return IncrementalSaveResult::fallback("lopdf-load-failed"),
        },
    };

    if doc.is_encrypted() || doc.trailer.has(b"Encrypt") {
        return IncrementalSaveResult::fallback("encrypted-pdf");
    }

    let pages = doc.get_pages();
    if pages.len() as u32 != expected_page_count {
        return IncrementalSaveResult::fallback("page-count-mismatch");
    }

    let root_id = match doc.trailer.get(b"Root") {
        Ok(Object::Reference(id)) => *id,
        _ => return IncrementalSaveResult::fallback("missing-root-ref"),
    };
    if root_id.1 != 0 {
        return IncrementalSaveResult::fallback("nonzero-root-generation");
    }
    let base_catalog = match doc.get_dictionary(root_id) {
        Ok(d) => d,
        Err(_) => return IncrementalSaveResult::fallback("missing-root-catalog"),
    };

    // Verify lopdf's detected cross-reference format matches the on-disk startxref target.
    let use_xref_stream = match (
        doc.reference_table.cross_reference_type,
        tail_info.disk_xref_kind,
    ) {
        (XrefType::CrossReferenceTable, DiskXrefKind::Table) => false,
        (XrefType::CrossReferenceStream, DiskXrefKind::Stream) => true,
        _ => return IncrementalSaveResult::fallback("xref-format-mismatch"),
    };

    // 3. Parse donor PDF if any donor pages are mapped
    let mut donor_map: HashMap<u32, u32> = HashMap::with_capacity(donor_page_map.len());
    for entry in donor_page_map {
        if donor_map
            .insert(entry.target_page_number, entry.donor_page_index)
            .is_some()
        {
            return IncrementalSaveResult::fallback("duplicate-donor-page-mapping");
        }
    }

    let donor_doc = if !donor_map.is_empty() {
        if donor_pdf_bytes.is_empty() {
            return IncrementalSaveResult::fallback("missing-donor-pdf-bytes");
        }
        match Document::load_mem(&donor_pdf_bytes) {
            Ok(d) => Some(d),
            Err(_) => return IncrementalSaveResult::fallback("donor-pdf-load-failed"),
        }
    } else {
        None
    };
    let donor_pages = donor_doc.as_ref().map(|d| d.get_pages());

    // 4. Allocate fresh object IDs above both max_id and reference_table.size - 1
    let highest_existing = doc
        .max_id
        .max(doc.reference_table.size.saturating_sub(1));
    let mut next_obj_num = match highest_existing.checked_add(1) {
        Some(n) => n,
        None => return IncrementalSaveResult::fallback("object-id-overflow"),
    };

    let mut updated_objects: BTreeMap<u32, Object> = BTreeMap::new();
    let mut new_objects: BTreeMap<u32, Object> = BTreeMap::new();
    let mut donor_id_map: HashMap<ObjectId, ObjectId> = HashMap::new();

    // Deduplicate dirty page numbers while preserving order
    let mut seen_pages: HashSet<u32> = HashSet::with_capacity(dirty_page_numbers.len());
    let mut unique_dirty_pages: Vec<u32> = Vec::with_capacity(dirty_page_numbers.len());
    for p in dirty_page_numbers {
        if seen_pages.insert(p) {
            unique_dirty_pages.push(p);
        }
    }

    // 5. Process each dirty page
    for page_num in unique_dirty_pages {
        let Some(&page_id) = pages.get(&page_num) else {
            return IncrementalSaveResult::fallback("dirty-page-not-found");
        };
        if page_id.1 != 0 {
            return IncrementalSaveResult::fallback("nonzero-page-generation");
        }
        let Ok(orig_page_dict) = doc.get_dictionary(page_id) else {
            return IncrementalSaveResult::fallback("dirty-page-dict-missing");
        };

        let mut page_dict = orig_page_dict.clone();
        let mut kept_contents = match strip_hez_overlays_from_contents(&doc, &page_dict) {
            Ok(items) => items,
            Err(reason) => return IncrementalSaveResult::fallback(reason),
        };

        if let Some(&donor_page_index) = donor_map.get(&page_num) {
            let (Some(d_doc), Some(d_pages)) = (donor_doc.as_ref(), donor_pages.as_ref()) else {
                return IncrementalSaveResult::fallback("missing-donor-doc");
            };
            let donor_page_num = match donor_page_index.checked_add(1) {
                Some(n) => n,
                None => return IncrementalSaveResult::fallback("donor-page-index-overflow"),
            };
            let Some(&donor_page_id) = d_pages.get(&donor_page_num) else {
                return IncrementalSaveResult::fallback("donor-page-not-found");
            };
            let Ok(donor_page_dict) = d_doc.get_dictionary(donor_page_id) else {
                return IncrementalSaveResult::fallback("donor-page-dict-missing");
            };

            let donor_content_items = match collect_donor_content_items(d_doc, donor_page_dict) {
                Ok(items) => items,
                Err(reason) => return IncrementalSaveResult::fallback(reason),
            };

            if !donor_content_items.is_empty() {
                // Deep-clone donor page's /Resources into isolated Form XObject resources
                let donor_res_raw = match resolve_page_resources_dict(d_doc, donor_page_dict) {
                    Ok(d) => d,
                    Err(reason) => return IncrementalSaveResult::fallback(reason),
                };
                let donor_res_cloned = if !donor_res_raw.is_empty() {
                    match deep_clone_object(
                        d_doc,
                        &Object::Dictionary(donor_res_raw),
                        &mut donor_id_map,
                        &mut next_obj_num,
                        &mut new_objects,
                    ) {
                        Ok(Object::Dictionary(d)) => d,
                        Ok(_) => return IncrementalSaveResult::fallback("donor-resources-not-dict"),
                        Err(reason) => return IncrementalSaveResult::fallback(reason),
                    }
                } else {
                    Dictionary::new()
                };

                // Resolve /MediaBox (donor page -> target page / Parent chain -> US Letter default)
                let media_box = resolve_page_media_box(d_doc, donor_page_dict)
                    .or_else(|| resolve_page_media_box(&doc, orig_page_dict))
                    .unwrap_or_else(|| {
                        Object::Array(vec![
                            Object::Integer(0),
                            Object::Integer(0),
                            Object::Integer(612),
                            Object::Integer(792),
                        ])
                    });

                // Build isolated Form XObject stream
                let mut form_stream = if donor_content_items.len() == 1 {
                    let Ok((_, Object::Stream(src_stream))) =
                        d_doc.dereference(&donor_content_items[0])
                    else {
                        return IncrementalSaveResult::fallback("donor-content-not-stream");
                    };
                    let cloned_obj = match deep_clone_object(
                        d_doc,
                        &Object::Stream(src_stream.clone()),
                        &mut donor_id_map,
                        &mut next_obj_num,
                        &mut new_objects,
                    ) {
                        Ok(o) => o,
                        Err(reason) => return IncrementalSaveResult::fallback(reason),
                    };
                    let Object::Stream(mut stream) = cloned_obj else {
                        return IncrementalSaveResult::fallback("donor-content-not-stream");
                    };
                    stream.dict.remove(b"HezOverlay");
                    stream
                } else {
                    let mut combined: Vec<u8> = Vec::new();
                    for (idx, item) in donor_content_items.iter().enumerate() {
                        let Ok((_, Object::Stream(src_stream))) = d_doc.dereference(item) else {
                            return IncrementalSaveResult::fallback("donor-content-not-stream");
                        };
                        let decoded = if src_stream.dict.has(b"Filter") {
                            match src_stream.decompressed_content() {
                                Ok(bytes) => bytes,
                                Err(_) => {
                                    return IncrementalSaveResult::fallback(
                                        "donor-stream-decompress-failed",
                                    );
                                }
                            }
                        } else {
                            src_stream.content.clone()
                        };
                        if idx > 0 && !combined.is_empty() {
                            combined.push(b'\n');
                        }
                        combined.extend_from_slice(&decoded);
                    }
                    let mut stream = Stream::new(Dictionary::new(), combined);
                    if stream.compress().is_err() {
                        return IncrementalSaveResult::fallback("form-xobject-compress-failed");
                    }
                    stream
                };

                form_stream.dict.set(b"Type", Object::Name(b"XObject".to_vec()));
                form_stream.dict.set(b"Subtype", Object::Name(b"Form".to_vec()));
                form_stream.dict.set(b"FormType", Object::Integer(1));
                form_stream.dict.set(b"BBox", media_box);
                form_stream
                    .dict
                    .set(b"Resources", Object::Dictionary(donor_res_cloned));
                form_stream
                    .dict
                    .set(b"Length", Object::Integer(form_stream.content.len() as i64));

                let form_xobj_id = (next_obj_num, 0);
                next_obj_num = match next_obj_num.checked_add(1) {
                    Some(n) => n,
                    None => return IncrementalSaveResult::fallback("object-id-overflow"),
                };
                new_objects.insert(form_xobj_id.0, Object::Stream(form_stream));

                // Register Form XObject in target page's /Resources /XObject under an unused HezOvX{n} name
                let mut target_res = match resolve_page_resources_dict(&doc, &page_dict) {
                    Ok(d) => d,
                    Err(reason) => return IncrementalSaveResult::fallback(reason),
                };
                let mut target_xobjects = match target_res.get(b"XObject") {
                    Ok(existing) => match doc.dereference(existing) {
                        Ok((_, Object::Dictionary(d))) => d.clone(),
                        Ok((_, Object::Null)) => Dictionary::new(),
                        _ => {
                            return IncrementalSaveResult::fallback("unsupported-target-xobject-dict");
                        }
                    },
                    Err(_) => Dictionary::new(),
                };

                let mut xobj_num: u32 = 1;
                let xobj_name = loop {
                    let candidate = format!("HezOvX{xobj_num}");
                    if !target_xobjects.has(candidate.as_bytes()) {
                        break candidate;
                    }
                    xobj_num = match xobj_num.checked_add(1) {
                        Some(n) => n,
                        None => return IncrementalSaveResult::fallback("xobject-name-overflow"),
                    };
                };

                target_xobjects.set(xobj_name.as_bytes(), Object::Reference(form_xobj_id));
                target_res.set(b"XObject", Object::Dictionary(target_xobjects));
                page_dict.set(b"Resources", Object::Dictionary(target_res));

                // Create lightweight wrapper content stream marked /HezOverlay true
                let wrapper_bytes = format!("q /{xobj_name} Do Q\n").into_bytes();
                let mut wrapper_dict = Dictionary::new();
                wrapper_dict.set(b"HezOverlay", Object::Boolean(true));
                wrapper_dict.set(b"Length", Object::Integer(wrapper_bytes.len() as i64));
                let wrapper_id = (next_obj_num, 0);
                next_obj_num = match next_obj_num.checked_add(1) {
                    Some(n) => n,
                    None => return IncrementalSaveResult::fallback("object-id-overflow"),
                };
                new_objects.insert(
                    wrapper_id.0,
                    Object::Stream(Stream::new(wrapper_dict, wrapper_bytes)),
                );
                kept_contents.push(Object::Reference(wrapper_id));
            }
        }

        match kept_contents.len() {
            0 => {
                page_dict.remove(b"Contents");
            }
            1 => {
                page_dict.set(b"Contents", kept_contents.into_iter().next().unwrap());
            }
            _ => {
                page_dict.set(b"Contents", Object::Array(kept_contents));
            }
        }

        updated_objects.insert(page_id.0, Object::Dictionary(page_dict));
    }

    // 6. Build compressed /HezProject stream and updated Catalog
    let hez_stream_id = (next_obj_num, 0);
    next_obj_num = match next_obj_num.checked_add(1) {
        Some(n) => n,
        None => return IncrementalSaveResult::fallback("object-id-overflow"),
    };

    let mut hez_dict = Dictionary::new();
    hez_dict.set(b"HezProject", Object::Boolean(true));
    let mut hez_stream = Stream::new(hez_dict, hez_project_json.into_bytes());
    if hez_stream.compress().is_err() {
        return IncrementalSaveResult::fallback("hez-project-compress-failed");
    }
    hez_stream
        .dict
        .set(b"Length", Object::Integer(hez_stream.content.len() as i64));
    new_objects.insert(hez_stream_id.0, Object::Stream(hez_stream));

    let mut catalog_dict = base_catalog.clone();
    catalog_dict.set(b"HezProject", Object::Reference(hez_stream_id));
    if clear_acro_form {
        catalog_dict.remove(b"AcroForm");
    }
    updated_objects.insert(root_id.0, Object::Dictionary(catalog_dict));

    // 7. Serialize incremental tail buffer in memory
    let mut all_objects: BTreeMap<u32, Object> = BTreeMap::new();
    for (k, v) in updated_objects {
        all_objects.insert(k, v);
    }
    for (k, v) in new_objects {
        if all_objects.insert(k, v).is_some() {
            return IncrementalSaveResult::fallback("object-id-collision");
        }
    }

    let mut tail_buf: Vec<u8> = Vec::with_capacity(64 * 1024);
    if !tail_info.ends_with_newline {
        tail_buf.push(b'\n');
    }

    let mut offsets: BTreeMap<u32, u64> = BTreeMap::new();
    for (&id, obj) in &all_objects {
        let obj_offset = tail_info.orig_len + tail_buf.len() as u64;
        offsets.insert(id, obj_offset);
        let _ = write!(&mut tail_buf, "{id} 0 obj\n");
        write_pdf_object(&mut tail_buf, obj);
        tail_buf.extend_from_slice(b"\nendobj\n");
    }

    let final_size: u32;
    if !use_xref_stream {
        // Classic ASCII xref table
        final_size = next_obj_num;
        let xref_offset = tail_info.orig_len + tail_buf.len() as u64;
        tail_buf.extend_from_slice(b"xref\n");

        let runs = group_contiguous_runs(&offsets);
        for (start_id, run_offsets) in runs {
            let _ = write!(&mut tail_buf, "{start_id} {}\n", run_offsets.len());
            for off in run_offsets {
                let _ = write!(&mut tail_buf, "{off:010} 00000 n \n");
            }
        }

        let mut trailer = Dictionary::new();
        trailer.set(b"Size", Object::Integer(final_size as i64));
        trailer.set(b"Root", Object::Reference(root_id));
        trailer.set(b"Prev", Object::Integer(tail_info.prev_startxref as i64));
        if let Ok(info) = doc.trailer.get(b"Info") {
            trailer.set(b"Info", info.clone());
        }
        if let Ok(id_obj) = doc.trailer.get(b"ID") {
            trailer.set(b"ID", id_obj.clone());
        }

        tail_buf.extend_from_slice(b"trailer\n");
        write_pdf_dict(&mut tail_buf, &trailer);
        let _ = write!(&mut tail_buf, "\nstartxref\n{xref_offset}\n%%EOF\n");
    } else {
        // PDF 1.5+ Cross-Reference Stream
        let xref_id = next_obj_num;
        let new_size = match xref_id.checked_add(1) {
            Some(n) => n,
            None => return IncrementalSaveResult::fallback("object-id-overflow"),
        };
        final_size = new_size;
        let xref_stream_offset = tail_info.orig_len + tail_buf.len() as u64;
        offsets.insert(xref_id, xref_stream_offset);

        // /W [1 4 2] supports offsets up to u32::MAX (~4 GiB)
        if offsets.values().any(|&off| off > u32::MAX as u64) {
            return IncrementalSaveResult::fallback("file-exceeds-4gb-xref-stream");
        }

        let runs = group_contiguous_runs(&offsets);
        let mut index_arr: Vec<Object> = Vec::with_capacity(runs.len() * 2);
        let mut stream_data: Vec<u8> = Vec::with_capacity(offsets.len() * 7);

        for (start_id, run_offsets) in runs {
            index_arr.push(Object::Integer(start_id as i64));
            index_arr.push(Object::Integer(run_offsets.len() as i64));
            for off in run_offsets {
                stream_data.push(1u8); // Type 1: in-use uncompressed object
                stream_data.extend_from_slice(&(off as u32).to_be_bytes());
                stream_data.extend_from_slice(&0u16.to_be_bytes());
            }
        }

        let mut xref_dict = Dictionary::new();
        xref_dict.set(b"Type", Object::Name(b"XRef".to_vec()));
        xref_dict.set(b"Size", Object::Integer(new_size as i64));
        xref_dict.set(
            b"W",
            Object::Array(vec![
                Object::Integer(1),
                Object::Integer(4),
                Object::Integer(2),
            ]),
        );
        xref_dict.set(b"Index", Object::Array(index_arr));
        xref_dict.set(b"Root", Object::Reference(root_id));
        xref_dict.set(b"Prev", Object::Integer(tail_info.prev_startxref as i64));
        if let Ok(info) = doc.trailer.get(b"Info") {
            xref_dict.set(b"Info", info.clone());
        }
        if let Ok(id_obj) = doc.trailer.get(b"ID") {
            xref_dict.set(b"ID", id_obj.clone());
        }
        xref_dict.set(b"Length", Object::Integer(stream_data.len() as i64));

        let xref_stream = Stream::new(xref_dict, stream_data);
        let _ = write!(&mut tail_buf, "{xref_id} 0 obj\n");
        write_pdf_object(&mut tail_buf, &Object::Stream(xref_stream));
        let _ = write!(
            &mut tail_buf,
            "\nendobj\nstartxref\n{xref_stream_offset}\n%%EOF\n"
        );
    }

    // Drop donor PDF before opening the target for writing; keep `doc` to update cache on success
    drop(donor_doc);

    // 8. Append tail buffer atomically at orig_len with Windows lock check
    let mut file = match OpenOptions::new().write(true).open(&path) {
        Ok(f) => f,
        Err(err) => {
            if is_windows_lock_or_sharing_error(&err) {
                return IncrementalSaveResult::fallback("file-locked");
            }
            return IncrementalSaveResult::fallback("file-open-write-failed");
        }
    };

    match file.metadata() {
        Ok(meta) if meta.len() == tail_info.orig_len => {}
        Ok(_) => return IncrementalSaveResult::fallback("file-modified-concurrently"),
        Err(_) => return IncrementalSaveResult::fallback("file-stat-failed"),
    }

    if file.seek(SeekFrom::Start(tail_info.orig_len)).is_err() {
        return IncrementalSaveResult::fallback("file-seek-end-failed");
    }

    if let Err(err) = file.write_all(&tail_buf) {
        let _ = file.set_len(tail_info.orig_len);
        if is_windows_lock_or_sharing_error(&err) {
            return IncrementalSaveResult::fallback("file-locked");
        }
        return IncrementalSaveResult::fallback("file-write-failed");
    }

    if file.sync_data().is_err() {
        return IncrementalSaveResult::fallback("file-sync-failed");
    }

    // Close handle before reading updated metadata so Windows mtime matches next save's stat
    drop(file);

    // 9. Update cached lopdf::Document in-place for instant consecutive saves
    for (id, obj) in all_objects {
        doc.objects.insert((id, 0), obj);
    }
    doc.max_id = doc.max_id.max(final_size.saturating_sub(1));
    doc.reference_table.size = doc.reference_table.size.max(final_size);
    doc.trailer.set(b"Root", Object::Reference(root_id));
    doc.trailer.set(b"Size", Object::Integer(final_size as i64));
    doc.trailer
        .set(b"Prev", Object::Integer(tail_info.prev_startxref as i64));

    if let Ok(new_meta) = std::fs::metadata(&path) {
        store_cached_doc(path, new_meta.len(), new_meta.modified().ok(), doc);
    }

    IncrementalSaveResult::success(tail_buf.len() as u64, start)
}

#[tauri::command]
pub async fn desktop_incremental_save_pdf(
    render_state: tauri::State<'_, crate::desktop_render::RenderEngineState>,
    file_path: String,
    expected_page_count: u32,
    dirty_page_numbers: Vec<u32>,
    donor_page_map: Vec<DonorPageMapping>,
    donor_pdf_bytes: DonorPdfBytesInput,
    hez_project_json: String,
    clear_acro_form: bool,
) -> Result<IncrementalSaveResult, String> {
    let decoded_donor = match donor_pdf_bytes.into_bytes() {
        Ok(b) => b,
        Err(reason) => return Ok(IncrementalSaveResult::fallback(reason)),
    };

    render_state.detach_path_snapshots_before_overwrite(std::path::Path::new(&file_path));

    let result = tauri::async_runtime::spawn_blocking(move || {
        run_incremental_save(
            file_path,
            expected_page_count,
            dirty_page_numbers,
            donor_page_map,
            decoded_donor,
            hez_project_json,
            clear_acro_form,
        )
    })
    .await
    .map_err(|e| format!("Incremental save task failed: {e}"))?;

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::content::{Content, Operation};

    fn build_minimal_pdf(use_xref_stream: bool, with_existing_overlay: bool) -> Vec<u8> {
        let mut doc = Document::with_version(if use_xref_stream { "1.5" } else { "1.4" });
        let pages_id = doc.new_object_id();

        let base_content = Content {
            operations: vec![Operation::new("q", vec![]), Operation::new("Q", vec![])],
        };
        let base_stream_id = doc.add_object(Stream::new(
            Dictionary::new(),
            base_content.encode().unwrap(),
        ));

        let contents_obj = if with_existing_overlay {
            let mut ov_dict = Dictionary::new();
            ov_dict.set(b"HezOverlay", Object::Boolean(true));
            let ov_id = doc.add_object(Stream::new(ov_dict, b"q 0 0 10 10 re S Q".to_vec()));
            Object::Array(vec![
                Object::Reference(base_stream_id),
                Object::Reference(ov_id),
            ])
        } else {
            Object::Reference(base_stream_id)
        };

        let mut font_dict = Dictionary::new();
        let f1_id = doc.add_object(Dictionary::from_iter(vec![
            ("Type", Object::Name(b"Font".to_vec())),
            ("Subtype", Object::Name(b"Type1".to_vec())),
            ("BaseFont", Object::Name(b"Helvetica".to_vec())),
        ]));
        font_dict.set(b"F1", Object::Reference(f1_id));
        let mut resources = Dictionary::new();
        resources.set(b"Font", Object::Dictionary(font_dict));

        let page_id = doc.add_object(Dictionary::from_iter(vec![
            ("Type", Object::Name(b"Page".to_vec())),
            ("Parent", Object::Reference(pages_id)),
            (
                "MediaBox",
                Object::Array(vec![
                    Object::Integer(0),
                    Object::Integer(0),
                    Object::Integer(612),
                    Object::Integer(792),
                ]),
            ),
            ("Resources", Object::Dictionary(resources)),
            ("Contents", contents_obj),
        ]));

        doc.objects.insert(
            pages_id,
            Object::Dictionary(Dictionary::from_iter(vec![
                ("Type", Object::Name(b"Pages".to_vec())),
                ("Kids", Object::Array(vec![Object::Reference(page_id)])),
                ("Count", Object::Integer(1)),
            ])),
        );

        let catalog_id = doc.add_object(Dictionary::from_iter(vec![
            ("Type", Object::Name(b"Catalog".to_vec())),
            ("Pages", Object::Reference(pages_id)),
            ("AcroForm", Object::Dictionary(Dictionary::new())),
        ]));
        doc.trailer.set("Root", Object::Reference(catalog_id));

        if use_xref_stream {
            doc.reference_table.cross_reference_type = XrefType::CrossReferenceStream;
        } else {
            doc.reference_table.cross_reference_type = XrefType::CrossReferenceTable;
        }

        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();
        bytes
    }

    fn build_donor_pdf(font_key: &[u8]) -> Vec<u8> {
        let mut doc = Document::with_version("1.4");
        let pages_id = doc.new_object_id();

        let mut ov_dict = Dictionary::new();
        ov_dict.set(b"HezOverlay", Object::Boolean(true));
        let ov_id = doc.add_object(Stream::new(ov_dict, b"q 1 0 0 RG 5 5 50 50 re S Q".to_vec()));

        let mut font_dict = Dictionary::new();
        let f_id = doc.add_object(Dictionary::from_iter(vec![
            ("Type", Object::Name(b"Font".to_vec())),
            ("Subtype", Object::Name(b"Type1".to_vec())),
            ("BaseFont", Object::Name(b"Courier".to_vec())),
        ]));
        font_dict.set(font_key, Object::Reference(f_id));
        let mut resources = Dictionary::new();
        resources.set(b"Font", Object::Dictionary(font_dict));

        let page_id = doc.add_object(Dictionary::from_iter(vec![
            ("Type", Object::Name(b"Page".to_vec())),
            ("Parent", Object::Reference(pages_id)),
            ("Resources", Object::Dictionary(resources)),
            ("Contents", Object::Reference(ov_id)),
        ]));

        doc.objects.insert(
            pages_id,
            Object::Dictionary(Dictionary::from_iter(vec![
                ("Type", Object::Name(b"Pages".to_vec())),
                ("Kids", Object::Array(vec![Object::Reference(page_id)])),
                ("Count", Object::Integer(1)),
            ])),
        );

        let catalog_id = doc.add_object(Dictionary::from_iter(vec![
            ("Type", Object::Name(b"Catalog".to_vec())),
            ("Pages", Object::Reference(pages_id)),
        ]));
        doc.trailer.set("Root", Object::Reference(catalog_id));

        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();
        bytes
    }

    #[test]
    fn incremental_save_classic_xref_roundtrip() {
        let tmp = std::env::temp_dir().join(format!(
            "hezpdf_inc_classic_{}.pdf",
            std::process::id()
        ));
        let base_bytes = build_minimal_pdf(false, true);
        std::fs::write(&tmp, &base_bytes).unwrap();

        let donor = build_donor_pdf(b"HezF1");
        let res = run_incremental_save(
            tmp.to_string_lossy().into_owned(),
            1,
            vec![1],
            vec![DonorPageMapping {
                target_page_number: 1,
                donor_page_index: 0,
            }],
            donor,
            r#"{"version":1,"markups":[1,2,3]}"#.to_string(),
            true,
        );

        assert!(res.ok, "expected ok, got {:?}", res);
        assert!(res.bytes_appended.unwrap() > 0);

        let reloaded = Document::load(&tmp).unwrap();
        assert_eq!(reloaded.get_pages().len(), 1);
        let catalog = reloaded.catalog().unwrap();
        assert!(!catalog.has(b"AcroForm"));
        let hez_ref = catalog.get(b"HezProject").unwrap();
        let (_, Object::Stream(s)) = reloaded.dereference(hez_ref).unwrap() else {
            panic!("HezProject is not a stream");
        };
        let json = String::from_utf8(s.decompressed_content().unwrap()).unwrap();
        assert_eq!(json, r#"{"version":1,"markups":[1,2,3]}"#);

        let _ = std::fs::remove_file(&tmp);
    }

    #[test]
    fn incremental_save_xref_stream_roundtrip() {
        let tmp = std::env::temp_dir().join(format!(
            "hezpdf_inc_stream_{}.pdf",
            std::process::id()
        ));
        let base_bytes = build_minimal_pdf(true, false);
        std::fs::write(&tmp, &base_bytes).unwrap();

        let donor = build_donor_pdf(b"HezF2");
        let res = run_incremental_save(
            tmp.to_string_lossy().into_owned(),
            1,
            vec![1],
            vec![DonorPageMapping {
                target_page_number: 1,
                donor_page_index: 0,
            }],
            donor,
            r#"{"version":2}"#.to_string(),
            false,
        );

        assert!(res.ok, "expected ok, got {:?}", res);

        let reloaded = Document::load(&tmp).unwrap();
        let catalog = reloaded.catalog().unwrap();
        assert!(catalog.has(b"AcroForm"));
        let hez_ref = catalog.get(b"HezProject").unwrap();
        let (_, Object::Stream(s)) = reloaded.dereference(hez_ref).unwrap() else {
            panic!("HezProject is not a stream");
        };
        assert_eq!(
            String::from_utf8(s.decompressed_content().unwrap()).unwrap(),
            r#"{"version":2}"#
        );

        let _ = std::fs::remove_file(&tmp);
    }

    #[test]
    fn incremental_save_resource_collision_falls_back() {
        let tmp = std::env::temp_dir().join(format!(
            "hezpdf_inc_collision_{}.pdf",
            std::process::id()
        ));
        let base_bytes = build_minimal_pdf(false, false);
        std::fs::write(&tmp, &base_bytes).unwrap();

        // Base PDF already has /Font /F1 (Helvetica); donor also uses /F1 (Courier).
        // Wrapping the donor overlay in an isolated Form XObject avoids any resource collision.
        let donor = build_donor_pdf(b"F1");
        let res = run_incremental_save(
            tmp.to_string_lossy().into_owned(),
            1,
            vec![1],
            vec![DonorPageMapping {
                target_page_number: 1,
                donor_page_index: 0,
            }],
            donor,
            r#"{"version":1}"#.to_string(),
            false,
        );

        assert!(res.ok, "expected ok with Form XObject isolation, got {:?}", res);

        let reloaded = Document::load(&tmp).unwrap();
        let page_id = *reloaded.get_pages().get(&1).unwrap();
        let page_dict = reloaded.get_dictionary(page_id).unwrap();

        // Target page /Resources /Font /F1 must remain untouched (Helvetica)
        let page_res = resolve_page_resources_dict(&reloaded, page_dict).unwrap();
        let (_, Object::Dictionary(base_fonts)) =
            reloaded.dereference(page_res.get(b"Font").unwrap()).unwrap()
        else {
            panic!("expected base /Font dictionary");
        };
        let (_, Object::Dictionary(base_f1)) =
            reloaded.dereference(base_fonts.get(b"F1").unwrap()).unwrap()
        else {
            panic!("expected base /F1 font");
        };
        assert_eq!(base_f1.get(b"BaseFont").unwrap(), &Object::Name(b"Helvetica".to_vec()));

        // Isolated Form XObject /HezOvX1 must hold the donor's /Font /F1 (Courier)
        let (_, Object::Dictionary(xobjects)) =
            reloaded.dereference(page_res.get(b"XObject").unwrap()).unwrap()
        else {
            panic!("expected /XObject dictionary");
        };
        let (_, Object::Stream(form_xobj)) =
            reloaded.dereference(xobjects.get(b"HezOvX1").unwrap()).unwrap()
        else {
            panic!("expected /HezOvX1 Form XObject stream");
        };
        assert_eq!(form_xobj.dict.get(b"Subtype").unwrap(), &Object::Name(b"Form".to_vec()));
        let (_, Object::Dictionary(form_res)) =
            reloaded.dereference(form_xobj.dict.get(b"Resources").unwrap()).unwrap()
        else {
            panic!("expected Form XObject /Resources");
        };
        let (_, Object::Dictionary(form_fonts)) =
            reloaded.dereference(form_res.get(b"Font").unwrap()).unwrap()
        else {
            panic!("expected Form XObject /Font");
        };
        let (_, Object::Dictionary(donor_f1)) =
            reloaded.dereference(form_fonts.get(b"F1").unwrap()).unwrap()
        else {
            panic!("expected donor /F1 font");
        };
        assert_eq!(donor_f1.get(b"BaseFont").unwrap(), &Object::Name(b"Courier".to_vec()));

        let _ = std::fs::remove_file(&tmp);
    }

    #[test]
    fn incremental_save_consecutive_saves_preserve_latest_state() {
        let tmp = std::env::temp_dir().join(format!(
            "hezpdf_inc_consecutive_{}.pdf",
            std::process::id()
        ));
        let base_bytes = build_minimal_pdf(false, false);
        std::fs::write(&tmp, &base_bytes).unwrap();

        // Save #1
        let donor1 = build_donor_pdf(b"F1");
        let res1 = run_incremental_save(
            tmp.to_string_lossy().into_owned(),
            1,
            vec![1],
            vec![DonorPageMapping {
                target_page_number: 1,
                donor_page_index: 0,
            }],
            donor1,
            r#"{"save":1,"markups":["a"]}"#.to_string(),
            false,
        );
        assert!(res1.ok, "save #1 failed: {:?}", res1);

        // Save #2 (hits CACHED_INCREMENTAL_DOC)
        let donor2 = build_donor_pdf(b"F1");
        let res2 = run_incremental_save(
            tmp.to_string_lossy().into_owned(),
            1,
            vec![1],
            vec![DonorPageMapping {
                target_page_number: 1,
                donor_page_index: 0,
            }],
            donor2,
            r#"{"save":2,"markups":["a","b"]}"#.to_string(),
            true,
        );
        assert!(res2.ok, "save #2 failed: {:?}", res2);

        let reloaded = Document::load(&tmp).unwrap();
        assert_eq!(reloaded.get_pages().len(), 1);

        // Latest /HezProject must be Save #2's JSON and /AcroForm cleared
        let catalog = reloaded.catalog().unwrap();
        assert!(!catalog.has(b"AcroForm"));
        let (_, Object::Stream(hez_stream)) =
            reloaded.dereference(catalog.get(b"HezProject").unwrap()).unwrap()
        else {
            panic!("HezProject is not a stream");
        };
        assert_eq!(
            String::from_utf8(hez_stream.decompressed_content().unwrap()).unwrap(),
            r#"{"save":2,"markups":["a","b"]}"#
        );

        // Exactly one /HezOverlay true wrapper stream must remain, invoking /HezOvX2
        let page_id = *reloaded.get_pages().get(&1).unwrap();
        let page_dict = reloaded.get_dictionary(page_id).unwrap();
        let Object::Array(contents) = page_dict.get(b"Contents").unwrap() else {
            panic!("expected /Contents array");
        };
        let overlay_streams: Vec<&Stream> = contents
            .iter()
            .filter_map(|item| {
                if is_hez_overlay_object(&reloaded, item).is_some() {
                    if let Ok((_, Object::Stream(s))) = reloaded.dereference(item) {
                        return Some(s);
                    }
                }
                None
            })
            .collect();
        assert_eq!(overlay_streams.len(), 1);
        assert_eq!(
            std::str::from_utf8(&overlay_streams[0].content).unwrap(),
            "q /HezOvX2 Do Q\n"
        );

        let _ = std::fs::remove_file(&tmp);
    }
}
