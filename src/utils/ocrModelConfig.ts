import type { OcrAssetLoadSource, OcrModelAssetStatus } from '../types/pdf';

// Isolated configuration & IndexedDB caching helper for browser ONNX OCR assets.
// Designed so a future Windows/Linux Tauri build can swap asset paths cleanly
// to local bundled resources without touching worker inference logic.

export interface OcrModelSourceConfig {
  detUrls: string[];
  recUrls: string[];
  dictUrls: string[];
  wasmBaseUrl: string;
  assetVersion: string;
}

export const DEFAULT_OCR_MODEL_CONFIG: OcrModelSourceConfig = {
  detUrls: [
    'https://cdn.jsdelivr.net/npm/@gutenye/ocr-models@1.4.2/assets/ch_PP-OCRv4_det_infer.onnx',
    'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx',
  ],
  recUrls: [
    'https://cdn.jsdelivr.net/npm/@gutenye/ocr-models@1.4.2/assets/ch_PP-OCRv4_rec_infer.onnx',
    'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_rec_infer.onnx',
  ],
  dictUrls: [
    'https://cdn.jsdelivr.net/npm/@gutenye/ocr-models@1.4.2/assets/ppocr_keys_v1.txt',
    'https://raw.githubusercontent.com/RapidAI/RapidOCR/main/python/rapidocr_onnxruntime/models/ppocr_keys_v1.txt',
  ],
  wasmBaseUrl: '/ort/',
  assetVersion: 'ppocr-v4-1.4.2',
};

let activeModelConfig: OcrModelSourceConfig = { ...DEFAULT_OCR_MODEL_CONFIG };

export function configureOcrModels(patch: Partial<OcrModelSourceConfig>): void {
  activeModelConfig = { ...activeModelConfig, ...patch };
}

export function getOcrModelConfig(): OcrModelSourceConfig {
  return activeModelConfig;
}

const MODEL_DB_NAME = 'hezpdf_ocr_models_v1';
const MODEL_DB_VERSION = 1;
const MODEL_STORE_NAME = 'assets';

interface CachedModelAsset {
  key: string;
  version: string;
  data: ArrayBuffer;
  updatedAt: number;
}

let cachedDbPromise: Promise<IDBDatabase | null> | null = null;

function openModelCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (cachedDbPromise) return cachedDbPromise;
  cachedDbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(MODEL_DB_NAME, MODEL_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(MODEL_STORE_NAME)) {
          db.createObjectStore(MODEL_STORE_NAME, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => {
          cachedDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        cachedDbPromise = null;
        resolve(null);
      };
    } catch {
      cachedDbPromise = null;
      resolve(null);
    }
  });
  return cachedDbPromise;
}

async function readCachedAssetRecord(
  key: string,
  version: string
): Promise<CachedModelAsset | null> {
  const db = await openModelCacheDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(MODEL_STORE_NAME, 'readonly');
      const store = tx.objectStore(MODEL_STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const rec = req.result as CachedModelAsset | undefined;
        if (rec && rec.version === version && rec.data instanceof ArrayBuffer && rec.data.byteLength > 0) {
          resolve(rec);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeCachedAsset(key: string, version: string, data: ArrayBuffer): Promise<number> {
  const updatedAt = Date.now();
  const db = await openModelCacheDb();
  if (!db) return updatedAt;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(MODEL_STORE_NAME, 'readwrite');
      const store = tx.objectStore(MODEL_STORE_NAME);
      const record: CachedModelAsset = {
        key,
        version,
        data,
        updatedAt,
      };
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  return updatedAt;
}

async function fetchWithFallback(urls: string[]): Promise<{ buf: ArrayBuffer; url: string }> {
  let lastError: unknown = null;
  for (const url of urls) {
    try {
      const res = await fetch(url, { mode: 'cors', credentials: 'omit' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${url}`);
      }
      const buf = await res.arrayBuffer();
      if (buf.byteLength === 0) {
        throw new Error(`Empty response from ${url}`);
      }
      return { buf, url };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('Failed to fetch ONNX OCR asset from configured URLs.');
}

export interface LoadedModelAssetResult {
  bytes: Uint8Array;
  status: OcrModelAssetStatus;
}

export async function loadCachedModelBytesWithMeta(
  assetKey: 'det' | 'rec' | 'dict',
  config: OcrModelSourceConfig = getOcrModelConfig()
): Promise<LoadedModelAssetResult> {
  const urls =
    assetKey === 'det'
      ? config.detUrls
      : assetKey === 'rec'
      ? config.recUrls
      : config.dictUrls;
  const cacheKey = `${assetKey}:${config.assetVersion}`;
  const cached = await readCachedAssetRecord(cacheKey, config.assetVersion);
  if (cached) {
    return {
      bytes: new Uint8Array(cached.data),
      status: {
        asset: assetKey,
        urls: [...urls],
        source: 'indexeddb-hit' as OcrAssetLoadSource,
        cachedInIndexedDb: true,
        byteLength: cached.data.byteLength,
        updatedAt: cached.updatedAt,
      },
    };
  }

  const fresh = await fetchWithFallback(urls);
  const updatedAt = await writeCachedAsset(cacheKey, config.assetVersion, fresh.buf);
  return {
    bytes: new Uint8Array(fresh.buf),
    status: {
      asset: assetKey,
      urls: [...urls],
      source: 'network-fetch' as OcrAssetLoadSource,
      cachedInIndexedDb: true,
      byteLength: fresh.buf.byteLength,
      resolvedUrl: fresh.url,
      updatedAt,
    },
  };
}

export async function loadCachedModelBytes(
  assetKey: 'det' | 'rec' | 'dict',
  config: OcrModelSourceConfig = getOcrModelConfig()
): Promise<Uint8Array> {
  const res = await loadCachedModelBytesWithMeta(assetKey, config);
  return res.bytes;
}

export async function loadCachedDictionaryWithMeta(
  config: OcrModelSourceConfig = getOcrModelConfig()
): Promise<{ dict: string[]; status: OcrModelAssetStatus }> {
  const { bytes, status } = await loadCachedModelBytesWithMeta('dict', config);
  const raw = new TextDecoder('utf-8').decode(bytes);
  // Keep every line verbatim except trailing \r so CTC index alignment matches ppocr_keys_v1.txt
  const dict = raw
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.length > 0);
  return { dict, status };
}

export async function loadCachedDictionary(
  config: OcrModelSourceConfig = getOcrModelConfig()
): Promise<string[]> {
  const { dict } = await loadCachedDictionaryWithMeta(config);
  return dict;
}

export async function inspectOcrAssetCache(
  config: OcrModelSourceConfig = getOcrModelConfig()
): Promise<OcrModelAssetStatus[]> {
  const keys: Array<'det' | 'rec' | 'dict'> = ['det', 'rec', 'dict'];
  return Promise.all(
    keys.map(async (assetKey) => {
      const urls =
        assetKey === 'det'
          ? config.detUrls
          : assetKey === 'rec'
          ? config.recUrls
          : config.dictUrls;
      const cacheKey = `${assetKey}:${config.assetVersion}`;
      const rec = await readCachedAssetRecord(cacheKey, config.assetVersion);
      return {
        asset: assetKey,
        urls: [...urls],
        source: rec ? ('indexeddb-hit' as OcrAssetLoadSource) : ('unknown' as OcrAssetLoadSource),
        cachedInIndexedDb: Boolean(rec),
        byteLength: rec ? rec.data.byteLength : null,
        updatedAt: rec ? rec.updatedAt : null,
      };
    })
  );
}
