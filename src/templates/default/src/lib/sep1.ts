/**
 * SEP-1: Stellar Info File — fetch and cache a domain's `stellar.toml` for
 * anchor/asset discovery.
 *
 * https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0001.md
 *
 * Parsing, HTTP fetching, and the 5xx/`.well-known/stellar.toml` request
 * itself are delegated entirely to the SDK's `StellarToml.Resolver`
 * (reached by `sep30.ts`/`sep45.ts` in this template only through this module) rather than
 * hand-rolling a second TOML parser or HTTP client. This module adds:
 *   - domain-only input validation (no scheme/path/credentials/query),
 *   - a bounded in-memory TTL cache (with short-lived negative caching)
 *     keyed by normalized domain and `allowHttp`, and
 *   - a typed, non-throwing-by-default surface for callers.
 *
 * `StellarToml.Resolver.resolve` defaults `allowHttp` to `false` (HTTPS
 * only) and enforces `STELLAR_TOML_MAX_SIZE`, so plain-HTTP and unbounded
 * response bodies are already rejected by the SDK before this module sees
 * a response. This helper does not add a second SSRF-mitigation layer
 * beyond that — see the domain-format check below.
 */

import { StellarToml } from "@stellar/stellar-sdk";


// ── Types ──────────────────────────────────────────────────────────────────────

export type StellarTomlData = StellarToml.Api.StellarToml;

export interface FetchStellarTomlOptions {
  /** Allow plain HTTP (default: false — HTTPS only, per SEP-1). Never enable in production. */
  allowHttp?: boolean;
  /** Request timeout in ms, forwarded to the SDK resolver (default: SDK default, no timeout). */
  timeout?: number;
  /** Cache TTL in ms (default: 5 minutes). Set to 0 to disable caching (positive and negative) for this call. */
  cacheTtlMs?: number;
  /** How long a failed lookup is remembered, in ms (default: 30 seconds). Set to 0 to disable negative caching. */
  negativeCacheTtlMs?: number;
  /**
   * Bypass the cache and force a fresh fetch, then repopulate the cache.
   * Concurrent refreshes for the same domain share one in-flight request.
   */
  forceRefresh?: boolean;
}

export class StellarTomlError extends Error {
  constructor(
    message: string,
    public readonly domain: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = "StellarTomlError";
  }
}

// ── Domain validation ────────────────────────────────────────────────────────────

// A bare hostname: labels of letters/digits/hyphens, at least one dot, no
// scheme, path, port, credentials, or query string. This is a fetch-target
// helper for a *domain*, not a generic URL fetcher — reject anything that
// looks like a URL rather than trying to strip it down to a domain.
const DOMAIN_RE =
  /^(?!-)[a-zA-Z0-9-]{1,63}(?<!-)(\.(?!-)[a-zA-Z0-9-]{1,63}(?<!-))+$/;

/**
 * Validates and normalizes a domain for `fetchStellarToml`. Lowercases the
 * domain (DNS is case-insensitive) and rejects anything that isn't a bare
 * hostname — no `http(s)://`, path, port, userinfo, or query string.
 *
 * @throws {StellarTomlError} if `domain` is not a bare hostname.
 */
export function normalizeStellarTomlDomain(domain: string): string {
  const trimmed = domain.trim();
  if (!DOMAIN_RE.test(trimmed)) {
    throw new StellarTomlError(
      `"${domain}" is not a valid domain. Pass a bare hostname (e.g. "example.com"), not a URL.`,
      domain,
    );
  }
  return trimmed.toLowerCase();
}

// ── Cache ──────────────────────────────────────────────────────────────────────

type CacheEntry =
  | { ok: true; data: StellarTomlData; expiresAt: number; seq: number }
  | { ok: false; error: StellarTomlError; expiresAt: number; seq: number };

interface InFlightEntry {
  promise: Promise<StellarTomlData>;
  seq: number;
}

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_NEGATIVE_CACHE_TTL_MS = 30 * 1000;
/** Upper bound on cached domains; the least recently written entry is evicted first. */
export const STELLAR_TOML_CACHE_MAX_ENTRIES = 100;

const cache = new Map<string, CacheEntry>();
// Coalesces concurrent fetches (including forced refreshes) for the same key
// into a single request.
const inFlight = new Map<string, InFlightEntry>();
// Monotonic request counter: a response may only be written to the cache if no
// newer response has been written for the same key (and the cache has not been
// cleared since the request started).
let nextSeq = 0;
let epoch = 0;

/** Clears the module-level `stellar.toml` cache. Exposed for tests. */
export function clearStellarTomlCache(): void {
  epoch++;
  cache.clear();
  inFlight.clear();
}

/** Number of entries currently cached. Exposed for tests. */
export function getStellarTomlCacheSize(): number {
  return cache.size;
}

// `allowHttp` changes which URL is fetched, so an HTTP-allowed result must
// never be served to a caller that requires HTTPS (or vice versa).
function cacheKey(domain: string, allowHttp: boolean | undefined): string {
  return `${allowHttp ? "http" : "https"}:${domain}`;
}

function writeCache(key: string, entry: CacheEntry): void {
  const existing = cache.get(key);
  if (existing && existing.seq > entry.seq) return; // stale write
  // Re-insert so Map iteration order reflects write recency.
  cache.delete(key);
  cache.set(key, entry);

  if (cache.size > STELLAR_TOML_CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of cache) {
      if (v.expiresAt <= now) cache.delete(k);
    }
    while (cache.size > STELLAR_TOML_CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next().value as string;
      cache.delete(oldest);
    }
  }
}

// ── Fetch ──────────────────────────────────────────────────────────────────────

/**
 * Fetches and parses `https://{domain}/.well-known/stellar.toml`, caching
 * the parsed result in-memory per normalized domain (and `allowHttp` setting)
 * for `cacheTtlMs` (default 5 minutes). Failures are cached briefly
 * (`negativeCacheTtlMs`, default 30 seconds) so a down domain is not hammered.
 *
 * @throws {StellarTomlError} if `domain` is malformed, or the request/parse fails.
 */
export async function fetchStellarToml(
  domain: string,
  opts: FetchStellarTomlOptions = {},
): Promise<StellarTomlData> {
  const normalized = normalizeStellarTomlDomain(domain);
  const ttl = opts.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const negativeTtl =
    ttl > 0 ? (opts.negativeCacheTtlMs ?? DEFAULT_NEGATIVE_CACHE_TTL_MS) : 0;
  const key = cacheKey(normalized, opts.allowHttp);

  if (!opts.forceRefresh && ttl > 0) {
    const cached = cache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      if (cached.ok) return cached.data;
      throw cached.error;
    }
  }

  // Join any request already running for this key, including when
  // `forceRefresh` is set: it is already as fresh as a new one would be.
  const existing = inFlight.get(key);
  if (existing) {
    return existing.promise;
  }

  const seq = ++nextSeq;
  const startEpoch = epoch;

  const promise = (async () => {
    try {
      const data = await StellarToml.Resolver.resolve(normalized, {
        allowHttp: opts.allowHttp,
        timeout: opts.timeout,
      });
      if (ttl > 0 && startEpoch === epoch) {
        writeCache(key, { ok: true, data, expiresAt: Date.now() + ttl, seq });
      }
      return data;
    } catch (err) {
      const error = new StellarTomlError(
        `Failed to fetch or parse stellar.toml for "${normalized}": ${
          err instanceof Error ? err.message : String(err)
        }`,
        normalized,
        err,
      );
      if (negativeTtl > 0 && startEpoch === epoch) {
        writeCache(key, {
          ok: false,
          error,
          expiresAt: Date.now() + negativeTtl,
          seq,
        });
      }
      throw error;
    }
  })();

  const entry: InFlightEntry = { promise, seq };
  inFlight.set(key, entry);
  try {
    return await promise;
  } finally {
    // Only the owning request may clear its entry; a newer request (e.g. after
    // clearStellarTomlCache) may have replaced it.
    if (inFlight.get(key) === entry) inFlight.delete(key);
  }
}
