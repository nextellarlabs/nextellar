/**
 * Surge-aware Horizon `fee_stats` helper with short-lived per-server caching,
 * configurable percentile selection, maximum fee cap, explicit caller override,
 * and automatic fallback to `BASE_FEE`.
 */

import { BASE_FEE } from '@stellar/stellar-sdk';

export type FeePercentile =
  | 'min'
  | 'mode'
  | 'p10'
  | 'p20'
  | 'p30'
  | 'p40'
  | 'p50'
  | 'p60'
  | 'p70'
  | 'p80'
  | 'p90'
  | 'p95'
  | 'p99'
  | 'max';

export interface FeeStatsLike {
  last_ledger_base_fee?: string | number;
  fee_charged?: Partial<Record<FeePercentile, string | number>>;
  max_fee?: Partial<Record<FeePercentile, string | number>>;
}

export interface FeeStatsServerLike {
  serverURL?: { toString(): string } | string;
  feeStats?: () => Promise<FeeStatsLike>;
}

export interface ResolveBaseFeeOptions {
  /** Explicit caller fee override in stroops. Bypasses `fee_stats` when set. */
  fee?: number | string;
  /** Percentile in `fee_stats.fee_charged` to select. Defaults to `'p70'`. */
  percentile?: FeePercentile;
  /** Upper bound in stroops so surge pricing cannot exceed a caller budget. Defaults to `100_000`. */
  maxFeeStroops?: number | string;
  /** Cache TTL in milliseconds per Horizon server. Defaults to `10_000` (10s). */
  cacheTtlMs?: number;
  /** Fallback fee in stroops if `fee_stats` is unavailable or fails. Defaults to `BASE_FEE`. */
  fallbackFee?: number | string;
  /** Bypass the cache and fetch fresh `fee_stats`. */
  forceRefresh?: boolean;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
}

export const DEFAULT_FEE_PERCENTILE: FeePercentile = 'p70';
export const DEFAULT_MAX_FEE_STROOPS = 100_000;
export const DEFAULT_FEE_CACHE_TTL_MS = 10_000;

interface CacheEntry {
  stats: FeeStatsLike;
  fetchedAt: number;
}

const statsCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<FeeStatsLike>>();
const serverIds = new WeakMap<object, number>();
let nextServerId = 1;

function getCacheKey(server: FeeStatsServerLike): string {
  if (server.serverURL !== undefined && server.serverURL !== null) {
    const raw =
      typeof server.serverURL === 'string'
        ? server.serverURL
        : typeof server.serverURL.toString === 'function'
          ? server.serverURL.toString()
          : '';
    if (raw) return `url:${raw}`;
  }
  let id = serverIds.get(server as object);
  if (!id) {
    id = nextServerId++;
    serverIds.set(server as object, id);
  }
  return `server:${id}`;
}

function parsePositiveStroops(value: number | string | undefined): number | null {
  if (value === undefined || value === null || value === '') return null;
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.floor(num);
}

/**
 * Clear the cached `fee_stats` entries (useful in tests or after switching networks).
 */
export function clearFeeStatsCache(): void {
  statsCache.clear();
  inFlightRequests.clear();
}

/**
 * Resolve a surge-aware base fee in stroops using Horizon's `/fee_stats` endpoint.
 *
 * - If `options.fee` is provided, validates and returns it immediately without calling Horizon.
 * - Otherwise reads cached `fee_stats` (TTL default 10s), selects the configured percentile
 *   (default `p70`), floors at `BASE_FEE` (`100` stroops), and caps at `maxFeeStroops`
 *   (default `100_000` stroops).
 * - Falls back to `fallbackFee` (default `BASE_FEE`) if `server.feeStats` is unavailable,
 *   throws, or returns malformed data.
 */
export async function resolveBaseFee(
  server: FeeStatsServerLike | null | undefined,
  options: ResolveBaseFeeOptions = {},
): Promise<string> {
  const minBaseFee = parsePositiveStroops(BASE_FEE) ?? 100;
  const fallback = String(parsePositiveStroops(options.fallbackFee) ?? minBaseFee);

  if (options.fee !== undefined && options.fee !== '') {
    const explicit = parsePositiveStroops(options.fee);
    if (explicit === null) {
      throw new Error('Invalid fee: must be a positive number of stroops');
    }
    return String(explicit);
  }

  if (!server || typeof server.feeStats !== 'function') {
    return fallback;
  }

  const percentile = options.percentile ?? DEFAULT_FEE_PERCENTILE;
  const cap = parsePositiveStroops(options.maxFeeStroops) ?? DEFAULT_MAX_FEE_STROOPS;
  const effectiveCap = Math.max(cap, minBaseFee);
  const ttlMs = options.cacheTtlMs ?? DEFAULT_FEE_CACHE_TTL_MS;
  const nowFn = options.now ?? Date.now;
  const cacheKey = getCacheKey(server);

  let stats: FeeStatsLike | undefined;
  const cached = !options.forceRefresh ? statsCache.get(cacheKey) : undefined;
  if (cached && ttlMs > 0 && nowFn() - cached.fetchedAt < ttlMs) {
    stats = cached.stats;
  } else {
    try {
      let pending = !options.forceRefresh ? inFlightRequests.get(cacheKey) : undefined;
      if (!pending) {
        pending = Promise.resolve(server.feeStats());
        inFlightRequests.set(cacheKey, pending);
      }
      stats = await pending;
      if (stats && typeof stats === 'object') {
        statsCache.set(cacheKey, { stats, fetchedAt: nowFn() });
      }
    } catch {
      return fallback;
    } finally {
      inFlightRequests.delete(cacheKey);
    }
  }

  const rawCandidate =
    stats?.fee_charged?.[percentile] ??
    stats?.fee_charged?.mode ??
    stats?.last_ledger_base_fee;

  const parsed = parsePositiveStroops(rawCandidate);
  if (parsed === null) {
    return fallback;
  }

  const bounded = Math.min(Math.max(parsed, minBaseFee), effectiveCap);
  return String(bounded);
}
