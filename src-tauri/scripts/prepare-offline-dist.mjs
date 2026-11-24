import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '../..');
const distDir = path.resolve(rootDir, 'dist');
const offlineAssetsDir = path.resolve(rootDir, 'src-tauri/offline-assets');

console.log('[Offline Prepare] Staging offline assets into dist/ for Tauri bundle...');

if (!fs.existsSync(distDir)) {
  console.error('[Offline Prepare] ERROR: dist/ folder does not exist. Run "npm run build" first.');
  process.exit(1);
}

// 1. Copy directory contents recursively
function copyDirSync(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirSync(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

// Ensure offline-assets exist, if not, warn
for (const sub of ['fonts', 'ort', 'models']) {
  const srcSub = path.join(offlineAssetsDir, sub);
  const destSub = path.join(distDir, sub);
  if (fs.existsSync(srcSub)) {
    copyDirSync(srcSub, destSub);
    console.log(`[Offline Prepare] Copied ${sub}/ -> dist/${sub}/`);
  } else {
    console.warn(`[Offline Prepare] Warning: Source ${srcSub} does not exist.`);
  }
}

// 2. Patch dist/index.html to use local fonts and offline fetch interceptor
const distIndexHtml = path.join(distDir, 'index.html');
if (fs.existsSync(distIndexHtml)) {
  let html = fs.readFileSync(distIndexHtml, 'utf-8');

  // Remove preconnect to Google Fonts
  html = html.replace(/<link[^>]*rel=["']preconnect["'][^>]*fonts\.googleapis\.com[^>]*>/gi, '');
  html = html.replace(/<link[^>]*rel=["']preconnect["'][^>]*fonts\.gstatic\.com[^>]*>/gi, '');

  // Replace Google Fonts stylesheet link with local fonts.css
  const googleFontsRegex = /<link[\s\S]*?fonts\.googleapis\.com\/css2[\s\S]*?>/gi;
  if (googleFontsRegex.test(html)) {
    html = html.replace(googleFontsRegex, '<link rel="stylesheet" href="/fonts/fonts.css" />');
    console.log('[Offline Prepare] Replaced Google Fonts CDN link with /fonts/fonts.css in dist/index.html');
  } else if (!html.includes('/fonts/fonts.css')) {
    html = html.replace('</head>', '  <link rel="stylesheet" href="/fonts/fonts.css" />\n  </head>');
    console.log('[Offline Prepare] Injected /fonts/fonts.css into dist/index.html');
  }

  // Inject offline runtime fetch redirect interceptor before any other scripts
  const offlineRuntimeScript = `
    <script id="tauri-offline-runtime">
      (function() {
        // Universal fetch rewrite for 100% offline desktop execution
        var _origFetch = window.fetch;
        window.fetch = function(input, init) {
          var url = typeof input === 'string' ? input : (input && input.url) ? input.url : '';
          if (url) {
            if (url.indexOf('ch_PP-OCRv4_det_infer.onnx') !== -1) {
              return _origFetch.call(this, '/models/ch_PP-OCRv4_det_infer.onnx', init);
            }
            if (url.indexOf('ch_PP-OCRv4_rec_infer.onnx') !== -1) {
              return _origFetch.call(this, '/models/ch_PP-OCRv4_rec_infer.onnx', init);
            }
            if (url.indexOf('ppocr_keys_v1.txt') !== -1) {
              return _origFetch.call(this, '/models/ppocr_keys_v1.txt', init);
            }
            if (url.indexOf('ort-wasm-simd-threaded.wasm') !== -1) {
              return _origFetch.call(this, '/ort/ort-wasm-simd-threaded.wasm', init);
            }
          }
          return _origFetch.apply(this, arguments);
        };
      })();
    </script>
  `;

  if (!html.includes('id="tauri-offline-runtime"')) {
    html = html.replace('<head>', '<head>\n' + offlineRuntimeScript);
    console.log('[Offline Prepare] Injected offline runtime fetch interceptor into dist/index.html');
  }

  fs.writeFileSync(distIndexHtml, html, 'utf-8');
}

// 3. Patch JS chunks in dist/assets to point remote OCR CDN URLs directly to local /models/ paths
const distAssetsDir = path.join(distDir, 'assets');
if (fs.existsSync(distAssetsDir)) {
  const jsFiles = fs.readdirSync(distAssetsDir).filter((f) => f.endsWith('.js') || f.endsWith('.mjs'));
  const replacements = [
    {
      from: /https:\/\/cdn\.jsdelivr\.net\/npm\/@gutenye\/ocr-models@1\.4\.2\/assets\/ch_PP-OCRv4_det_infer\.onnx/g,
      to: '/models/ch_PP-OCRv4_det_infer.onnx',
    },
    {
      from: /https:\/\/huggingface\.co\/SWHL\/RapidOCR\/resolve\/main\/PP-OCRv4\/ch_PP-OCRv4_det_infer\.onnx/g,
      to: '/models/ch_PP-OCRv4_det_infer.onnx',
    },
    {
      from: /https:\/\/cdn\.jsdelivr\.net\/npm\/@gutenye\/ocr-models@1\.4\.2\/assets\/ch_PP-OCRv4_rec_infer\.onnx/g,
      to: '/models/ch_PP-OCRv4_rec_infer.onnx',
    },
    {
      from: /https:\/\/huggingface\.co\/SWHL\/RapidOCR\/resolve\/main\/PP-OCRv4\/ch_PP-OCRv4_rec_infer\.onnx/g,
      to: '/models/ch_PP-OCRv4_rec_infer.onnx',
    },
    {
      from: /https:\/\/cdn\.jsdelivr\.net\/npm\/@gutenye\/ocr-models@1\.4\.2\/assets\/ppocr_keys_v1\.txt/g,
      to: '/models/ppocr_keys_v1.txt',
    },
    {
      from: /https:\/\/raw\.githubusercontent\.com\/RapidAI\/RapidOCR\/main\/python\/rapidocr_onnxruntime\/models\/ppocr_keys_v1\.txt/g,
      to: '/models/ppocr_keys_v1.txt',
    },
  ];

  let patchedCount = 0;
  for (const file of jsFiles) {
    const filePath = path.join(distAssetsDir, file);
    let code = fs.readFileSync(filePath, 'utf-8');
    let modified = false;
    for (const r of replacements) {
      if (r.from.test(code)) {
        code = code.replace(r.from, r.to);
        modified = true;
      }
    }
    if (modified) {
      fs.writeFileSync(filePath, code, 'utf-8');
      patchedCount++;
      console.log(`[Offline Prepare] Patched remote OCR URLs in dist/assets/${file}`);
    }
  }
  console.log(`[Offline Prepare] Processed ${jsFiles.length} JS assets (${patchedCount} patched for offline).`);
}

console.log('[Offline Prepare] dist/ is 100% offline-ready!');
