use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NativeOcrPayload {
    width: u32,
    height: u32,
    #[serde(default)]
    language_tag: Option<String>,
    #[serde(default)]
    pad_px: Option<u32>,
    #[serde(default)]
    upscale_factor: Option<f32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeOcrWord {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeOcrLine {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub words: Vec<NativeOcrWord>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeOcrResult {
    pub available: bool,
    pub engine: String,
    pub language_tag: Option<String>,
    pub elapsed_ms: u64,
    pub lines: Vec<NativeOcrLine>,
}

fn percent_decode(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("Incomplete percent-encoding in x-ocr-payload header".to_string());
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
    String::from_utf8(out).map_err(|e| format!("Decoded x-ocr-payload is not valid UTF-8: {e}"))
}

#[tauri::command]
pub async fn desktop_ocr_rgba(
    request: tauri::ipc::Request<'_>,
) -> Result<NativeOcrResult, String> {
    let raw_header = request
        .headers()
        .get("x-ocr-payload")
        .ok_or_else(|| "Missing x-ocr-payload header".to_string())?
        .to_str()
        .map_err(|e| format!("Invalid x-ocr-payload header: {e}"))?;

    let json_str = percent_decode(raw_header)?;
    let meta: NativeOcrPayload = serde_json::from_str(&json_str)
        .map_err(|e| format!("Failed to parse x-ocr-payload JSON: {e}"))?;

    if meta.width == 0 || meta.height == 0 {
        return Err("Invalid RGBA dimensions: width and height must be greater than 0".to_string());
    }

    let expected_len = (meta.width as usize)
        .checked_mul(meta.height as usize)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or_else(|| "RGBA dimensions overflow byte size".to_string())?;

    let rgba_bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(data) => data.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("Expected raw binary RGBA body for desktop_ocr_rgba".to_string());
        }
    };

    if rgba_bytes.len() != expected_len {
        return Err(format!(
            "RGBA byte length mismatch: expected {expected_len} bytes for {}x{}, got {}",
            meta.width,
            meta.height,
            rgba_bytes.len()
        ));
    }

    #[cfg(target_os = "windows")]
    {
        tokio::task::spawn_blocking(move || {
            windows_impl::ocr_rgba(
                &rgba_bytes,
                meta.width,
                meta.height,
                meta.language_tag.as_deref(),
                meta.pad_px,
                meta.upscale_factor,
            )
        })
        .await
        .map_err(|e| format!("Native OCR task failed: {e}"))?
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (rgba_bytes, meta);
        // TODO(cross-platform-audit): implement native OCR for Linux and macOS (e.g. macOS Vision VNRecognizeTextRequest)
        // TODO(linux): add native/local OCR backend fallback for Linux
        Ok(NativeOcrResult {
            available: false,
            engine: "unavailable".to_string(),
            language_tag: None,
            elapsed_ms: 0,
            lines: Vec::new(),
        })
    }
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::{NativeOcrLine, NativeOcrResult, NativeOcrWord};
    use std::time::Instant;
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::{DataWriter, IBuffer};
    use windows::Win32::Foundation::{S_FALSE, S_OK};
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

    struct ComGuard {
        should_uninit: bool,
    }

    impl ComGuard {
        fn init_mta() -> Self {
            let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            Self {
                should_uninit: hr == S_OK || hr == S_FALSE,
            }
        }
    }

    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.should_uninit {
                unsafe {
                    CoUninitialize();
                }
            }
        }
    }

    fn unavailable_result(started: Instant) -> NativeOcrResult {
        NativeOcrResult {
            available: false,
            engine: "unavailable".to_string(),
            language_tag: None,
            elapsed_ms: started.elapsed().as_millis() as u64,
            lines: Vec::new(),
        }
    }

    fn try_create_engine_for_tag(tag: &str) -> Option<OcrEngine> {
        let htag = HSTRING::from(tag);
        let lang = Language::CreateLanguage(&htag).ok()?;
        OcrEngine::TryCreateFromLanguage(&lang).ok()
    }

    fn create_ocr_engine(language_tag: Option<&str>) -> Option<(OcrEngine, Option<String>)> {
        let engine = if let Some(tag) = language_tag.map(str::trim).filter(|s| !s.is_empty()) {
            try_create_engine_for_tag(tag)?
        } else {
            OcrEngine::TryCreateFromUserProfileLanguages()
                .ok()
                .or_else(|| try_create_engine_for_tag("en-US"))?
        };

        let resolved_tag = engine
            .RecognizerLanguage()
            .ok()
            .and_then(|lang| lang.LanguageTag().ok())
            .map(|h| h.to_string_lossy());

        Some((engine, resolved_tag))
    }

    #[inline]
    fn composite_over_white(c: u8, a: u8) -> u8 {
        if a == 255 {
            c
        } else if a == 0 {
            255
        } else {
            let alpha = a as u32;
            let inv = 255 - alpha;
            ((c as u32 * alpha + 255 * inv + 127) / 255) as u8
        }
    }

    struct PreprocessedRgba {
        bytes: Vec<u8>,
        out_w: u32,
        out_h: u32,
        pad: u32,
        eff_scale_x: f32,
        eff_scale_y: f32,
    }

    fn preprocess_rgba(
        src: &[u8],
        src_w: u32,
        src_h: u32,
        pad_px: Option<u32>,
        upscale_factor: Option<f32>,
        max_dim: u32,
    ) -> Result<PreprocessedRgba, String> {
        let max_dim = max_dim.max(64);
        let base_scale = match upscale_factor {
            Some(f) if f.is_finite() && f > 0.0 => f,
            _ => {
                if src_w.min(src_h) < 120 || src_w.max(src_h) < 420 {
                    2.0
                } else {
                    1.0
                }
            }
        };

        let default_pad = if src_w.max(src_h) <= 1400 { 24 } else { 12 };
        let mut pad = pad_px.unwrap_or(default_pad);
        if pad.saturating_mul(2) >= max_dim {
            pad = (max_dim / 8).min(pad);
        }

        let mut scaled_w = ((src_w as f32) * base_scale).round().max(1.0) as u32;
        let mut scaled_h = ((src_h as f32) * base_scale).round().max(1.0) as u32;

        let avail = max_dim.saturating_sub(pad.saturating_mul(2)).max(1);
        if scaled_w > avail || scaled_h > avail {
            let clamp_ratio =
                (avail as f32 / scaled_w as f32).min(avail as f32 / scaled_h as f32);
            scaled_w = ((scaled_w as f32) * clamp_ratio).floor().max(1.0) as u32;
            scaled_h = ((scaled_h as f32) * clamp_ratio).floor().max(1.0) as u32;
        }

        let out_w = scaled_w
            .checked_add(pad.saturating_mul(2))
            .ok_or_else(|| "Preprocessed width overflow".to_string())?;
        let out_h = scaled_h
            .checked_add(pad.saturating_mul(2))
            .ok_or_else(|| "Preprocessed height overflow".to_string())?;

        let out_len = (out_w as usize)
            .checked_mul(out_h as usize)
            .and_then(|p| p.checked_mul(4))
            .ok_or_else(|| "Preprocessed buffer size overflow".to_string())?;

        // Fill with solid opaque white (255, 255, 255, 255) for quiet-zone border.
        let mut out = vec![255u8; out_len];

        let src_w_usize = src_w as usize;
        let out_w_usize = out_w as usize;
        let pad_usize = pad as usize;

        if scaled_w == src_w && scaled_h == src_h {
            for y in 0..src_h as usize {
                let src_row = y * src_w_usize * 4;
                let dst_row = ((y + pad_usize) * out_w_usize + pad_usize) * 4;
                for x in 0..src_w_usize {
                    let si = src_row + x * 4;
                    let di = dst_row + x * 4;
                    let a = src[si + 3];
                    out[di] = composite_over_white(src[si], a);
                    out[di + 1] = composite_over_white(src[si + 1], a);
                    out[di + 2] = composite_over_white(src[si + 2], a);
                    out[di + 3] = 255;
                }
            }
        } else {
            // Bilinear resampling with center-aligned pixel sampling, composited over white.
            let x_ratio = src_w as f32 / scaled_w as f32;
            let y_ratio = src_h as f32 / scaled_h as f32;
            let max_src_x = (src_w - 1) as f32;
            let max_src_y = (src_h - 1) as f32;

            let mut x_samples = Vec::with_capacity(scaled_w as usize);
            for dx in 0..scaled_w {
                let sx = ((dx as f32 + 0.5) * x_ratio - 0.5).clamp(0.0, max_src_x);
                let x0 = sx.floor() as usize;
                let x1 = (x0 + 1).min(src_w_usize - 1);
                let fx = sx - x0 as f32;
                x_samples.push((x0, x1, fx));
            }

            let src_h_usize = src_h as usize;
            for dy in 0..scaled_h as usize {
                let sy = ((dy as f32 + 0.5) * y_ratio - 0.5).clamp(0.0, max_src_y);
                let y0 = sy.floor() as usize;
                let y1 = (y0 + 1).min(src_h_usize - 1);
                let fy = sy - y0 as f32;
                let fy_inv = 1.0 - fy;

                let row0 = y0 * src_w_usize * 4;
                let row1 = y1 * src_w_usize * 4;
                let dst_row = ((dy + pad_usize) * out_w_usize + pad_usize) * 4;

                for (dx, &(x0, x1, fx)) in x_samples.iter().enumerate() {
                    let fx_inv = 1.0 - fx;
                    let w00 = fx_inv * fy_inv;
                    let w10 = fx * fy_inv;
                    let w01 = fx_inv * fy;
                    let w11 = fx * fy;

                    let i00 = row0 + x0 * 4;
                    let i10 = row0 + x1 * 4;
                    let i01 = row1 + x0 * 4;
                    let i11 = row1 + x1 * 4;

                    let a00 = src[i00 + 3];
                    let a10 = src[i10 + 3];
                    let a01 = src[i01 + 3];
                    let a11 = src[i11 + 3];

                    let r = composite_over_white(src[i00], a00) as f32 * w00
                        + composite_over_white(src[i10], a10) as f32 * w10
                        + composite_over_white(src[i01], a01) as f32 * w01
                        + composite_over_white(src[i11], a11) as f32 * w11;
                    let g = composite_over_white(src[i00 + 1], a00) as f32 * w00
                        + composite_over_white(src[i10 + 1], a10) as f32 * w10
                        + composite_over_white(src[i01 + 1], a01) as f32 * w01
                        + composite_over_white(src[i11 + 1], a11) as f32 * w11;
                    let b = composite_over_white(src[i00 + 2], a00) as f32 * w00
                        + composite_over_white(src[i10 + 2], a10) as f32 * w10
                        + composite_over_white(src[i01 + 2], a01) as f32 * w01
                        + composite_over_white(src[i11 + 2], a11) as f32 * w11;

                    let di = dst_row + dx * 4;
                    out[di] = r.round().clamp(0.0, 255.0) as u8;
                    out[di + 1] = g.round().clamp(0.0, 255.0) as u8;
                    out[di + 2] = b.round().clamp(0.0, 255.0) as u8;
                    out[di + 3] = 255;
                }
            }
        }

        Ok(PreprocessedRgba {
            bytes: out,
            out_w,
            out_h,
            pad,
            eff_scale_x: scaled_w as f32 / src_w as f32,
            eff_scale_y: scaled_h as f32 / src_h as f32,
        })
    }

    #[inline]
    fn map_rect_to_original(
        rx: f32,
        ry: f32,
        rw: f32,
        rh: f32,
        pad: f32,
        scale_x: f32,
        scale_y: f32,
        orig_w: f32,
        orig_h: f32,
    ) -> (f32, f32, f32, f32) {
        let x0 = ((rx - pad) / scale_x).clamp(0.0, orig_w);
        let y0 = ((ry - pad) / scale_y).clamp(0.0, orig_h);
        let x1 = ((rx + rw - pad) / scale_x).clamp(0.0, orig_w);
        let y1 = ((ry + rh - pad) / scale_y).clamp(0.0, orig_h);
        (x0, y0, (x1 - x0).max(0.0), (y1 - y0).max(0.0))
    }

    pub fn ocr_rgba(
        rgba: &[u8],
        width: u32,
        height: u32,
        language_tag: Option<&str>,
        pad_px: Option<u32>,
        upscale_factor: Option<f32>,
    ) -> Result<NativeOcrResult, String> {
        let started = Instant::now();
        let _com = ComGuard::init_mta();

        let Some((engine, resolved_tag)) = create_ocr_engine(language_tag) else {
            return Ok(unavailable_result(started));
        };

        let max_dim = OcrEngine::MaxImageDimension().unwrap_or(2600);
        let prep = preprocess_rgba(rgba, width, height, pad_px, upscale_factor, max_dim)?;

        let writer = DataWriter::new().map_err(|e| format!("Failed to create DataWriter: {e}"))?;
        writer
            .WriteBytes(&prep.bytes)
            .map_err(|e| format!("Failed to write RGBA bytes to DataWriter: {e}"))?;
        let buffer: IBuffer = writer
            .DetachBuffer()
            .map_err(|e| format!("Failed to detach IBuffer: {e}"))?;

        let bitmap = SoftwareBitmap::CreateCopyWithAlphaFromBuffer(
            &buffer,
            BitmapPixelFormat::Rgba8,
            prep.out_w as i32,
            prep.out_h as i32,
            BitmapAlphaMode::Premultiplied,
        )
        .map_err(|e| format!("Failed to create SoftwareBitmap: {e}"))?;

        let async_op = engine
            .RecognizeAsync(&bitmap)
            .map_err(|e| format!("OcrEngine::RecognizeAsync failed: {e}"))?;
        let ocr_result = async_op
            .join()
            .map_err(|e| format!("OcrEngine recognition failed: {e}"))?;

        let ocr_lines = ocr_result
            .Lines()
            .map_err(|e| format!("Failed to read OCR lines: {e}"))?;
        let line_count = ocr_lines.Size().unwrap_or(0) as usize;
        let mut lines = Vec::with_capacity(line_count);

        let pad_f = prep.pad as f32;
        let orig_w_f = width as f32;
        let orig_h_f = height as f32;

        for ocr_line in ocr_lines {
            let line_text = ocr_line
                .Text()
                .map(|s| s.to_string_lossy())
                .unwrap_or_default();
            let ocr_words = ocr_line
                .Words()
                .map_err(|e| format!("Failed to read OCR words: {e}"))?;
            let word_count = ocr_words.Size().unwrap_or(0) as usize;
            let mut words = Vec::with_capacity(word_count);

            let mut min_x = f32::INFINITY;
            let mut min_y = f32::INFINITY;
            let mut max_x = f32::NEG_INFINITY;
            let mut max_y = f32::NEG_INFINITY;

            for ocr_word in ocr_words {
                let word_text = ocr_word
                    .Text()
                    .map(|s| s.to_string_lossy())
                    .unwrap_or_default();
                let rect = ocr_word
                    .BoundingRect()
                    .map_err(|e| format!("Failed to read OCR word BoundingRect: {e}"))?;
                let (wx, wy, ww, wh) = map_rect_to_original(
                    rect.X,
                    rect.Y,
                    rect.Width,
                    rect.Height,
                    pad_f,
                    prep.eff_scale_x,
                    prep.eff_scale_y,
                    orig_w_f,
                    orig_h_f,
                );
                if wx < min_x {
                    min_x = wx;
                }
                if wy < min_y {
                    min_y = wy;
                }
                if wx + ww > max_x {
                    max_x = wx + ww;
                }
                if wy + wh > max_y {
                    max_y = wy + wh;
                }
                words.push(NativeOcrWord {
                    text: word_text,
                    x: wx,
                    y: wy,
                    width: ww,
                    height: wh,
                });
            }

            let (lx, ly, lw, lh) = if min_x.is_finite() && min_y.is_finite() {
                (
                    min_x,
                    min_y,
                    (max_x - min_x).max(0.0),
                    (max_y - min_y).max(0.0),
                )
            } else {
                (0.0, 0.0, 0.0, 0.0)
            };

            lines.push(NativeOcrLine {
                text: line_text,
                x: lx,
                y: ly,
                width: lw,
                height: lh,
                words,
            });
        }

        Ok(NativeOcrResult {
            available: true,
            engine: "windows-media-ocr".to_string(),
            language_tag: resolved_tag,
            elapsed_ms: started.elapsed().as_millis() as u64,
            lines,
        })
    }
}
