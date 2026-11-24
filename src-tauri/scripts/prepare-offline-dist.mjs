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

  // Inject Chrome-style custom title bar script
  const titlebarScript = `
    <script id="tauri-titlebar-runtime">
      (function initCustomTitlebar() {
        if (window.__hezpdf_titlebar_injected) return;
        window.__hezpdf_titlebar_injected = true;

        const CSS = \`
          #tauri-caption-controls {
            position: fixed;
            top: 0;
            right: 0;
            height: 44px;
            display: flex;
            align-items: center;
            z-index: 99999;
            background: transparent;
            user-select: none;
            -webkit-app-region: no-drag;
            app-region: no-drag;
          }
          .tauri-caption-btn {
            width: 46px;
            height: 100%;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            background: transparent;
            border: none;
            outline: none;
            color: #94a3b8;
            cursor: pointer;
            padding: 0;
            margin: 0;
            transition: background-color 0.12s ease, color 0.12s ease;
            -webkit-app-region: no-drag;
            app-region: no-drag;
          }
          .tauri-caption-btn:hover {
            background-color: rgba(255, 255, 255, 0.09);
            color: #ffffff;
          }
          .tauri-caption-btn:active {
            background-color: rgba(255, 255, 255, 0.18);
          }
          .tauri-caption-btn.close-btn:hover {
            background-color: #e81123 !important;
            color: #ffffff !important;
          }
          .tauri-caption-btn.close-btn:active {
            background-color: #bf0f1d !important;
            color: #ffffff !important;
          }
          .tauri-no-drag {
            -webkit-app-region: no-drag !important;
            app-region: no-drag !important;
          }
        \`;

        if (!document.getElementById('tauri-titlebar-styles')) {
          const styleEl = document.createElement('style');
          styleEl.id = 'tauri-titlebar-styles';
          styleEl.textContent = CSS;
          document.head.appendChild(styleEl);
        }

        function invoke(cmd) {
          if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) {
            return window.__TAURI_INTERNALS__.invoke(cmd);
          }
          return Promise.reject(new Error('Tauri IPC not available'));
        }

        function minimize() {
          invoke('app_minimize').catch(function() { return invoke('plugin:window|minimize'); }).catch(function() {});
        }

        function toggleMaximize() {
          invoke('app_toggle_maximize').catch(function() { return invoke('plugin:window|toggle_maximize'); }).catch(function() {});
        }

        function closeWindow() {
          invoke('app_close').catch(function() { return invoke('plugin:window|close'); }).catch(function() {});
        }

        function startDragging() {
          invoke('app_start_dragging').catch(function() { return invoke('plugin:window|start_dragging'); }).catch(function() {});
        }

        var MIN_SVG = '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.1"><path d="M1 5.5h8" stroke-linecap="round"/></svg>';
        var MAX_SVG = '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.1"><rect x="1" y="1" width="8" height="8" rx="1"/></svg>';
        var RESTORE_SVG = '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.1"><path d="M3 1h6v6"/><rect x="1" y="3" width="6" height="6" rx="0.5"/></svg>';
        var CLOSE_SVG = '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.1"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke-linecap="round"/></svg>';

        function setupHeader() {
          var header = document.querySelector('header');
          if (!header) return false;

          // 1. Shift header contents left to prevent overlap with top-right caption controls
          header.style.paddingRight = '140px';

          // 2. Mark header as draggable
          header.setAttribute('data-tauri-drag-region', '');

          // 3. Mark interactive elements non-draggable
          function protectChildren() {
            header.querySelectorAll('button, a, input, select, textarea, [role="tab"], .shrink-0').forEach(function(el) {
              el.setAttribute('data-tauri-drag-region', 'false');
              el.classList.add('tauri-no-drag');
            });
          }
          protectChildren();

          var observer = new MutationObserver(protectChildren);
          observer.observe(header, { childList: true, subtree: true });

          header.addEventListener('mousedown', function(e) {
            if (e.target.closest('button, a, input, select, textarea, [role="tab"], #tauri-caption-controls, .tauri-no-drag')) {
              return;
            }
            if (e.buttons === 1) {
              if (e.detail === 2) {
                toggleMaximize();
              } else {
                startDragging();
              }
            }
          });

          // 4. Create and append Windows caption controls
          if (!document.getElementById('tauri-caption-controls')) {
            var controls = document.createElement('div');
            controls.id = 'tauri-caption-controls';

            var minBtn = document.createElement('button');
            minBtn.type = 'button';
            minBtn.className = 'tauri-caption-btn';
            minBtn.title = 'Minimize';
            minBtn.setAttribute('aria-label', 'Minimize');
            minBtn.innerHTML = MIN_SVG;
            minBtn.onclick = minimize;

            var maxBtn = document.createElement('button');
            maxBtn.type = 'button';
            maxBtn.className = 'tauri-caption-btn';
            maxBtn.title = 'Maximize';
            maxBtn.setAttribute('aria-label', 'Maximize');
            maxBtn.innerHTML = MAX_SVG;
            maxBtn.onclick = toggleMaximize;

            var closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'tauri-caption-btn close-btn';
            closeBtn.title = 'Close';
            closeBtn.setAttribute('aria-label', 'Close');
            closeBtn.innerHTML = CLOSE_SVG;
            closeBtn.onclick = closeWindow;

            controls.appendChild(minBtn);
            controls.appendChild(maxBtn);
            controls.appendChild(closeBtn);
            document.body.appendChild(controls);

            function updateMaxState() {
              invoke('app_is_maximized').then(function(isMax) {
                maxBtn.innerHTML = isMax ? RESTORE_SVG : MAX_SVG;
                maxBtn.title = isMax ? 'Restore' : 'Maximize';
              }).catch(function() {});
            }
            window.addEventListener('resize', updateMaxState);
            updateMaxState();
          }

          return true;
        }

        if (!setupHeader()) {
          var timer = setInterval(function() {
            if (setupHeader()) clearInterval(timer);
          }, 50);
          setTimeout(function() { clearInterval(timer); }, 10000);
        }
      })();
    </script>
  `;

  if (!html.includes('id="tauri-titlebar-runtime"')) {
    html = html.replace('</head>', titlebarScript + '\n</head>');
    console.log('[Offline Prepare] Injected custom titlebar runtime into dist/index.html');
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
