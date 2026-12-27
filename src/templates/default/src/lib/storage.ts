/**
 * Thin wrapper around `localStorage` that falls back to an in-memory map when
 * storage is unavailable — Safari private mode throws `SecurityError` on any
 * `localStorage` access, and any browser can throw `QuotaExceededError` on
 * writes. The fallback is session-scoped (not persisted across reloads), so
 * callers that rely on persistence should check `storage.persistent` before
 * trusting that a `set` will survive a page refresh.
 */

/** `true` when `localStorage` is accessible; `false` when the in-memory fallback is active. */
export let storagePersistent: boolean = (() => {
  if (typeof window === 'undefined') return false;
  try {
    const probe = '__nextellar_storage_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
})();

const memoryFallback = new Map<string, string>();

export const storage = {
  /** `true` when `localStorage` is accessible and writes persist across reloads. */
  get persistent(): boolean {
    return storagePersistent;
  },

  get: (key: string): string | null => {
    if (typeof window === 'undefined') return memoryFallback.get(key) ?? null;
    if (!storagePersistent) return memoryFallback.get(key) ?? null;
    try {
      return window.localStorage.getItem(key);
    } catch {
      storagePersistent = false;
      return memoryFallback.get(key) ?? null;
    }
  },

  set: (key: string, value: string): void => {
    if (typeof window === 'undefined') {
      memoryFallback.set(key, value);
      return;
    }
    if (!storagePersistent) {
      memoryFallback.set(key, value);
      return;
    }
    try {
      window.localStorage.setItem(key, value);
    } catch {
      storagePersistent = false;
      memoryFallback.set(key, value);
    }
  },

  remove: (key: string): void => {
    memoryFallback.delete(key);
    if (typeof window === 'undefined' || !storagePersistent) return;
    try {
      window.localStorage.removeItem(key);
    } catch {
      storagePersistent = false;
    }
  },
};
