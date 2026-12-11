import { getProbeMeta, probeDb, setProbeMeta } from './db';

export interface StorageDiagnostics {
  isStandalone: boolean;
  swControlled: boolean;
  wasmPrecached: boolean;
  persisted: boolean | null;
  usageMB: string;
  quotaMB: string;
  dexieItemsCount: number;
  dexiePhotosCount: number;
  lastPersistenceStamp: string | null;
  currentOrigin: string;
}

export async function inspectStorageAndPwa(): Promise<StorageDiagnostics> {
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;

  const swControlled = Boolean(navigator.serviceWorker?.controller);

  let wasmPrecached = false;
  if ('caches' in window) {
    try {
      const keys = await caches.keys();
      for (const cacheName of keys) {
        const cache = await caches.open(cacheName);
        const requests = await cache.keys();
        if (requests.some((req) => req.url.includes('zxing_reader.wasm'))) {
          wasmPrecached = true;
          break;
        }
      }
    } catch {
      wasmPrecached = false;
    }
  }

  let persisted: boolean | null = null;
  let usageMB = 'N/D';
  let quotaMB = 'N/D';
  if (navigator.storage) {
    try {
      persisted = await navigator.storage.persisted();
      const est = await navigator.storage.estimate();
      if (typeof est.usage === 'number') {
        usageMB = (est.usage / (1024 * 1024)).toFixed(2);
      }
      if (typeof est.quota === 'number') {
        quotaMB = (est.quota / (1024 * 1024)).toFixed(1);
      }
    } catch {
      persisted = null;
    }
  }

  const [dexieItemsCount, dexiePhotosCount, lastPersistenceStamp] = await Promise.all([
    probeDb.probe_items.count(),
    probeDb.probe_photos.count(),
    getProbeMeta('persistence_stamp'),
  ]);

  return {
    isStandalone,
    swControlled,
    wasmPrecached,
    persisted,
    usageMB,
    quotaMB,
    dexieItemsCount,
    dexiePhotosCount,
    lastPersistenceStamp,
    currentOrigin: window.location.origin,
  };
}

export async function requestPersistentStorage(): Promise<boolean> {
  if (!navigator.storage?.persist) {
    return false;
  }
  return navigator.storage.persist();
}

export async function writePersistenceStamp(): Promise<string> {
  const stamp = `Marca guardada: ${new Date().toISOString()}`;
  await setProbeMeta('persistence_stamp', stamp);
  return stamp;
}
