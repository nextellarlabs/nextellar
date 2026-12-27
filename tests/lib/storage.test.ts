/**
 * @jest-environment jsdom
 *
 * Tests for lib/storage.ts (#1417)
 *
 * Covers the happy path (localStorage available) and the two key failure
 * modes: SecurityError thrown on access (Safari private mode) and
 * QuotaExceededError thrown on writes (storage full).
 *
 * Each test suite re-imports the module fresh so the module-level
 * `storagePersistent` probe runs against whatever localStorage stub is
 * currently installed.
 */

import { jest } from "@jest/globals";

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeThrowingLocalStorage(error: Error) {
  return {
    getItem: jest.fn(() => {
      throw error;
    }),
    setItem: jest.fn(() => {
      throw error;
    }),
    removeItem: jest.fn(() => {
      throw error;
    }),
    clear: jest.fn(),
    length: 0,
    key: jest.fn(),
  } as unknown as Storage;
}

function makeQuotaLocalStorage() {
  const store = new Map<string, string>();
  const quotaError = new DOMException(
    "QuotaExceededError",
    "QuotaExceededError",
  );
  return {
    _store: store,
    getItem: jest.fn((key: string) => store.get(key) ?? null),
    setItem: jest.fn((_key: string, _value: string) => {
      throw quotaError;
    }),
    removeItem: jest.fn((key: string) => {
      store.delete(key);
    }),
    clear: jest.fn(() => store.clear()),
    length: 0,
    key: jest.fn(),
  } as unknown as Storage & { _store: Map<string, string> };
}

// ── Tests: happy path ────────────────────────────────────────────────────────

describe("storage (happy path — localStorage available)", () => {
  let storage: typeof import("../../src/templates/default/src/lib/storage").storage;
  let storagePersistent: () => boolean;

  beforeEach(async () => {
    // Reset the real jsdom localStorage.
    window.localStorage.clear();
    // Re-import so the probe runs fresh against the clean store.
    jest.resetModules();
    const mod = await import("../../src/templates/default/src/lib/storage");
    storage = mod.storage;
    storagePersistent = () => mod.storagePersistent;
  });

  it("reports persistent = true when localStorage is accessible", () => {
    expect(storagePersistent()).toBe(true);
    expect(storage.persistent).toBe(true);
  });

  it("stores and retrieves a value via localStorage", () => {
    storage.set("key1", "hello");
    expect(storage.get("key1")).toBe("hello");
    expect(window.localStorage.getItem("key1")).toBe("hello");
  });

  it("returns null for a key that was never set", () => {
    expect(storage.get("missing")).toBeNull();
  });

  it("removes a key from localStorage", () => {
    storage.set("key2", "world");
    storage.remove("key2");
    expect(storage.get("key2")).toBeNull();
    expect(window.localStorage.getItem("key2")).toBeNull();
  });

  it("overwrites an existing value", () => {
    storage.set("key3", "first");
    storage.set("key3", "second");
    expect(storage.get("key3")).toBe("second");
  });
});

// ── Tests: SecurityError (Safari private mode) ───────────────────────────────

describe("storage (SecurityError — Safari private mode)", () => {
  let storage: typeof import("../../src/templates/default/src/lib/storage").storage;
  let storagePersistent: () => boolean;
  let originalLocalStorage: Storage;

  beforeAll(() => {
    originalLocalStorage = window.localStorage;
  });

  afterAll(() => {
    Object.defineProperty(window, "localStorage", {
      value: originalLocalStorage,
      writable: true,
      configurable: true,
    });
  });

  beforeEach(async () => {
    // Replace localStorage with a version that throws SecurityError on every call.
    const securityError = new DOMException("SecurityError", "SecurityError");
    Object.defineProperty(window, "localStorage", {
      value: makeThrowingLocalStorage(securityError),
      writable: true,
      configurable: true,
    });
    jest.resetModules();
    const mod = await import("../../src/templates/default/src/lib/storage");
    storage = mod.storage;
    storagePersistent = () => mod.storagePersistent;
  });

  it("reports persistent = false", () => {
    expect(storagePersistent()).toBe(false);
    expect(storage.persistent).toBe(false);
  });

  it("falls back to in-memory store — set/get round-trips without throwing", () => {
    expect(() => storage.set("k", "v")).not.toThrow();
    expect(storage.get("k")).toBe("v");
  });

  it("remove does not throw even when localStorage throws", () => {
    storage.set("k2", "val");
    expect(() => storage.remove("k2")).not.toThrow();
    expect(storage.get("k2")).toBeNull();
  });

  it("returns null for a key never set in the fallback store", () => {
    expect(storage.get("never-set")).toBeNull();
  });
});

// ── Tests: QuotaExceededError (probe itself throws) ──────────────────────────

describe("storage (QuotaExceededError — storage full from the start)", () => {
  let storage: typeof import("../../src/templates/default/src/lib/storage").storage;
  let storagePersistent: () => boolean;
  let originalLocalStorage: Storage;

  beforeAll(() => {
    originalLocalStorage = window.localStorage;
  });

  afterAll(() => {
    Object.defineProperty(window, "localStorage", {
      value: originalLocalStorage,
      writable: true,
      configurable: true,
    });
  });

  beforeEach(async () => {
    // Use a localStorage whose setItem always throws — the probe itself fails,
    // so storagePersistent is false from the start.
    const quotaStorage = makeQuotaLocalStorage();
    Object.defineProperty(window, "localStorage", {
      value: quotaStorage,
      writable: true,
      configurable: true,
    });
    jest.resetModules();
    const mod = await import("../../src/templates/default/src/lib/storage");
    storage = mod.storage;
    storagePersistent = () => mod.storagePersistent;
  });

  it("reports persistent = false (probe setItem throws)", () => {
    expect(storagePersistent()).toBe(false);
    expect(storage.persistent).toBe(false);
  });

  it("falls back to in-memory on a write that would throw QuotaExceededError", () => {
    expect(() => storage.set("quota_key", "value")).not.toThrow();
    expect(storage.get("quota_key")).toBe("value");
  });
});

// ── Tests: mid-session QuotaExceededError ────────────────────────────────────

describe("storage (QuotaExceededError thrown mid-session, after probe succeeds)", () => {
  let storageMod: typeof import("../../src/templates/default/src/lib/storage");
  let originalLocalStorage: Storage;

  beforeAll(() => {
    originalLocalStorage = window.localStorage;
  });

  afterAll(() => {
    Object.defineProperty(window, "localStorage", {
      value: originalLocalStorage,
      writable: true,
      configurable: true,
    });
  });

  beforeEach(async () => {
    // The probe: setItem("__nextellar_storage_probe__", "1") — 1 write call.
    // Then removeItem — 1 remove call.
    // Any setItem call after that (real app writes) throws QuotaExceededError.
    let probeWriteDone = false;
    const quotaError = new DOMException(
      "QuotaExceededError",
      "QuotaExceededError",
    );
    const fakeStore = new Map<string, string>();

    Object.defineProperty(window, "localStorage", {
      value: {
        getItem: jest.fn((key: string) => fakeStore.get(key) ?? null),
        setItem: jest.fn((key: string, value: string) => {
          if (!probeWriteDone) {
            // This is the probe's one allowed write.
            probeWriteDone = true;
            fakeStore.set(key, value);
            return;
          }
          // All subsequent writes — real application keys — throw.
          throw quotaError;
        }),
        removeItem: jest.fn((key: string) => {
          fakeStore.delete(key);
        }),
        clear: jest.fn(),
        length: 0,
        key: jest.fn(),
      } as unknown as Storage,
      writable: true,
      configurable: true,
    });
    jest.resetModules();
    storageMod = await import("../../src/templates/default/src/lib/storage");
  });

  it("starts persistent = true (probe write succeeds)", () => {
    expect(storageMod.storagePersistent).toBe(true);
    expect(storageMod.storage.persistent).toBe(true);
  });

  it("flips persistent to false and uses memory when a write throws mid-session", () => {
    expect(() => storageMod.storage.set("mid", "session")).not.toThrow();
    // The module-level `let storagePersistent` was reassigned to false inside set().
    expect(storageMod.storagePersistent).toBe(false);
    expect(storageMod.storage.persistent).toBe(false);
    // The value was saved to the in-memory fallback.
    expect(storageMod.storage.get("mid")).toBe("session");
  });

  it("subsequent writes after the flip go to memory without touching localStorage", () => {
    // Trigger the flip.
    storageMod.storage.set("first", "v1");
    expect(storageMod.storagePersistent).toBe(false);

    // Now a second write should not throw (memory only).
    expect(() => storageMod.storage.set("second", "v2")).not.toThrow();
    expect(storageMod.storage.get("second")).toBe("v2");
  });
});
