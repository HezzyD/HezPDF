use crate::desktop_render::{DocSource, RenderEngineState};
use crate::pdfium_worker::{WorkerFlatFontInspection, WorkerRequest};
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
    const ITALIC: i32 = 1 << 6;
    const FORCE_BOLD: i32 = 1 << 18;

    let clean_raw = strip_subset_prefix(raw_name.trim());
    let clean_family = strip_subset_prefix(family_name.trim());
    let lower_raw = clean_raw.to_ascii_lowercase();
    let lower_fam = clean_family.to_ascii_lowercase();

    let mut is_italic = (flags >= 0 && (flags & ITALIC) != 0)
        || italic_angle < -1
        || lower_raw.contains("italic")
        || lower_raw.contains("oblique")
        || lower_raw.ends_with("-it")
        || lower_raw.ends_with("boldit");

    let mut is_bold = (weight >= 600)
        || (flags >= 0 && (flags & FORCE_BOLD) != 0)
        || lower_raw.contains("bold")
        || lower_raw.contains("black")
        || lower_raw.contains("heavy")
        || lower_raw.contains("semibold")
        || lower_raw.contains("demibold")
        || lower_raw.contains("demi");

    if !is_italic {
        if let Some((_, suf)) = lower_raw.rsplit_once(['-', '_', ',']) {
            if matches!(suf, "it" | "i" | "bi" | "ob" | "bo" | "sl" | "italicmt" | "bolditalicmt") {
                is_italic = true;
            }
        }
    }
    if !is_bold {
        if let Some((_, suf)) = lower_raw.rsplit_once(['-', '_', ',']) {
            if matches!(suf, "bd" | "b" | "bi" | "boldmt" | "boldpsmt" | "w700" | "700") {
                is_bold = true;
            }
        }
    }

    let resolved_weight = if (100..=900).contains(&weight) {
        weight as u16
    } else if lower_raw.contains("thin") || lower_raw.contains("hairline") {
        100
    } else if lower_raw.contains("extralight") || lower_raw.contains("ultralight") {
        200
    } else if lower_raw.contains("light") {
        300
    } else if lower_raw.contains("medium") {
        500
    } else if lower_raw.contains("semibold") || lower_raw.contains("demibold") {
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
    // are not over-stripped after removing "PSMT".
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
        if base_key.len() > suffix.len() && base_key.ends_with(suffix) {
            base_key.truncate(base_key.len() - suffix.len());
            break;
        }
    }
    // Strip stretch suffix(es) (e.g. "ArialNarrow" -> "arial", "ArialNarrowBoldMT" -> "arial").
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
        if base_key.len() > suffix.len() && base_key.ends_with(suffix) {
            base_key.truncate(base_key.len() - suffix.len());
            break;
        }
    }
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
    let cand_ps_key = normalize_font_key(&cand.post_script_name);

    let mut score: f32 = 0.0;

    // 1. Exact/alias family matching
    let aliases = pdf_font_alias_families(&target.base_family);
    if !target.normalized_ps.is_empty() && cand_ps_key == target.normalized_ps {
        score += 120.0;
    } else if !target.base_family.is_empty() && cand_fam_key == target.base_family {
        score += 95.0;
    } else if let Some((idx, _)) = aliases
        .iter()
        .enumerate()
        .find(|(_, &alias)| cand_fam_key == alias)
    {
        score += 80.0 - (idx as f32 * 2.0).min(12.0);
    } else if let Some((idx, _)) = aliases
        .iter()
        .enumerate()
        .find(|(_, &alias)| cand_fam_key.starts_with(alias))
    {
        score += 45.0 - (idx as f32 * 2.0).min(10.0);
    } else if !target.base_family.is_empty()
        && target.base_family.len() >= 4
        && (cand_fam_key.starts_with(&target.base_family)
            || target.base_family.starts_with(&cand_fam_key))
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

    let sd = stretch_distance(parse_stretch_str(&cand.stretch), target.desired_stretch);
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
            let ps_match = !target.normalized_ps.is_empty() && cand_ps == target.normalized_ps;
            let fam_style_match = !target.base_family.is_empty()
                && cand_fam == target.base_family
                && rec.entry.italic == target.italic
                && stretch_distance(rec.stretch, target.desired_stretch) <= 1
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
        let sd_a = stretch_distance(a.stretch, target.desired_stretch);
        let sd_b = stretch_distance(b.stretch, target.desired_stretch);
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
        b.0.total_cmp(&a.0)
            .then_with(|| {
                stretch_distance(a.1.stretch, target.desired_stretch)
                    .cmp(&stretch_distance(b.1.stretch, target.desired_stretch))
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

#[derive(Debug, Default)]
struct LopdfFontDictInfo {
    subtype: String,
    base_encoding: Option<String>,
    has_differences: bool,
    difference_names: HashSet<String>,
    first_char: Option<u32>,
    last_char: Option<u32>,
    has_to_unicode: bool,
    to_unicode_chars: HashSet<char>,
    cap_height: Option<f32>,
}

fn decode_hex_token_to_bytes(hex_str: &str) -> Option<Vec<u8>> {
    let trimmed = hex_str.trim();
    if trimmed.is_empty() || trimmed.len() % 2 != 0 {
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

fn parse_to_unicode_cmap_chars(cmap_bytes: &[u8]) -> HashSet<char> {
    let text = String::from_utf8_lossy(cmap_bytes);
    let mut out = HashSet::new();

    // Parse beginbfchar ... endbfchar
    let mut pos = 0usize;
    while let Some(rel) = text[pos..].find("beginbfchar") {
        let block_start = pos + rel + "beginbfchar".len();
        let Some(end_rel) = text[block_start..].find("endbfchar") else {
            break;
        };
        let block = &text[block_start..block_start + end_rel];
        let mut c = 0usize;
        while let Some(_src_hex) = next_angle_hex_token(block, &mut c) {
            let Some(dst_hex) = next_angle_hex_token(block, &mut c) else {
                break;
            };
            if let Some(dst_bytes) = decode_hex_token_to_bytes(&dst_hex) {
                if let Some(ch) = decode_utf16be_to_single_char(&dst_bytes) {
                    out.insert(ch);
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
                    while let Some(dst_hex) = next_angle_hex_token(arr_slice, &mut ac) {
                        if let Some(dst_bytes) = decode_hex_token_to_bytes(&dst_hex) {
                            if let Some(ch) = decode_utf16be_to_single_char(&dst_bytes) {
                                out.insert(ch);
                            }
                        }
                    }
                    c += arr_end_rel + 1;
                }
            } else if let Some(dst_hex) = next_angle_hex_token(block, &mut c) {
                if let Some(dst_bytes) = decode_hex_token_to_bytes(&dst_hex) {
                    if let Some(base_ch) = decode_utf16be_to_single_char(&dst_bytes) {
                        let count = hi_val - lo_val;
                        let base_cp = base_ch as u32;
                        for offset in 0..=count {
                            if let Some(ch) = char::from_u32(base_cp.saturating_add(offset)) {
                                out.insert(ch);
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
                let base_stripped = strip_subset_prefix(&base_font);
                let matched = (!target_raw.is_empty() && base_font == target_raw)
                    || (!target_stripped.is_empty() && base_stripped == target_stripped);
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
                        for item in arr {
                            if let Object::Name(n) = item {
                                difference_names.insert(String::from_utf8_lossy(n).into_owned());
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
    if let Ok(tu_obj) = f_dict.get(b"ToUnicode") {
        if let Ok((_, Object::Stream(stream))) = doc.dereference(tu_obj) {
            has_to_unicode = true;
            let decoded = stream
                .decompressed_content()
                .unwrap_or_else(|_| stream.content.clone());
            to_unicode_chars = parse_to_unicode_cmap_chars(&decoded);
        }
    }

    let cap_height = f_dict
        .get(b"FontDescriptor")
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
        });

    LopdfFontDictInfo {
        subtype,
        base_encoding,
        has_differences,
        difference_names,
        first_char,
        last_char,
        has_to_unicode,
        to_unicode_chars,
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
    search_resources_for_font(
        &doc,
        resources,
        raw_font_name,
        stripped_font_name,
        &mut visited,
        0,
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
            } else if !is_subset
                && !info.has_differences
                && (matches!(
                    info.base_encoding.as_deref(),
                    Some("WinAnsiEncoding") | Some("StandardEncoding") | Some("MacRomanEncoding")
                ) || (info.base_encoding.is_none()
                    && (info.subtype == "Type1" || is_standard_14_winansi(&meta.raw_font_name))))
            {
                for &ch in required_chars {
                    let enc_ok = match winansi_byte_for_char(ch) {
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

fn build_cmap_format4(bmp_mappings: &[(u16, u16)]) -> Vec<u8> {
    // Group consecutive (codepoint, gid) pairs with identical delta into segments
    let mut segments: Vec<(u16, u16, i16)> = Vec::new();
    for &(cp, gid) in bmp_mappings {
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

    let seg_count = segments.len() as u16;
    let seg_count_x2 = seg_count * 2;
    let search_range = (1u16 << (15 - seg_count.leading_zeros())) * 2;
    let entry_selector = (15 - seg_count.leading_zeros()) as u16;
    let range_shift = seg_count_x2.saturating_sub(search_range);

    let length = 16 + (segments.len() * 8);
    let mut buf = Vec::with_capacity(length);
    buf.extend_from_slice(&4u16.to_be_bytes()); // format
    buf.extend_from_slice(&(length as u16).to_be_bytes());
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
    buf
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

fn build_minimal_cmap_table(char_to_gid: &[(char, u16)]) -> Vec<u8> {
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
    let fmt4 = build_cmap_format4(&bmp);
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
    out
}

fn inject_table_into_sfnt(sfnt_bytes: &[u8], tag: [u8; 4], table_data: Vec<u8>) -> Result<Vec<u8>, String> {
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
    tables.insert(tag, table_data);

    let new_num = tables.len() as u16;
    let pow2 = 1u16 << (15 - new_num.leading_zeros());
    let search_range = pow2 * 16;
    let entry_selector = (15 - new_num.leading_zeros()) as u16;
    let range_shift = (new_num * 16).saturating_sub(search_range);

    let mut out = Vec::with_capacity(sfnt_bytes.len() + 256);
    out.extend_from_slice(sfnt_version);
    out.extend_from_slice(&new_num.to_be_bytes());
    out.extend_from_slice(&search_range.to_be_bytes());
    out.extend_from_slice(&entry_selector.to_be_bytes());
    out.extend_from_slice(&range_shift.to_be_bytes());

    let dir_size = 12 + tables.len() * 16;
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

pub(crate) struct ResolvedTextEditFontPlan {
    pub can_edit_in_place: bool,
    pub covered_in_original: HashSet<char>,
    pub subset_font_bytes: Vec<u8>,
    pub standard_font_fallback: Option<String>,
    pub replacement_char_widths_em: HashMap<char, f32>,
    pub original_char_widths_em: HashMap<char, f32>,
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
    let aliases = pdf_font_alias_families(&target.base_family);

    let alias_rank = |cand_fam: &str| -> Option<usize> {
        if !target.base_family.is_empty() && cand_fam == target.base_family {
            return Some(0);
        }
        aliases
            .iter()
            .position(|&a| cand_fam == a)
            .map(|idx| idx + 1)
    };

    let mut candidates: Vec<(usize, &CachedFontRecord)> = registry
        .faces_by_id
        .values()
        .filter_map(|rec| {
            let cand_fam = normalize_font_key(&rec.entry.family);
            let rank = alias_rank(&cand_fam)?;
            let cand_bold = rec.entry.weight >= 600;
            if cand_bold == want_bold && rec.entry.italic == want_italic {
                Some((rank, rec))
            } else {
                None
            }
        })
        .collect();

    let desired_weight_val: i32 = if want_bold { 700 } else { 400 };
    candidates.sort_by(|(rank_a, a), (rank_b, b)| {
        let src_a = if a.entry.source == "custom" { 0u8 } else { 1u8 };
        let src_b = if b.entry.source == "custom" { 0u8 } else { 1u8 };
        let sd_a = stretch_distance(a.stretch, target.desired_stretch);
        let sd_b = stretch_distance(b.stretch, target.desired_stretch);
        let wd_a = (a.entry.weight as i32 - desired_weight_val).abs();
        let wd_b = (b.entry.weight as i32 - desired_weight_val).abs();
        src_a
            .cmp(&src_b)
            .then_with(|| rank_a.cmp(rank_b))
            .then_with(|| sd_a.cmp(&sd_b))
            .then_with(|| wd_a.cmp(&wd_b))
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
    let lopdf_info = inspect_lopdf_page_font(source, page_index, &meta.raw_font_name, &meta.font_name);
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

    let replacement_required = collect_unique_non_ws_chars(replacement_chars_text);
    let target_style = parse_target_font_style(
        &meta.raw_font_name,
        &meta.family_name,
        meta.flags,
        meta.weight,
        meta.italic_angle,
    );
    let embedded_avg_w = if !embedded_bytes.is_empty() {
        Face::parse(embedded_bytes, 0)
            .ok()
            .as_ref()
            .and_then(compute_ttf_avg_char_width)
    } else {
        None
    }
    .or(meta.pdfium_avg_char_width);

    let effective_bold = desired_bold.filter(|&b| b != (target_style.weight >= 600));
    let effective_italic = desired_italic.filter(|&i| i != target_style.italic);

    let all_winansi = required_all.iter().all(|&ch| is_winansi_char(ch));
    let repl_winansi = replacement_required.iter().all(|&ch| is_winansi_char(ch));
    let std14_fallback_candidate: Option<String> = if all_winansi && repl_winansi {
        canonical_standard_14_name(&meta.raw_font_name, effective_bold, effective_italic)
            .map(str::to_string)
    } else {
        None
    };

    let needs_explicit_style = effective_bold.is_some() || effective_italic.is_some();
    let mut standard_font_fallback: Option<String> = None;
    let resolved_font_id: Option<String> = {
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
            Some(fid.to_string())
        } else if needs_explicit_style {
            match resolve_styled_variant_font_id(
                &registry,
                &target_style,
                effective_bold,
                effective_italic,
                &required_all,
            ) {
                Some(fid) => Some(fid),
                None => {
                    if let Some(std14) = std14_fallback_candidate.clone() {
                        standard_font_fallback = Some(std14);
                        None
                    } else {
                        return Err(
                            "MISSING_FONT_VARIANT: No matching local Bold/Italic font face found for this font family"
                                .to_string(),
                        );
                    }
                }
            }
        } else if !can_edit_in_place {
            let chars_for_match = if replacement_required.is_empty() {
                &required_all
            } else {
                &replacement_required
            };
            let (exact, _) =
                find_exact_and_closest_matches(&registry, &target_style, embedded_avg_w, chars_for_match);
            match exact {
                Some(entry) => Some(entry.id),
                None => {
                    if let Some(std14) = std14_fallback_candidate.clone() {
                        standard_font_fallback = Some(std14);
                        None
                    } else {
                        return Err(format!(
                            "MISSING_GLYPHS: Missing characters [{}] and no exact local font match available",
                            missing_chars.join(", ")
                        ));
                    }
                }
            }
        } else {
            // Prepare silent exact-match fallback (or Standard 14 fallback) if PDFium round-trip fails
            let (exact, _) =
                find_exact_and_closest_matches(&registry, &target_style, embedded_avg_w, &required_all);
            if let Some(entry) = exact {
                Some(entry.id)
            } else {
                standard_font_fallback = std14_fallback_candidate.clone();
                None
            }
        }
    };

    let (subset_font_bytes, replacement_char_widths_em) = if let Some(ref fid) = resolved_font_id {
        let (font_bytes, face_index) = load_font_bytes_by_id(fid)?;
        let subset_text = if !replacement_chars_text.is_empty() {
            replacement_chars_text
        } else {
            new_text
        };
        let widths = compute_char_widths_em_from_bytes(&font_bytes, face_index, new_text);
        let subset = subset_font_for_text(&font_bytes, face_index, subset_text)?;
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
    })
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

    let cmap_table = build_minimal_cmap_table(&char_to_new_gid);
    inject_table_into_sfnt(&raw_subset, *b"cmap", cmap_table)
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
        };
        let missing_cjk = evaluate_embedded_font_coverage(
            &meta,
            Some(&winansi_with_cjk),
            &[],
            &collect_unique_non_ws_chars("Morgan’s 漢"),
        );
        assert_eq!(missing_cjk, vec!["漢".to_string()]);
    }
}
