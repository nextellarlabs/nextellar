export interface HorizonRateLimiterOptions {
  maxRequestsPerWindow?: number;
  windowMs?: number;
  defaultBackoffMs?: number;
}

type HeaderContainer =
  | Headers
  | { get?: (name: string) => string | null | undefined }
  | Record<string, unknown>;

function readHeaderValue(headers: unknown, headerName: string): string | undefined {
  if (!headers || typeof headers !== 'object') {
    return undefined;
  }

  const candidate = headers as HeaderContainer;
  if (typeof (candidate as { get?: unknown }).get === 'function') {
    const val = (candidate as { get: (name: string) => unknown }).get(headerName);
    if (typeof val === 'string') return val;
    if (typeof val === 'number') return String(val);
    return undefined;
  }

  const target = headerName.toLowerCase();
  for (const [key, rawValue] of Object.entries(candidate as Record<string, unknown>)) {
    if (key.toLowerCase() !== target) continue;
    const val = Array.isArray(rawValue) ? rawValue[0] : rawValue;
    if (typeof val === 'string') return val;
    if (typeof val === 'number') return String(val);
    return undefined;
  }

  return undefined;
}

/**
 * Parses an HTTP `Retry-After` header value in either delta-seconds or
 * HTTP-date format into milliseconds relative to `now`. Returns `undefined`
 * if the value is missing or malformed.
 */
export function parseRetryAfterMs(
  value: string | number | null | undefined,
  now: number = Date.now(),
): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.round(value * 1000) : undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : undefined;
  }
  const parsedDateMs = Date.parse(trimmed);
  if (Number.isNaN(parsedDateMs)) return undefined;
  return Math.max(0, parsedDateMs - now);
}

export class HorizonRateLimiter {
  private requests: number[] = [];
  private maxRequests: number;
  private windowMs: number;
  private defaultBackoffMs: number;
  private rateLimitedUntil: number = 0;

  constructor(options: HorizonRateLimiterOptions = {}) {
    this.maxRequests = options.maxRequestsPerWindow ?? 30;
    this.windowMs = options.windowMs ?? 10_000;
    this.defaultBackoffMs = options.defaultBackoffMs ?? 5_000;
  }

  public isRateLimited(): boolean {
    const now = Date.now();
    if (now < this.rateLimitedUntil) {
      return true;
    }
    this.cleanWindow(now);
    return this.requests.length >= this.maxRequests;
  }

  public getRemainingCooldownMs(): number {
    const now = Date.now();
    if (now < this.rateLimitedUntil) {
      return this.rateLimitedUntil - now;
    }
    return 0;
  }

  public getWaitTimeMs(): number {
    const now = Date.now();
    const cooldownRemaining = Math.max(0, this.rateLimitedUntil - now);
    this.cleanWindow(now);

    let windowRemaining = 0;
    if (this.requests.length >= this.maxRequests) {
      const thresholdIndex = this.requests.length - this.maxRequests;
      const oldestBlockingTimestamp = this.requests[thresholdIndex];
      if (oldestBlockingTimestamp !== undefined) {
        windowRemaining = Math.max(0, oldestBlockingTimestamp + this.windowMs - now);
      }
    }

    return Math.max(cooldownRemaining, windowRemaining);
  }

  public record429(retryAfter?: number | string): void {
    const now = Date.now();
    const parsedMs = parseRetryAfterMs(retryAfter, now);
    const backoffMs = parsedMs !== undefined ? parsedMs : this.defaultBackoffMs;
    this.rateLimitedUntil = Math.max(this.rateLimitedUntil, now + backoffMs);
  }

  public reset(): void {
    this.requests = [];
    this.rateLimitedUntil = 0;
  }

  private cleanWindow(now: number): void {
    const cutoff = now - this.windowMs;
    this.requests = this.requests.filter((timestamp) => timestamp > cutoff);
  }

  public async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (this.isRateLimited()) {
      const remaining = this.getWaitTimeMs() || 1000;
      throw new Error(
        `Client rate-limit guard active. Please wait ${Math.ceil(remaining / 1000)}s before retrying.`,
      );
    }

    try {
      return await fn();
    } catch (error: unknown) {
      const err = error as {
        status?: unknown;
        headers?: unknown;
        response?: { status?: unknown; headers?: unknown };
      };
      if (err?.response?.status === 429 || err?.status === 429) {
        const headers = err?.response?.headers ?? err?.headers;
        const retryAfterHeader = readHeaderValue(headers, 'Retry-After');
        this.record429(retryAfterHeader);
      }
      throw error;
    } finally {
      this.requests.push(Date.now());
    }
  }
}

export const globalHorizonRateLimiter = new HorizonRateLimiter();
