import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import {
  isLikelyOfflineError,
  listOfflineUploads,
  OFFLINE_QUEUE_EVENT,
  removeOfflineUpload,
  updateOfflineUploadError,
  type OfflineUploadItem,
} from "../lib/offlineQueue";
import { useSession } from "./useSession";

const SYNC_BATCH = 4;

// Module-level lock + state so multiple mounted components (BottomNav, WithNav, Upload) share one sync run.
let activeSync: Promise<void> | null = null;
let syncingState = false;
const syncListeners = new Set<(syncing: boolean) => void>();

function setGlobalSyncing(next: boolean) {
  syncingState = next;
  for (const fn of syncListeners) fn(next);
}

export function useOfflineSync(options?: { autoSync?: boolean }) {
  const autoSync = Boolean(options?.autoSync);
  const { session } = useSession();
  const festivalId = session?.festival.id ?? "";
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true,
  );
  const [queuedItems, setQueuedItems] = useState<OfflineUploadItem[]>([]);
  const [syncing, setSyncing] = useState(syncingState);
  const [syncError, setSyncError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!festivalId) {
      setQueuedItems([]);
      return;
    }
    const items = await listOfflineUploads(festivalId);
    setQueuedItems(items);
  }, [festivalId]);

  useEffect(() => {
    void reload();
    const onQueue = () => void reload();
    window.addEventListener(OFFLINE_QUEUE_EVENT, onQueue);
    return () => window.removeEventListener(OFFLINE_QUEUE_EVENT, onQueue);
  }, [reload]);

  useEffect(() => {
    syncListeners.add(setSyncing);
    return () => {
      syncListeners.delete(setSyncing);
    };
  }, []);

  const syncNow = useCallback(async () => {
    if (!festivalId) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    if (activeSync) return activeSync;

    activeSync = (async () => {
      setGlobalSyncing(true);
      setSyncError(null);
      try {
        const pending = await listOfflineUploads(festivalId);
        // Group consecutive items with identical privacy flags into small batches.
        let i = 0;
        while (i < pending.length) {
          if (typeof navigator !== "undefined" && !navigator.onLine) break;
          const batch: OfflineUploadItem[] = [pending[i]];
          while (
            batch.length < SYNC_BATCH &&
            i + batch.length < pending.length &&
            pending[i + batch.length].isPrivate === batch[0].isPrivate
          ) {
            batch.push(pending[i + batch.length]);
          }
          i += batch.length;

          const files = batch.map(
            (item) =>
              new File([item.blob], item.filename, {
                type: item.contentType || item.blob.type || "application/octet-stream",
              }),
          );
          const takenAt = batch.map((item) => item.takenAt);
          try {
            await api.upload(files, takenAt, batch[0].isPrivate, () => {});
            for (const item of batch) {
              await removeOfflineUpload(item.id);
            }
          } catch (err) {
            if (isLikelyOfflineError(err)) {
              setSyncError("Connection lost — will retry automatically when back online.");
              break;
            }
            const msg = err instanceof Error ? err.message : "Upload failed";
            setSyncError(msg);
            for (const item of batch) {
              await updateOfflineUploadError(item.id, msg);
            }
          }
        }
      } finally {
        await reload();
        setGlobalSyncing(false);
        activeSync = null;
      }
    })();

    return activeSync;
  }, [festivalId, reload]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      if (autoSync) void syncNow();
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [autoSync, syncNow]);

  useEffect(() => {
    if (autoSync && isOnline && queuedItems.some((item) => !item.error) && !activeSync) {
      void syncNow();
    }
  }, [autoSync, isOnline, queuedItems, syncNow]);

  return {
    isOnline,
    queuedItems,
    syncing,
    syncError,
    syncNow,
    reload,
  };
}
