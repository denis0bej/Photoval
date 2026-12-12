export interface OfflineUploadItem {
  id: string;
  festivalId: string;
  blob: Blob;
  filename: string;
  contentType: string;
  kind: "photo" | "video";
  duration?: number;
  takenAt: string | null;
  isPrivate: boolean;
  createdAt: string;
  error?: string | null;
}

const DB_NAME = "photoval_offline_queue";
const DB_VERSION = 1;
const STORE_NAME = "uploads";
export const OFFLINE_QUEUE_EVENT = "pv-offline-queue";

function emitQueueChange() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(OFFLINE_QUEUE_EVENT));
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("by_festival", "festivalId", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to open offline queue"));
  });
}

function runTx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, mode);
        const store = tx.objectStore(STORE_NAME);
        let req: IDBRequest<T> | undefined;
        try {
          const maybeReq = fn(store);
          if (maybeReq) req = maybeReq;
        } catch (err) {
          db.close();
          reject(err);
          return;
        }
        tx.oncomplete = () => {
          db.close();
          resolve(req ? req.result : (undefined as T));
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error ?? new Error("Offline queue transaction failed"));
        };
      }),
  );
}

export async function enqueueOfflineUploads(items: OfflineUploadItem[]): Promise<void> {
  if (!items.length) return;
  await runTx("readwrite", (store) => {
    for (const item of items) {
      store.put(item);
    }
  });
  emitQueueChange();
}

export async function listOfflineUploads(festivalId?: string): Promise<OfflineUploadItem[]> {
  try {
    const all = await runTx<OfflineUploadItem[]>("readonly", (store) => store.getAll());
    const filtered = festivalId ? all.filter((i) => i.festivalId === festivalId) : all;
    return filtered.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch {
    return [];
  }
}

export async function removeOfflineUpload(id: string): Promise<void> {
  await runTx("readwrite", (store) => store.delete(id));
  emitQueueChange();
}

export async function updateOfflineUploadError(id: string, error: string | null): Promise<void> {
  await runTx("readwrite", (store) => {
    const getReq = store.get(id);
    getReq.onsuccess = () => {
      const existing = getReq.result as OfflineUploadItem | undefined;
      if (existing) {
        store.put({ ...existing, error });
      }
    };
  });
  emitQueueChange();
}

export async function clearOfflineUploads(festivalId?: string): Promise<void> {
  if (!festivalId) {
    await runTx("readwrite", (store) => store.clear());
    emitQueueChange();
    return;
  }
  const items = await listOfflineUploads(festivalId);
  if (!items.length) return;
  await runTx("readwrite", (store) => {
    for (const item of items) store.delete(item.id);
  });
  emitQueueChange();
}

export function isLikelyOfflineError(err: unknown): boolean {
  if (typeof navigator !== "undefined" && !navigator.onLine) return true;
  if (err instanceof TypeError) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("network error") ||
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("load failed") ||
    msg.includes("connection") ||
    msg.includes("timeout")
  );
}
