import type { CatalogResponse, ServerHealthPayload } from '../api/vitrineClient';

export interface CachedCatalogRecord {
  key: string;
  savedAt: number;
  catalog: CatalogResponse & { health?: ServerHealthPayload };
}

const DB_NAME = 'vitrine_catalog_cache_v1';
const STORE_NAME = 'catalogs';
const DB_VERSION = 1;

function openCatalogDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open catalog cache DB'));
  });
}

export function buildCatalogCacheKey(apiBase: string, profileId?: string | null): string {
  const cleanBase = (apiBase || 'same-origin').trim().replace(/\/+$/, '');
  const cleanProfile = (profileId || 'default').trim();
  return `${cleanBase}::${cleanProfile}`;
}

export async function readCachedCatalog(key: string): Promise<CachedCatalogRecord | null> {
  try {
    const db = await openCatalogDb();
    return await new Promise<CachedCatalogRecord | null>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        db.close();
        const val = req.result as CachedCatalogRecord | undefined;
        resolve(val && val.catalog && Array.isArray(val.catalog.games) ? val : null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    });
  } catch {
    return null;
  }
}

export async function writeCachedCatalog(
  key: string,
  catalog: CatalogResponse & { health?: ServerHealthPayload }
): Promise<void> {
  try {
    const db = await openCatalogDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const record: CachedCatalogRecord = {
        key,
        savedAt: Date.now(),
        catalog,
      };
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // 缓存写入失败不影响主流程
  }
}
