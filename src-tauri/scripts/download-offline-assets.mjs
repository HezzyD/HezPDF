import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');
const offlineAssetsDir = path.resolve(rootDir, 'src-tauri/offline-assets');
const fontsDir = path.join(offlineAssetsDir, 'fonts');
const ortDir = path.join(offlineAssetsDir, 'ort');
const modelsDir = path.join(offlineAssetsDir, 'models');

for (const dir of [fontsDir, ortDir, modelsDir]) {
  fs.mkdirSync(dir, { recursive: true });
}

async function downloadFileWithFallback(urls, destPath, minBytes = 1) {
  if (fs.existsSync(destPath) && fs.statSync(destPath).size >= minBytes) {
    console.log(`[Offline Assets] Exists: ${path.basename(destPath)} (${fs.statSync(destPath).size} bytes)`);
    return;
  }

  let lastErr = null;
  for (const url of urls) {
    try {
      console.log(`[Offline Assets] Downloading ${url} -> ${path.basename(destPath)}...`);
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${url}`);
      }
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length < minBytes) {
        throw new Error(`Downloaded file too small (${buffer.length} < ${minBytes} bytes) from ${url}`);
      }
      fs.writeFileSync(destPath, buffer);
      console.log(`[Offline Assets] Saved: ${path.basename(destPath)} (${buffer.length} bytes)`);
      return;
    } catch (err) {
      console.warn(`[Offline Assets] Warning: Failed download from ${url}:`, err.message);
      lastErr = err;
    }
  }
  throw lastErr || new Error(`Failed to download to ${destPath}`);
}

async function bundleGoogleFonts() {
  console.log('[Offline Assets] Downloading Google Fonts...');
  const fontsCssUrl =
    'https://fonts.googleapis.com/css2?family=Alex+Brush&family=Allura&family=Caveat:wght@500;600;700&family=Dancing+Script:wght@500;600;700&family=Great+Vibes&family=JetBrains+Mono:wght@400;500;600&family=Pacifico&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Sacramento&family=Satisfy&display=swap';

  const userAgent =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

  const res = await fetch(fontsCssUrl, {
    headers: { 'User-Agent': userAgent },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch Google Fonts CSS: HTTP ${res.status}`);
  }
  let cssText = await res.text();

  // Find all url(https://fonts.gstatic.com/...)
  const urlRegex = /url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g;
  const matches = [...cssText.matchAll(urlRegex)];
  const urlMap = new Map();

  let fontIndex = 0;
  for (const match of matches) {
    const remoteUrl = match[1];
    if (!urlMap.has(remoteUrl)) {
      const ext = path.extname(new URL(remoteUrl).pathname) || '.woff2';
      const parsedName = path.basename(new URL(remoteUrl).pathname, ext);
      const localFileName = `font-${fontIndex++}-${parsedName}${ext}`;
      const localFilePath = path.join(fontsDir, localFileName);
      urlMap.set(remoteUrl, { localFileName, localFilePath });
    }
  }

  // Download all font files
  for (const [remoteUrl, { localFileName, localFilePath }] of urlMap.entries()) {
    await downloadFileWithFallback([remoteUrl], localFilePath, 100);
    // Replace in CSS with relative local URL
    cssText = cssText.split(remoteUrl).join(`./${localFileName}`);
  }

  const fontsCssPath = path.join(fontsDir, 'fonts.css');
  fs.writeFileSync(fontsCssPath, cssText, 'utf-8');
  console.log(`[Offline Assets] fonts.css generated with ${urlMap.size} bundled font files.`);
}

async function bundleOrtWasm() {
  console.log('[Offline Assets] Bundling ONNX Runtime Web WASM assets...');
  const candidates = [
    path.resolve(rootDir, 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm'),
    path.resolve(rootDir, 'public/ort/ort-wasm-simd-threaded.wasm'),
  ];
  let srcWasm = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).size > 1000);
  const destWasm = path.join(ortDir, 'ort-wasm-simd-threaded.wasm');

  if (srcWasm) {
    fs.copyFileSync(srcWasm, destWasm);
    console.log(`[Offline Assets] Copied ORT WASM (${fs.statSync(destWasm).size} bytes) from ${srcWasm}`);
  } else {
    // Fallback: download from unpkg/jsdelivr if not present in node_modules
    console.log('[Offline Assets] Downloading ort-wasm-simd-threaded.wasm from CDN...');
    await downloadFileWithFallback(
      [
        'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/ort-wasm-simd-threaded.wasm',
        'https://unpkg.com/onnxruntime-web@1.21.0/dist/ort-wasm-simd-threaded.wasm',
      ],
      destWasm,
      1000000
    );
  }

  // Also copy mjs if available
  const mjsSrc = path.resolve(rootDir, 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs');
  if (fs.existsSync(mjsSrc)) {
    fs.copyFileSync(mjsSrc, path.join(ortDir, 'ort-wasm-simd-threaded.mjs'));
  }
}

async function bundlePaddleOcrModels() {
  console.log('[Offline Assets] Downloading PaddleOCR models and dictionary...');
  const files = [
    {
      name: 'ch_PP-OCRv4_det_infer.onnx',
      minBytes: 1000000,
      urls: [
        'https://cdn.jsdelivr.net/npm/@gutenye/ocr-models@1.4.2/assets/ch_PP-OCRv4_det_infer.onnx',
        'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx',
      ],
    },
    {
      name: 'ch_PP-OCRv4_rec_infer.onnx',
      minBytes: 1000000,
      urls: [
        'https://cdn.jsdelivr.net/npm/@gutenye/ocr-models@1.4.2/assets/ch_PP-OCRv4_rec_infer.onnx',
        'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_rec_infer.onnx',
      ],
    },
    {
      name: 'ppocr_keys_v1.txt',
      minBytes: 1000,
      urls: [
        'https://cdn.jsdelivr.net/npm/@gutenye/ocr-models@1.4.2/assets/ppocr_keys_v1.txt',
        'https://raw.githubusercontent.com/RapidAI/RapidOCR/main/python/rapidocr_onnxruntime/models/ppocr_keys_v1.txt',
      ],
    },
  ];

  for (const item of files) {
    const dest = path.join(modelsDir, item.name);
    await downloadFileWithFallback(item.urls, dest, item.minBytes);
  }
}

async function main() {
  try {
    await bundleGoogleFonts();
    await bundleOrtWasm();
    await bundlePaddleOcrModels();
    console.log('[Offline Assets] All offline assets successfully acquired in src-tauri/offline-assets/!');
  } catch (err) {
    console.error('[Offline Assets] ERROR acquiring offline assets:', err);
    process.exit(1);
  }
}

main();
