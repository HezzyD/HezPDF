use crate::desktop_render::{DocSource, RenderEngineState};
use crate::pdfium_worker::{
    WorkerFlatEmbeddedFontMeta, WorkerFlatFontInspection, WorkerRequest,
};
use fontdb::{Database, Source, Stretch, Style};
use lopdf::{Dictionary, Document, Object, ObjectId};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::{Manager, State};
use ttf_parser::{Face, RawFace, Tag};

const CUSTOM_FONTS_SUBDIR: &str = "custom-fonts";
const MAX_CUSTOM_FONT_BYTES: usize = 64 * 1024 * 1024;
const MAX_CLOSEST_MATCHES: usize = 8;
const MAX_SCORED_COVERAGE_CHECKS: usize = 48;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SystemFontEntry {
    pub id: String,
    pub family: String,
    pub display_name: String,
    pub post_script_name: String,
    pub weight: u16,
    pub italic: bool,
    pub stretch: String,
    pub is_monospace: bool,
    pub is_serif: bool,
    pub source: String,
    pub face_index: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatFontMetrics {
    pub ascent: f32,
    pub descent: f32,
    pub cap_height: Option<f32>,
    pub avg_char_width: Option<f32>,
    pub weight: i32,
    pub italic_angle: i32,
    pub is_monospace: bool,
    pub is_serif: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatGlyphCheckResult {
    pub raw_font_name: String,
    pub font_name: String,
    pub family_name: String,
    pub is_embedded: bool,
    pub can_edit_in_place: bool,
    pub missing_chars: Vec<String>,
    pub exact_local_match: Option<SystemFontEntry>,
    pub can_silent_auto_match: bool,
    pub closest_matches: Vec<SystemFontEntry>,
    pub font_metrics: FlatFontMetrics,
}

struct CachedFontRecord {
    fontdb_id: fontdb::ID,
    entry: SystemFontEntry,
    stretch: Stretch,
    file_path: Option<PathBuf>,
    avg_char_width: Option<f32>,
}

fn stretch_to_str(stretch: Stretch) -> &'static str {
    match stretch {
        Stretch::UltraCondensed => "UltraCondensed",
        Stretch::ExtraCondensed => "ExtraCondensed",
        Stretch::Condensed => "Condensed",
        Stretch::SemiCondensed => "SemiCondensed",
        Stretch::Normal => "Normal",
        Stretch::SemiExpanded => "SemiExpanded",
        Stretch::Expanded => "Expanded",
        Stretch::ExtraExpanded => "ExtraExpanded",
        Stretch::UltraExpanded => "UltraExpanded",
    }
}

fn parse_stretch_str(s: &str) -> Stretch {
    match s {
        "UltraCondensed" => Stretch::UltraCondensed,
        "ExtraCondensed" => Stretch::ExtraCondensed,
        "Condensed" => Stretch::Condensed,
        "SemiCondensed" => Stretch::SemiCondensed,
        "SemiExpanded" => Stretch::SemiExpanded,
        "Expanded" => Stretch::Expanded,
        "ExtraExpanded" => Stretch::ExtraExpanded,
        "UltraExpanded" => Stretch::UltraExpanded,
        _ => Stretch::Normal,
    }
}

fn stretch_rank(stretch: Stretch) -> i32 {
    match stretch {
        Stretch::UltraCondensed => 1,
        Stretch::ExtraCondensed => 2,
        Stretch::Condensed => 3,
        Stretch::SemiCondensed => 4,
        Stretch::Normal => 5,
        Stretch::SemiExpanded => 6,
        Stretch::Expanded => 7,
        Stretch::ExtraExpanded => 8,
        Stretch::UltraExpanded => 9,
    }
}

fn stretch_distance(a: Stretch, b: Stretch) -> i32 {
    (stretch_rank(a) - stretch_rank(b)).abs()
}

fn build_display_name(family: &str, ps_name: &str, stretch: Stretch) -> String {
    if stretch == Stretch::Normal {
        return family.to_string();
    }
    let fam_lower = family.to_ascii_lowercase();
    let fam_compact = normalize_font_key(family);
    let ps_lower = ps_name.to_ascii_lowercase();
    let stretch_label = match stretch {
        Stretch::UltraCondensed => "Ultra Condensed",
        Stretch::ExtraCondensed => "Extra Condensed",
        Stretch::Condensed => {
            if ps_lower.contains("narrow") {
                "Narrow"
            } else {
                "Condensed"
            }
        }
        Stretch::SemiCondensed => "Semi Condensed",
        Stretch::Normal => "",
        Stretch::SemiExpanded => "Semi Expanded",
        Stretch::Expanded => "Expanded",
        Stretch::ExtraExpanded => "Extra Expanded",
        Stretch::UltraExpanded => "Ultra Expanded",
    };
    let stretch_compact = normalize_font_key(stretch_label);
    if fam_lower.contains("narrow")
        || fam_compact.contains(&stretch_compact)
        || fam_lower.contains("condensed")
        || fam_lower.contains("expanded")
        || fam_lower.contains("extended")
        || fam_lower.contains("compressed")
    {
        return family.to_string();
    }
    format!("{family} {stretch_label}")
}

struct FlatFontRegistry {
    db: Database,
    initialized_system: bool,
    loaded_custom_dir: Option<PathBuf>,
    faces_by_id: HashMap<String, CachedFontRecord>,
    sorted_entries: Vec<SystemFontEntry>,
}

static FLAT_FONT_REGISTRY: OnceLock<Mutex<FlatFontRegistry>> = OnceLock::new();

fn get_registry_mutex() -> &'static Mutex<FlatFontRegistry> {
    FLAT_FONT_REGISTRY.get_or_init(|| {
        Mutex::new(FlatFontRegistry {
            db: Database::new(),
            initialized_system: false,
            loaded_custom_dir: None,
            faces_by_id: HashMap::new(),
            sorted_entries: Vec::new(),
        })
    })
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

fn fnv1a_128_hex(bytes: &[u8]) -> String {
    let mut h1: u64 = 0xcbf2_9ce4_8422_2325;
    let mut h2: u64 = 0x8422_2325_cbf2_9ce4;
    for &b in bytes {
        h1 ^= b as u64;
        h1 = h1.wrapping_mul(0x0100_0000_01b3);
        h2 ^= (b.rotate_left(3)) as u64;
        h2 = h2.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{h1:016x}{h2:016x}")
}

fn make_stable_font_id(source: &str, path: Option<&Path>, ps_name: &str, family: &str, face_index: u32) -> String {
    let key_str = match path {
        Some(p) => {
            #[cfg(target_os = "windows")]
            {
                p.to_string_lossy().replace('/', "\\").to_ascii_lowercase()
            }
            #[cfg(not(target_os = "windows"))]
            {
                p.to_string_lossy().into_owned()
            }
        }
        None => format!("mem:{ps_name}:{family}").to_ascii_lowercase(),
    };
    let hash = fnv1a_64(key_str.as_bytes());
    format!("{source}_{hash:016x}_{face_index}")
}

fn paths_equal_ci(a: &Path, b: &Path) -> bool {
    #[cfg(target_os = "windows")]
    {
        a.to_string_lossy()
            .replace('/', "\\")
            .eq_ignore_ascii_case(&b.to_string_lossy().replace('/', "\\"))
    }
    #[cfg(not(target_os = "windows"))]
    {
        a == b
    }
}

#[cfg(any(not(target_os = "windows"), test))]
fn is_path_inside_dir_posix(path: &Path, dir: &Path) -> bool {
    path.starts_with(dir)
}

fn is_path_inside_dir(path: &Path, dir: &Path) -> bool {
    #[cfg(target_os = "windows")]
    {
        let norm_p = path.to_string_lossy().replace('/', "\\");
        let norm_d = dir.to_string_lossy().replace('/', "\\");
        let lp = norm_p.to_ascii_lowercase();
        let mut ld = norm_d.to_ascii_lowercase();
        if !ld.ends_with('\\') {
            ld.push('\\');
        }
        lp.starts_with(&ld)
    }
    #[cfg(not(target_os = "windows"))]
    {
        is_path_inside_dir_posix(path, dir)
    }
}

fn detect_serif_from_os2_and_name(
    family: &str,
    ps_name: &str,
    is_monospace: bool,
    os2_bytes: Option<&[u8]>,
) -> bool {
    if let Some(os2) = os2_bytes {
        // OS/2 sFamilyClass at offset 30 (big-endian u16); high byte is class ID
        if os2.len() >= 32 {
            let class_id = os2[30];
            match class_id {
                1..=5 | 7 => return true,  // Oldstyle/Transitional/Modern/Clarendon/Slab serif
                8 => return false,         // Sans-serif
                _ => {}
            }
        }
        // OS/2 PANOSE at offset 32..42; byte 0 == 2 is Latin Text
        if os2.len() >= 42 && os2[32] == 2 {
            let serif_style = os2[33];
            match serif_style {
                2..=10 => return true,
                11..=15 => return false,
                _ => {}
            }
        }
    }

    let combined = format!("{family} {ps_name}").to_ascii_lowercase();
    if combined.contains("sans") || combined.contains("arial") || combined.contains("helvetica") {
        return false;
    }
    if is_monospace && combined.contains("courier") {
        return true;
    }
    const SERIF_KEYWORDS: &[&str] = &[
        "times",
        "georgia",
        "cambria",
        "garamond",
        "palatino",
        "baskerville",
        "century",
        "didot",
        "rockwell",
        "book antiqua",
        "bookman",
        "constantia",
        "sitka",
        "minion",
        "caslon",
        "bodoni",
        "serif",
        "roman",
    ];
    SERIF_KEYWORDS.iter().any(|kw| combined.contains(kw))
}

fn compute_ttf_avg_char_width(face: &Face<'_>) -> Option<f32> {
    let upem = face.units_per_em();
    if upem == 0 {
        return None;
    }
    let mut sum: f64 = 0.0;
    let mut count: usize = 0;
    for ch in ('a'..='z')
        .chain('A'..='Z')
        .chain('0'..='9')
        .chain(std::iter::once(' '))
    {
        if let Some(gid) = face.glyph_index(ch) {
            if gid.0 != 0 {
                if let Some(adv) = face.glyph_hor_advance(gid) {
                    let norm = adv as f64 / upem as f64;
                    if norm.is_finite() && norm > 0.05 && norm < 2.5 {
                        sum += norm;
                        count += 1;
                    }
                }
            }
        }
    }
    if count >= 5 {
        Some((sum / count as f64) as f32)
    } else {
        None
    }
}

impl FlatFontRegistry {
    fn ensure_initialized(&mut self, custom_dir: Option<&Path>) {
        let mut dirty = false;
        if !self.initialized_system {
            self.db.load_system_fonts();
            self.initialized_system = true;
            dirty = true;
        }
        if let Some(dir) = custom_dir {
            if self.loaded_custom_dir.as_deref() != Some(dir) {
                if dir.is_dir() {
                    self.db.load_fonts_dir(dir);
                }
                self.loaded_custom_dir = Some(dir.to_path_buf());
                dirty = true;
            }
        }
        if dirty {
            self.rebuild_index();
        }
    }

    fn reload_custom_file(&mut self, custom_dir: &Path, path: &Path) -> Result<SystemFontEntry, String> {
        self.ensure_initialized(Some(custom_dir));
        self.db
            .load_font_file(path)
            .map_err(|e| format!("Failed to register font file '{}': {e}", path.display()))?;
        self.rebuild_index();

        self.faces_by_id
            .values()
            .filter(|rec| {
                rec.file_path
                    .as_deref()
                    .is_some_and(|p| paths_equal_ci(p, path))
            })
            .min_by_key(|rec| rec.entry.face_index)
            .map(|rec| rec.entry.clone())
            .ok_or_else(|| {
                format!(
                    "Font file '{}' was loaded but no readable faces were indexed",
                    path.display()
                )
            })
    }

    fn rebuild_index(&mut self) {
        let custom_dir_opt = self.loaded_custom_dir.clone();
        let mut faces_by_id: HashMap<String, CachedFontRecord> = HashMap::new();
        let face_metas: Vec<(
            fontdb::ID,
            String,
            String,
            u16,
            bool,
            Stretch,
            bool,
            u32,
            Option<PathBuf>,
        )> = self
            .db
            .faces()
            .map(|info| {
                let family = info
                    .families
                    .first()
                    .map(|(name, _)| name.clone())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| info.post_script_name.clone());
                let ps_name = info.post_script_name.clone();
                let weight = info.weight.0;
                let italic = matches!(info.style, Style::Italic | Style::Oblique);
                let stretch = info.stretch;
                let is_mono = info.monospaced;
                let face_index = info.index;
                let file_path = match &info.source {
                    Source::File(p) => Some(p.clone()),
                    Source::SharedFile(p, _) => Some(p.clone()),
                    Source::Binary(_) => None,
                };
                (
                    info.id,
                    family,
                    ps_name,
                    weight,
                    italic,
                    stretch,
                    is_mono,
                    face_index,
                    file_path,
                )
            })
            .collect();

        for (fontdb_id, family, ps_name, weight, italic, stretch, is_mono, face_index, file_path) in
            face_metas
        {
            if family.trim().is_empty() && ps_name.trim().is_empty() {
                continue;
            }
            let is_custom = file_path
                .as_deref()
                .zip(custom_dir_opt.as_deref())
                .is_some_and(|(p, dir)| is_path_inside_dir(p, dir));
            let source_str = if is_custom { "custom" } else { "system" };
            let id = make_stable_font_id(source_str, file_path.as_deref(), &ps_name, &family, face_index);

            let (is_serif, avg_char_width) = self
                .db
                .with_face_data(fontdb_id, |bytes, idx| {
                    let os2_bytes = RawFace::parse(bytes, idx)
                        .ok()
                        .and_then(|rf| rf.table(Tag::from_bytes(b"OS/2")));
                    let serif = detect_serif_from_os2_and_name(&family, &ps_name, is_mono, os2_bytes);
                    let avg_w = Face::parse(bytes, idx)
                        .ok()
                        .and_then(|f| compute_ttf_avg_char_width(&f));
                    (serif, avg_w)
                })
                .unwrap_or_else(|| {
                    (
                        detect_serif_from_os2_and_name(&family, &ps_name, is_mono, None),
                        None,
                    )
                });

            let display_name = build_display_name(&family, &ps_name, stretch);
            let entry = SystemFontEntry {
                id: id.clone(),
                family,
                display_name,
                post_script_name: ps_name,
                weight,
                italic,
                stretch: stretch_to_str(stretch).to_string(),
                is_monospace: is_mono,
                is_serif,
                source: source_str.to_string(),
                face_index,
            };

            faces_by_id
                .entry(id)
                .or_insert(CachedFontRecord {
                    fontdb_id,
                    entry,
                    stretch,
                    file_path,
                    avg_char_width,
                });
        }

        let mut sorted_entries: Vec<SystemFontEntry> =
            faces_by_id.values().map(|r| r.entry.clone()).collect();
        sorted_entries.sort_by(|a, b| {
            let src_a = if a.source == "custom" { 0u8 } else { 1u8 };
            let src_b = if b.source == "custom" { 0u8 } else { 1u8 };
            src_a
                .cmp(&src_b)
                .then_with(|| {
                    a.display_name
                        .to_ascii_lowercase()
                        .cmp(&b.display_name.to_ascii_lowercase())
                })
                .then_with(|| a.weight.cmp(&b.weight))
                .then_with(|| a.italic.cmp(&b.italic))
                .then_with(|| a.post_script_name.cmp(&b.post_script_name))
                .then_with(|| a.id.cmp(&b.id))
        });

        self.faces_by_id = faces_by_id;
        self.sorted_entries = sorted_entries;
    }

    fn face_covers_chars(&self, fontdb_id: fontdb::ID, chars: &[char]) -> bool {
        if chars.is_empty() {
            return true;
        }
        self.db
            .with_face_data(fontdb_id, |bytes, idx| {
                let Ok(face) = Face::parse(bytes, idx) else {
                    return false;
                };
                chars
                    .iter()
                    .all(|&ch| face.glyph_index(ch).is_some_and(|gid| gid.0 != 0))
            })
            .unwrap_or(false)
    }
}

pub(crate) fn load_font_bytes_by_id(font_id: &str) -> Result<(Vec<u8>, u32), String> {
    let mut guard = get_registry_mutex()
        .lock()
        .map_err(|_| "Font registry lock poisoned".to_string())?;
    guard.ensure_initialized(None);
    let rec = guard
        .faces_by_id
        .get(font_id)
        .ok_or_else(|| format!("Font '{font_id}' not found in registry"))?;
    let fontdb_id = rec.fontdb_id;
    let face_index = rec.entry.face_index;
    let file_path = rec.file_path.clone();

    if let Some(res) = guard
        .db
        .with_face_data(fontdb_id, |bytes, idx| (bytes.to_vec(), idx))
    {
        return Ok(res);
    }
    if let Some(path) = file_path {
        let bytes = std::fs::read(&path)
            .map_err(|e| format!("Failed to read font file '{}': {e}", path.display()))?;
        return Ok((bytes, face_index));
    }
    Err(format!("Failed to load binary data for font '{font_id}'"))
}

fn custom_fonts_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join(CUSTOM_FONTS_SUBDIR))
        .map_err(|e| format!("Failed to resolve app data dir: {e}"))
}

fn validate_font_bytes(bytes: &[u8]) -> Result<u32, String> {
    if bytes.is_empty() {
        return Err("Font file is empty".to_string());
    }
    if bytes.len() > MAX_CUSTOM_FONT_BYTES {
        return Err("Font file exceeds 64 MiB limit".to_string());
    }
    let face_count = ttf_parser::fonts_in_collection(bytes).unwrap_or(1);
    if face_count == 0 {
        return Err("Font collection contains no faces".to_string());
    }
    let face = Face::parse(bytes, 0)
        .map_err(|e| format!("Invalid or corrupt font file: {e}"))?;
    if face.number_of_glyphs() == 0 {
        return Err("Font file contains zero glyphs".to_string());
    }
    Ok(face_count)
}

fn sanitize_font_filename(raw: &str) -> String {
    let base = Path::new(raw)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("custom-font.ttf");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '.' || c == ' ');
    if trimmed.is_empty() {
        "custom-font.ttf".to_string()
    } else {
        trimmed.to_string()
    }
}

#[tauri::command]
pub async fn desktop_list_system_fonts(
    app: tauri::AppHandle,
) -> Result<Vec<SystemFontEntry>, String> {
    let custom_dir = custom_fonts_dir(&app).ok();
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<SystemFontEntry>, String> {
        let mut guard = get_registry_mutex()
            .lock()
            .map_err(|_| "Font registry lock poisoned".to_string())?;
        guard.ensure_initialized(custom_dir.as_deref());
        Ok(guard.sorted_entries.clone())
    })
    .await
    .map_err(|e| format!("Font listing task failed: {e}"))?
}

#[tauri::command]
pub async fn desktop_flat_edit_load_font_file(
    app: tauri::AppHandle,
    source_path: String,
) -> Result<SystemFontEntry, String> {
    let custom_dir = custom_fonts_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || -> Result<SystemFontEntry, String> {
        let src = PathBuf::from(source_path.trim());
        let ext = src
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if !matches!(ext.as_str(), "ttf" | "otf" | "ttc") {
            return Err("Unsupported font extension; expected .ttf, .otf, or .ttc".to_string());
        }
        let bytes = std::fs::read(&src)
            .map_err(|e| format!("Failed to read font file '{}': {e}", src.display()))?;
        validate_font_bytes(&bytes)?;

        if !custom_dir.exists() {
            std::fs::create_dir_all(&custom_dir).map_err(|e| {
                format!(
                    "Failed to create custom fonts directory '{}': {e}",
                    custom_dir.display()
                )
            })?;
        }

        let target_hash = fnv1a_128_hex(&bytes);
        let mut existing_match: Option<PathBuf> = None;
        if let Ok(read_dir) = std::fs::read_dir(&custom_dir) {
            for entry in read_dir.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                if let Ok(meta) = entry.metadata() {
                    if meta.len() as usize != bytes.len() {
                        continue;
                    }
                }
                if let Ok(existing_bytes) = std::fs::read(&path) {
                    if existing_bytes == bytes {
                        existing_match = Some(path);
                        break;
                    }
                }
            }
        }

        let dest_path = if let Some(reused) = existing_match {
            reused
        } else {
            let safe_name = sanitize_font_filename(&source_path);
            let mut candidate = custom_dir.join(&safe_name);
            if candidate.exists() {
                let stem = Path::new(&safe_name)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("font");
                candidate = custom_dir.join(format!("{stem}_{}.{ext}", &target_hash[..8]));
            }
            std::fs::write(&candidate, &bytes).map_err(|e| {
                format!(
                    "Failed to copy font into '{}': {e}",
                    candidate.display()
                )
            })?;
            candidate
        };

        let mut guard = get_registry_mutex()
            .lock()
            .map_err(|_| "Font registry lock poisoned".to_string())?;
        guard.reload_custom_file(&custom_dir, &dest_path)
    })
    .await
    .map_err(|e| format!("Font import task failed: {e}"))?
}

// =========================================================================
// Name Normalization, Alias Table & Fallback Ranking
// =========================================================================

#[derive(Debug, Clone)]
struct ParsedTargetFontStyle {
    base_family: String,
    normalized_ps: String,
    weight: u16,
    italic: bool,
    desired_stretch: Stretch,
    is_monospace: bool,
    is_serif: bool,
}

fn detect_stretch_from_names(lower_raw: &str, lower_fam: &str) -> Stretch {
    let raw_compact: String = lower_raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    let fam_compact: String = lower_fam
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();

    let match_exact_tokens = |compact: &str| -> Option<Stretch> {
        if compact.contains("ultracondensed") {
            Some(Stretch::UltraCondensed)
        } else if compact.contains("extracondensed") {
            Some(Stretch::ExtraCondensed)
        } else if compact.contains("semicondensed") {
            Some(Stretch::SemiCondensed)
        } else if compact.contains("condensed")
            || compact.contains("narrow")
            || compact.contains("compressed")
        {
            Some(Stretch::Condensed)
        } else if compact.contains("ultraexpanded") || compact.contains("ultraextended") {
            Some(Stretch::UltraExpanded)
        } else if compact.contains("extraexpanded") || compact.contains("extraextended") {
            Some(Stretch::ExtraExpanded)
        } else if compact.contains("semiexpanded") || compact.contains("semiextended") {
            Some(Stretch::SemiExpanded)
        } else if compact.contains("expanded") || compact.contains("extended") {
            Some(Stretch::Expanded)
        } else {
            None
        }
    };

    if let Some(s) = match_exact_tokens(&raw_compact).or_else(|| match_exact_tokens(&fam_compact)) {
        return s;
    }

    let has_cond_token = |text: &str| -> bool {
        text.split(|c: char| !c.is_ascii_alphanumeric())
            .any(|tok| tok == "cond")
            || text.ends_with("cond")
    };
    if has_cond_token(lower_raw) || has_cond_token(lower_fam) {
        return Stretch::Condensed;
    }

    Stretch::Normal
}

fn strip_subset_prefix(name: &str) -> &str {
    let b = name.as_bytes();
    if b.len() > 7 && b[6] == b'+' && b[..6].iter().all(|c| c.is_ascii_uppercase()) {
        &name[7..]
    } else {
        name
    }
}

fn normalize_font_key(raw: &str) -> String {
    strip_subset_prefix(raw.trim())
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn parse_target_font_style(
    raw_name: &str,
    family_name: &str,
    flags: i32,
    weight: i32,
    italic_angle: i32,
) -> ParsedTargetFontStyle {
    const FIXED_PITCH: i32 = 1 << 0;
    const SERIF: i32 = 1 << 1;

    let clean_raw = strip_subset_prefix(raw_name.trim());
    let clean_family = strip_subset_prefix(family_name.trim());
    let lower_raw = clean_raw.to_ascii_lowercase();
    let lower_fam = clean_family.to_ascii_lowercase();

    let (is_bold, is_italic) =
        crate::pdfium_worker::classify_font_bold_italic(clean_raw, flags, weight, italic_angle);

    let mut resolved_weight = if (100..=900).contains(&weight) {
        weight as u16
    } else if lower_raw.contains("thin") || lower_raw.contains("hairline") {
        100
    } else if lower_raw.contains("extralight") || lower_raw.contains("ultralight") {
        200
    } else if lower_raw.contains("light") {
        300
    } else if lower_raw.contains("medium") {
        500
    } else if lower_raw.contains("semibold")
        || lower_raw.contains("semi-bold")
        || lower_raw.contains("demibold")
        || lower_raw.contains("demi-bold")
    {
        600
    } else if lower_raw.contains("extrabold") || lower_raw.contains("ultrabold") {
        800
    } else if lower_raw.contains("black") || lower_raw.contains("heavy") {
        900
    } else if is_bold {
        700
    } else {
        400
    };
    if is_bold && resolved_weight < 600 {
        resolved_weight = if lower_raw.contains("semibold")
            || lower_raw.contains("semi-bold")
            || lower_raw.contains("demibold")
            || lower_raw.contains("demi-bold")
            || lower_raw.contains("demi")
        {
            600
        } else {
            700
        };
    }

    let base_source = if !clean_raw.is_empty() {
        clean_raw
    } else {
        clean_family
    };
    let mut base = base_source.split(',').next().unwrap_or(base_source).trim();
    if let Some((prefix, _)) = base.rsplit_once(['-', '_']) {
        if !prefix.trim().is_empty() {
            base = prefix.trim();
        }
    }
    let mut base_key = normalize_font_key(base);
    let desired_stretch = detect_stretch_from_names(&lower_raw, &lower_fam);
    // Strip at most one style/foundry suffix so family tokens like "TimesNewRoman"
    // and "NimbusRoman" are not over-stripped.
    for suffix in [
        "bolditalicmt",
        "bolditalicpsmt",
        "boldoblique",
        "bolditalic",
        "italicmt",
        "italicpsmt",
        "boldpsmt",
        "boldmt",
        "oblique",
        "regular",
        "roman",
        "italic",
        "psmt",
        "bold",
        "mt",
    ] {
        if suffix == "roman"
            && (base_key.ends_with("newroman") || base_key.ends_with("nimbusroman"))
        {
            continue;
        }
        if base_key.len() > suffix.len() && base_key.ends_with(suffix) {
            base_key.truncate(base_key.len() - suffix.len());
            break;
        }
    }
    // Strip stretch suffix(es) (e.g. "ArialNarrow" -> "arial", "ArialNarrowBoldMT" -> "arial").
    let stripped_stretch = strip_stretch_suffix_from_key(&base_key);
    base_key.truncate(stripped_stretch.len());
    if base_key.is_empty() {
        base_key = normalize_font_key(clean_family);
    }

    let is_monospace = (flags >= 0 && (flags & FIXED_PITCH) != 0)
        || lower_raw.contains("mono")
        || lower_raw.contains("courier")
        || lower_raw.contains("consolas")
        || lower_raw.contains("menlo")
        || lower_raw.contains("monaco")
        || lower_fam.contains("mono")
        || lower_fam.contains("courier");

    let is_serif = if flags >= 0 && (flags & SERIF) != 0 {
        true
    } else {
        detect_serif_from_os2_and_name(clean_family, clean_raw, is_monospace, None)
    };

    ParsedTargetFontStyle {
        base_family: base_key,
        normalized_ps: normalize_font_key(clean_raw),
        weight: resolved_weight,
        italic: is_italic,
        desired_stretch,
        is_monospace,
        is_serif,
    }
}

fn strip_stretch_suffix_from_key(key: &str) -> &str {
    for suffix in [
        "ultracondensed",
        "extracondensed",
        "semicondensed",
        "ultraexpanded",
        "ultraextended",
        "extraexpanded",
        "extraextended",
        "semiexpanded",
        "semiextended",
        "compressed",
        "condensed",
        "expanded",
        "extended",
        "narrow",
        "cond",
    ] {
        if key.len() > suffix.len() && key.ends_with(suffix) {
            return &key[..key.len() - suffix.len()];
        }
    }
    key
}

fn effective_stretch(stretch: Stretch, ps_name: &str, family: &str) -> Stretch {
    if stretch != Stretch::Normal {
        return stretch;
    }
    detect_stretch_from_names(&ps_name.to_ascii_lowercase(), &family.to_ascii_lowercase())
}

fn family_matches_target(cand_fam: &str, target: &str) -> bool {
    if target.is_empty() {
        return false;
    }
    cand_fam == target || strip_stretch_suffix_from_key(cand_fam) == target
}

fn family_alias_rank(cand_fam: &str, base_family: &str, aliases: &[&str]) -> Option<usize> {
    if family_matches_target(cand_fam, base_family) {
        return Some(0);
    }
    let stripped = strip_stretch_suffix_from_key(cand_fam);
    aliases
        .iter()
        .position(|&a| cand_fam == a || stripped == a)
        .map(|idx| idx + 1)
}

fn pdf_font_alias_families(base_key: &str) -> &'static [&'static str] {
    match base_key {
        "helvetica" | "helveticaneue" | "arial" | "liberation" | "liberationsans" | "nimbus"
        | "nimbussans" => &[
            "helvetica",
            "arial",
            "liberationsans",
            "nimbussans",
            "dejavusans",
            "notosans",
        ],
        "times" | "timesroman" | "timesnewroman" | "timesnewromanps" | "liberationserif"
        | "nimbusroman" => &[
            "times",
            "timesnewroman",
            "liberationserif",
            "nimbusroman",
            "dejavuserif",
            "notoserif",
        ],
        "courier" | "couriernew" | "couriernewps" | "liberationmono" | "nimbusmono" => &[
            "courier",
            "couriernew",
            "liberationmono",
            "nimbusmono",
            "dejavusansmono",
        ],
        "calibri" | "carlito" => &["calibri", "carlito", "liberationsans", "arial"],
        "cambria" | "caladea" => &["cambria", "caladea", "liberationserif", "timesnewroman"],
        "georgia" => &["georgia", "dejavuserif", "liberationserif"],
        "verdana" => &["verdana", "dejavusans", "liberationsans"],
        "tahoma" => &["tahoma", "dejavusans", "liberationsans"],
        "segoeui" => &["segoeui", "sfprotext", "ubuntu", "notosans", "dejavusans"],
        "trebuchet" | "trebuchetms" => &["trebuchetms", "dejavusans", "liberationsans"],
        "garamond" | "ebgaramond" | "adobegaramond" => &["garamond", "ebgaramond", "liberationserif"],
        "palatino" | "palatinolinotype" => &["palatino", "palatinolinotype", "liberationserif"],
        "symbol" => &["symbol"],
        "zapfdingbats" | "dingbats" => &["zapfdingbats", "wingdings", "dejavusans"],
        "consolas" => &["consolas", "menlo", "dejavusansmono", "liberationmono"],
        "lucidaconsole" => &["lucidaconsole", "monaco", "dejavusansmono", "liberationmono"],
        "impact" => &["impact"],
        "comicsans" | "comicsansms" => &["comicsansms"],
        _ => &[],
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Standard14Family {
    Helvetica,
    Times,
    Courier,
}

pub(crate) fn canonical_standard_14_name(
    raw_font_name: &str,
    desired_bold: Option<bool>,
    desired_italic: Option<bool>,
) -> Option<&'static str> {
    let key = normalize_font_key(raw_font_name);
    let (family, orig_bold, orig_italic) = match key.as_str() {
        "helvetica" | "arialmt" => (Standard14Family::Helvetica, false, false),
        "helveticabold" | "arialboldmt" => (Standard14Family::Helvetica, true, false),
        "helveticaoblique" | "helveticaitalic" | "arialitalicmt" => {
            (Standard14Family::Helvetica, false, true)
        }
        "helveticaboldoblique" | "helveticabolditalic" | "arialbolditalicmt" => {
            (Standard14Family::Helvetica, true, true)
        }
        "timesroman" | "times" | "timesnewromanpsmt" => (Standard14Family::Times, false, false),
        "timesbold" | "timesnewromanpsboldmt" => (Standard14Family::Times, true, false),
        "timesitalic" | "timesoblique" | "timesnewromanpsitalicmt" => {
            (Standard14Family::Times, false, true)
        }
        "timesbolditalic" | "timesboldoblique" | "timesnewromanpsbolditalicmt" => {
            (Standard14Family::Times, true, true)
        }
        "courier" | "couriernewpsmt" => (Standard14Family::Courier, false, false),
        "courierbold" | "couriernewpsboldmt" => (Standard14Family::Courier, true, false),
        "courieroblique" | "courieritalic" | "couriernewpsitalicmt" => {
            (Standard14Family::Courier, false, true)
        }
        "courierboldoblique" | "courierbolditalic" | "couriernewpsbolditalicmt" => {
            (Standard14Family::Courier, true, true)
        }
        _ => return None,
    };

    let bold = desired_bold.unwrap_or(orig_bold);
    let italic = desired_italic.unwrap_or(orig_italic);
    Some(match (family, bold, italic) {
        (Standard14Family::Helvetica, false, false) => "Helvetica",
        (Standard14Family::Helvetica, true, false) => "Helvetica-Bold",
        (Standard14Family::Helvetica, false, true) => "Helvetica-Oblique",
        (Standard14Family::Helvetica, true, true) => "Helvetica-BoldOblique",
        (Standard14Family::Times, false, false) => "Times-Roman",
        (Standard14Family::Times, true, false) => "Times-Bold",
        (Standard14Family::Times, false, true) => "Times-Italic",
        (Standard14Family::Times, true, true) => "Times-BoldItalic",
        (Standard14Family::Courier, false, false) => "Courier",
        (Standard14Family::Courier, true, false) => "Courier-Bold",
        (Standard14Family::Courier, false, true) => "Courier-Oblique",
        (Standard14Family::Courier, true, true) => "Courier-BoldOblique",
    })
}

fn is_strict_standard_14_name(raw_font_name: &str) -> bool {
    matches!(
        normalize_font_key(raw_font_name).as_str(),
        "helvetica"
            | "helveticabold"
            | "helveticaoblique"
            | "helveticaitalic"
            | "helveticaboldoblique"
            | "helveticabolditalic"
            | "timesroman"
            | "times"
            | "timesbold"
            | "timesitalic"
            | "timesoblique"
            | "timesbolditalic"
            | "timesboldoblique"
            | "courier"
            | "courierbold"
            | "courieroblique"
            | "courieritalic"
            | "courierboldoblique"
            | "courierbolditalic"
    )
}

fn is_standard_14_winansi(raw_font_name: &str) -> bool {
    canonical_standard_14_name(raw_font_name, None, None).is_some()
}

fn score_fallback_candidate(
    target: &ParsedTargetFontStyle,
    target_avg_w: Option<f32>,
    cand: &SystemFontEntry,
    cand_avg_w: Option<f32>,
) -> f32 {
    let cand_fam_key = normalize_font_key(&cand.family);
    let cand_fam_base = strip_stretch_suffix_from_key(&cand_fam_key);
    let cand_ps_key = normalize_font_key(&cand.post_script_name);

    let mut score: f32 = 0.0;

    // 1. Exact/alias family matching
    let aliases = pdf_font_alias_families(&target.base_family);
    if !target.normalized_ps.is_empty() && cand_ps_key == target.normalized_ps {
        score += 120.0;
    } else if !target.base_family.is_empty()
        && (cand_fam_key == target.base_family || cand_fam_base == target.base_family)
    {
        score += 95.0;
    } else if let Some((idx, _)) = aliases
        .iter()
        .enumerate()
        .find(|(_, &alias)| cand_fam_key == alias || cand_fam_base == alias)
    {
        score += 80.0 - (idx as f32 * 2.0).min(12.0);
    } else if let Some((idx, _)) = aliases
        .iter()
        .enumerate()
        .find(|(_, &alias)| cand_fam_key.starts_with(alias) || cand_fam_base.starts_with(alias))
    {
        score += 45.0 - (idx as f32 * 2.0).min(10.0);
    } else if !target.base_family.is_empty()
        && target.base_family.len() >= 4
        && (cand_fam_key.starts_with(&target.base_family)
            || target.base_family.starts_with(&cand_fam_key)
            || cand_fam_base.starts_with(&target.base_family)
            || target.base_family.starts_with(cand_fam_base))
    {
        score += 40.0;
    }

    // 2. Style matching (monospace, serif/sans, italic, weight)
    if cand.is_monospace == target.is_monospace {
        score += 24.0;
    } else {
        score -= 20.0;
    }
    if cand.is_serif == target.is_serif {
        score += 18.0;
    } else {
        score -= 10.0;
    }
    if cand.italic == target.italic {
        score += 16.0;
    } else {
        score -= 12.0;
    }
    let weight_diff = (cand.weight as i32 - target.weight as i32).abs() as f32;
    score += (18.0 - (weight_diff / 40.0)).max(-10.0);

    let cand_stretch = effective_stretch(
        parse_stretch_str(&cand.stretch),
        &cand.post_script_name,
        &cand.family,
    );
    let sd = stretch_distance(cand_stretch, target.desired_stretch);
    if sd == 0 {
        score += 24.0;
    } else {
        score -= (sd as f32) * 16.0;
    }

    // 3. Average glyph width similarity
    if let (Some(tw), Some(cw)) = (target_avg_w, cand_avg_w) {
        let diff = (tw - cw).abs();
        score += (20.0 - diff * 120.0).clamp(-10.0, 20.0);
    }

    // Prefer user-imported custom fonts slightly on ties
    if cand.source == "custom" {
        score += 3.0;
    }

    score
}

fn find_exact_and_closest_matches(
    registry: &FlatFontRegistry,
    target: &ParsedTargetFontStyle,
    target_avg_w: Option<f32>,
    required_chars: &[char],
) -> (Option<SystemFontEntry>, Vec<SystemFontEntry>) {
    // 1. Exact local match (prioritize custom over system)
    let mut exact_candidates: Vec<&CachedFontRecord> = registry
        .faces_by_id
        .values()
        .filter(|rec| {
            let cand_ps = normalize_font_key(&rec.entry.post_script_name);
            let cand_fam = normalize_font_key(&rec.entry.family);
            let cand_stretch =
                effective_stretch(rec.stretch, &rec.entry.post_script_name, &rec.entry.family);
            let ps_match = !target.normalized_ps.is_empty() && cand_ps == target.normalized_ps;
            let fam_style_match = family_matches_target(&cand_fam, &target.base_family)
                && rec.entry.italic == target.italic
                && stretch_distance(cand_stretch, target.desired_stretch) <= 1
                && (rec.entry.weight as i32 - target.weight as i32).abs() <= 100;
            ps_match || fam_style_match
        })
        .collect();

    exact_candidates.sort_by(|a, b| {
        let src_a = if a.entry.source == "custom" { 0u8 } else { 1u8 };
        let src_b = if b.entry.source == "custom" { 0u8 } else { 1u8 };
        let ps_a = if !target.normalized_ps.is_empty()
            && normalize_font_key(&a.entry.post_script_name) == target.normalized_ps
        {
            0u8
        } else {
            1u8
        };
        let ps_b = if !target.normalized_ps.is_empty()
            && normalize_font_key(&b.entry.post_script_name) == target.normalized_ps
        {
            0u8
        } else {
            1u8
        };
        let stretch_a = effective_stretch(a.stretch, &a.entry.post_script_name, &a.entry.family);
        let stretch_b = effective_stretch(b.stretch, &b.entry.post_script_name, &b.entry.family);
        let sd_a = stretch_distance(stretch_a, target.desired_stretch);
        let sd_b = stretch_distance(stretch_b, target.desired_stretch);
        let wd_a = (a.entry.weight as i32 - target.weight as i32).abs();
        let wd_b = (b.entry.weight as i32 - target.weight as i32).abs();
        src_a
            .cmp(&src_b)
            .then_with(|| ps_a.cmp(&ps_b))
            .then_with(|| sd_a.cmp(&sd_b))
            .then_with(|| wd_a.cmp(&wd_b))
            .then_with(|| a.entry.post_script_name.cmp(&b.entry.post_script_name))
            .then_with(|| a.entry.id.cmp(&b.entry.id))
    });

    let exact_local_match = exact_candidates
        .into_iter()
        .find(|rec| registry.face_covers_chars(rec.fontdb_id, required_chars))
        .map(|rec| rec.entry.clone());

    // 2. Scored fallback candidates covering all required chars
    let mut scored: Vec<(f32, &CachedFontRecord)> = registry
        .faces_by_id
        .values()
        .map(|rec| {
            let s = score_fallback_candidate(target, target_avg_w, &rec.entry, rec.avg_char_width);
            (s, rec)
        })
        .collect();

    scored.sort_by(|a, b| {
        let stretch_a =
            effective_stretch(a.1.stretch, &a.1.entry.post_script_name, &a.1.entry.family);
        let stretch_b =
            effective_stretch(b.1.stretch, &b.1.entry.post_script_name, &b.1.entry.family);
        b.0.total_cmp(&a.0)
            .then_with(|| {
                stretch_distance(stretch_a, target.desired_stretch)
                    .cmp(&stretch_distance(stretch_b, target.desired_stretch))
            })
            .then_with(|| a.1.entry.post_script_name.cmp(&b.1.entry.post_script_name))
            .then_with(|| a.1.entry.id.cmp(&b.1.entry.id))
    });

    let mut seen_keys: HashSet<(String, String, u16, bool)> = HashSet::new();
    let mut closest_matches = Vec::with_capacity(MAX_CLOSEST_MATCHES);
    for (_, rec) in scored.into_iter().take(MAX_SCORED_COVERAGE_CHECKS) {
        let dedup_key = (
            rec.entry.family.to_ascii_lowercase(),
            rec.entry.stretch.clone(),
            rec.entry.weight,
            rec.entry.italic,
        );
        if seen_keys.contains(&dedup_key) {
            continue;
        }
        if registry.face_covers_chars(rec.fontdb_id, required_chars) {
            seen_keys.insert(dedup_key);
            closest_matches.push(rec.entry.clone());
            if closest_matches.len() >= MAX_CLOSEST_MATCHES {
                break;
            }
        }
    }

    (exact_local_match, closest_matches)
}

// =========================================================================
// WinAnsi & lopdf /ToUnicode CMap Inspection
// =========================================================================

fn winansi_byte_for_char(ch: char) -> Option<u8> {
    let cp = ch as u32;
    if (0x20..=0x7E).contains(&cp) || (0xA0..=0xFF).contains(&cp) {
        return Some(cp as u8);
    }
    match ch {
        '\u{20AC}' => Some(0x80), // €
        '\u{201A}' => Some(0x82), // ‚
        '\u{0192}' => Some(0x83), // ƒ
        '\u{201E}' => Some(0x84), // „
        '\u{2026}' => Some(0x85), // …
        '\u{2020}' => Some(0x86), // †
        '\u{2021}' => Some(0x87), // ‡
        '\u{02C6}' => Some(0x88), // ˆ
        '\u{2030}' => Some(0x89), // ‰
        '\u{0160}' => Some(0x8A), // Š
        '\u{2039}' => Some(0x8B), // ‹
        '\u{0152}' => Some(0x8C), // Œ
        '\u{017D}' => Some(0x8E), // Ž
        '\u{2018}' => Some(0x91), // ‘
        '\u{2019}' => Some(0x92), // ’
        '\u{201C}' => Some(0x93), // “
        '\u{201D}' => Some(0x94), // ”
        '\u{2022}' => Some(0x95), // •
        '\u{2013}' => Some(0x96), // –
        '\u{2014}' => Some(0x97), // —
        '\u{02DC}' => Some(0x98), // ˜
        '\u{2122}' => Some(0x99), // ™
        '\u{0161}' => Some(0x9A), // š
        '\u{203A}' => Some(0x9B), // ›
        '\u{0153}' => Some(0x9C), // œ
        '\u{017E}' => Some(0x9E), // ž
        '\u{0178}' => Some(0x9F), // Ÿ
        _ => None,
    }
}

fn is_winansi_char(ch: char) -> bool {
    winansi_byte_for_char(ch).is_some()
}

#[derive(Debug, Clone)]
enum CidToGidMap {
    Identity,
    Stream(Vec<u8>),
}

#[derive(Debug, Default)]
struct LopdfFontDictInfo {
    subtype: String,
    base_encoding: Option<String>,
    has_differences: bool,
    difference_names: HashSet<String>,
    differences_map: BTreeMap<u32, String>,
    first_char: Option<u32>,
    last_char: Option<u32>,
    has_to_unicode: bool,
    to_unicode_chars: HashSet<char>,
    to_unicode_map: BTreeMap<u32, char>,
    cid_to_gid_map: Option<CidToGidMap>,
    cap_height: Option<f32>,
}

fn decode_hex_token_to_bytes(hex_str: &str) -> Option<Vec<u8>> {
    let trimmed = hex_str.trim();
    if trimmed.is_empty() || !trimmed.is_ascii() || trimmed.len() % 2 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(trimmed.len() / 2);
    for i in (0..trimmed.len()).step_by(2) {
        let b = u8::from_str_radix(&trimmed[i..i + 2], 16).ok()?;
        out.push(b);
    }
    Some(out)
}

fn decode_utf16be_to_single_char(bytes: &[u8]) -> Option<char> {
    if bytes.is_empty() || bytes.len() % 2 != 0 {
        return None;
    }
    let mut units = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.chunks_exact(2) {
        units.push(u16::from_be_bytes([pair[0], pair[1]]));
    }
    let s = String::from_utf16(&units).ok()?;
    let mut chars = s.chars();
    let ch = chars.next()?;
    if chars.next().is_some() {
        return None; // Multi-char ligature mapping (not bijective single-char)
    }
    Some(ch)
}

fn bytes_to_u32_be(bytes: &[u8]) -> Option<u32> {
    if bytes.is_empty() || bytes.len() > 4 {
        return None;
    }
    let mut val = 0u32;
    for &b in bytes {
        val = (val << 8) | b as u32;
    }
    Some(val)
}

fn next_angle_hex_token(text: &str, cursor: &mut usize) -> Option<String> {
    let bytes = text.as_bytes();
    while *cursor < bytes.len() && bytes[*cursor] != b'<' {
        *cursor += 1;
    }
    if *cursor >= bytes.len() {
        return None;
    }
    let start = *cursor + 1;
    let mut end = start;
    while end < bytes.len() && bytes[end] != b'>' {
        end += 1;
    }
    if end >= bytes.len() {
        return None;
    }
    *cursor = end + 1;
    Some(text[start..end].to_string())
}

fn parse_to_unicode_cmap_map(cmap_bytes: &[u8]) -> BTreeMap<u32, char> {
    let text = String::from_utf8_lossy(cmap_bytes);
    let mut out = BTreeMap::new();

    // Parse beginbfchar ... endbfchar
    let mut pos = 0usize;
    while let Some(rel) = text[pos..].find("beginbfchar") {
        let block_start = pos + rel + "beginbfchar".len();
        let Some(end_rel) = text[block_start..].find("endbfchar") else {
            break;
        };
        let block = &text[block_start..block_start + end_rel];
        let mut c = 0usize;
        while let Some(src_hex) = next_angle_hex_token(block, &mut c) {
            let Some(dst_hex) = next_angle_hex_token(block, &mut c) else {
                break;
            };
            if let (Some(src_bytes), Some(dst_bytes)) = (
                decode_hex_token_to_bytes(&src_hex),
                decode_hex_token_to_bytes(&dst_hex),
            ) {
                if let (Some(src_code), Some(ch)) = (
                    bytes_to_u32_be(&src_bytes),
                    decode_utf16be_to_single_char(&dst_bytes),
                ) {
                    out.insert(src_code, ch);
                }
            }
        }
        pos = block_start + end_rel + "endbfchar".len();
    }

    // Parse beginbfrange ... endbfrange
    let mut pos = 0usize;
    while let Some(rel) = text[pos..].find("beginbfrange") {
        let block_start = pos + rel + "beginbfrange".len();
        let Some(end_rel) = text[block_start..].find("endbfrange") else {
            break;
        };
        let block = &text[block_start..block_start + end_rel];
        let mut c = 0usize;
        while let Some(lo_hex) = next_angle_hex_token(block, &mut c) {
            let Some(hi_hex) = next_angle_hex_token(block, &mut c) else {
                break;
            };
            let rest = &block[c..];
            let trimmed_start = rest.trim_start();
            let ws_len = rest.len() - trimmed_start.len();
            c += ws_len;

            let (Some(lo_bytes), Some(hi_bytes)) = (
                decode_hex_token_to_bytes(&lo_hex),
                decode_hex_token_to_bytes(&hi_hex),
            ) else {
                continue;
            };
            let (Some(lo_val), Some(hi_val)) = (bytes_to_u32_be(&lo_bytes), bytes_to_u32_be(&hi_bytes)) else {
                continue;
            };
            if hi_val < lo_val || hi_val - lo_val > 65_535 {
                continue;
            }

            if trimmed_start.starts_with('[') {
                if let Some(arr_end_rel) = block[c..].find(']') {
                    let arr_slice = &block[c + 1..c + arr_end_rel];
                    let mut ac = 0usize;
                    let mut offset = 0u32;
                    while let Some(dst_hex) = next_angle_hex_token(arr_slice, &mut ac) {
                        if let Some(src_code) = lo_val.checked_add(offset) {
                            if src_code <= hi_val {
                                if let Some(dst_bytes) = decode_hex_token_to_bytes(&dst_hex) {
                                    if let Some(ch) = decode_utf16be_to_single_char(&dst_bytes) {
                                        out.insert(src_code, ch);
                                    }
                                }
                            }
                        }
                        offset = offset.saturating_add(1);
                    }
                    c += arr_end_rel + 1;
                }
            } else if let Some(dst_hex) = next_angle_hex_token(block, &mut c) {
                if let Some(dst_bytes) = decode_hex_token_to_bytes(&dst_hex) {
                    if let Some(base_ch) = decode_utf16be_to_single_char(&dst_bytes) {
                        let count = hi_val - lo_val;
                        let base_cp = base_ch as u32;
                        for offset in 0..=count {
                            if let (Some(src_code), Some(ch)) = (
                                lo_val.checked_add(offset),
                                char::from_u32(base_cp.saturating_add(offset)),
                            ) {
                                out.insert(src_code, ch);
                            }
                        }
                    }
                }
            }
        }
        pos = block_start + end_rel + "endbfrange".len();
    }

    out
}

#[cfg(test)]
fn parse_to_unicode_cmap_chars(cmap_bytes: &[u8]) -> HashSet<char> {
    parse_to_unicode_cmap_map(cmap_bytes).into_values().collect()
}

fn resolve_page_resources<'a>(doc: &'a Document, page_id: ObjectId) -> Option<&'a Dictionary> {
    let mut visited = HashSet::new();
    let mut cur = Some(page_id);
    while let Some(id) = cur {
        if !visited.insert(id) {
            break;
        }
        let Ok(dict) = doc.get_dictionary(id) else {
            break;
        };
        if let Ok(res) = dict.get(b"Resources") {
            if let Ok((_, Object::Dictionary(d))) = doc.dereference(res) {
                return Some(d);
            }
        }
        cur = dict
            .get(b"Parent")
            .ok()
            .and_then(|p| p.as_reference().ok());
    }
    None
}

fn search_resources_for_font(
    doc: &Document,
    resources: &Dictionary,
    target_raw: &str,
    target_stripped: &str,
    visited_forms: &mut HashSet<ObjectId>,
    depth: usize,
    exact_only: bool,
) -> Option<LopdfFontDictInfo> {
    if depth > 6 {
        return None;
    }
    if let Ok(fonts_obj) = resources.get(b"Font") {
        if let Ok((_, Object::Dictionary(fonts_dict))) = doc.dereference(fonts_obj) {
            for (_, f_ref) in fonts_dict.iter() {
                let Ok((_, Object::Dictionary(f_dict))) = doc.dereference(f_ref) else {
                    continue;
                };
                let base_font = f_dict
                    .get(b"BaseFont")
                    .ok()
                    .and_then(|o| doc.dereference(o).ok())
                    .and_then(|(_, o)| match o {
                        Object::Name(n) => Some(String::from_utf8_lossy(n).into_owned()),
                        _ => None,
                    })
                    .unwrap_or_default();
                let matched = if exact_only {
                    !target_raw.is_empty() && base_font == target_raw
                } else {
                    let base_stripped = strip_subset_prefix(&base_font);
                    !target_stripped.is_empty() && base_stripped == target_stripped
                };
                if matched {
                    return Some(extract_lopdf_font_info(doc, f_dict));
                }
            }
        }
    }
    // Recurse into Form XObjects' /Resources
    if let Ok(xobj_entry) = resources.get(b"XObject") {
        if let Ok((_, Object::Dictionary(xobj_dict))) = doc.dereference(xobj_entry) {
            for (_, ref_obj) in xobj_dict.iter() {
                if let Ok((Some(oid), Object::Stream(stream))) = doc.dereference(ref_obj) {
                    let is_form = stream
                        .dict
                        .get(b"Subtype")
                        .ok()
                        .and_then(|o| doc.dereference(o).ok())
                        .is_some_and(|(_, o)| matches!(o, Object::Name(n) if n == b"Form"));
                    if is_form && visited_forms.insert(oid) {
                        if let Ok(child_res_obj) = stream.dict.get(b"Resources") {
                            if let Ok((_, Object::Dictionary(child_res))) =
                                doc.dereference(child_res_obj)
                            {
                                if let Some(found) = search_resources_for_font(
                                    doc,
                                    child_res,
                                    target_raw,
                                    target_stripped,
                                    visited_forms,
                                    depth + 1,
                                    exact_only,
                                ) {
                                    return Some(found);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    None
}

fn extract_lopdf_font_info(doc: &Document, f_dict: &Dictionary) -> LopdfFontDictInfo {
    let subtype = f_dict
        .get(b"Subtype")
        .ok()
        .and_then(|o| doc.dereference(o).ok())
        .and_then(|(_, o)| match o {
            Object::Name(n) => Some(String::from_utf8_lossy(n).into_owned()),
            _ => None,
        })
        .unwrap_or_default();

    let mut base_encoding = None;
    let mut has_differences = false;
    let mut difference_names = HashSet::new();
    let mut differences_map = BTreeMap::new();
    if let Ok(enc_obj) = f_dict.get(b"Encoding") {
        match doc.dereference(enc_obj) {
            Ok((_, Object::Name(n))) => {
                base_encoding = Some(String::from_utf8_lossy(n).into_owned());
            }
            Ok((_, Object::Dictionary(enc_dict))) => {
                if let Ok(be) = enc_dict.get(b"BaseEncoding") {
                    if let Ok((_, Object::Name(n))) = doc.dereference(be) {
                        base_encoding = Some(String::from_utf8_lossy(n).into_owned());
                    }
                }
                if let Ok(diffs) = enc_dict.get(b"Differences") {
                    if let Ok((_, Object::Array(arr))) = doc.dereference(diffs) {
                        has_differences = !arr.is_empty();
                        let mut cur_code: Option<u32> = None;
                        for item in arr {
                            match item {
                                Object::Integer(v) if *v >= 0 => {
                                    cur_code = u32::try_from(*v).ok();
                                }
                                Object::Name(n) => {
                                    let name = String::from_utf8_lossy(n).into_owned();
                                    if let Some(code) = cur_code {
                                        differences_map.insert(code, name.clone());
                                        cur_code = code.checked_add(1);
                                    }
                                    difference_names.insert(name);
                                }
                                _ => {}
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }

    let first_char = f_dict
        .get(b"FirstChar")
        .ok()
        .and_then(|o| doc.dereference(o).ok())
        .and_then(|(_, o)| match o {
            Object::Integer(v) if *v >= 0 => Some(*v as u32),
            _ => None,
        });
    let last_char = f_dict
        .get(b"LastChar")
        .ok()
        .and_then(|o| doc.dereference(o).ok())
        .and_then(|(_, o)| match o {
            Object::Integer(v) if *v >= 0 => Some(*v as u32),
            _ => None,
        });

    let mut has_to_unicode = false;
    let mut to_unicode_chars = HashSet::new();
    let mut to_unicode_map = BTreeMap::new();
    if let Ok(tu_obj) = f_dict.get(b"ToUnicode") {
        if let Ok((_, Object::Stream(stream))) = doc.dereference(tu_obj) {
            has_to_unicode = true;
            let decoded = stream
                .decompressed_content()
                .unwrap_or_else(|_| stream.content.clone());
            to_unicode_map = parse_to_unicode_cmap_map(&decoded);
            to_unicode_chars = to_unicode_map.values().copied().collect();
        }
    }

    let read_cap_height = |dict: &Dictionary| -> Option<f32> {
        dict.get(b"FontDescriptor")
            .ok()
            .and_then(|o| doc.dereference(o).ok())
            .and_then(|(_, o)| match o {
                Object::Dictionary(desc) => desc.get(b"CapHeight").ok(),
                _ => None,
            })
            .and_then(|o| doc.dereference(o).ok())
            .and_then(|(_, o)| match o {
                Object::Integer(v) => Some(*v as f32 / 1000.0),
                Object::Real(v) => Some(*v as f32 / 1000.0),
                _ => None,
            })
    };

    let mut cap_height = read_cap_height(f_dict);
    let mut cid_to_gid_map = None;
    if let Ok(df_obj) = f_dict.get(b"DescendantFonts") {
        if let Ok((_, Object::Array(arr))) = doc.dereference(df_obj) {
            if let Some(first) = arr.first() {
                if let Ok((_, Object::Dictionary(cid_dict))) = doc.dereference(first) {
                    if let Ok(map_obj) = cid_dict.get(b"CIDToGIDMap") {
                        match doc.dereference(map_obj) {
                            Ok((_, Object::Name(n))) if n == b"Identity" => {
                                cid_to_gid_map = Some(CidToGidMap::Identity);
                            }
                            Ok((_, Object::Stream(stream))) => {
                                let decoded = stream
                                    .decompressed_content()
                                    .unwrap_or_else(|_| stream.content.clone());
                                cid_to_gid_map = Some(CidToGidMap::Stream(decoded));
                            }
                            _ => {}
                        }
                    }
                    if cap_height.is_none() {
                        cap_height = read_cap_height(cid_dict);
                    }
                }
            }
        }
    }

    LopdfFontDictInfo {
        subtype,
        base_encoding,
        has_differences,
        difference_names,
        differences_map,
        first_char,
        last_char,
        has_to_unicode,
        to_unicode_chars,
        to_unicode_map,
        cid_to_gid_map,
        cap_height,
    }
}

fn inspect_lopdf_page_font(
    source: &DocSource,
    page_index: usize,
    raw_font_name: &str,
    stripped_font_name: &str,
) -> Option<LopdfFontDictInfo> {
    let doc = match source {
        DocSource::Path(p) | DocSource::TempFile(p) => Document::load(p).ok()?,
        DocSource::InlineBytes(bytes) => Document::load_mem(bytes).ok()?,
    };
    let page_num = u32::try_from(page_index).ok()?.checked_add(1)?;
    let &page_id = doc.get_pages().get(&page_num)?;
    let resources = resolve_page_resources(&doc, page_id)?;
    let mut visited = HashSet::new();
    if let Some(found) = search_resources_for_font(
        &doc,
        resources,
        raw_font_name,
        stripped_font_name,
        &mut visited,
        0,
        true,
    ) {
        return Some(found);
    }
    visited.clear();
    search_resources_for_font(
        &doc,
        resources,
        raw_font_name,
        stripped_font_name,
        &mut visited,
        0,
        false,
    )
}

fn collect_unique_non_ws_chars(text: &str) -> Vec<char> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for ch in text.chars() {
        if ch.is_whitespace() {
            continue;
        }
        if seen.insert(ch) {
            out.push(ch);
        }
    }
    out
}

fn evaluate_embedded_font_coverage(
    meta: &WorkerFlatFontInspection,
    lopdf_info: Option<&LopdfFontDictInfo>,
    embedded_font_bytes: &[u8],
    required_chars: &[char],
) -> Vec<String> {
    if required_chars.is_empty() {
        return Vec::new();
    }

    // Unembedded Standard 14 fonts (excluding Symbol/ZapfDingbats) cover WinAnsi
    if !meta.is_embedded {
        if is_standard_14_winansi(&meta.raw_font_name) {
            return required_chars
                .iter()
                .filter(|&&ch| !is_winansi_char(ch))
                .map(|ch| ch.to_string())
                .collect();
        }
        // Unembedded non-standard font: conservatively mark missing
        return required_chars.iter().map(|ch| ch.to_string()).collect();
    }

    let is_subset = strip_subset_prefix(&meta.raw_font_name) != meta.raw_font_name.trim();
    let parsed_face = if !embedded_font_bytes.is_empty() {
        Face::parse(embedded_font_bytes, 0).ok()
    } else {
        None
    };

    let mut missing = Vec::new();
    match lopdf_info {
        Some(info) if info.subtype == "Type0" => {
            if !info.has_to_unicode || info.to_unicode_chars.is_empty() {
                return required_chars.iter().map(|ch| ch.to_string()).collect();
            }
            for &ch in required_chars {
                let in_tu = info.to_unicode_chars.contains(&ch);
                let in_ttf = match &parsed_face {
                    Some(face) => match face.tables().cmap {
                        Some(_) => face.glyph_index(ch).is_some_and(|g| g.0 != 0),
                        None => true, // CID-keyed subset without cmap relies on /ToUnicode
                    },
                    None => true,
                };
                if !(in_tu && in_ttf) {
                    missing.push(ch.to_string());
                }
            }
        }
        Some(info) if info.subtype == "TrueType" || info.subtype == "Type1" => {
            if info.has_to_unicode && !info.to_unicode_chars.is_empty() {
                for &ch in required_chars {
                    let in_tu = info.to_unicode_chars.contains(&ch);
                    let in_ttf = match &parsed_face {
                        Some(face) => match face.tables().cmap {
                            Some(_) => face.glyph_index(ch).is_some_and(|g| g.0 != 0),
                            None => true,
                        },
                        None => true,
                    };
                    if !(in_tu && in_ttf) {
                        missing.push(ch.to_string());
                    }
                }
            } else if !is_subset && !info.has_differences && {
                let is_winansi_like = matches!(info.base_encoding.as_deref(), Some("WinAnsiEncoding"))
                    || (info.base_encoding.is_none()
                        && (info.subtype == "Type1"
                            || is_standard_14_winansi(&meta.raw_font_name)));
                let is_ascii_only_standard_enc = matches!(
                    info.base_encoding.as_deref(),
                    Some("StandardEncoding") | Some("MacRomanEncoding")
                );
                is_winansi_like || is_ascii_only_standard_enc
            } {
                let is_winansi_like = matches!(info.base_encoding.as_deref(), Some("WinAnsiEncoding"))
                    || (info.base_encoding.is_none()
                        && (info.subtype == "Type1"
                            || is_standard_14_winansi(&meta.raw_font_name)));
                for &ch in required_chars {
                    let encoded_byte = if is_winansi_like {
                        winansi_byte_for_char(ch)
                    } else {
                        let code = ch as u32;
                        if (0x20..=0x7E).contains(&code) {
                            Some(code as u8)
                        } else {
                            None
                        }
                    };
                    let enc_ok = match encoded_byte {
                        Some(byte) => match (info.first_char, info.last_char) {
                            (Some(lo), Some(hi)) => {
                                let code = u32::from(byte);
                                code >= lo && code <= hi
                            }
                            _ => true,
                        },
                        None => false,
                    };
                    let ttf_ok = match &parsed_face {
                        Some(face) => face.glyph_index(ch).is_some_and(|g| g.0 != 0),
                        None => true,
                    };
                    if !(enc_ok && ttf_ok) {
                        missing.push(ch.to_string());
                    }
                }
            } else if is_subset {
                // Subset without /ToUnicode: only trust if embedded font has a Unicode cmap
                match &parsed_face {
                    Some(face) if face.tables().cmap.is_some() => {
                        for &ch in required_chars {
                            let ok = face.glyph_index(ch).is_some_and(|g| g.0 != 0)
                                && !info.has_differences;
                            if !ok {
                                missing.push(ch.to_string());
                            }
                        }
                    }
                    _ => {
                        return required_chars.iter().map(|ch| ch.to_string()).collect();
                    }
                }
            } else {
                // Custom encoding / Differences without /ToUnicode: conservatively treat missing
                let _ = &info.difference_names;
                return required_chars.iter().map(|ch| ch.to_string()).collect();
            }
        }
        _ => {
            // Type3 or missing lopdf metadata: conservatively require guardrail
            return required_chars.iter().map(|ch| ch.to_string()).collect();
        }
    }

    missing
}

pub(crate) fn custom_fonts_dir_for_app(app: &tauri::AppHandle) -> Option<PathBuf> {
    custom_fonts_dir(app).ok()
}

pub(crate) fn unpack_worker_font_payload(bytes: &[u8]) -> Result<(WorkerFlatFontInspection, &[u8]), String> {
    if bytes.len() < 4 {
        return Err("Worker FlatEditInspectFont payload truncated".to_string());
    }
    let json_len = u32::from_le_bytes(bytes[0..4].try_into().unwrap()) as usize;
    let json_end = 4usize
        .checked_add(json_len)
        .ok_or_else(|| "Worker FlatEditInspectFont json_len overflow".to_string())?;
    if json_end > bytes.len() {
        return Err("Worker FlatEditInspectFont JSON exceeds payload bounds".to_string());
    }
    let meta: WorkerFlatFontInspection = serde_json::from_slice(&bytes[4..json_end])
        .map_err(|e| format!("Invalid FlatEditInspectFont JSON: {e}"))?;
    Ok((meta, &bytes[json_end..]))
}

pub(crate) fn unpack_worker_embedded_font_payload(
    bytes: &[u8],
) -> Result<Option<(WorkerFlatEmbeddedFontMeta, &[u8])>, String> {
    if bytes.is_empty() {
        return Ok(None);
    }
    if bytes.len() < 4 {
        return Err("Worker FlatEditExtractEmbeddedFont payload truncated".to_string());
    }
    let json_len = u32::from_le_bytes(bytes[0..4].try_into().unwrap()) as usize;
    let json_end = 4usize
        .checked_add(json_len)
        .ok_or_else(|| "Worker FlatEditExtractEmbeddedFont json_len overflow".to_string())?;
    if json_end > bytes.len() {
        return Err("Worker FlatEditExtractEmbeddedFont JSON exceeds payload bounds".to_string());
    }
    let meta: WorkerFlatEmbeddedFontMeta = serde_json::from_slice(&bytes[4..json_end])
        .map_err(|e| format!("Invalid FlatEditExtractEmbeddedFont JSON: {e}"))?;
    Ok(Some((meta, &bytes[json_end..])))
}

#[tauri::command]
pub async fn desktop_flat_edit_check_glyphs(
    app: tauri::AppHandle,
    state: State<'_, RenderEngineState>,
    doc_key: String,
    page_index: usize,
    object_path: Vec<usize>,
    new_text: String,
) -> Result<FlatGlyphCheckResult, String> {
    let page_idx_u32 = u32::try_from(page_index)
        .map_err(|_| format!("Page index {page_index} exceeds u32 range"))?;
    let (source, revision) = state.get_doc_source_and_revision(&doc_key)?;

    let req = WorkerRequest::FlatEditInspectFont {
        doc_key: doc_key.clone(),
        revision,
        page_index: page_idx_u32,
        object_path,
    };
    let rx = state.enqueue_query(doc_key, revision, 0, req)?;
    let raw_payload = rx
        .await
        .map_err(|_| "Worker dropped FlatEditInspectFont channel".to_string())??;
    let (meta, embedded_slice) = unpack_worker_font_payload(&raw_payload)?;
    let embedded_bytes = embedded_slice.to_vec();

    let custom_dir = custom_fonts_dir(&app).ok();
    let meta_clone = meta.clone();
    let source_clone = source.clone();

    tauri::async_runtime::spawn_blocking(move || -> Result<FlatGlyphCheckResult, String> {
        let lopdf_info = inspect_lopdf_page_font(
            &source_clone,
            page_index,
            &meta_clone.raw_font_name,
            &meta_clone.font_name,
        );

        let required_chars = collect_unique_non_ws_chars(&new_text);
        let missing_chars = evaluate_embedded_font_coverage(
            &meta_clone,
            lopdf_info.as_ref(),
            &embedded_bytes,
            &required_chars,
        );
        let can_edit_in_place = missing_chars.is_empty();

        let target_style = parse_target_font_style(
            &meta_clone.raw_font_name,
            &meta_clone.family_name,
            meta_clone.flags,
            meta_clone.weight,
            meta_clone.italic_angle,
        );

        let embedded_face = if !embedded_bytes.is_empty() {
            Face::parse(&embedded_bytes, 0).ok()
        } else {
            None
        };
        let avg_char_width = embedded_face
            .as_ref()
            .and_then(compute_ttf_avg_char_width)
            .or(meta_clone.pdfium_avg_char_width);
        let cap_height = embedded_face
            .as_ref()
            .and_then(|f| {
                let upem = f.units_per_em();
                if upem > 0 {
                    f.capital_height().map(|ch| ch as f32 / upem as f32)
                } else {
                    None
                }
            })
            .or_else(|| lopdf_info.as_ref().and_then(|i| i.cap_height));

        let mut registry = get_registry_mutex()
            .lock()
            .map_err(|_| "Font registry lock poisoned".to_string())?;
        registry.ensure_initialized(custom_dir.as_deref());
        let (exact_local_match, closest_matches) = find_exact_and_closest_matches(
            &registry,
            &target_style,
            avg_char_width,
            &required_chars,
        );
        let can_silent_auto_match = !can_edit_in_place && exact_local_match.is_some();

        let font_metrics = FlatFontMetrics {
            ascent: meta_clone.ascent,
            descent: meta_clone.descent,
            cap_height,
            avg_char_width,
            weight: if meta_clone.weight > 0 {
                meta_clone.weight
            } else {
                target_style.weight as i32
            },
            italic_angle: meta_clone.italic_angle,
            is_monospace: target_style.is_monospace,
            is_serif: target_style.is_serif,
        };

        Ok(FlatGlyphCheckResult {
            raw_font_name: meta_clone.raw_font_name,
            font_name: meta_clone.font_name,
            family_name: meta_clone.family_name,
            is_embedded: meta_clone.is_embedded,
            can_edit_in_place,
            missing_chars,
            exact_local_match,
            can_silent_auto_match,
            closest_matches,
            font_metrics,
        })
    })
    .await
    .map_err(|e| format!("Glyph check task failed: {e}"))?
}

// =========================================================================
// Pure-Rust Font Subsetter + Minimal SFNT `cmap` Re-Injection
// =========================================================================

fn sfnt_checksum(data: &[u8]) -> u32 {
    let mut sum: u32 = 0;
    let mut chunks = data.chunks_exact(4);
    for c in &mut chunks {
        sum = sum.wrapping_add(u32::from_be_bytes([c[0], c[1], c[2], c[3]]));
    }
    let rem = chunks.remainder();
    if !rem.is_empty() {
        let mut last = [0u8; 4];
        last[..rem.len()].copy_from_slice(rem);
        sum = sum.wrapping_add(u32::from_be_bytes(last));
    }
    sum
}

fn build_cmap_format4(bmp_mappings: &[(u16, u16)]) -> Result<Vec<u8>, String> {
    // Group consecutive (codepoint, gid) pairs with identical delta into segments
    let mut segments: Vec<(u16, u16, i16)> = Vec::new();
    for &(cp, gid) in bmp_mappings {
        if cp == 0xFFFF {
            continue;
        }
        let delta = (gid as i32 - cp as i32) as i16;
        if let Some(last) = segments.last_mut() {
            if last.1.checked_add(1) == Some(cp) && last.2 == delta {
                last.1 = cp;
                continue;
            }
        }
        segments.push((cp, cp, delta));
    }
    // Mandatory sentinel segment
    segments.push((0xFFFF, 0xFFFF, 1));

    let length = 16usize
        .checked_add(segments.len().saturating_mul(8))
        .ok_or_else(|| "cmap format 4 subtable length overflow".to_string())?;
    let length_u16 = u16::try_from(length).map_err(|_| {
        format!(
            "cmap format 4 subtable length ({length} bytes) exceeds u16::MAX ({})",
            u16::MAX
        )
    })?;

    let seg_count = segments.len() as u16;
    let seg_count_x2 = seg_count * 2;
    let search_range = (1u16 << (15 - seg_count.leading_zeros())) * 2;
    let entry_selector = (15 - seg_count.leading_zeros()) as u16;
    let range_shift = seg_count_x2.saturating_sub(search_range);

    let mut buf = Vec::with_capacity(length);
    buf.extend_from_slice(&4u16.to_be_bytes()); // format
    buf.extend_from_slice(&length_u16.to_be_bytes());
    buf.extend_from_slice(&0u16.to_be_bytes()); // language
    buf.extend_from_slice(&seg_count_x2.to_be_bytes());
    buf.extend_from_slice(&search_range.to_be_bytes());
    buf.extend_from_slice(&entry_selector.to_be_bytes());
    buf.extend_from_slice(&range_shift.to_be_bytes());

    for &(_, end, _) in &segments {
        buf.extend_from_slice(&end.to_be_bytes());
    }
    buf.extend_from_slice(&0u16.to_be_bytes()); // reservedPad
    for &(start, _, _) in &segments {
        buf.extend_from_slice(&start.to_be_bytes());
    }
    for &(_, _, delta) in &segments {
        buf.extend_from_slice(&delta.to_be_bytes());
    }
    for _ in &segments {
        buf.extend_from_slice(&0u16.to_be_bytes()); // idRangeOffset = 0 (direct delta)
    }
    Ok(buf)
}

fn build_cmap_format12(all_mappings: &[(u32, u16)]) -> Vec<u8> {
    let mut groups: Vec<(u32, u32, u32)> = Vec::new();
    for &(cp, gid) in all_mappings {
        let gid32 = gid as u32;
        if let Some(last) = groups.last_mut() {
            let expected_gid = last.2 + (last.1 - last.0) + 1;
            if last.1.checked_add(1) == Some(cp) && expected_gid == gid32 {
                last.1 = cp;
                continue;
            }
        }
        groups.push((cp, cp, gid32));
    }

    let length = 16 + groups.len() * 12;
    let mut buf = Vec::with_capacity(length);
    buf.extend_from_slice(&12u16.to_be_bytes()); // format
    buf.extend_from_slice(&0u16.to_be_bytes()); // reserved
    buf.extend_from_slice(&(length as u32).to_be_bytes());
    buf.extend_from_slice(&0u32.to_be_bytes()); // language
    buf.extend_from_slice(&(groups.len() as u32).to_be_bytes());
    for (start, end, start_gid) in groups {
        buf.extend_from_slice(&start.to_be_bytes());
        buf.extend_from_slice(&end.to_be_bytes());
        buf.extend_from_slice(&start_gid.to_be_bytes());
    }
    buf
}

fn build_minimal_cmap_table(char_to_gid: &[(char, u16)]) -> Result<Vec<u8>, String> {
    let mut bmp: Vec<(u16, u16)> = char_to_gid
        .iter()
        .filter_map(|&(ch, gid)| {
            let cp = ch as u32;
            if cp <= 0xFFFF {
                Some((cp as u16, gid))
            } else {
                None
            }
        })
        .collect();
    bmp.sort_by_key(|&(cp, _)| cp);
    bmp.dedup_by_key(|entry| entry.0);

    let mut all: Vec<(u32, u16)> = char_to_gid.iter().map(|&(ch, gid)| (ch as u32, gid)).collect();
    all.sort_by_key(|&(cp, _)| cp);
    all.dedup_by_key(|entry| entry.0);

    let has_non_bmp = all.iter().any(|&(cp, _)| cp > 0xFFFF);
    let fmt4 = build_cmap_format4(&bmp)?;
    let fmt12 = if has_non_bmp {
        Some(build_cmap_format12(&all))
    } else {
        None
    };

    let mut records: Vec<(u16, u16, u32)> = Vec::new();
    let num_tables: u16 = if has_non_bmp { 4 } else { 2 };
    let header_len = 4 + (num_tables as usize) * 8;
    let fmt4_off = header_len as u32;

    // Platform 0 (Unicode) BMP + Platform 3 (Windows) Unicode BMP
    records.push((0, 3, fmt4_off));
    if let Some(ref _f12) = fmt12 {
        records.push((0, 4, fmt4_off + fmt4.len() as u32));
    }
    records.push((3, 1, fmt4_off));
    if let Some(ref _f12) = fmt12 {
        records.push((3, 10, fmt4_off + fmt4.len() as u32));
    }

    let mut out = Vec::with_capacity(
        header_len + fmt4.len() + fmt12.as_ref().map_or(0, |b| b.len()),
    );
    out.extend_from_slice(&0u16.to_be_bytes()); // cmap version
    out.extend_from_slice(&num_tables.to_be_bytes());
    for (platform, encoding, offset) in records {
        out.extend_from_slice(&platform.to_be_bytes());
        out.extend_from_slice(&encoding.to_be_bytes());
        out.extend_from_slice(&offset.to_be_bytes());
    }
    out.extend_from_slice(&fmt4);
    if let Some(f12) = fmt12 {
        out.extend_from_slice(&f12);
    }
    Ok(out)
}

fn rebuild_sfnt_from_tables(
    sfnt_version: &[u8],
    tables: BTreeMap<[u8; 4], Vec<u8>>,
) -> Result<Vec<u8>, String> {
    if sfnt_version.len() != 4 {
        return Err("Invalid SFNT version header".to_string());
    }
    if tables.is_empty() {
        return Err("Cannot build SFNT with zero tables".to_string());
    }
    let new_num = tables.len() as u16;
    let pow2 = 1u16 << (15 - new_num.leading_zeros());
    let search_range = pow2 * 16;
    let entry_selector = (15 - new_num.leading_zeros()) as u16;
    let range_shift = (new_num * 16).saturating_sub(search_range);

    let approx_body: usize = tables.values().map(|b| (b.len() + 3) & !3).sum();
    let dir_size = 12 + tables.len() * 16;
    let mut out = Vec::with_capacity(dir_size + approx_body);
    out.extend_from_slice(sfnt_version);
    out.extend_from_slice(&new_num.to_be_bytes());
    out.extend_from_slice(&search_range.to_be_bytes());
    out.extend_from_slice(&entry_selector.to_be_bytes());
    out.extend_from_slice(&range_shift.to_be_bytes());
    out.resize(dir_size, 0);

    let mut head_table_offset: Option<usize> = None;
    for (idx, (t_tag, mut t_bytes)) in tables.into_iter().enumerate() {
        if t_tag == *b"head" && t_bytes.len() >= 12 {
            // Zero checkSumAdjustment before computing checksums
            t_bytes[8..12].copy_from_slice(&0u32.to_be_bytes());
            head_table_offset = Some(out.len());
        }
        let table_offset = out.len() as u32;
        let table_len = t_bytes.len() as u32;
        let checksum = sfnt_checksum(&t_bytes);

        out.extend_from_slice(&t_bytes);
        while out.len() % 4 != 0 {
            out.push(0);
        }

        let dir_pos = 12 + idx * 16;
        out[dir_pos..dir_pos + 4].copy_from_slice(&t_tag);
        out[dir_pos + 4..dir_pos + 8].copy_from_slice(&checksum.to_be_bytes());
        out[dir_pos + 8..dir_pos + 12].copy_from_slice(&table_offset.to_be_bytes());
        out[dir_pos + 12..dir_pos + 16].copy_from_slice(&table_len.to_be_bytes());
    }

    if let Some(head_off) = head_table_offset {
        let total_sum = sfnt_checksum(&out);
        let adj = 0xB1B0_AFBAu32.wrapping_sub(total_sum);
        out[head_off + 8..head_off + 12].copy_from_slice(&adj.to_be_bytes());
    }

    Ok(out)
}

fn inject_tables_into_sfnt(
    sfnt_bytes: &[u8],
    updates: Vec<([u8; 4], Vec<u8>)>,
) -> Result<Vec<u8>, String> {
    if sfnt_bytes.len() < 12 {
        return Err("Subset SFNT too short".to_string());
    }
    let sfnt_version = &sfnt_bytes[0..4];
    let num_tables = u16::from_be_bytes([sfnt_bytes[4], sfnt_bytes[5]]) as usize;
    let dir_end = 12 + num_tables * 16;
    if dir_end > sfnt_bytes.len() {
        return Err("Subset SFNT table directory truncated".to_string());
    }

    let mut tables: BTreeMap<[u8; 4], Vec<u8>> = BTreeMap::new();
    for i in 0..num_tables {
        let base = 12 + i * 16;
        let t_tag: [u8; 4] = sfnt_bytes[base..base + 4].try_into().unwrap();
        let offset = u32::from_be_bytes(sfnt_bytes[base + 8..base + 12].try_into().unwrap()) as usize;
        let length = u32::from_be_bytes(sfnt_bytes[base + 12..base + 16].try_into().unwrap()) as usize;
        if offset.saturating_add(length) > sfnt_bytes.len() {
            return Err("Subset SFNT table out of bounds".to_string());
        }
        tables.insert(t_tag, sfnt_bytes[offset..offset + length].to_vec());
    }
    for (tag, table_data) in updates {
        tables.insert(tag, table_data);
    }

    rebuild_sfnt_from_tables(sfnt_version, tables)
}

fn inject_table_into_sfnt(sfnt_bytes: &[u8], tag: [u8; 4], table_data: Vec<u8>) -> Result<Vec<u8>, String> {
    inject_tables_into_sfnt(sfnt_bytes, vec![(tag, table_data)])
}

fn extract_single_face_sfnt(font_bytes: &[u8], face_index: u32) -> Result<Vec<u8>, String> {
    if font_bytes.len() < 12 || &font_bytes[0..4] != b"ttcf" {
        return Ok(font_bytes.to_vec());
    }
    let num_fonts = u32::from_be_bytes(font_bytes[8..12].try_into().unwrap());
    if face_index >= num_fonts {
        return Err(format!(
            "TTC face index {face_index} out of bounds (collection has {num_fonts} face(s))"
        ));
    }
    let entry_pos = 12usize
        .checked_add((face_index as usize) * 4)
        .ok_or_else(|| "TTC offset overflow".to_string())?;
    if entry_pos + 4 > font_bytes.len() {
        return Err("TTC offset table truncated".to_string());
    }
    let face_off = u32::from_be_bytes(font_bytes[entry_pos..entry_pos + 4].try_into().unwrap()) as usize;
    if face_off.saturating_add(12) > font_bytes.len() {
        return Err("TTC face offset table header out of bounds".to_string());
    }
    let sfnt_version = &font_bytes[face_off..face_off + 4];
    let num_tables = u16::from_be_bytes([font_bytes[face_off + 4], font_bytes[face_off + 5]]) as usize;
    let dir_end = face_off
        .checked_add(12)
        .and_then(|v| v.checked_add(num_tables.saturating_mul(16)))
        .ok_or_else(|| "TTC face directory overflow".to_string())?;
    if dir_end > font_bytes.len() {
        return Err("TTC face table directory truncated".to_string());
    }

    let mut tables: BTreeMap<[u8; 4], Vec<u8>> = BTreeMap::new();
    for i in 0..num_tables {
        let base = face_off + 12 + i * 16;
        let t_tag: [u8; 4] = font_bytes[base..base + 4].try_into().unwrap();
        let offset = u32::from_be_bytes(font_bytes[base + 8..base + 12].try_into().unwrap()) as usize;
        let length = u32::from_be_bytes(font_bytes[base + 12..base + 16].try_into().unwrap()) as usize;
        if offset.saturating_add(length) > font_bytes.len() {
            return Err("TTC face table data out of bounds".to_string());
        }
        tables.insert(t_tag, font_bytes[offset..offset + length].to_vec());
    }

    rebuild_sfnt_from_tables(sfnt_version, tables)
}

fn ensure_fontkit_required_tables(
    subset_bytes: &[u8],
    orig_bytes: &[u8],
    face_index: u32,
) -> Result<Vec<u8>, String> {
    let subset_rf = RawFace::parse(subset_bytes, 0)
        .map_err(|e| format!("Failed to parse subset SFNT tables: {e}"))?;
    let orig_rf = RawFace::parse(orig_bytes, face_index).ok();

    let mut missing_updates: Vec<([u8; 4], Vec<u8>)> = Vec::new();
    for tag_bytes in [*b"OS/2", *b"name"] {
        let tag = Tag::from_bytes(&tag_bytes);
        if subset_rf.table(tag).is_none() {
            if let Some(bytes) = orig_rf.as_ref().and_then(|rf| rf.table(tag)) {
                missing_updates.push((tag_bytes, bytes.to_vec()));
            }
        }
    }

    let post_tag = Tag::from_bytes(b"post");
    if subset_rf.table(post_tag).is_none() {
        let mut post_v3 = [0u8; 32];
        post_v3[0..4].copy_from_slice(&0x0003_0000u32.to_be_bytes());
        if let Some(orig_post) = orig_rf.as_ref().and_then(|rf| rf.table(post_tag)) {
            let copy_len = orig_post.len().min(32);
            if copy_len > 4 {
                post_v3[4..copy_len].copy_from_slice(&orig_post[4..copy_len]);
            }
        }
        missing_updates.push((*b"post", post_v3.to_vec()));
    }

    if missing_updates.is_empty() {
        Ok(subset_bytes.to_vec())
    } else {
        inject_tables_into_sfnt(subset_bytes, missing_updates)
    }
}

pub(crate) fn compute_char_widths_em_from_bytes(
    font_bytes: &[u8],
    face_index: u32,
    text: &str,
) -> HashMap<char, f32> {
    let mut widths = HashMap::new();
    let Ok(face) = Face::parse(font_bytes, face_index) else {
        return widths;
    };
    let upem = face.units_per_em();
    if upem == 0 {
        return widths;
    }
    for ch in text.chars().chain(std::iter::once(' ')) {
        if matches!(ch, '\r' | '\n' | '\t') || widths.contains_key(&ch) {
            continue;
        }
        if let Some(gid) = face.glyph_index(ch) {
            if let Some(adv) = face.glyph_hor_advance(gid) {
                let norm = adv as f32 / upem as f32;
                if norm.is_finite() && norm >= 0.0 {
                    widths.insert(ch, norm);
                }
            }
        }
    }
    widths
}

pub(crate) fn normalize_base_family_for_reuse(
    raw_name: &str,
    family_name: &str,
    flags: i32,
    weight: i32,
    italic_angle: i32,
) -> (String, bool, bool) {
    let style = parse_target_font_style(raw_name, family_name, flags, weight, italic_angle);
    (style.base_family, style.weight >= 600, style.italic)
}

pub(crate) struct ResolvedTextEditFontPlan {
    pub can_edit_in_place: bool,
    pub covered_in_original: HashSet<char>,
    pub subset_font_bytes: Vec<u8>,
    pub standard_font_fallback: Option<String>,
    pub replacement_char_widths_em: HashMap<char, f32>,
    pub original_char_widths_em: HashMap<char, f32>,
    pub reuse_same_page_font: bool,
    pub target_base_family: String,
    pub target_bold: bool,
    pub target_italic: bool,
}

enum SamePdfFontMatch {
    SamePageLive,
    CrossPageEmbeddedBytes(Vec<u8>),
}

fn font_dict_descriptor_metrics(doc: &Document, f_dict: &Dictionary) -> (i32, i32, i32, Option<Vec<u8>>) {
    let mut flags = 0i32;
    let mut weight = -1i32;
    let mut italic_angle = 0i32;
    let mut embedded_bytes: Option<Vec<u8>> = None;

    let desc_dict_opt = f_dict
        .get(b"FontDescriptor")
        .ok()
        .and_then(|o| doc.dereference(o).ok())
        .and_then(|(_, o)| match o {
            Object::Dictionary(d) => Some(d),
            _ => None,
        });

    if let Some(desc) = desc_dict_opt {
        if let Ok(v) = desc.get(b"Flags").and_then(|o| doc.dereference(o)).map(|(_, o)| o) {
            if let Object::Integer(i) = v {
                flags = *i as i32;
            }
        }
        if let Ok(v) = desc.get(b"FontWeight").and_then(|o| doc.dereference(o)).map(|(_, o)| o) {
            match v {
                Object::Integer(i) => weight = *i as i32,
                Object::Real(r) => weight = *r as i32,
                _ => {}
            }
        }
        if let Ok(v) = desc.get(b"ItalicAngle").and_then(|o| doc.dereference(o)).map(|(_, o)| o) {
            match v {
                Object::Integer(i) => italic_angle = *i as i32,
                Object::Real(r) => italic_angle = *r as i32,
                _ => {}
            }
        }
        for key in [b"FontFile2".as_slice(), b"FontFile3".as_slice()] {
            if let Ok(ff_obj) = desc.get(key) {
                if let Ok((_, Object::Stream(stream))) = doc.dereference(ff_obj) {
                    let bytes = stream
                        .decompressed_content()
                        .unwrap_or_else(|_| stream.content.clone());
                    if !bytes.is_empty() {
                        embedded_bytes = Some(bytes);
                        break;
                    }
                }
            }
        }
    }

    // For Type0 CID fonts, descend into DescendantFonts[0] for FontDescriptor/FontFile2/3
    if embedded_bytes.is_none() {
        if let Ok(df_obj) = f_dict.get(b"DescendantFonts") {
            if let Ok((_, Object::Array(arr))) = doc.dereference(df_obj) {
                if let Some(first) = arr.first() {
                    if let Ok((_, Object::Dictionary(cid_dict))) = doc.dereference(first) {
                        let (cf, cw, ci, cb) = font_dict_descriptor_metrics(doc, cid_dict);
                        if flags == 0 {
                            flags = cf;
                        }
                        if weight < 0 {
                            weight = cw;
                        }
                        if italic_angle == 0 {
                            italic_angle = ci;
                        }
                        embedded_bytes = cb;
                    }
                }
            }
        }
    }

    (flags, weight, italic_angle, embedded_bytes)
}

fn collect_font_dicts_in_resources<'a>(
    doc: &'a Document,
    resources: &'a Dictionary,
    visited_forms: &mut HashSet<ObjectId>,
    visited_fonts: &mut HashSet<ObjectId>,
    depth: usize,
    out: &mut Vec<&'a Dictionary>,
) {
    if depth > 4 {
        return;
    }
    if let Ok(fonts_obj) = resources.get(b"Font") {
        if let Ok((_, Object::Dictionary(fonts_dict))) = doc.dereference(fonts_obj) {
            for (_, f_ref) in fonts_dict.iter() {
                if let Ok((oid_opt, Object::Dictionary(f_dict))) = doc.dereference(f_ref) {
                    if let Some(oid) = oid_opt {
                        if !visited_fonts.insert(oid) {
                            continue;
                        }
                    }
                    out.push(f_dict);
                }
            }
        }
    }
    if let Ok(xobj_entry) = resources.get(b"XObject") {
        if let Ok((_, Object::Dictionary(xobj_dict))) = doc.dereference(xobj_entry) {
            for (_, ref_obj) in xobj_dict.iter() {
                if let Ok((Some(oid), Object::Stream(stream))) = doc.dereference(ref_obj) {
                    let is_form = stream
                        .dict
                        .get(b"Subtype")
                        .ok()
                        .and_then(|o| doc.dereference(o).ok())
                        .is_some_and(|(_, o)| matches!(o, Object::Name(n) if n == b"Form"));
                    if is_form && visited_forms.insert(oid) {
                        if let Ok(child_res_obj) = stream.dict.get(b"Resources") {
                            if let Ok((_, Object::Dictionary(child_res))) =
                                doc.dereference(child_res_obj)
                            {
                                collect_font_dicts_in_resources(
                                    doc,
                                    child_res,
                                    visited_forms,
                                    visited_fonts,
                                    depth + 1,
                                    out,
                                );
                            }
                        }
                    }
                }
            }
        }
    }
}

fn find_same_pdf_matching_font(
    source: &DocSource,
    page_index: usize,
    orig_raw_font_name: &str,
    target_base_family: &str,
    want_bold: bool,
    want_italic: bool,
    required_chars: &[char],
    all_winansi: bool,
    exclude_orig_font: bool,
) -> Option<SamePdfFontMatch> {
    if target_base_family.is_empty() {
        return None;
    }
    let doc = match source {
        DocSource::Path(p) | DocSource::TempFile(p) => Document::load(p).ok()?,
        DocSource::InlineBytes(bytes) if !bytes.is_empty() => Document::load_mem(bytes).ok()?,
        DocSource::InlineBytes(_) => return None,
    };
    let pages = doc.get_pages();
    let target_page_num = u32::try_from(page_index).ok()?.checked_add(1)?;

    // 1. Same-page Tier 0 check
    if let Some(&page_id) = pages.get(&target_page_num) {
        if let Some(resources) = resolve_page_resources(&doc, page_id) {
            let mut visited_forms = HashSet::new();
            let mut visited_fonts = HashSet::new();
            let mut page_fonts = Vec::new();
            collect_font_dicts_in_resources(
                &doc,
                resources,
                &mut visited_forms,
                &mut visited_fonts,
                0,
                &mut page_fonts,
            );
            for f_dict in page_fonts {
                let base_font = f_dict
                    .get(b"BaseFont")
                    .ok()
                    .and_then(|o| doc.dereference(o).ok())
                    .and_then(|(_, o)| match o {
                        Object::Name(n) => Some(String::from_utf8_lossy(n).into_owned()),
                        _ => None,
                    })
                    .unwrap_or_default();
                if base_font.is_empty() {
                    continue;
                }
                if exclude_orig_font && base_font == orig_raw_font_name {
                    continue;
                }
                let (flags, weight, italic_angle, embedded_opt) =
                    font_dict_descriptor_metrics(&doc, f_dict);
                let parsed = parse_target_font_style(&base_font, &base_font, flags, weight, italic_angle);
                if parsed.base_family != target_base_family
                    || (parsed.weight >= 600) != want_bold
                    || parsed.italic != want_italic
                {
                    continue;
                }
                let covered = match &embedded_opt {
                    Some(bytes) => match Face::parse(bytes, 0) {
                        Ok(face) => {
                            if face.tables().cmap.is_some() {
                                required_chars
                                    .iter()
                                    .all(|&ch| face.glyph_index(ch).is_some_and(|g| g.0 != 0))
                            } else {
                                let info = extract_lopdf_font_info(&doc, f_dict);
                                info.has_to_unicode
                                    && required_chars
                                        .iter()
                                        .all(|ch| info.to_unicode_chars.contains(ch))
                            }
                        }
                        Err(_) => {
                            let info = extract_lopdf_font_info(&doc, f_dict);
                            info.has_to_unicode
                                && required_chars
                                    .iter()
                                    .all(|ch| info.to_unicode_chars.contains(ch))
                        }
                    },
                    None => is_strict_standard_14_name(&base_font) && all_winansi,
                };
                if covered {
                    return Some(SamePdfFontMatch::SamePageLive);
                }
            }
        }
    }

    // 2. Cross-page Tier 0 check (embedded TrueType/OpenType bytes only)
    let mut visited_forms = HashSet::new();
    let mut visited_fonts = HashSet::new();
    for (&pnum, &pid) in &pages {
        if pnum == target_page_num {
            continue;
        }
        let Some(resources) = resolve_page_resources(&doc, pid) else {
            continue;
        };
        let mut page_fonts = Vec::new();
        collect_font_dicts_in_resources(
            &doc,
            resources,
            &mut visited_forms,
            &mut visited_fonts,
            0,
            &mut page_fonts,
        );
        for f_dict in page_fonts {
            let base_font = f_dict
                .get(b"BaseFont")
                .ok()
                .and_then(|o| doc.dereference(o).ok())
                .and_then(|(_, o)| match o {
                    Object::Name(n) => Some(String::from_utf8_lossy(n).into_owned()),
                    _ => None,
                })
                .unwrap_or_default();
            if base_font.is_empty() {
                continue;
            }
            let (flags, weight, italic_angle, Some(bytes)) =
                font_dict_descriptor_metrics(&doc, f_dict)
            else {
                continue;
            };
            let parsed = parse_target_font_style(&base_font, &base_font, flags, weight, italic_angle);
            if parsed.base_family != target_base_family
                || (parsed.weight >= 600) != want_bold
                || parsed.italic != want_italic
            {
                continue;
            }
            let Ok(face) = Face::parse(&bytes, 0) else {
                continue;
            };
            if face.tables().cmap.is_none() {
                continue;
            }
            let covers_all = required_chars
                .iter()
                .all(|&ch| face.glyph_index(ch).is_some_and(|g| g.0 != 0));
            if covers_all {
                return Some(SamePdfFontMatch::CrossPageEmbeddedBytes(bytes));
            }
        }
    }

    None
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum UnifiedFontChoice {
    Standard14(String),
    RegistryFontId(String),
}

fn resolve_unified_tier1_tier2_font(
    registry: &FlatFontRegistry,
    meta: &WorkerFlatFontInspection,
    target: &ParsedTargetFontStyle,
    want_bold: bool,
    want_italic: bool,
    required_chars: &[char],
    all_winansi: bool,
) -> Option<UnifiedFontChoice> {
    let desired_weight_val: i32 = if want_bold { 700 } else { 400 };
    let strict_std14_source = is_strict_standard_14_name(&meta.raw_font_name);
    let std14_exact_candidate = if strict_std14_source && all_winansi {
        canonical_standard_14_name(&meta.raw_font_name, Some(want_bold), Some(want_italic))
            .map(str::to_string)
    } else {
        None
    };

    // Tier 1: Exact Family + Style + Full Glyph Coverage (Standard 14, OS, and custom compete as equals)
    let mut tier1_registry: Vec<&CachedFontRecord> = registry
        .faces_by_id
        .values()
        .filter(|rec| {
            let cand_fam = normalize_font_key(&rec.entry.family);
            family_matches_target(&cand_fam, &target.base_family)
                && (rec.entry.weight >= 600) == want_bold
                && rec.entry.italic == want_italic
        })
        .collect();

    tier1_registry.sort_by(|a, b| {
        let stretch_a = effective_stretch(a.stretch, &a.entry.post_script_name, &a.entry.family);
        let stretch_b = effective_stretch(b.stretch, &b.entry.post_script_name, &b.entry.family);
        let sd_a = stretch_distance(stretch_a, target.desired_stretch);
        let sd_b = stretch_distance(stretch_b, target.desired_stretch);
        let wd_a = (a.entry.weight as i32 - desired_weight_val).abs();
        let wd_b = (b.entry.weight as i32 - desired_weight_val).abs();
        let src_a = if a.entry.source == "custom" { 0u8 } else { 1u8 };
        let src_b = if b.entry.source == "custom" { 0u8 } else { 1u8 };
        sd_a.cmp(&sd_b)
            .then_with(|| wd_a.cmp(&wd_b))
            .then_with(|| src_a.cmp(&src_b))
            .then_with(|| a.entry.post_script_name.cmp(&b.entry.post_script_name))
            .then_with(|| a.entry.id.cmp(&b.entry.id))
    });

    let tier1_reg_match = tier1_registry
        .into_iter()
        .find(|rec| registry.face_covers_chars(rec.fontdb_id, required_chars))
        .map(|rec| rec.entry.id.clone());

    if std14_exact_candidate.is_some() || tier1_reg_match.is_some() {
        // Tie-breaker: prefer unembedded Standard 14 when source was unembedded Standard 14
        // (zero file-size bloat); otherwise prefer exact OS/custom TrueType face.
        if !meta.is_embedded && strict_std14_source && all_winansi {
            if let Some(std14) = std14_exact_candidate {
                return Some(UnifiedFontChoice::Standard14(std14));
            }
        }
        if let Some(fid) = tier1_reg_match {
            return Some(UnifiedFontChoice::RegistryFontId(fid));
        }
        if let Some(std14) = std14_exact_candidate {
            return Some(UnifiedFontChoice::Standard14(std14));
        }
    }

    // Tier 2: Metric-Compatible Aliases + Full Glyph Coverage
    // Strictly sorted by (alias_rank, stretch_dist, weight_diff, source_tiebreak) so
    // closer aliases always beat lower aliases regardless of custom vs system source.
    let aliases = pdf_font_alias_families(&target.base_family);
    let mut tier2_aliases: Vec<(usize, &CachedFontRecord)> = registry
        .faces_by_id
        .values()
        .filter_map(|rec| {
            let cand_fam = normalize_font_key(&rec.entry.family);
            let rank = family_alias_rank(&cand_fam, &target.base_family, aliases)?;
            if rank == 0 {
                return None;
            }
            if (rec.entry.weight >= 600) == want_bold && rec.entry.italic == want_italic {
                Some((rank, rec))
            } else {
                None
            }
        })
        .collect();

    tier2_aliases.sort_by(|(rank_a, a), (rank_b, b)| {
        let stretch_a = effective_stretch(a.stretch, &a.entry.post_script_name, &a.entry.family);
        let stretch_b = effective_stretch(b.stretch, &b.entry.post_script_name, &b.entry.family);
        let sd_a = stretch_distance(stretch_a, target.desired_stretch);
        let sd_b = stretch_distance(stretch_b, target.desired_stretch);
        let wd_a = (a.entry.weight as i32 - desired_weight_val).abs();
        let wd_b = (b.entry.weight as i32 - desired_weight_val).abs();
        let src_a = if a.entry.source == "custom" { 0u8 } else { 1u8 };
        let src_b = if b.entry.source == "custom" { 0u8 } else { 1u8 };
        rank_a
            .cmp(rank_b)
            .then_with(|| sd_a.cmp(&sd_b))
            .then_with(|| wd_a.cmp(&wd_b))
            .then_with(|| src_a.cmp(&src_b))
            .then_with(|| a.entry.post_script_name.cmp(&b.entry.post_script_name))
            .then_with(|| a.entry.id.cmp(&b.entry.id))
    });

    if let Some((_, rec)) = tier2_aliases
        .into_iter()
        .find(|(_, rec)| registry.face_covers_chars(rec.fontdb_id, required_chars))
    {
        return Some(UnifiedFontChoice::RegistryFontId(rec.entry.id.clone()));
    }

    if all_winansi {
        if let Some(std14) =
            canonical_standard_14_name(&meta.raw_font_name, Some(want_bold), Some(want_italic))
        {
            return Some(UnifiedFontChoice::Standard14(std14.to_string()));
        }
    }

    None
}

fn resolve_styled_variant_font_id(
    registry: &FlatFontRegistry,
    target: &ParsedTargetFontStyle,
    desired_bold: Option<bool>,
    desired_italic: Option<bool>,
    required_chars: &[char],
) -> Option<String> {
    let want_bold = desired_bold.unwrap_or(target.weight >= 600);
    let want_italic = desired_italic.unwrap_or(target.italic);
    let desired_weight_val: i32 = if want_bold { 700 } else { 400 };
    let aliases = pdf_font_alias_families(&target.base_family);

    let mut candidates: Vec<(usize, &CachedFontRecord)> = registry
        .faces_by_id
        .values()
        .filter_map(|rec| {
            let cand_fam = normalize_font_key(&rec.entry.family);
            let rank = family_alias_rank(&cand_fam, &target.base_family, aliases)?;
            if (rec.entry.weight >= 600) == want_bold && rec.entry.italic == want_italic {
                Some((rank, rec))
            } else {
                None
            }
        })
        .collect();

    candidates.sort_by(|(rank_a, a), (rank_b, b)| {
        let stretch_a = effective_stretch(a.stretch, &a.entry.post_script_name, &a.entry.family);
        let stretch_b = effective_stretch(b.stretch, &b.entry.post_script_name, &b.entry.family);
        let sd_a = stretch_distance(stretch_a, target.desired_stretch);
        let sd_b = stretch_distance(stretch_b, target.desired_stretch);
        let wd_a = (a.entry.weight as i32 - desired_weight_val).abs();
        let wd_b = (b.entry.weight as i32 - desired_weight_val).abs();
        let src_a = if a.entry.source == "custom" { 0u8 } else { 1u8 };
        let src_b = if b.entry.source == "custom" { 0u8 } else { 1u8 };
        rank_a
            .cmp(rank_b)
            .then_with(|| sd_a.cmp(&sd_b))
            .then_with(|| wd_a.cmp(&wd_b))
            .then_with(|| src_a.cmp(&src_b))
            .then_with(|| a.entry.post_script_name.cmp(&b.entry.post_script_name))
            .then_with(|| a.entry.id.cmp(&b.entry.id))
    });

    candidates
        .into_iter()
        .find(|(_, rec)| registry.face_covers_chars(rec.fontdb_id, required_chars))
        .map(|(_, rec)| rec.entry.id.clone())
}

pub(crate) fn infer_source_bold_italic(meta: &WorkerFlatFontInspection) -> (bool, bool) {
    let style = parse_target_font_style(
        &meta.raw_font_name,
        &meta.family_name,
        meta.flags,
        meta.weight,
        meta.italic_angle,
    );
    (style.weight >= 600, style.italic)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn plan_text_edit_fonts(
    source: &DocSource,
    page_index: usize,
    meta: &WorkerFlatFontInspection,
    embedded_bytes: &[u8],
    custom_dir: Option<&Path>,
    new_text: &str,
    replacement_chars_text: &str,
    explicit_font_id: Option<&str>,
    desired_bold: Option<bool>,
    desired_italic: Option<bool>,
    allow_in_place_candidate: bool,
) -> Result<ResolvedTextEditFontPlan, String> {
    let lopdf_info =
        inspect_lopdf_page_font(source, page_index, &meta.raw_font_name, &meta.font_name);
    let required_all = collect_unique_non_ws_chars(new_text);
    let missing_chars = evaluate_embedded_font_coverage(
        meta,
        lopdf_info.as_ref(),
        embedded_bytes,
        &required_all,
    );
    let missing_set: HashSet<char> = missing_chars
        .iter()
        .filter_map(|s| s.chars().next())
        .collect();
    let covered_in_original: HashSet<char> = required_all
        .iter()
        .copied()
        .filter(|ch| !missing_set.contains(ch))
        .collect();
    let can_edit_in_place = allow_in_place_candidate && missing_chars.is_empty();

    let original_char_widths_em = if !embedded_bytes.is_empty() {
        compute_char_widths_em_from_bytes(embedded_bytes, 0, new_text)
    } else {
        HashMap::new()
    };

    let mut effective_replacement_text = if replacement_chars_text.is_empty() {
        new_text.to_string()
    } else {
        replacement_chars_text.to_string()
    };
    for ch_str in &missing_chars {
        if let Some(ch) = ch_str.chars().next() {
            if !effective_replacement_text.contains(ch) {
                effective_replacement_text.push(ch);
            }
        }
    }
    let replacement_required = collect_unique_non_ws_chars(&effective_replacement_text);
    let target_style = parse_target_font_style(
        &meta.raw_font_name,
        &meta.family_name,
        meta.flags,
        meta.weight,
        meta.italic_angle,
    );

    let effective_bold = desired_bold.filter(|&b| b != (target_style.weight >= 600));
    let effective_italic = desired_italic.filter(|&i| i != target_style.italic);
    let want_bold = effective_bold.unwrap_or(target_style.weight >= 600);
    let want_italic = effective_italic.unwrap_or(target_style.italic);

    let all_winansi = required_all.iter().all(|&ch| is_winansi_char(ch));
    let repl_winansi = replacement_required.iter().all(|&ch| is_winansi_char(ch));
    let std14_fallback_candidate: Option<String> = if all_winansi && repl_winansi {
        canonical_standard_14_name(&meta.raw_font_name, effective_bold, effective_italic)
            .map(str::to_string)
    } else {
        None
    };

    let needs_explicit_style = effective_bold.is_some() || effective_italic.is_some();
    let has_explicit_font_id = explicit_font_id.map(str::trim).is_some_and(|s| !s.is_empty());

    // Fast path: plain in-place edit with no font/style change — skip fontdb & TTF subsetting!
    if !has_explicit_font_id && !needs_explicit_style && can_edit_in_place {
        return Ok(ResolvedTextEditFontPlan {
            can_edit_in_place,
            covered_in_original,
            subset_font_bytes: Vec::new(),
            standard_font_fallback: std14_fallback_candidate,
            replacement_char_widths_em: HashMap::new(),
            original_char_widths_em,
            reuse_same_page_font: false,
            target_base_family: target_style.base_family,
            target_bold: want_bold,
            target_italic: want_italic,
        });
    }

    let mut standard_font_fallback: Option<String> = None;
    let mut reuse_same_page_font = false;
    let mut cross_page_embedded_bytes: Option<Vec<u8>> = None;
    let mut resolved_font_id: Option<String> = None;

    if !has_explicit_font_id {
        let chars_for_match = if needs_explicit_style {
            &required_all
        } else if replacement_required.is_empty() {
            &required_all
        } else {
            &replacement_required
        };
        let winansi_for_match = chars_for_match.iter().all(|&ch| is_winansi_char(ch));
        // Tier 0: Same-PDF Font Reuse (same-page live handle first, then cross-page embedded TTF/OTF)
        if let Some(same_pdf) = find_same_pdf_matching_font(
            source,
            page_index,
            &meta.raw_font_name,
            &target_style.base_family,
            want_bold,
            want_italic,
            chars_for_match,
            winansi_for_match,
            !needs_explicit_style,
        ) {
            match same_pdf {
                SamePdfFontMatch::SamePageLive => {
                    reuse_same_page_font = true;
                    standard_font_fallback = std14_fallback_candidate.clone();
                }
                SamePdfFontMatch::CrossPageEmbeddedBytes(bytes) => {
                    cross_page_embedded_bytes = Some(bytes);
                }
            }
        }
    }

    if !reuse_same_page_font && cross_page_embedded_bytes.is_none() {
        let mut registry = get_registry_mutex()
            .lock()
            .map_err(|_| "Font registry lock poisoned".to_string())?;
        registry.ensure_initialized(custom_dir);

        if let Some(fid) = explicit_font_id.map(str::trim).filter(|s| !s.is_empty()) {
            let rec = registry
                .faces_by_id
                .get(fid)
                .ok_or_else(|| format!("Selected font '{fid}' not found in font registry"))?;
            if !registry.face_covers_chars(rec.fontdb_id, &replacement_required) {
                return Err(format!(
                    "MISSING_GLYPHS: Selected font '{}' does not cover all required characters",
                    rec.entry.family
                ));
            }
            resolved_font_id = Some(fid.to_string());
        } else {
            let chars_for_match = if needs_explicit_style {
                &required_all
            } else if replacement_required.is_empty() {
                &required_all
            } else {
                &replacement_required
            };
            let winansi_for_match = chars_for_match.iter().all(|&ch| is_winansi_char(ch));
            match resolve_unified_tier1_tier2_font(
                &registry,
                meta,
                &target_style,
                want_bold,
                want_italic,
                chars_for_match,
                winansi_for_match,
            ) {
                Some(UnifiedFontChoice::Standard14(std14)) => {
                    standard_font_fallback = Some(std14);
                }
                Some(UnifiedFontChoice::RegistryFontId(fid)) => {
                    resolved_font_id = Some(fid);
                }
                None => {
                    if needs_explicit_style {
                        return Err(
                            "MISSING_FONT_VARIANT: No matching local Bold/Italic font face found for this font family"
                                .to_string(),
                        );
                    }
                    return Err(format!(
                        "MISSING_GLYPHS: Missing characters [{}] and no exact local font match available",
                        missing_chars.join(", ")
                    ));
                }
            }
        }
    }

    let (subset_font_bytes, replacement_char_widths_em) =
        if let Some(ref bytes) = cross_page_embedded_bytes {
            let widths = compute_char_widths_em_from_bytes(bytes, 0, new_text);
            let subset = subset_font_for_text(bytes, 0, &effective_replacement_text)?;
            (subset, widths)
        } else if let Some(ref fid) = resolved_font_id {
            let (font_bytes, face_index) = load_font_bytes_by_id(fid)?;
            let widths = compute_char_widths_em_from_bytes(&font_bytes, face_index, new_text);
            let subset = subset_font_for_text(&font_bytes, face_index, &effective_replacement_text)?;
            (subset, widths)
        } else {
            (Vec::new(), HashMap::new())
        };

    Ok(ResolvedTextEditFontPlan {
        can_edit_in_place,
        covered_in_original,
        subset_font_bytes,
        standard_font_fallback,
        replacement_char_widths_em,
        original_char_widths_em,
        reuse_same_page_font,
        target_base_family: target_style.base_family,
        target_bold: want_bold,
        target_italic: want_italic,
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationFontSubsetRequest {
    pub family: String,
    pub font_id: Option<String>,
    pub bold: bool,
    pub italic: bool,
    pub text: String,
    pub allow_partial: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationFontSubsetResult {
    pub font_bytes: Vec<u8>,
    pub resolved_font_id: String,
    pub resolved_family: String,
    pub post_script_name: String,
    pub missing_chars: Vec<String>,
    pub is_subset: bool,
}

fn is_generic_css_family(token_lower: &str) -> bool {
    matches!(
        token_lower,
        "sans-serif"
            | "serif"
            | "monospace"
            | "system-ui"
            | "ui-sans-serif"
            | "ui-serif"
            | "ui-monospace"
            | "cursive"
            | "fantasy"
    )
}

fn parse_css_family_candidates(raw_family: &str) -> (Vec<String>, Option<&'static str>) {
    let mut concrete: Vec<String> = Vec::new();
    let mut generic_fallback: Option<&'static str> = None;
    for part in raw_family.split(',') {
        let trimmed = part.trim().trim_matches(|c| c == '"' || c == '\'').trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if is_generic_css_family(&lower) {
            if generic_fallback.is_none() {
                generic_fallback = Some(match lower.as_str() {
                    "monospace" | "ui-monospace" => "Courier New",
                    "serif" | "ui-serif" => "Times New Roman",
                    _ => "Arial",
                });
            }
            continue;
        }
        concrete.push(trimmed.to_string());
    }
    if concrete.is_empty() {
        concrete.push(generic_fallback.unwrap_or("Arial").to_string());
    }
    (concrete, generic_fallback)
}

fn resolve_annotation_font_record<'a>(
    registry: &'a FlatFontRegistry,
    family: &str,
    font_id: Option<&str>,
    bold: bool,
    italic: bool,
) -> Option<&'a CachedFontRecord> {
    let desired_weight: i32 = if bold { 700 } else { 400 };

    if let Some(raw_id) = font_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(base_rec) = registry.faces_by_id.get(raw_id) {
            let base_bold = base_rec.entry.weight >= 600;
            if base_bold == bold && base_rec.entry.italic == italic {
                return Some(base_rec);
            }
            let base_fam = normalize_font_key(&base_rec.entry.family);
            let base_fam_root = strip_stretch_suffix_from_key(&base_fam);
            let base_stretch = effective_stretch(
                base_rec.stretch,
                &base_rec.entry.post_script_name,
                &base_rec.entry.family,
            );
            let mut siblings: Vec<&CachedFontRecord> = registry
                .faces_by_id
                .values()
                .filter(|rec| {
                    let cand_fam = normalize_font_key(&rec.entry.family);
                    family_matches_target(&cand_fam, base_fam_root)
                        && (rec.entry.weight >= 600) == bold
                        && rec.entry.italic == italic
                })
                .collect();
            siblings.sort_by(|a, b| {
                let stretch_a =
                    effective_stretch(a.stretch, &a.entry.post_script_name, &a.entry.family);
                let stretch_b =
                    effective_stretch(b.stretch, &b.entry.post_script_name, &b.entry.family);
                let sd_a = stretch_distance(stretch_a, base_stretch);
                let sd_b = stretch_distance(stretch_b, base_stretch);
                let same_src_a = if a.entry.source == base_rec.entry.source {
                    0u8
                } else if a.entry.source == "custom" {
                    1u8
                } else {
                    2u8
                };
                let same_src_b = if b.entry.source == base_rec.entry.source {
                    0u8
                } else if b.entry.source == "custom" {
                    1u8
                } else {
                    2u8
                };
                let wd_a = (a.entry.weight as i32 - desired_weight).abs();
                let wd_b = (b.entry.weight as i32 - desired_weight).abs();
                sd_a.cmp(&sd_b)
                    .then_with(|| same_src_a.cmp(&same_src_b))
                    .then_with(|| wd_a.cmp(&wd_b))
                    .then_with(|| a.entry.post_script_name.cmp(&b.entry.post_script_name))
                    .then_with(|| a.entry.id.cmp(&b.entry.id))
            });
            return Some(siblings.into_iter().next().unwrap_or(base_rec));
        }
    }

    let (tokens, generic_fallback) = parse_css_family_candidates(family);
    let italic_angle = if italic { -12 } else { 0 };

    // 1. Exact family/alias match with requested bold & italic
    for tok in &tokens {
        let target = parse_target_font_style(tok, tok, 0, desired_weight, italic_angle);
        if let Some(id) =
            resolve_styled_variant_font_id(registry, &target, Some(bold), Some(italic), &[])
        {
            if let Some(rec) = registry.faces_by_id.get(&id) {
                return Some(rec);
            }
        }
    }

    // 2. Exact family/alias match relaxing bold/italic (e.g. single-weight custom font)
    for tok in &tokens {
        let target = parse_target_font_style(tok, tok, 0, desired_weight, italic_angle);
        let aliases = pdf_font_alias_families(&target.base_family);
        let mut family_candidates: Vec<(usize, &CachedFontRecord)> = registry
            .faces_by_id
            .values()
            .filter_map(|rec| {
                let cand_fam = normalize_font_key(&rec.entry.family);
                let rank = family_alias_rank(&cand_fam, &target.base_family, aliases)?;
                Some((rank, rec))
            })
            .collect();
        if !family_candidates.is_empty() {
            family_candidates.sort_by(|(rank_a, a), (rank_b, b)| {
                let src_a = if a.entry.source == "custom" { 0u8 } else { 1u8 };
                let src_b = if b.entry.source == "custom" { 0u8 } else { 1u8 };
                let stretch_a =
                    effective_stretch(a.stretch, &a.entry.post_script_name, &a.entry.family);
                let stretch_b =
                    effective_stretch(b.stretch, &b.entry.post_script_name, &b.entry.family);
                let sd_a = stretch_distance(stretch_a, target.desired_stretch);
                let sd_b = stretch_distance(stretch_b, target.desired_stretch);
                let style_mismatch_a = u8::from((a.entry.weight >= 600) != bold)
                    + u8::from(a.entry.italic != italic);
                let style_mismatch_b = u8::from((b.entry.weight >= 600) != bold)
                    + u8::from(b.entry.italic != italic);
                let wd_a = (a.entry.weight as i32 - desired_weight).abs();
                let wd_b = (b.entry.weight as i32 - desired_weight).abs();
                src_a
                    .cmp(&src_b)
                    .then_with(|| rank_a.cmp(rank_b))
                    .then_with(|| sd_a.cmp(&sd_b))
                    .then_with(|| style_mismatch_a.cmp(&style_mismatch_b))
                    .then_with(|| wd_a.cmp(&wd_b))
                    .then_with(|| a.entry.post_script_name.cmp(&b.entry.post_script_name))
                    .then_with(|| a.entry.id.cmp(&b.entry.id))
            });
            return Some(family_candidates[0].1);
        }
    }

    // 3. Generic fallback family if CSS stack specified one
    if let Some(gen_fam) = generic_fallback {
        let target = parse_target_font_style(gen_fam, gen_fam, 0, desired_weight, italic_angle);
        if let Some(id) =
            resolve_styled_variant_font_id(registry, &target, Some(bold), Some(italic), &[])
        {
            if let Some(rec) = registry.faces_by_id.get(&id) {
                return Some(rec);
            }
        }
    }

    // 4. Scored closest fallback across entire registry
    let primary_tok = tokens.first().map(String::as_str).unwrap_or("Arial");
    let primary_target =
        parse_target_font_style(primary_tok, primary_tok, 0, desired_weight, italic_angle);
    let (exact_opt, closest) =
        find_exact_and_closest_matches(registry, &primary_target, None, &[]);
    if let Some(entry) = exact_opt.or_else(|| closest.into_iter().next()) {
        return registry.faces_by_id.get(&entry.id);
    }

    None
}

fn load_font_bytes_from_record(
    registry: &FlatFontRegistry,
    rec: &CachedFontRecord,
) -> Result<(Vec<u8>, u32), String> {
    if let Some(res) = registry
        .db
        .with_face_data(rec.fontdb_id, |bytes, idx| (bytes.to_vec(), idx))
    {
        return Ok(res);
    }
    if let Some(ref path) = rec.file_path {
        let bytes = std::fs::read(path)
            .map_err(|e| format!("Failed to read font file '{}': {e}", path.display()))?;
        return Ok((bytes, rec.entry.face_index));
    }
    Err(format!(
        "Failed to load binary data for font '{}'",
        rec.entry.id
    ))
}

fn resolve_annotation_font_subset_in_registry(
    registry: &FlatFontRegistry,
    req: &AnnotationFontSubsetRequest,
) -> Result<AnnotationFontSubsetResult, String> {
    let rec = resolve_annotation_font_record(
        registry,
        &req.family,
        req.font_id.as_deref(),
        req.bold,
        req.italic,
    )
    .ok_or_else(|| {
        format!(
            "No matching font found in registry for family='{}' fontId={:?}",
            req.family, req.font_id
        )
    })?;

    let (font_bytes, face_index) = load_font_bytes_from_record(registry, rec)?;
    let face = Face::parse(&font_bytes, face_index)
        .map_err(|e| format!("Failed to parse font '{}': {e}", rec.entry.id))?;

    let mut supported_text = String::new();
    let mut missing_chars: Vec<String> = Vec::new();
    let mut seen: HashSet<char> = HashSet::new();
    for ch in req.text.chars() {
        if matches!(ch, '\r' | '\n' | '\t') || (ch as u32) < 0x20 {
            continue;
        }
        if !seen.insert(ch) {
            continue;
        }
        if face.glyph_index(ch).is_some_and(|g| g.0 != 0) {
            supported_text.push(ch);
        } else {
            missing_chars.push(ch.to_string());
        }
    }

    let allow_partial = req.allow_partial.unwrap_or(true);
    if !allow_partial && !missing_chars.is_empty() {
        return Err(format!(
            "Font '{}' is missing {} character(s): {}",
            rec.entry.display_name,
            missing_chars.len(),
            missing_chars.join("")
        ));
    }

    let subset_attempt = subset_font_for_text(&font_bytes, face_index, &supported_text)
        .and_then(|raw| ensure_fontkit_required_tables(&raw, &font_bytes, face_index))
        .and_then(|final_bytes| {
            Face::parse(&final_bytes, 0)
                .map_err(|e| format!("Subset validation parse failed: {e}"))?;
            Ok(final_bytes)
        });

    let (out_bytes, is_subset) = match subset_attempt {
        Ok(bytes) => (bytes, true),
        Err(_) => (extract_single_face_sfnt(&font_bytes, face_index)?, false),
    };

    Ok(AnnotationFontSubsetResult {
        font_bytes: out_bytes,
        resolved_font_id: rec.entry.id.clone(),
        resolved_family: rec.entry.family.clone(),
        post_script_name: rec.entry.post_script_name.clone(),
        missing_chars,
        is_subset,
    })
}

#[tauri::command]
pub async fn desktop_resolve_annotation_font_subset(
    app: tauri::AppHandle,
    req: AnnotationFontSubsetRequest,
) -> Result<AnnotationFontSubsetResult, String> {
    let custom_dir = custom_fonts_dir(&app).ok();
    tauri::async_runtime::spawn_blocking(move || -> Result<AnnotationFontSubsetResult, String> {
        let mut guard = get_registry_mutex()
            .lock()
            .map_err(|_| "Font registry lock poisoned".to_string())?;
        guard.ensure_initialized(custom_dir.as_deref());
        resolve_annotation_font_subset_in_registry(&guard, &req)
    })
    .await
    .map_err(|e| format!("Annotation font subset task failed: {e}"))?
}

#[tauri::command]
pub async fn desktop_flat_edit_get_subset_font_bytes(
    app: tauri::AppHandle,
    font_id: String,
    text: String,
) -> Result<tauri::ipc::Response, String> {
    let custom_dir = custom_fonts_dir(&app).ok();
    let subset = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        {
            let mut guard = get_registry_mutex()
                .lock()
                .map_err(|_| "Font registry lock poisoned".to_string())?;
            guard.ensure_initialized(custom_dir.as_deref());
        }
        let (font_bytes, face_index) = load_font_bytes_by_id(&font_id)?;
        subset_font_for_text(&font_bytes, face_index, &text)
    })
    .await
    .map_err(|e| format!("Font subset task failed: {e}"))??;

    Ok(tauri::ipc::Response::new(subset))
}

pub(crate) fn subset_font_for_text(
    font_bytes: &[u8],
    face_index: u32,
    text: &str,
) -> Result<Vec<u8>, String> {
    let face = Face::parse(font_bytes, face_index)
        .map_err(|e| format!("Failed to parse font for subsetting: {e}"))?;

    let mut remapper = subsetter::GlyphRemapper::new();
    // Always include .notdef (GID 0)
    remapper.remap(0);

    let mut char_to_old_gid: Vec<(char, u16)> = Vec::new();
    let mut seen: HashSet<char> = HashSet::new();

    if let Some(sp_gid) = face.glyph_index(' ') {
        remapper.remap(sp_gid.0);
        char_to_old_gid.push((' ', sp_gid.0));
        seen.insert(' ');
    }

    for ch in text.chars() {
        if matches!(ch, '\r' | '\n' | '\t') {
            continue;
        }
        if !seen.insert(ch) {
            continue;
        }
        let gid = face
            .glyph_index(ch)
            .ok_or_else(|| format!("Character '{ch}' (U+{:04X}) is not present in font", ch as u32))?;
        remapper.remap(gid.0);
        char_to_old_gid.push((ch, gid.0));
    }

    let raw_subset = subsetter::subset(font_bytes, face_index, &remapper)
        .map_err(|e| format!("Font subsetting failed: {e}"))?;

    let mut char_to_new_gid: Vec<(char, u16)> = Vec::with_capacity(char_to_old_gid.len());
    for (ch, old_gid) in char_to_old_gid {
        if let Some(new_gid) = remapper.get(old_gid) {
            char_to_new_gid.push((ch, new_gid));
        }
    }

    let cmap_table = build_minimal_cmap_table(&char_to_new_gid)?;
    inject_table_into_sfnt(&raw_subset, *b"cmap", cmap_table)
}

// =========================================================================
// Embedded PDF Font Extraction & OTS-Compliant SFNT Repair for WebView2
// =========================================================================

fn winansi_byte_to_char(byte: u8) -> Option<char> {
    match byte {
        0x20..=0x7E | 0xA0..=0xFF => Some(byte as char),
        0x80 => Some('\u{20AC}'),
        0x82 => Some('\u{201A}'),
        0x83 => Some('\u{0192}'),
        0x84 => Some('\u{201E}'),
        0x85 => Some('\u{2026}'),
        0x86 => Some('\u{2020}'),
        0x87 => Some('\u{2021}'),
        0x88 => Some('\u{02C6}'),
        0x89 => Some('\u{2030}'),
        0x8A => Some('\u{0160}'),
        0x8B => Some('\u{2039}'),
        0x8C => Some('\u{0152}'),
        0x8E => Some('\u{017D}'),
        0x91 => Some('\u{2018}'),
        0x92 => Some('\u{2019}'),
        0x93 => Some('\u{201C}'),
        0x94 => Some('\u{201D}'),
        0x95 => Some('\u{2022}'),
        0x96 => Some('\u{2013}'),
        0x97 => Some('\u{2014}'),
        0x98 => Some('\u{02DC}'),
        0x99 => Some('\u{2122}'),
        0x9A => Some('\u{0161}'),
        0x9B => Some('\u{203A}'),
        0x9C => Some('\u{0153}'),
        0x9E => Some('\u{017E}'),
        0x9F => Some('\u{0178}'),
        _ => None,
    }
}

fn char_for_adobe_glyph_name(name: &str) -> Option<char> {
    if name.len() == 1 {
        let b = name.as_bytes()[0];
        if b.is_ascii_alphabetic() {
            return Some(b as char);
        }
    }
    if let Some(hex) = name.strip_prefix("uni") {
        if hex.len() == 4 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return u32::from_str_radix(hex, 16).ok().and_then(char::from_u32);
        }
    }
    if let Some(hex) = name.strip_prefix('u') {
        if (4..=6).contains(&hex.len()) && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return u32::from_str_radix(hex, 16).ok().and_then(char::from_u32);
        }
    }
    let ch = match name {
        "space" | "nbspace" => ' ',
        "exclam" => '!',
        "quotedbl" => '"',
        "numbersign" => '#',
        "dollar" => '$',
        "percent" => '%',
        "ampersand" => '&',
        "quotesingle" => '\'',
        "parenleft" => '(',
        "parenright" => ')',
        "asterisk" => '*',
        "plus" => '+',
        "comma" => ',',
        "hyphen" | "minus" => '-',
        "period" => '.',
        "slash" => '/',
        "zero" => '0',
        "one" => '1',
        "two" => '2',
        "three" => '3',
        "four" => '4',
        "five" => '5',
        "six" => '6',
        "seven" => '7',
        "eight" => '8',
        "nine" => '9',
        "colon" => ':',
        "semicolon" => ';',
        "less" => '<',
        "equal" => '=',
        "greater" => '>',
        "question" => '?',
        "at" => '@',
        "bracketleft" => '[',
        "backslash" => '\\',
        "bracketright" => ']',
        "asciicircum" => '^',
        "underscore" => '_',
        "grave" => '`',
        "braceleft" => '{',
        "bar" => '|',
        "braceright" => '}',
        "asciitilde" => '~',
        "Euro" => '\u{20AC}',
        "quotesinglbase" => '\u{201A}',
        "florin" => '\u{0192}',
        "quotedblbase" => '\u{201E}',
        "ellipsis" => '\u{2026}',
        "dagger" => '\u{2020}',
        "daggerdbl" => '\u{2021}',
        "circumflex" => '\u{02C6}',
        "perthousand" => '\u{2030}',
        "Scaron" => '\u{0160}',
        "guilsinglleft" => '\u{2039}',
        "OE" => '\u{0152}',
        "Zcaron" => '\u{017D}',
        "quoteleft" => '\u{2018}',
        "quoteright" => '\u{2019}',
        "quotedblleft" => '\u{201C}',
        "quotedblright" => '\u{201D}',
        "bullet" => '\u{2022}',
        "endash" => '\u{2013}',
        "emdash" => '\u{2014}',
        "tilde" => '\u{02DC}',
        "trademark" => '\u{2122}',
        "scaron" => '\u{0161}',
        "guilsinglright" => '\u{203A}',
        "oe" => '\u{0153}',
        "zcaron" => '\u{017E}',
        "Ydieresis" => '\u{0178}',
        "degree" => '\u{00B0}',
        "plusminus" => '\u{00B1}',
        "multiply" => '\u{00D7}',
        "divide" => '\u{00F7}',
        "section" => '\u{00A7}',
        "copyright" => '\u{00A9}',
        "registered" => '\u{00AE}',
        "periodcentered" => '\u{00B7}',
        "fi" => '\u{FB01}',
        "fl" => '\u{FB02}',
        _ => return None,
    };
    Some(ch)
}

fn adobe_glyph_name_candidates_for_char(ch: char) -> Vec<String> {
    let mut out = Vec::with_capacity(2);
    if ch.is_ascii_alphabetic() {
        out.push(ch.to_string());
    } else {
        let named = match ch {
            ' ' => Some("space"),
            '!' => Some("exclam"),
            '"' => Some("quotedbl"),
            '#' => Some("numbersign"),
            '$' => Some("dollar"),
            '%' => Some("percent"),
            '&' => Some("ampersand"),
            '\'' => Some("quotesingle"),
            '(' => Some("parenleft"),
            ')' => Some("parenright"),
            '*' => Some("asterisk"),
            '+' => Some("plus"),
            ',' => Some("comma"),
            '-' => Some("hyphen"),
            '.' => Some("period"),
            '/' => Some("slash"),
            '0' => Some("zero"),
            '1' => Some("one"),
            '2' => Some("two"),
            '3' => Some("three"),
            '4' => Some("four"),
            '5' => Some("five"),
            '6' => Some("six"),
            '7' => Some("seven"),
            '8' => Some("eight"),
            '9' => Some("nine"),
            ':' => Some("colon"),
            ';' => Some("semicolon"),
            '<' => Some("less"),
            '=' => Some("equal"),
            '>' => Some("greater"),
            '?' => Some("question"),
            '@' => Some("at"),
            '[' => Some("bracketleft"),
            '\\' => Some("backslash"),
            ']' => Some("bracketright"),
            '^' => Some("asciicircum"),
            '_' => Some("underscore"),
            '`' => Some("grave"),
            '{' => Some("braceleft"),
            '|' => Some("bar"),
            '}' => Some("braceright"),
            '~' => Some("asciitilde"),
            '\u{20AC}' => Some("Euro"),
            '\u{2018}' => Some("quoteleft"),
            '\u{2019}' => Some("quoteright"),
            '\u{201C}' => Some("quotedblleft"),
            '\u{201D}' => Some("quotedblright"),
            '\u{2013}' => Some("endash"),
            '\u{2014}' => Some("emdash"),
            '\u{2022}' => Some("bullet"),
            '\u{2026}' => Some("ellipsis"),
            '\u{2122}' => Some("trademark"),
            '\u{00A9}' => Some("copyright"),
            '\u{00AE}' => Some("registered"),
            '\u{00B0}' => Some("degree"),
            '\u{00B1}' => Some("plusminus"),
            '\u{00D7}' => Some("multiply"),
            '\u{00F7}' => Some("divide"),
            '\u{00A7}' => Some("section"),
            '\u{00B7}' => Some("periodcentered"),
            _ => None,
        };
        if let Some(n) = named {
            out.push(n.to_string());
        }
        let cp = ch as u32;
        if cp <= 0xFFFF {
            out.push(format!("uni{cp:04X}"));
        } else {
            out.push(format!("u{cp:X}"));
        }
    }
    out
}

fn has_valid_unicode_cmap_for_sample(face: &Face<'_>, sample_chars: &[char]) -> bool {
    let Some(cmap) = face.tables().cmap else {
        return false;
    };
    let num_glyphs = face.number_of_glyphs();
    let unicode_subtables: Vec<_> = cmap.subtables.into_iter().filter(|st| st.is_unicode()).collect();
    if unicode_subtables.is_empty() {
        return false;
    }
    for &ch in sample_chars {
        let mapped = unicode_subtables.iter().any(|st| {
            st.glyph_index(ch as u32)
                .is_some_and(|gid| gid.0 != 0 && gid.0 < num_glyphs)
        });
        if !mapped {
            return false;
        }
    }
    true
}

fn sanitize_postscript_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .take(63)
        .collect();
    if cleaned.is_empty() {
        "HezPdfEmbedded".to_string()
    } else {
        cleaned
    }
}

fn synthesize_minimal_post_v3(italic_angle_deg: i32) -> Vec<u8> {
    let mut buf = vec![0u8; 32];
    buf[0..4].copy_from_slice(&0x0003_0000u32.to_be_bytes());
    let fixed_italic = italic_angle_deg.saturating_mul(65_536);
    buf[4..8].copy_from_slice(&fixed_italic.to_be_bytes());
    buf[8..10].copy_from_slice(&(-100i16).to_be_bytes()); // underlinePosition
    buf[10..12].copy_from_slice(&50i16.to_be_bytes()); // underlineThickness
    buf
}

fn synthesize_minimal_name_table(family: &str, is_bold: bool, is_italic: bool) -> Vec<u8> {
    let clean_family = {
        let trimmed = strip_subset_prefix(family.trim()).trim();
        let filtered: String = trimmed
            .chars()
            .filter(|c| !c.is_control())
            .take(63)
            .collect();
        if filtered.trim().is_empty() {
            "HezPdfEmbedded".to_string()
        } else {
            filtered.trim().to_string()
        }
    };
    let subfamily = match (is_bold, is_italic) {
        (true, true) => "Bold Italic",
        (true, false) => "Bold",
        (false, true) => "Italic",
        (false, false) => "Regular",
    };
    let full_name = if subfamily == "Regular" {
        clean_family.clone()
    } else {
        format!("{clean_family} {subfamily}")
    };
    let ps_name = sanitize_postscript_name(&full_name);

    // Strictly sorted by (platformID=3, encodingID=1, languageID=0x0409, nameID)
    let records: [(u16, String); 4] = [
        (1, clean_family),
        (2, subfamily.to_string()),
        (4, full_name),
        (6, ps_name),
    ];

    let count = records.len() as u16;
    let string_offset = 6 + (records.len() * 12);
    let mut header = Vec::with_capacity(string_offset);
    header.extend_from_slice(&0u16.to_be_bytes()); // format 0
    header.extend_from_slice(&count.to_be_bytes());
    header.extend_from_slice(&(string_offset as u16).to_be_bytes());

    let mut string_storage = Vec::new();
    for (name_id, text) in records {
        let utf16_bytes: Vec<u8> = text
            .encode_utf16()
            .flat_map(|u| u.to_be_bytes())
            .collect();
        let off = string_storage.len() as u16;
        let len = utf16_bytes.len() as u16;
        string_storage.extend_from_slice(&utf16_bytes);

        header.extend_from_slice(&3u16.to_be_bytes()); // platformID: Windows
        header.extend_from_slice(&1u16.to_be_bytes()); // encodingID: Unicode BMP
        header.extend_from_slice(&0x0409u16.to_be_bytes()); // languageID: en-US
        header.extend_from_slice(&name_id.to_be_bytes());
        header.extend_from_slice(&len.to_be_bytes());
        header.extend_from_slice(&off.to_be_bytes());
    }

    header.extend_from_slice(&string_storage);
    header
}

fn read_be_u16(bytes: &[u8], off: usize) -> Option<u16> {
    let slice = bytes.get(off..off + 2)?;
    Some(u16::from_be_bytes([slice[0], slice[1]]))
}

fn read_be_i16(bytes: &[u8], off: usize) -> Option<i16> {
    let slice = bytes.get(off..off + 2)?;
    Some(i16::from_be_bytes([slice[0], slice[1]]))
}

fn synthesize_minimal_os2_v4(
    head: &[u8],
    hhea: &[u8],
    meta: &WorkerFlatEmbeddedFontMeta,
    cap_height_em: Option<f32>,
    first_char: u16,
    last_char: u16,
) -> Vec<u8> {
    let upem = read_be_u16(head, 18).filter(|&v| v > 0).unwrap_or(1000);
    let y_min = read_be_i16(head, 38).unwrap_or(-200);
    let y_max = read_be_i16(head, 42).unwrap_or((upem as i32 * 4 / 5) as i16);

    let hhea_asc = read_be_i16(hhea, 4).unwrap_or(0);
    let hhea_desc = read_be_i16(hhea, 6).unwrap_or(0);
    let hhea_gap = read_be_i16(hhea, 8).unwrap_or(0);

    let s_typo_asc = if hhea_asc > 0 {
        hhea_asc
    } else {
        y_max.max((upem as i32 * 4 / 5) as i16)
    };
    let s_typo_desc = if hhea_desc > 0 {
        -hhea_desc
    } else if hhea_desc < 0 {
        hhea_desc
    } else {
        y_min.min(-((upem as i32 / 5) as i16))
    };
    let s_typo_line_gap = hhea_gap.max(0);

    let us_win_ascent = y_max.max(s_typo_asc).max(0) as u16;
    let us_win_descent = (-i32::from(y_min.min(s_typo_desc))).max(0).min(u16::MAX as i32) as u16;

    let avg_char_w = (upem / 2) as i16;
    let weight_class: u16 = if meta.is_bold { 700 } else { 400 };
    let mut fs_selection: u16 = 0;
    if meta.is_italic {
        fs_selection |= 0x0001; // ITALIC
    }
    if meta.is_bold {
        fs_selection |= 0x0020; // BOLD
    }
    if fs_selection == 0 {
        fs_selection = 0x0040; // REGULAR
    }

    let x_height = (upem as i32 * 5 / 10) as i16;
    let cap_height = cap_height_em
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(|v| (v * upem as f32).round().clamp(1.0, upem as f32) as i16)
        .unwrap_or_else(|| (upem as i32 * 7 / 10) as i16);

    let sub_size = (upem as i32 * 65 / 100) as i16;
    let sub_x_off = 0i16;
    let sub_y_off = (upem as i32 * 14 / 100) as i16;
    let sup_y_off = (upem as i32 * 48 / 100) as i16;
    let strike_size = (upem as i32 * 5 / 100).max(1) as i16;
    let strike_pos = (upem as i32 * 25 / 100) as i16;

    let mut buf = vec![0u8; 96];
    let write_u16 = |b: &mut [u8], off: usize, v: u16| b[off..off + 2].copy_from_slice(&v.to_be_bytes());
    let write_i16 = |b: &mut [u8], off: usize, v: i16| b[off..off + 2].copy_from_slice(&v.to_be_bytes());
    let write_u32 = |b: &mut [u8], off: usize, v: u32| b[off..off + 4].copy_from_slice(&v.to_be_bytes());

    write_u16(&mut buf, 0, 4); // version = 4
    write_i16(&mut buf, 2, avg_char_w);
    write_u16(&mut buf, 4, weight_class);
    write_u16(&mut buf, 6, 5); // usWidthClass = Medium (normal)
    write_u16(&mut buf, 8, 0); // fsType = installable
    write_i16(&mut buf, 10, sub_size);
    write_i16(&mut buf, 12, sub_size);
    write_i16(&mut buf, 14, sub_x_off);
    write_i16(&mut buf, 16, sub_y_off);
    write_i16(&mut buf, 18, sub_size);
    write_i16(&mut buf, 20, sub_size);
    write_i16(&mut buf, 22, sub_x_off);
    write_i16(&mut buf, 24, sup_y_off);
    write_i16(&mut buf, 26, strike_size);
    write_i16(&mut buf, 28, strike_pos);
    // sFamilyClass (30..32) = 0, panose (32..42) = 0
    write_u32(&mut buf, 42, 1); // ulUnicodeRange1: Basic Latin
    buf[58..62].copy_from_slice(b"HEZP"); // achVendID
    write_u16(&mut buf, 62, fs_selection);
    write_u16(&mut buf, 64, first_char);
    write_u16(&mut buf, 66, last_char.max(first_char));
    write_i16(&mut buf, 68, s_typo_asc);
    write_i16(&mut buf, 70, s_typo_desc);
    write_i16(&mut buf, 72, s_typo_line_gap);
    write_u16(&mut buf, 74, us_win_ascent);
    write_u16(&mut buf, 76, us_win_descent);
    write_u32(&mut buf, 78, 1); // ulCodePageRange1: Latin 1
    write_u32(&mut buf, 82, 0);
    write_i16(&mut buf, 86, x_height);
    write_i16(&mut buf, 88, cap_height);
    write_u16(&mut buf, 90, 0); // usDefaultChar
    write_u16(&mut buf, 92, 0x0020); // usBreakChar
    write_u16(&mut buf, 94, 0); // usMaxContext

    buf
}

fn reconstruct_unicode_cmap_map(
    face: &Face<'_>,
    lopdf_info: &LopdfFontDictInfo,
) -> BTreeMap<char, u16> {
    let num_glyphs = face.number_of_glyphs();
    let mut char_to_gid: BTreeMap<char, u16> = BTreeMap::new();

    if lopdf_info.subtype == "Type0" || lopdf_info.cid_to_gid_map.is_some() {
        for (&src_code, &ch) in &lopdf_info.to_unicode_map {
            let gid_opt = match &lopdf_info.cid_to_gid_map {
                Some(CidToGidMap::Stream(map_bytes)) => {
                    let off = (src_code as usize).checked_mul(2);
                    off.and_then(|o| read_be_u16(map_bytes, o))
                }
                Some(CidToGidMap::Identity) | None => u16::try_from(src_code).ok(),
            };
            if let Some(gid) = gid_opt {
                if gid > 0 && gid < num_glyphs {
                    char_to_gid.entry(ch).or_insert(gid);
                }
            }
        }
        return char_to_gid;
    }

    // Simple /TrueType (non-Type0): build post glyph-name lookup and inspect existing cmap subtables
    let mut post_name_to_gid: HashMap<String, u16> = HashMap::new();
    for g in 1..num_glyphs {
        if let Some(name) = face.glyph_name(ttf_parser::GlyphId(g)) {
            post_name_to_gid.entry(name.to_string()).or_insert(g);
        }
    }

    let existing_subtables: Vec<_> = face
        .tables()
        .cmap
        .map(|c| c.subtables.into_iter().collect())
        .unwrap_or_default();

    let mut code_entries: Vec<(u32, char, Option<String>)> = Vec::new();
    if !lopdf_info.to_unicode_map.is_empty() {
        for (&code, &ch) in &lopdf_info.to_unicode_map {
            code_entries.push((code, ch, lopdf_info.differences_map.get(&code).cloned()));
        }
    } else {
        let is_ascii_only = matches!(
            lopdf_info.base_encoding.as_deref(),
            Some("MacRomanEncoding") | Some("StandardEncoding")
        );
        for byte in 0x20u8..=0xFFu8 {
            let code = u32::from(byte);
            if let Some(diff_name) = lopdf_info.differences_map.get(&code) {
                if let Some(ch) = char_for_adobe_glyph_name(diff_name) {
                    code_entries.push((code, ch, Some(diff_name.clone())));
                }
                continue;
            }
            let ch_opt = if is_ascii_only {
                if (0x20..=0x7E).contains(&byte) {
                    Some(byte as char)
                } else {
                    None
                }
            } else {
                winansi_byte_to_char(byte)
            };
            if let Some(ch) = ch_opt {
                code_entries.push((code, ch, None));
            }
        }
    }

    for (src_code, ch, explicit_name) in code_entries {
        let mut resolved: Option<u16> = None;

        if let Some(ref name) = explicit_name {
            if let Some(&gid) = post_name_to_gid.get(name) {
                if gid > 0 && gid < num_glyphs {
                    resolved = Some(gid);
                }
            }
        }

        if resolved.is_none() {
            for st in &existing_subtables {
                let plat = st.platform_id as u16;
                let enc = st.encoding_id;
                let gid_opt = if plat == 3 && enc == 0 {
                    st.glyph_index(0xF000 | src_code)
                        .or_else(|| st.glyph_index(src_code))
                } else if plat == 1 && enc == 0 {
                    st.glyph_index(src_code)
                } else if st.is_unicode() {
                    st.glyph_index(ch as u32)
                } else {
                    None
                };
                if let Some(gid) = gid_opt {
                    if gid.0 > 0 && gid.0 < num_glyphs {
                        resolved = Some(gid.0);
                        break;
                    }
                }
            }
        }

        if resolved.is_none() {
            for cand in adobe_glyph_name_candidates_for_char(ch) {
                if let Some(&gid) = post_name_to_gid.get(&cand) {
                    if gid > 0 && gid < num_glyphs {
                        resolved = Some(gid);
                        break;
                    }
                }
            }
        }

        if let Some(gid) = resolved {
            char_to_gid.entry(ch).or_insert(gid);
        }
    }

    if !char_to_gid.contains_key(&' ') {
        if let Some(&gid) = post_name_to_gid.get("space") {
            if gid > 0 && gid < num_glyphs {
                char_to_gid.insert(' ', gid);
            }
        }
    }

    char_to_gid
}

fn has_required_core_tables(rf: &RawFace<'_>, is_cff_otf: bool) -> bool {
    let has = |tag: &[u8; 4]| rf.table(Tag::from_bytes(tag)).is_some();
    if !has(b"head") || !has(b"hhea") || !has(b"maxp") || !has(b"hmtx") {
        return false;
    }
    if is_cff_otf {
        has(b"CFF ") || has(b"CFF2")
    } else {
        has(b"glyf") && has(b"loca")
    }
}

fn extract_sfnt_if_supported(raw_bytes: &[u8]) -> Option<(Vec<u8>, bool)> {
    if raw_bytes.len() < 12 {
        return None;
    }
    let sfnt = if &raw_bytes[0..4] == b"ttcf" {
        extract_single_face_sfnt(raw_bytes, 0).ok()?
    } else {
        raw_bytes.to_vec()
    };
    if sfnt.len() < 12 {
        return None;
    }
    let magic = &sfnt[0..4];
    let is_cff_otf = if magic == [0x00, 0x01, 0x00, 0x00] || magic == b"true" {
        false
    } else if magic == b"OTTO" {
        true
    } else {
        return None;
    };
    let rf = RawFace::parse(&sfnt, 0).ok()?;
    if !has_required_core_tables(&rf, is_cff_otf) {
        return None;
    }
    Some((sfnt, is_cff_otf))
}

fn repair_embedded_sfnt_bytes(
    raw_bytes: &[u8],
    meta: &WorkerFlatEmbeddedFontMeta,
    lopdf_info: Option<&LopdfFontDictInfo>,
) -> Option<Vec<u8>> {
    let (sfnt, _is_cff_otf) = extract_sfnt_if_supported(raw_bytes)?;
    let sample_chars = collect_unique_non_ws_chars(&meta.sample_text);

    let rf = RawFace::parse(&sfnt, 0).ok()?;
    let head_bytes = rf.table(Tag::from_bytes(b"head"))?.to_vec();
    let hhea_bytes = rf.table(Tag::from_bytes(b"hhea"))?.to_vec();
    let needs_post = rf
        .table(Tag::from_bytes(b"post"))
        .is_none_or(|b| b.len() < 32);
    let needs_name = rf
        .table(Tag::from_bytes(b"name"))
        .is_none_or(|b| b.len() < 6);
    let needs_os2 = rf
        .table(Tag::from_bytes(b"OS/2"))
        .is_none_or(|b| b.len() < 78);

    let parsed_face = Face::parse(&sfnt, 0).ok()?;
    if parsed_face.number_of_glyphs() == 0 {
        return None;
    }
    let cmap_ok = has_valid_unicode_cmap_for_sample(&parsed_face, &sample_chars);

    let mut updates: Vec<([u8; 4], Vec<u8>)> = Vec::new();
    let mut rebuilt_cmap_range: Option<(u16, u16)> = None;

    if !cmap_ok {
        let info = lopdf_info?;
        let char_to_gid = reconstruct_unicode_cmap_map(&parsed_face, info);
        if char_to_gid.is_empty() {
            return None;
        }
        let mut first_bmp: Option<u16> = None;
        let mut last_bmp: Option<u16> = None;
        for &ch in char_to_gid.keys() {
            let cp = ch as u32;
            if cp <= 0xFFFF {
                let c16 = cp as u16;
                first_bmp = Some(first_bmp.map_or(c16, |cur| cur.min(c16)));
                last_bmp = Some(last_bmp.map_or(c16, |cur| cur.max(c16)));
            }
        }
        if let (Some(lo), Some(hi)) = (first_bmp, last_bmp) {
            rebuilt_cmap_range = Some((lo, hi));
        }
        let pairs: Vec<(char, u16)> = char_to_gid.into_iter().collect();
        let cmap_table = build_minimal_cmap_table(&pairs).ok()?;
        updates.push((*b"cmap", cmap_table));
    }

    if needs_post {
        updates.push((*b"post", synthesize_minimal_post_v3(meta.italic_angle)));
    }
    if needs_name {
        let display_base = if !meta.font_name.trim().is_empty() {
            meta.font_name.as_str()
        } else {
            meta.raw_font_name.as_str()
        };
        updates.push((
            *b"name",
            synthesize_minimal_name_table(display_base, meta.is_bold, meta.is_italic),
        ));
    }
    if needs_os2 {
        let (first_ch, last_ch) = rebuilt_cmap_range.unwrap_or((0x0020, 0x007E));
        let cap_h = lopdf_info.and_then(|i| i.cap_height);
        updates.push((
            *b"OS/2",
            synthesize_minimal_os2_v4(&head_bytes, &hhea_bytes, meta, cap_h, first_ch, last_ch),
        ));
    }

    let out = if updates.is_empty() {
        sfnt
    } else {
        inject_tables_into_sfnt(&sfnt, updates).ok()?
    };

    // Final validation gate: ensure all OTS-required tables exist and sample text resolves
    let out_rf = RawFace::parse(&out, 0).ok()?;
    for req_tag in [b"OS/2", b"name", b"post", b"cmap"] {
        if out_rf.table(Tag::from_bytes(req_tag)).is_none() {
            return None;
        }
    }
    let out_face = Face::parse(&out, 0).ok()?;
    if out_face.number_of_glyphs() == 0 {
        return None;
    }
    if !has_valid_unicode_cmap_for_sample(&out_face, &sample_chars) {
        return None;
    }
    Some(out)
}

pub(crate) fn repair_embedded_pdf_font_for_webview(
    source: &DocSource,
    page_index: usize,
    meta: &WorkerFlatEmbeddedFontMeta,
    raw_bytes: &[u8],
) -> Option<Vec<u8>> {
    let (sfnt, _is_cff_otf) = extract_sfnt_if_supported(raw_bytes)?;
    let rf = RawFace::parse(&sfnt, 0).ok()?;
    let needs_os2 = rf
        .table(Tag::from_bytes(b"OS/2"))
        .is_none_or(|b| b.len() < 78);
    let sample_chars = collect_unique_non_ws_chars(&meta.sample_text);
    let cmap_ok = Face::parse(&sfnt, 0)
        .ok()
        .is_some_and(|face| has_valid_unicode_cmap_for_sample(&face, &sample_chars));

    // Only parse the full PDF with lopdf when cmap needs reconstruction or OS/2 wants /CapHeight
    let lopdf_info = if !cmap_ok || needs_os2 {
        inspect_lopdf_page_font(source, page_index, &meta.raw_font_name, &meta.font_name)
    } else {
        None
    };

    repair_embedded_sfnt_bytes(&sfnt, meta, lopdf_info.as_ref())
}

#[tauri::command]
pub async fn desktop_flat_edit_extract_embedded_font(
    state: State<'_, RenderEngineState>,
    doc_key: String,
    page_index: usize,
    object_path: Vec<usize>,
) -> Result<tauri::ipc::Response, String> {
    let page_idx_u32 = u32::try_from(page_index)
        .map_err(|_| format!("Page index {page_index} exceeds u32 range"))?;
    let (source, revision) = state.get_doc_source_and_revision(&doc_key)?;

    let req = WorkerRequest::FlatEditExtractEmbeddedFont {
        doc_key: doc_key.clone(),
        revision,
        page_index: page_idx_u32,
        object_path,
    };
    let rx = state.enqueue_query(doc_key, revision, 0, req)?;
    let raw_payload = rx
        .await
        .map_err(|_| "Worker dropped FlatEditExtractEmbeddedFont channel".to_string())??;
    let Some((meta, raw_slice)) = unpack_worker_embedded_font_payload(&raw_payload)? else {
        return Ok(tauri::ipc::Response::new(Vec::new()));
    };
    let raw_bytes = raw_slice.to_vec();

    let repaired = tauri::async_runtime::spawn_blocking(move || {
        repair_embedded_pdf_font_for_webview(&source, page_index, &meta, &raw_bytes)
    })
    .await
    .map_err(|e| format!("Embedded font repair task failed: {e}"))?;

    Ok(tauri::ipc::Response::new(repaired.unwrap_or_default()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_entry(family: &str, ps: &str, weight: u16, italic: bool, mono: bool, serif: bool) -> SystemFontEntry {
        SystemFontEntry {
            id: format!("test_{ps}"),
            family: family.to_string(),
            display_name: family.to_string(),
            post_script_name: ps.to_string(),
            weight,
            italic,
            stretch: "Normal".to_string(),
            is_monospace: mono,
            is_serif: serif,
            source: "system".to_string(),
            face_index: 0,
        }
    }

    #[test]
    fn font_name_normalization_and_alias_scoring() {
        let arial_reg = mk_entry("Arial", "ArialMT", 400, false, false, false);
        let arial_bold = mk_entry("Arial", "Arial-BoldMT", 700, false, false, false);
        let times_reg = mk_entry("Times New Roman", "TimesNewRomanPSMT", 400, false, false, true);
        let courier_ital = mk_entry("Courier New", "CourierNewPS-ItalicMT", 400, true, true, true);

        // Helvetica-Bold -> Arial Bold
        let t_hb = parse_target_font_style("Helvetica-Bold", "", 0, 700, 0);
        assert_eq!(t_hb.base_family, "helvetica");
        assert_eq!(t_hb.weight, 700);
        assert!(!t_hb.italic);
        let s_ab = score_fallback_candidate(&t_hb, None, &arial_bold, None);
        let s_ar = score_fallback_candidate(&t_hb, None, &arial_reg, None);
        let s_tm = score_fallback_candidate(&t_hb, None, &times_reg, None);
        assert!(s_ab > s_ar && s_ar > s_tm, "scores: ab={s_ab}, ar={s_ar}, tm={s_tm}");

        // ABCDEF+TimesNewRomanPSMT -> Times New Roman regular serif
        let t_tm = parse_target_font_style("ABCDEF+TimesNewRomanPSMT", "", 2, 400, 0);
        assert_eq!(t_tm.base_family, "timesnewroman");
        assert!(t_tm.is_serif);
        let s_t_tm = score_fallback_candidate(&t_tm, None, &times_reg, None);
        let s_t_ar = score_fallback_candidate(&t_tm, None, &arial_reg, None);
        assert!(s_t_tm > s_t_ar, "scores: tm={s_t_tm}, ar={s_t_ar}");

        // Courier-Oblique -> Courier New italic monospace
        let t_co = parse_target_font_style("Courier-Oblique", "", 1 | 64, 400, -12);
        assert!(t_co.is_monospace);
        assert!(t_co.italic);
        let s_c_co = score_fallback_candidate(&t_co, None, &courier_ital, None);
        let s_c_ar = score_fallback_candidate(&t_co, None, &arial_reg, None);
        assert!(s_c_co > s_c_ar, "scores: co={s_c_co}, ar={s_c_ar}");
    }

    #[test]
    fn tounicode_cmap_parser_handles_bfchar_and_bfrange() {
        let cmap = br#"
/CIDInit /ProcSet findresource begin
begincmap
2 beginbfchar
<0003> <0020>
<0024> <0041>
endbfchar
2 beginbfrange
<0025> <0027> <0042>
<0030> <0031> [<0030> <0035>]
endbfrange
endcmap
"#;
        let chars = parse_to_unicode_cmap_chars(cmap);
        for ch in [' ', 'A', 'B', 'C', 'D', '0', '5'] {
            assert!(chars.contains(&ch), "Expected '{ch}' in parsed CMap");
        }
        assert!(!chars.contains(&'Z'));
        assert!(!chars.contains(&'9'));
    }

    #[test]
    fn custom_font_validation_rejects_corrupt_bytes() {
        assert!(validate_font_bytes(&[]).is_err());
        assert!(validate_font_bytes(b"not a font file at all").is_err());
        assert!(validate_font_bytes(&[0x00, 0x01, 0x00, 0x00, 0x00, 0x10]).is_err());
    }

    #[test]
    fn subset_font_for_text_shrinks_arial_and_preserves_requested_glyphs() {
        let arial_path = Path::new(r"C:\Windows\Fonts\arial.ttf");
        if !arial_path.is_file() {
            return;
        }
        let orig = std::fs::read(arial_path).expect("read arial.ttf");
        let sample = "Hello World! 12345 — €";
        let subset = subset_font_for_text(&orig, 0, sample).expect("subset arial.ttf");

        assert!(
            subset.len() < orig.len() / 5,
            "Expected dramatic reduction: subset={} orig={}",
            subset.len(),
            orig.len()
        );

        let face = Face::parse(&subset, 0).expect("parse subset SFNT");
        for ch in sample.chars() {
            let gid = face.glyph_index(ch);
            assert!(
                gid.is_some_and(|g| g.0 != 0),
                "Expected requested char '{ch}' (U+{:04X}) in subset cmap, got {gid:?}",
                ch as u32
            );
        }
        assert!(
            face.glyph_index('Z').is_none(),
            "Unrequested char 'Z' should not appear in subset cmap"
        );
    }

    #[test]
    fn standard_14_canonical_mapping_and_omitted_encoding_coverage() {
        assert_eq!(canonical_standard_14_name("Helvetica", None, None), Some("Helvetica"));
        assert_eq!(
            canonical_standard_14_name("BCDFEE+Helvetica", None, None),
            Some("Helvetica")
        );
        assert_eq!(
            canonical_standard_14_name("Helvetica", Some(true), None),
            Some("Helvetica-Bold")
        );
        assert_eq!(
            canonical_standard_14_name("Times-Roman", None, Some(true)),
            Some("Times-Italic")
        );
        assert_eq!(
            canonical_standard_14_name("Courier", Some(true), Some(true)),
            Some("Courier-BoldOblique")
        );
        assert_eq!(canonical_standard_14_name("ArialMT", None, None), Some("Helvetica"));
        assert_eq!(canonical_standard_14_name("FiraCode", None, None), None);

        let meta = WorkerFlatFontInspection {
            raw_font_name: "Helvetica".to_string(),
            font_name: "Helvetica".to_string(),
            family_name: "Helvetica".to_string(),
            is_embedded: true,
            flags: 0,
            weight: 400,
            italic_angle: 0,
            ascent: 0.75,
            descent: -0.25,
            font_size_pt: 12.0,
            pdfium_avg_char_width: Some(0.5),
            existing_text: String::new(),
        };
        let lopdf_info = LopdfFontDictInfo {
            subtype: "Type1".to_string(),
            base_encoding: None,
            has_differences: false,
            difference_names: HashSet::new(),
            first_char: None,
            last_char: None,
            has_to_unicode: false,
            to_unicode_chars: HashSet::new(),
            cap_height: None,
            ..Default::default()
        };
        let ok_chars = collect_unique_non_ws_chars("Hello 123");
        let missing_ok = evaluate_embedded_font_coverage(&meta, Some(&lopdf_info), &[], &ok_chars);
        assert!(missing_ok.is_empty(), "Expected WinAnsi chars covered, got {missing_ok:?}");

        let cjk_chars = collect_unique_non_ws_chars("Hello 漢");
        let missing_cjk = evaluate_embedded_font_coverage(&meta, Some(&lopdf_info), &[], &cjk_chars);
        assert_eq!(missing_cjk, vec!["漢".to_string()]);
    }

    #[test]
    fn posix_path_inside_dir_and_cross_platform_aliases() {
        assert!(is_path_inside_dir_posix(
            Path::new("/home/user/.local/share/hezpdf/custom-fonts/foo.ttf"),
            Path::new("/home/user/.local/share/hezpdf/custom-fonts")
        ));
        assert!(!is_path_inside_dir_posix(
            Path::new("/home/user/.local/share/hezpdf/other/foo.ttf"),
            Path::new("/home/user/.local/share/hezpdf/custom-fonts")
        ));

        let helv_aliases = pdf_font_alias_families("helvetica");
        for expected in ["helvetica", "arial", "liberationsans", "dejavusans"] {
            assert!(
                helv_aliases.contains(&expected),
                "Expected '{expected}' in helvetica aliases: {helv_aliases:?}"
            );
        }

        let target = parse_target_font_style("Helvetica", "", 0, 400, 0);
        let linux_lib_sans = mk_entry("Liberation Sans", "LiberationSans", 400, false, false, false);
        let mac_helv = mk_entry("Helvetica", "Helvetica", 400, false, false, false);
        let unrelated_serif = mk_entry("Baskerville", "Baskerville", 400, false, false, true);

        let s_lib = score_fallback_candidate(&target, None, &linux_lib_sans, None);
        let s_mac = score_fallback_candidate(&target, None, &mac_helv, None);
        let s_ser = score_fallback_candidate(&target, None, &unrelated_serif, None);
        assert!(s_mac > s_lib && s_lib > s_ser, "scores: mac={s_mac}, lib={s_lib}, ser={s_ser}");
    }

    #[test]
    fn stretch_aware_matching_and_deterministic_ranking() {
        assert_eq!(build_display_name("Arial", "ArialMT", Stretch::Normal), "Arial");
        assert_eq!(
            build_display_name("Arial", "ArialNarrow", Stretch::Condensed),
            "Arial Narrow"
        );
        assert_eq!(
            build_display_name("Arial", "ArialCondensed", Stretch::Condensed),
            "Arial Condensed"
        );

        let t_narrow = parse_target_font_style("ArialNarrow", "", 0, 400, 0);
        assert_eq!(t_narrow.base_family, "arial");
        assert_eq!(t_narrow.desired_stretch, Stretch::Condensed);

        let t_narrow_bold = parse_target_font_style("ArialNarrow-Bold", "", 0, 700, 0);
        assert_eq!(t_narrow_bold.base_family, "arial");
        assert_eq!(t_narrow_bold.weight, 700);
        assert_eq!(t_narrow_bold.desired_stretch, Stretch::Condensed);

        let t_helv = parse_target_font_style("Helvetica", "", 0, 400, 0);
        assert_eq!(t_helv.base_family, "helvetica");
        assert_eq!(t_helv.desired_stretch, Stretch::Normal);

        let arial_normal = mk_entry("Arial", "ArialMT", 400, false, false, false);
        let mut arial_narrow = mk_entry("Arial", "ArialNarrow", 400, false, false, false);
        arial_narrow.stretch = "Condensed".to_string();
        arial_narrow.display_name = "Arial Narrow".to_string();

        let s_helv_norm = score_fallback_candidate(&t_helv, None, &arial_normal, None);
        let s_helv_narrow = score_fallback_candidate(&t_helv, None, &arial_narrow, None);
        assert!(
            s_helv_norm > s_helv_narrow,
            "Helvetica should prefer Arial Normal ({s_helv_norm}) over Arial Narrow ({s_helv_narrow})"
        );

        let s_narrow_narrow = score_fallback_candidate(&t_narrow, None, &arial_narrow, None);
        let s_narrow_norm = score_fallback_candidate(&t_narrow, None, &arial_normal, None);
        assert!(
            s_narrow_narrow > s_narrow_norm,
            "ArialNarrow should prefer Arial Narrow ({s_narrow_narrow}) over Arial Normal ({s_narrow_norm})"
        );

        let mut faces_by_id = HashMap::new();
        faces_by_id.insert(
            arial_narrow.id.clone(),
            CachedFontRecord {
                fontdb_id: fontdb::ID::dummy(),
                entry: arial_narrow.clone(),
                stretch: Stretch::Condensed,
                file_path: None,
                avg_char_width: None,
            },
        );
        faces_by_id.insert(
            arial_normal.id.clone(),
            CachedFontRecord {
                fontdb_id: fontdb::ID::dummy(),
                entry: arial_normal.clone(),
                stretch: Stretch::Normal,
                file_path: None,
                avg_char_width: None,
            },
        );
        let synth = FlatFontRegistry {
            db: Database::new(),
            initialized_system: true,
            loaded_custom_dir: None,
            faces_by_id,
            sorted_entries: vec![arial_normal.clone(), arial_narrow.clone()],
        };

        assert_eq!(
            resolve_styled_variant_font_id(&synth, &t_helv, Some(false), Some(false), &[]),
            Some(arial_normal.id.clone())
        );
        assert_eq!(
            resolve_styled_variant_font_id(&synth, &t_narrow, Some(false), Some(false), &[]),
            Some(arial_narrow.id.clone())
        );

        let t_arial = parse_target_font_style("ArialMT", "Arial", 0, 400, 0);
        let (exact_arial, closest_arial) =
            find_exact_and_closest_matches(&synth, &t_arial, None, &[]);
        assert_eq!(exact_arial.map(|e| e.id), Some(arial_normal.id.clone()));
        assert!(closest_arial.iter().any(|e| e.id == arial_normal.id));
        assert!(closest_arial.iter().any(|e| e.id == arial_narrow.id));

        let (exact_narrow, closest_narrow) =
            find_exact_and_closest_matches(&synth, &t_narrow, None, &[]);
        assert_eq!(exact_narrow.map(|e| e.id), Some(arial_narrow.id.clone()));
        assert!(closest_narrow.iter().any(|e| e.id == arial_normal.id));
        assert!(closest_narrow.iter().any(|e| e.id == arial_narrow.id));
    }

    #[test]
    fn unchanged_bold_italic_on_standard_14_helvetica_preserves_original_or_std14() {
        let regular_meta = WorkerFlatFontInspection {
            raw_font_name: "Helvetica".to_string(),
            font_name: "Helvetica".to_string(),
            family_name: "Helvetica".to_string(),
            is_embedded: false,
            flags: 0,
            weight: 400,
            italic_angle: 0,
            ascent: 0.75,
            descent: -0.25,
            font_size_pt: 12.0,
            pdfium_avg_char_width: Some(0.5),
            existing_text: String::new(),
        };
        assert_eq!(infer_source_bold_italic(&regular_meta), (false, false));

        let bold_meta = WorkerFlatFontInspection {
            raw_font_name: "Helvetica-Bold".to_string(),
            font_name: "Helvetica-Bold".to_string(),
            family_name: "Helvetica".to_string(),
            is_embedded: false,
            flags: 1 << 18,
            weight: 700,
            italic_angle: 0,
            ascent: 0.75,
            descent: -0.25,
            font_size_pt: 12.0,
            pdfium_avg_char_width: Some(0.5),
            existing_text: String::new(),
        };
        assert_eq!(infer_source_bold_italic(&bold_meta), (true, false));

        let empty_src = DocSource::InlineBytes(std::sync::Arc::new(Vec::new()));
        let plan = plan_text_edit_fonts(
            &empty_src,
            0,
            &regular_meta,
            &[],
            None,
            "Hello World",
            "Hello World",
            None,
            Some(false),
            Some(false),
            true,
        )
        .expect("plan should preserve Standard 14 Helvetica");

        assert!(plan.can_edit_in_place);
        assert!(plan.subset_font_bytes.is_empty());
        assert_eq!(plan.standard_font_fallback.as_deref(), Some("Helvetica"));
    }

    #[test]
    fn winansi_byte_mapping_and_first_last_char_coverage() {
        assert_eq!(winansi_byte_for_char('’'), Some(0x92));
        assert_eq!(winansi_byte_for_char('‘'), Some(0x91));
        assert_eq!(winansi_byte_for_char('“'), Some(0x93));
        assert_eq!(winansi_byte_for_char('”'), Some(0x94));
        assert_eq!(winansi_byte_for_char('–'), Some(0x96));
        assert_eq!(winansi_byte_for_char('—'), Some(0x97));
        assert_eq!(winansi_byte_for_char('…'), Some(0x85));
        assert_eq!(winansi_byte_for_char('€'), Some(0x80));
        assert_eq!(winansi_byte_for_char('A'), Some(0x41));
        assert_eq!(winansi_byte_for_char('漢'), None);

        let meta = WorkerFlatFontInspection {
            raw_font_name: "Helvetica".to_string(),
            font_name: "Helvetica".to_string(),
            family_name: "Helvetica".to_string(),
            is_embedded: true,
            flags: 0,
            weight: 400,
            italic_angle: 0,
            ascent: 0.75,
            descent: -0.25,
            font_size_pt: 12.0,
            pdfium_avg_char_width: Some(0.5),
            existing_text: String::new(),
        };
        let winansi_full = LopdfFontDictInfo {
            subtype: "Type1".to_string(),
            base_encoding: Some("WinAnsiEncoding".to_string()),
            has_differences: false,
            difference_names: HashSet::new(),
            first_char: Some(32),
            last_char: Some(255),
            has_to_unicode: false,
            to_unicode_chars: HashSet::new(),
            cap_height: None,
            ..Default::default()
        };
        let punct_chars = collect_unique_non_ws_chars("Morgan’s “quote” — test");
        let missing = evaluate_embedded_font_coverage(&meta, Some(&winansi_full), &[], &punct_chars);
        assert!(
            missing.is_empty(),
            "Expected Windows-1252 punctuation inside 32..=255, got missing: {missing:?}"
        );

        let ascii_only = LopdfFontDictInfo {
            last_char: Some(127),
            ..winansi_full
        };
        let missing_curly =
            evaluate_embedded_font_coverage(&meta, Some(&ascii_only), &[], &collect_unique_non_ws_chars("Morgan’s"));
        assert_eq!(missing_curly, vec!["’".to_string()]);

        let winansi_with_cjk = LopdfFontDictInfo {
            subtype: "Type1".to_string(),
            base_encoding: Some("WinAnsiEncoding".to_string()),
            has_differences: false,
            difference_names: HashSet::new(),
            first_char: Some(32),
            last_char: Some(255),
            has_to_unicode: false,
            to_unicode_chars: HashSet::new(),
            cap_height: None,
            ..Default::default()
        };
        let missing_cjk = evaluate_embedded_font_coverage(
            &meta,
            Some(&winansi_with_cjk),
            &[],
            &collect_unique_non_ws_chars("Morgan’s 漢"),
        );
        assert_eq!(missing_cjk, vec!["漢".to_string()]);
    }

    #[test]
    fn annotation_font_resolution_is_deterministic_and_handles_font_id_variants() {
        let arial_reg = mk_entry("Arial", "ArialMT", 400, false, false, false);
        let arial_bold = mk_entry("Arial", "Arial-BoldMT", 700, false, false, false);
        let arial_italic = mk_entry("Arial", "Arial-ItalicMT", 400, true, false, false);
        let arial_bi = mk_entry("Arial", "Arial-BoldItalicMT", 700, true, false, false);
        let mut arial_narrow = mk_entry("Arial", "ArialNarrow", 400, false, false, false);
        arial_narrow.stretch = "Condensed".to_string();
        arial_narrow.display_name = "Arial Narrow".to_string();
        let mut arial_narrow_bold = mk_entry("Arial", "ArialNarrow-Bold", 700, false, false, false);
        arial_narrow_bold.stretch = "Condensed".to_string();
        arial_narrow_bold.display_name = "Arial Narrow".to_string();

        let entries = [
            arial_narrow.clone(),
            arial_narrow_bold.clone(),
            arial_reg.clone(),
            arial_bold.clone(),
            arial_italic.clone(),
            arial_bi.clone(),
        ];
        let mut faces_by_id = HashMap::new();
        for e in &entries {
            let stretch = parse_stretch_str(&e.stretch);
            faces_by_id.insert(
                e.id.clone(),
                CachedFontRecord {
                    fontdb_id: fontdb::ID::dummy(),
                    entry: e.clone(),
                    stretch,
                    file_path: None,
                    avg_char_width: None,
                },
            );
        }
        let synth = FlatFontRegistry {
            db: Database::new(),
            initialized_system: true,
            loaded_custom_dir: None,
            faces_by_id,
            sorted_entries: entries.to_vec(),
        };

        // Prefers Normal stretch for generic/unqualified Arial requests
        assert_eq!(
            resolve_annotation_font_record(&synth, "Arial", None, false, false)
                .map(|r| r.entry.id.as_str()),
            Some(arial_reg.id.as_str())
        );
        assert_eq!(
            resolve_annotation_font_record(&synth, "Helvetica, Arial, sans-serif", None, true, true)
                .map(|r| r.entry.id.as_str()),
            Some(arial_bi.id.as_str())
        );
        // Honors Narrow/Condensed when explicitly requested
        assert_eq!(
            resolve_annotation_font_record(&synth, "Arial Narrow", None, true, false)
                .map(|r| r.entry.id.as_str()),
            Some(arial_narrow_bold.id.as_str())
        );
        // Uses font_id base stretch when toggling bold/italic
        assert_eq!(
            resolve_annotation_font_record(&synth, "Arial", Some(&arial_reg.id), false, true)
                .map(|r| r.entry.id.as_str()),
            Some(arial_italic.id.as_str())
        );
        assert_eq!(
            resolve_annotation_font_record(&synth, "Arial", Some(&arial_narrow.id), true, false)
                .map(|r| r.entry.id.as_str()),
            Some(arial_narrow_bold.id.as_str())
        );
    }

    #[test]
    fn resolve_annotation_font_subset_reports_missing_chars_and_keeps_fontkit_tables() {
        let arial_path = Path::new(r"C:\Windows\Fonts\arial.ttf");
        if !arial_path.is_file() {
            return;
        }
        let mut db = Database::new();
        db.load_font_file(arial_path).expect("load arial.ttf");
        let mut reg = FlatFontRegistry {
            db,
            initialized_system: true,
            loaded_custom_dir: None,
            faces_by_id: HashMap::new(),
            sorted_entries: Vec::new(),
        };
        reg.rebuild_index();

        let partial_req = AnnotationFontSubsetRequest {
            family: "Arial".to_string(),
            font_id: None,
            bold: false,
            italic: false,
            text: "Hello 漢 World 😀!".to_string(),
            allow_partial: Some(true),
        };
        let res = resolve_annotation_font_subset_in_registry(&reg, &partial_req)
            .expect("allow_partial=true should succeed");
        assert!(res.is_subset, "Expected Arial TrueType subset");
        assert!(
            res.missing_chars.contains(&"漢".to_string()),
            "Expected CJK char in missing_chars: {:?}",
            res.missing_chars
        );
        assert!(
            res.missing_chars.contains(&"😀".to_string()),
            "Expected emoji in missing_chars: {:?}",
            res.missing_chars
        );
        assert_eq!(res.resolved_family, "Arial");
        assert!(!res.resolved_font_id.is_empty());
        assert!(!res.post_script_name.is_empty());

        let rf = RawFace::parse(&res.font_bytes, 0).expect("parse subset RawFace");
        for required_tag in [
            b"head", b"hhea", b"OS/2", b"name", b"post", b"cmap", b"hmtx",
        ] {
            assert!(
                rf.table(Tag::from_bytes(required_tag)).is_some(),
                "Expected table {:?} in subset SFNT for fontkit/pdf-lib",
                std::str::from_utf8(required_tag).unwrap()
            );
        }

        let face = Face::parse(&res.font_bytes, 0).expect("parse subset Face");
        for ch in ['H', 'e', 'l', 'o', 'W', 'r', 'd', '!'] {
            assert!(
                face.glyph_index(ch).is_some_and(|g| g.0 != 0),
                "Expected supported char '{ch}' in subset cmap"
            );
        }

        // allow_partial=false must return Err when unsupported chars are present
        let strict_req = AnnotationFontSubsetRequest {
            allow_partial: Some(false),
            ..partial_req
        };
        assert!(
            resolve_annotation_font_subset_in_registry(&reg, &strict_req).is_err(),
            "Expected Err when allow_partial=false and glyphs are missing"
        );
    }

    #[test]
    fn times_new_roman_and_nimbus_roman_not_over_stripped() {
        for raw in [
            "Times New Roman",
            "TimesNewRoman",
            "TimesNewRoman-Bold",
            "TimesNewRoman,Bold",
        ] {
            let parsed = parse_target_font_style(raw, "", 2, 400, 0);
            assert_eq!(
                parsed.base_family, "timesnewroman",
                "Expected '{raw}' to keep base_family 'timesnewroman', got '{}'",
                parsed.base_family
            );
        }

        let nimbus = parse_target_font_style("NimbusRoman", "", 2, 400, 0);
        assert_eq!(nimbus.base_family, "nimbusroman");

        let times_reg = mk_entry("Times New Roman", "TimesNewRomanPSMT", 400, false, false, true);
        let georgia_reg = mk_entry("Georgia", "Georgia", 400, false, false, true);
        let mut faces_by_id = HashMap::new();
        for e in [&times_reg, &georgia_reg] {
            faces_by_id.insert(
                e.id.clone(),
                CachedFontRecord {
                    fontdb_id: fontdb::ID::dummy(),
                    entry: e.clone(),
                    stretch: Stretch::Normal,
                    file_path: None,
                    avg_char_width: None,
                },
            );
        }
        let synth = FlatFontRegistry {
            db: Database::new(),
            initialized_system: true,
            loaded_custom_dir: None,
            faces_by_id,
            sorted_entries: vec![georgia_reg.clone(), times_reg.clone()],
        };
        assert_eq!(
            resolve_annotation_font_record(&synth, "Times New Roman, Georgia, serif", None, false, false)
                .map(|r| r.entry.id.as_str()),
            Some(times_reg.id.as_str())
        );
    }

    #[test]
    fn weight_400_with_bold_name_preserves_original_font() {
        assert_eq!(
            crate::pdfium_worker::classify_font_bold_italic("Arial-BoldMT", 0, 400, 0),
            (true, false)
        );
        let semi_style = parse_target_font_style("Custom-Semi-Bold", "Custom", 0, 400, 0);
        assert_eq!(semi_style.weight, 600);
        assert!(!semi_style.italic);

        let bold_400_meta = WorkerFlatFontInspection {
            raw_font_name: "Helvetica-Bold".to_string(),
            font_name: "Helvetica-Bold".to_string(),
            family_name: "Helvetica".to_string(),
            is_embedded: false,
            flags: 0,
            weight: 400,
            italic_angle: 0,
            ascent: 0.75,
            descent: -0.25,
            font_size_pt: 12.0,
            pdfium_avg_char_width: Some(0.5),
            existing_text: String::new(),
        };
        assert_eq!(infer_source_bold_italic(&bold_400_meta), (true, false));

        let empty_src = DocSource::InlineBytes(std::sync::Arc::new(Vec::new()));
        let plan = plan_text_edit_fonts(
            &empty_src,
            0,
            &bold_400_meta,
            &[],
            None,
            "Bold Heading",
            "Bold Heading",
            None,
            Some(true),
            Some(false),
            true,
        )
        .expect("plan should preserve Helvetica-Bold when weight=400");
        assert!(plan.can_edit_in_place);
        assert_eq!(plan.standard_font_fallback.as_deref(), Some("Helvetica-Bold"));
    }

    #[test]
    fn stretch_bearing_family_name_matches_condensed_over_regular() {
        let roboto_reg = mk_entry("Roboto", "Roboto-Regular", 400, false, false, false);
        let mut roboto_cond = mk_entry("Roboto Condensed", "RobotoCondensed-Regular", 400, false, false, false);
        roboto_cond.stretch = "Condensed".to_string();
        let mut roboto_cond_bold = mk_entry("Roboto Condensed", "RobotoCondensed-Bold", 700, false, false, false);
        roboto_cond_bold.stretch = "Condensed".to_string();

        let entries = [roboto_reg.clone(), roboto_cond.clone(), roboto_cond_bold.clone()];
        let mut faces_by_id = HashMap::new();
        for e in &entries {
            faces_by_id.insert(
                e.id.clone(),
                CachedFontRecord {
                    fontdb_id: fontdb::ID::dummy(),
                    entry: e.clone(),
                    stretch: parse_stretch_str(&e.stretch),
                    file_path: None,
                    avg_char_width: None,
                },
            );
        }
        let synth = FlatFontRegistry {
            db: Database::new(),
            initialized_system: true,
            loaded_custom_dir: None,
            faces_by_id,
            sorted_entries: entries.to_vec(),
        };

        let target_cond = parse_target_font_style("RobotoCondensed", "Roboto Condensed", 0, 400, 0);
        let (exact_cond, _) = find_exact_and_closest_matches(&synth, &target_cond, None, &[]);
        assert_eq!(exact_cond.map(|e| e.id), Some(roboto_cond.id.clone()));

        let target_reg = parse_target_font_style("Roboto-Regular", "Roboto", 0, 400, 0);
        let (exact_reg, _) = find_exact_and_closest_matches(&synth, &target_reg, None, &[]);
        assert_eq!(exact_reg.map(|e| e.id), Some(roboto_reg.id.clone()));

        assert_eq!(
            resolve_styled_variant_font_id(&synth, &target_cond, Some(true), Some(false), &[]),
            Some(roboto_cond_bold.id.clone())
        );
        assert_eq!(
            resolve_annotation_font_record(&synth, "Roboto Condensed", None, false, false)
                .map(|r| r.entry.id.as_str()),
            Some(roboto_cond.id.as_str())
        );
        assert_eq!(
            resolve_annotation_font_record(&synth, "Roboto Condensed", None, true, false)
                .map(|r| r.entry.id.as_str()),
            Some(roboto_cond_bold.id.as_str())
        );
        assert_eq!(
            resolve_annotation_font_record(&synth, "Roboto", None, false, false)
                .map(|r| r.entry.id.as_str()),
            Some(roboto_reg.id.as_str())
        );
    }

    #[test]
    fn non_ascii_cmap_hex_token_returns_none_without_panicking() {
        assert_eq!(decode_hex_token_to_bytes("€€"), None);
        assert_eq!(decode_hex_token_to_bytes("ééé"), None);
        let parsed = parse_to_unicode_cmap_chars(b"beginbfchar <0001> <\xFF\xFF> endbfchar");
        assert!(parsed.is_empty());
    }

    #[test]
    fn selection_scope_subsetting_includes_out_of_selection_missing_chars() {
        use lopdf::{dictionary, Stream};

        let arial_path = Path::new(r"C:\Windows\Fonts\arial.ttf");
        if !arial_path.is_file() {
            return;
        }
        let arial_id = {
            let mut guard = get_registry_mutex().lock().expect("registry lock");
            guard.ensure_initialized(None);
            guard
                .sorted_entries
                .iter()
                .find(|e| e.family.eq_ignore_ascii_case("Arial") && e.weight == 400 && !e.italic)
                .map(|e| e.id.clone())
        };
        let Some(arial_id) = arial_id else {
            return;
        };

        // Build a synthetic PDF with an embedded Type1 Helvetica font limited to ASCII 32..=127
        // so '€' (0x80 in WinAnsi) is missing from the original font.
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let f1_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
            "Encoding" => "WinAnsiEncoding",
            "FirstChar" => 32,
            "LastChar" => 127,
        });
        let content_id = doc.add_object(Stream::new(
            Dictionary::new(),
            b"BT 1 0 0 1 10 700 Tm /F1 12 Tf (Hello) Tj ET\n".to_vec(),
        ));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "Font" => dictionary! {
                    "F1" => f1_id,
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

        let meta = WorkerFlatFontInspection {
            raw_font_name: "Helvetica".to_string(),
            font_name: "Helvetica".to_string(),
            family_name: "Helvetica".to_string(),
            is_embedded: true,
            flags: 0,
            weight: 400,
            italic_angle: 0,
            ascent: 0.75,
            descent: -0.25,
            font_size_pt: 12.0,
            pdfium_avg_char_width: Some(0.5),
            existing_text: String::new(),
        };
        let src = DocSource::InlineBytes(std::sync::Arc::new(pdf_bytes));

        // replacement_chars_text covers only the selection ("Hello"), omitting out-of-selection '€'
        let plan = plan_text_edit_fonts(
            &src,
            0,
            &meta,
            &[],
            None,
            "Hello € World",
            "Hello",
            Some(&arial_id),
            None,
            None,
            false,
        )
        .expect("plan should succeed and include out-of-selection missing char");

        assert!(plan.covered_in_original.contains(&'H'));
        assert!(!plan.covered_in_original.contains(&'€'));

        let face = Face::parse(&plan.subset_font_bytes, 0).expect("parse subset font");
        for ch in ['H', 'e', 'l', 'o', '€'] {
            assert!(
                face.glyph_index(ch).is_some_and(|g| g.0 != 0),
                "Expected '{ch}' (U+{:04X}) in selection-scope subset cmap",
                ch as u32
            );
        }
    }

    #[test]
    fn evaluate_embedded_font_coverage_distinguishes_macroman_standard_and_winansi() {
        let meta = WorkerFlatFontInspection {
            raw_font_name: "CustomType1".to_string(),
            font_name: "CustomType1".to_string(),
            family_name: "CustomType1".to_string(),
            is_embedded: true,
            flags: 0,
            weight: 400,
            italic_angle: 0,
            ascent: 0.75,
            descent: -0.25,
            font_size_pt: 12.0,
            pdfium_avg_char_width: Some(0.5),
            existing_text: String::new(),
        };
        let required = collect_unique_non_ws_chars("A€");

        let make_info = |enc: &str| LopdfFontDictInfo {
            subtype: "Type1".to_string(),
            base_encoding: Some(enc.to_string()),
            has_differences: false,
            difference_names: HashSet::new(),
            first_char: Some(32),
            last_char: Some(255),
            has_to_unicode: false,
            to_unicode_chars: HashSet::new(),
            cap_height: None,
            ..Default::default()
        };

        let winansi_missing =
            evaluate_embedded_font_coverage(&meta, Some(&make_info("WinAnsiEncoding")), &[], &required);
        assert!(
            winansi_missing.is_empty(),
            "WinAnsiEncoding should accept 'A' and '€', got {winansi_missing:?}"
        );

        let macroman_missing =
            evaluate_embedded_font_coverage(&meta, Some(&make_info("MacRomanEncoding")), &[], &required);
        assert_eq!(
            macroman_missing,
            vec!["€".to_string()],
            "MacRomanEncoding should accept ASCII 'A' and reject '€'"
        );

        let standard_missing =
            evaluate_embedded_font_coverage(&meta, Some(&make_info("StandardEncoding")), &[], &required);
        assert_eq!(
            standard_missing,
            vec!["€".to_string()],
            "StandardEncoding should accept ASCII 'A' and reject '€'"
        );
    }

    #[test]
    fn build_cmap_format4_skips_ffff_and_errors_on_u16_overflow() {
        let buf = build_cmap_format4(&[(0x0041, 1), (0xFFFF, 2)])
            .expect("small format 4 table should succeed");
        let seg_count_x2 = u16::from_be_bytes([buf[6], buf[7]]);
        assert_eq!(seg_count_x2, 4, "Expected exactly 2 segments (0x0041 and single 0xFFFF sentinel)");
        let end_0 = u16::from_be_bytes([buf[14], buf[15]]);
        let end_1 = u16::from_be_bytes([buf[16], buf[17]]);
        assert_eq!([end_0, end_1], [0x0041, 0xFFFF]);

        let many: Vec<(u16, u16)> = (0..8200u16).map(|i| (i * 2, i + 1)).collect();
        let err = build_cmap_format4(&many).expect_err("expected u16::MAX overflow error");
        assert!(err.contains("u16::MAX"), "unexpected error: {err}");
    }

    #[test]
    fn unified_tier1_exact_os_beats_custom_alias_and_std14_drops_to_tier2_for_unicode() {
        let mut db = Database::new();
        let arial_path = Path::new("C:\\Windows\\Fonts\\arialbd.ttf");
        if arial_path.exists() {
            let _ = db.load_font_file(arial_path);
        }
        // Build a synthetic registry containing an exact system Arial Bold face AND a custom alias Liberation Sans Bold.
        let mut arial_bold = mk_entry("Arial", "Arial-BoldMT", 700, false, false, false);
        arial_bold.source = "system".to_string();
        arial_bold.id = "sys-arial-bold".to_string();
        let mut custom_alias = mk_entry("Liberation Sans", "LiberationSans-Bold", 700, false, false, false);
        custom_alias.source = "custom".to_string();
        custom_alias.id = "custom-liberation-bold".to_string();
        let mut custom_lower_alias = mk_entry("DejaVu Sans", "DejaVuSans-Bold", 700, false, false, false);
        custom_lower_alias.source = "custom".to_string();
        custom_lower_alias.id = "custom-dejavu-bold".to_string();
        let mut sys_higher_alias = mk_entry("Liberation Sans", "LiberationSans-Bold", 700, false, false, false);
        sys_higher_alias.source = "system".to_string();
        sys_higher_alias.id = "sys-liberation-bold".to_string();

        let mut faces_by_id = HashMap::new();
        for e in [&arial_bold, &custom_alias] {
            faces_by_id.insert(
                e.id.clone(),
                CachedFontRecord {
                    fontdb_id: fontdb::ID::dummy(),
                    entry: e.clone(),
                    stretch: Stretch::Normal,
                    file_path: None,
                    avg_char_width: None,
                },
            );
        }
        let reg = FlatFontRegistry {
            db,
            initialized_system: true,
            loaded_custom_dir: None,
            faces_by_id,
            sorted_entries: vec![custom_alias.clone(), arial_bold.clone()],
        };

        // 1. Exact OS Arial Bold (Tier 1) must ALWAYS beat custom Liberation Sans Bold (Tier 2).
        let arial_meta = WorkerFlatFontInspection {
            raw_font_name: "ArialMT".to_string(),
            font_name: "ArialMT".to_string(),
            family_name: "Arial".to_string(),
            is_embedded: true,
            flags: 0,
            weight: 400,
            italic_angle: 0,
            ascent: 0.75,
            descent: -0.25,
            font_size_pt: 12.0,
            pdfium_avg_char_width: Some(0.5),
            existing_text: String::new(),
        };
        let arial_target = parse_target_font_style("ArialMT", "Arial", 0, 400, 0);
        assert_eq!(
            resolve_unified_tier1_tier2_font(
                &reg,
                &arial_meta,
                &arial_target,
                true,
                false,
                &[],
                true,
            ),
            Some(UnifiedFontChoice::RegistryFontId("sys-arial-bold".to_string())),
            "Tier 1 exact OS Arial Bold must beat Tier 2 custom alias"
        );

        // 2. Within Tier 2, higher alias rank (system Liberation Sans) must beat lower alias rank (custom DejaVu Sans).
        let mut t2_faces = HashMap::new();
        for e in [&custom_lower_alias, &sys_higher_alias] {
            t2_faces.insert(
                e.id.clone(),
                CachedFontRecord {
                    fontdb_id: fontdb::ID::dummy(),
                    entry: e.clone(),
                    stretch: Stretch::Normal,
                    file_path: None,
                    avg_char_width: None,
                },
            );
        }
        let t2_reg = FlatFontRegistry {
            db: Database::new(),
            initialized_system: true,
            loaded_custom_dir: None,
            faces_by_id: t2_faces,
            sorted_entries: vec![custom_lower_alias, sys_higher_alias],
        };
        assert_eq!(
            resolve_unified_tier1_tier2_font(
                &t2_reg,
                &arial_meta,
                &arial_target,
                true,
                false,
                &[],
                false,
            ),
            Some(UnifiedFontChoice::RegistryFontId("sys-liberation-bold".to_string())),
            "Closer Tier 2 alias rank must beat lower-rank custom alias"
        );

        // 3. Strict Standard 14 Helvetica -> Helvetica-Bold in Tier 1 for WinAnsi.
        let helv_meta = WorkerFlatFontInspection {
            raw_font_name: "Helvetica".to_string(),
            font_name: "Helvetica".to_string(),
            family_name: "Helvetica".to_string(),
            is_embedded: false,
            flags: 0,
            weight: 400,
            italic_angle: 0,
            ascent: 0.75,
            descent: -0.25,
            font_size_pt: 12.0,
            pdfium_avg_char_width: Some(0.5),
            existing_text: String::new(),
        };
        let helv_target = parse_target_font_style("Helvetica", "Helvetica", 0, 400, 0);
        assert_eq!(
            resolve_unified_tier1_tier2_font(
                &reg,
                &helv_meta,
                &helv_target,
                true,
                false,
                &[],
                true,
            ),
            Some(UnifiedFontChoice::Standard14("Helvetica-Bold".to_string()))
        );

        // 4. Plain can_edit_in_place typo fix produces EMPTY subset_font_bytes (no eager subsetting).
        let empty_src = DocSource::InlineBytes(std::sync::Arc::new(Vec::new()));
        let typo_plan = plan_text_edit_fonts(
            &empty_src,
            0,
            &helv_meta,
            &[],
            None,
            "Hello Worlds",
            "Hello Worlds",
            None,
            None,
            None,
            true,
        )
        .expect("typo fix plan");
        assert!(typo_plan.can_edit_in_place);
        assert!(
            typo_plan.subset_font_bytes.is_empty(),
            "In-place typo fix must NOT eagerly subset OS fonts"
        );
    }

    #[test]
    fn ots_repair_rebuilds_stripped_ttf_with_tounicode_and_identity_cid_map() {
        let arial_path = Path::new(r"C:\Windows\Fonts\arial.ttf");
        let raw_orig = if arial_path.is_file() {
            std::fs::read(arial_path).expect("read arial.ttf")
        } else {
            let mut db = Database::new();
            db.load_system_fonts();
            let mut found = None;
            for info in db.faces() {
                if let Some(bytes) = db.with_face_data(info.id, |b, idx| {
                    extract_single_face_sfnt(b, idx).ok()
                }).flatten() {
                    if bytes.len() >= 12 && bytes[0..4] == [0x00, 0x01, 0x00, 0x00] {
                        found = Some(bytes);
                        break;
                    }
                }
            }
            found.expect("system TrueType font")
        };

        let sample = "Hello 123";
        let orig_face = Face::parse(&raw_orig, 0).expect("parse original TTF");
        let mut expected_gids: Vec<(char, u16)> = Vec::new();
        let mut seen = HashSet::new();
        for ch in sample.chars() {
            if seen.insert(ch) {
                let gid = orig_face
                    .glyph_index(ch)
                    .expect("expected glyph in original TTF")
                    .0;
                assert!(gid > 0, "expected non-zero gid for '{ch}'");
                expected_gids.push((ch, gid));
            }
        }

        // Strip cmap, OS/2, name, and post from the SFNT
        assert!(raw_orig.len() >= 12);
        let sfnt_version = &raw_orig[0..4];
        let num_tables = u16::from_be_bytes([raw_orig[4], raw_orig[5]]) as usize;
        let mut tables: BTreeMap<[u8; 4], Vec<u8>> = BTreeMap::new();
        for i in 0..num_tables {
            let base = 12 + i * 16;
            let tag: [u8; 4] = raw_orig[base..base + 4].try_into().unwrap();
            if matches!(&tag, b"cmap" | b"OS/2" | b"name" | b"post") {
                continue;
            }
            let off = u32::from_be_bytes(raw_orig[base + 8..base + 12].try_into().unwrap()) as usize;
            let len = u32::from_be_bytes(raw_orig[base + 12..base + 16].try_into().unwrap()) as usize;
            tables.insert(tag, raw_orig[off..off + len].to_vec());
        }
        let stripped = rebuild_sfnt_from_tables(sfnt_version, tables).expect("rebuild stripped SFNT");
        let stripped_rf = RawFace::parse(&stripped, 0).expect("parse stripped RawFace");
        for missing_tag in [b"cmap", b"OS/2", b"name", b"post"] {
            assert!(
                stripped_rf.table(Tag::from_bytes(missing_tag)).is_none(),
                "Expected table {:?} to be stripped",
                std::str::from_utf8(missing_tag)
            );
        }

        // Build synthetic /ToUnicode mapping each recorded GID -> its char
        let mut cmap_text = String::from(
            "/CIDInit /ProcSet findresource begin\nbegincmap\nbeginbfchar\n",
        );
        for &(ch, gid) in &expected_gids {
            cmap_text.push_str(&format!("<{gid:04X}> <{:04X}>\n", ch as u32));
        }
        cmap_text.push_str("endbfchar\nendcmap\n");
        let to_unicode_map = parse_to_unicode_cmap_map(cmap_text.as_bytes());
        let to_unicode_chars: HashSet<char> = to_unicode_map.values().copied().collect();

        let info = LopdfFontDictInfo {
            subtype: "Type0".to_string(),
            has_to_unicode: true,
            to_unicode_chars,
            to_unicode_map,
            cid_to_gid_map: Some(CidToGidMap::Identity),
            cap_height: Some(0.716),
            ..Default::default()
        };
        let meta = WorkerFlatEmbeddedFontMeta {
            raw_font_name: "ABCDEF+TestSans".to_string(),
            font_name: "TestSans".to_string(),
            is_embedded: true,
            is_bold: false,
            is_italic: false,
            weight: 400,
            italic_angle: 0,
            sample_text: sample.to_string(),
        };

        let repaired = repair_embedded_sfnt_bytes(&stripped, &meta, Some(&info))
            .expect("OTS repair should succeed");
        let rep_rf = RawFace::parse(&repaired, 0).expect("parse repaired RawFace");
        for req_tag in [b"OS/2", b"name", b"post", b"cmap"] {
            assert!(
                rep_rf.table(Tag::from_bytes(req_tag)).is_some(),
                "Expected repaired SFNT to contain {:?}",
                std::str::from_utf8(req_tag)
            );
        }
        assert_eq!(
            rep_rf.table(Tag::from_bytes(b"OS/2")).unwrap().len(),
            96,
            "Expected OS/2 v4 table to be 96 bytes"
        );
        assert_eq!(
            rep_rf.table(Tag::from_bytes(b"post")).unwrap().len(),
            32,
            "Expected post v3.0 table to be 32 bytes"
        );
        assert_eq!(
            sfnt_checksum(&repaired),
            0xB1B0_AFBA,
            "Expected valid head.checkSumAdjustment invariant"
        );

        let rep_face = Face::parse(&repaired, 0).expect("parse repaired Face");
        assert!(rep_face.number_of_glyphs() > 0);
        for (ch, expected_gid) in expected_gids {
            let actual = rep_face.glyph_index(ch).map(|g| g.0);
            assert_eq!(
                actual,
                Some(expected_gid),
                "Char '{ch}' resolved to {actual:?}, expected Some({expected_gid})"
            );
        }

        // Bare Type 1 font must return None cleanly
        assert!(
            repair_embedded_sfnt_bytes(b"%!PS-AdobeFont-1.0: TestFont 001.000", &meta, None)
                .is_none(),
            "Bare Type 1 font should be rejected cleanly"
        );
    }
}
