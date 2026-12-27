/**
 * Surge-aware Horizon `fee_stats` helper with short-lived per-server caching,
 * configurable percentile selection, maximum fee cap, explicit caller override,
 * and automatic fallback to `BASE_FEE`.
 */

import { BASE_FEE } from '@stellar/stellar-sdk';

export const DEFAULT_FEE_PERCENTILE = 'p70';
export const DEFAULT_MAX_FEE_STROOPS = 100_000;
export const DEFAULT_FEE_CACHE_TTL_MS = 10_000;

const statsCache = new Map();
const inFlightRequests = new Map();
const serverIds = new WeakMap();
let nextServerId = 1;

function getCacheKey(server) {
    if (server.serverURL !== undefined && server.serverURL !== null) {
        const raw = typeof server.serverURL === 'string'
            ? server.serverURL
            : typeof server.serverURL.toString === 'function'
                ? server.serverURL.toString()
                : '';
        if (raw) return `url:${raw}`;
    }
    let id = serverIds.get(server);
    if (!id) {
        id = nextServerId++;
        serverIds.set(server, id);
    }
    return `server:${id}`;
}

function parsePositiveStroops(value) {
    if (value === undefined || value === null || value === '') return null;
    const num = typeof value === 'number' ? value : Number(String(value).trim());
    if (!Number.isFinite(num) || num <= 0) return null;
    return Math.floor(num);
}

export function clearFeeStatsCache() {
    statsCache.clear();
    inFlightRequests.clear();
}

export async function resolveBaseFee(server, options = {}) {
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

    let stats;
    const cached = !options.forceRefresh ? statsCache.get(cacheKey) : undefined;
    if (cached && ttlMs > 0 && nowFn() - cached.fetchedAt < ttlMs) {
        stats = cached.stats;
    }
    else {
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
        }
        catch {
            return fallback;
        }
        finally {
            inFlightRequests.delete(cacheKey);
        }
    }

    const rawCandidate = stats?.fee_charged?.[percentile] ??
        stats?.fee_charged?.mode ??
        stats?.last_ledger_base_fee;

    const parsed = parsePositiveStroops(rawCandidate);
    if (parsed === null) {
        return fallback;
    }

    const bounded = Math.min(Math.max(parsed, minBaseFee), effectiveCap);
    return String(bounded);
}
