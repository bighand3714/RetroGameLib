/**
 * 浏览器本地 ROM / BIOS 离线缓存：
 * 优先使用 OPFS (Origin Private File System)，非安全上下文（如局域网 http://IP）自动降级 IndexedDB。
 */

export interface CachedRomMeta {
  releaseId: string;
  filename: string;
  sizeBytes: number;
  cachedAt: string;
}

const META_INDEX_KEY = 'vitrine_rom_cache_index_v1';
const IDB_NAME = 'vitrine_rom_cache_idb';
const IDB_STORE = 'roms';

function safeFileKey(releaseId: string): string {
  return encodeURIComponent(releaseId).replace(/[^a-zA-Z0-9._-]/g, '_');
}

function readMetaMap(): Record<string, CachedRomMeta> {
  try {
    const raw = localStorage.getItem(META_INDEX_KEY);
    return raw ? (JSON.parse(raw) as Record<string, CachedRomMeta>) : {};
  } catch {
    return {};
  }
}

function writeMetaMap(map: Record<string, CachedRomMeta>): void {
  try {
    localStorage.setItem(META_INDEX_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function canUseOpfs(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function'
  );
}

async function getOpfsCacheDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle('vitrine_rom_cache', { create: true });
}

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function idbPut(key: string, bytes: Uint8Array): Promise<void> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(bytes.slice().buffer, key);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

async function idbGet(key: string): Promise<Uint8Array | null> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(key);
    req.onsuccess = () => {
      db.close();
      const val = req.result;
      if (val instanceof ArrayBuffer) resolve(new Uint8Array(val));
      else if (val instanceof Uint8Array) resolve(val);
      else resolve(null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

async function idbDelete(key: string): Promise<void> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(key);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export function getCacheBackendKind(): 'OPFS' | 'IndexedDB' {
  return canUseOpfs() ? 'OPFS' : 'IndexedDB';
}

export async function putCachedRom(
  releaseId: string,
  filename: string,
  bytes: Uint8Array
): Promise<CachedRomMeta> {
  const key = safeFileKey(releaseId);
  if (canUseOpfs()) {
    try {
      const dir = await getOpfsCacheDir();
      const fh = await dir.getFileHandle(key, { create: true });
      const writable = await fh.createWritable();
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      await writable.write(copy.buffer);
      await writable.close();
    } catch {
      await idbPut(key, bytes);
    }
  } else {
    await idbPut(key, bytes);
  }
  const meta: CachedRomMeta = {
    releaseId,
    filename,
    sizeBytes: bytes.byteLength,
    cachedAt: new Date().toISOString(),
  };
  const map = readMetaMap();
  map[releaseId] = meta;
  writeMetaMap(map);
  return meta;
}

export async function getCachedRom(releaseId: string): Promise<Uint8Array | null> {
  const key = safeFileKey(releaseId);
  if (canUseOpfs()) {
    try {
      const dir = await getOpfsCacheDir();
      const fh = await dir.getFileHandle(key);
      const file = await fh.getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      // fall through to IDB check
    }
  }
  try {
    return await idbGet(key);
  } catch {
    return null;
  }
}

export async function deleteCachedRom(releaseId: string): Promise<void> {
  const key = safeFileKey(releaseId);
  if (canUseOpfs()) {
    try {
      const dir = await getOpfsCacheDir();
      await dir.removeEntry(key);
    } catch {
      // ignore
    }
  }
  try {
    await idbDelete(key);
  } catch {
    // ignore
  }
  const map = readMetaMap();
  delete map[releaseId];
  writeMetaMap(map);
}

export function listCachedRoms(): CachedRomMeta[] {
  return Object.values(readMetaMap());
}

export async function clearAllCachedRoms(): Promise<number> {
  const list = listCachedRoms();
  for (const item of list) {
    await deleteCachedRom(item.releaseId);
  }
  return list.length;
}
