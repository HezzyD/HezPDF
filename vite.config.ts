import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, type Plugin} from 'vite';

function syncPdfJsAssets(rootDir: string): void {
  const pdfjsPkgDir = path.resolve(rootDir, 'node_modules/pdfjs-dist');
  const publicPdfjsDir = path.resolve(rootDir, 'public/pdfjs');
  if (!fs.existsSync(pdfjsPkgDir)) return;

  let pkgVersion = 'unknown';
  try {
    const pkgJson = JSON.parse(
      fs.readFileSync(path.join(pdfjsPkgDir, 'package.json'), 'utf-8')
    ) as {version?: string};
    pkgVersion = pkgJson.version || 'unknown';
  } catch {
    // ignore
  }

  const versionStampPath = path.join(publicPdfjsDir, '.pdfjs-version');
  const requiredSentinels = [
    path.join(publicPdfjsDir, 'wasm/jbig2.wasm'),
    path.join(publicPdfjsDir, 'wasm/openjpeg.wasm'),
    path.join(publicPdfjsDir, 'wasm/qcms_bg.wasm'),
    path.join(publicPdfjsDir, 'cmaps/Adobe-CNS1-0.bcmap'),
    path.join(publicPdfjsDir, 'standard_fonts/FoxitSerif.pfb'),
  ];

  const isUpToDate =
    fs.existsSync(versionStampPath) &&
    fs.readFileSync(versionStampPath, 'utf-8').trim() === pkgVersion &&
    requiredSentinels.every((p) => fs.existsSync(p));

  if (isUpToDate) return;

  try {
    fs.mkdirSync(publicPdfjsDir, {recursive: true});
    for (const folder of ['wasm', 'cmaps', 'standard_fonts'] as const) {
      const srcDir = path.join(pdfjsPkgDir, folder);
      const destDir = path.join(publicPdfjsDir, folder);
      if (!fs.existsSync(srcDir)) continue;
      fs.cpSync(srcDir, destDir, {recursive: true, force: true});
    }
    fs.writeFileSync(versionStampPath, pkgVersion, 'utf-8');
  } catch (err) {
    console.warn('[hezpdf-pdfjs-assets] Skipped pdfjs asset sync due to filesystem error:', err);
  }
}

function syncOrtAssets(rootDir: string): void {
  const ortDistDir = path.resolve(rootDir, 'node_modules/onnxruntime-web/dist');
  const publicOrtDir = path.resolve(rootDir, 'public/ort');
  if (!fs.existsSync(ortDistDir)) return;

  let pkgVersion = 'unknown';
  try {
    const pkgJson = JSON.parse(
      fs.readFileSync(path.resolve(rootDir, 'node_modules/onnxruntime-web/package.json'), 'utf-8')
    ) as {version?: string};
    pkgVersion = pkgJson.version || 'unknown';
  } catch {
    // ignore
  }

  const filesToCopy = ['ort-wasm-simd-threaded.wasm'];
  const staleFiles = [
    'ort-wasm-simd-threaded.mjs',
    'ort-wasm-simd-threaded.jsep.mjs',
    'ort-wasm-simd-threaded.jsep.wasm',
  ];
  const versionStampPath = path.join(publicOrtDir, '.ort-version');
  const stampTarget = `${pkgVersion}:wasm-only`;
  const isUpToDate =
    fs.existsSync(versionStampPath) &&
    fs.readFileSync(versionStampPath, 'utf-8').trim() === stampTarget &&
    filesToCopy.every((f) => fs.existsSync(path.join(publicOrtDir, f))) &&
    staleFiles.every((f) => !fs.existsSync(path.join(publicOrtDir, f)));

  if (isUpToDate) return;

  try {
    fs.mkdirSync(publicOrtDir, {recursive: true});
    for (const stale of staleFiles) {
      const stalePath = path.join(publicOrtDir, stale);
      if (fs.existsSync(stalePath)) {
        fs.rmSync(stalePath, {force: true});
      }
    }
    for (const f of filesToCopy) {
      const src = path.join(ortDistDir, f);
      const dest = path.join(publicOrtDir, f);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, dest);
      }
    }
    fs.writeFileSync(versionStampPath, stampTarget, 'utf-8');
  } catch (err) {
    console.warn('[hezpdf-pdfjs-assets] Skipped ort asset sync due to filesystem error:', err);
  }
}

function pdfjsAssetsPlugin(): Plugin {
  let rootDir = process.cwd();
  let isBuild = false;
  let synced = false;
  const ensureSynced = () => {
    if (synced) return;
    synced = true;
    syncPdfJsAssets(rootDir);
    syncOrtAssets(rootDir);
  };
  return {
    name: 'hezpdf-pdfjs-assets',
    configResolved(config) {
      rootDir = config.root || process.cwd();
      isBuild = config.command === 'build';
      if (isBuild) {
        ensureSynced();
      }
    },
    buildStart() {
      if (isBuild) {
        ensureSynced();
      }
    },
    configureServer(server) {
      server.httpServer?.once('listening', () => {
        setTimeout(() => {
          ensureSynced();
        }, 0);
      });
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url?.split('?')[0] || '';
        if (rawUrl.startsWith('/pdfjs/') || rawUrl.startsWith('/ort/')) {
          ensureSynced();
          if (rawUrl.endsWith('.wasm')) {
            res.setHeader('Content-Type', 'application/wasm');
          } else if (rawUrl.endsWith('.js') || rawUrl.endsWith('.mjs')) {
            res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          }
          res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        }
        next();
      });
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss(), pdfjsAssetsPlugin()],
    build: {
      chunkSizeWarningLimit: 4000,
    },
    optimizeDeps: {
      exclude: ['onnxruntime-web', 'onnxruntime-web/wasm'],
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      allowedHosts: true as const,
    },
    preview: {
      allowedHosts: true as const,
    },
  };
});
