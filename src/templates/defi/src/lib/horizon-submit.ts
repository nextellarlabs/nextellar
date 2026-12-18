/**
 * Horizon transaction submission with 504 timeout recovery (#1401).
 *
 * When Horizon returns HTTP 504 (Gateway Timeout / Transaction Timeout), the
 * transaction may already have been accepted into Stellar Core consensus.
 * Resubmitting blindly risks double-submission or false failures.
 *
 * This helper:
 * 1. Submits the signed transaction.
 * 2. On HTTP 504, surfaces a `pending_timeout_check` state and polls Horizon
 *    by the transaction hash for a bounded window.
 * 3. If the hash lands on-chain, returns the confirmed record (or throws if the
 *    landed transaction failed on-chain — never resubmitting).
 * 4. Only if the hash is confirmed not found (404) after the bounded window,
 *    resubmits the exact identical signed envelope.
 */

export type SubmissionStatus =
  | 'idle'
  | 'submitting'
  | 'pending_timeout_check'
  | 'confirmed'
  | 'failed';

export interface SubmitStatusInfo {
  txHash?: string;
  attempt?: number;
}

export interface SubmitWithTimeoutOptions {
  /** Total bounded duration in ms to poll by hash after a 504. Defaults to `30_000`. */
  pollTimeoutMs?: number;
  /** Delay in ms between hash lookups during 504 recovery. Defaults to `3_000`. */
  pollIntervalMs?: number;
  /** Maximum number of identical-envelope resubmits after a confirmed 404. Defaults to `1`. */
  maxResubmits?: number;
  /** Invoked whenever submission transitions state so the UI can show pending status. */
  onStatusChange?: (status: SubmissionStatus, info?: SubmitStatusInfo) => void;
  /** Injectable sleep for deterministic tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
}

export interface SubmittableTransactionLike {
  hash?: () => Uint8Array | Buffer;
}

export interface HorizonSubmitResponseLike {
  hash?: string;
  successful?: boolean;
}

export interface HorizonSubmitServerLike {
  submitTransaction(tx: SubmittableTransactionLike): Promise<HorizonSubmitResponseLike>;
  transactions?(): {
    transaction(hash: string): {
      call(): Promise<HorizonSubmitResponseLike>;
    };
  };
}

export const DEFAULT_504_POLL_TIMEOUT_MS = 30_000;
export const DEFAULT_504_POLL_INTERVAL_MS = 3_000;
export const DEFAULT_MAX_RESUBMITS = 1;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractHttpStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
  };
  for (const candidate of [e.response?.status, e.status, e.statusCode]) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/** True when Horizon failed submission with HTTP 504 (Transaction/Gateway Timeout). */
export function isHorizonTimeoutError(err: unknown): boolean {
  if (extractHttpStatus(err) === 504) return true;
  if (err && typeof err === 'object') {
    const title = (err as { response?: { data?: { title?: unknown } } }).response?.data?.title;
    if (typeof title === 'string' && /transaction timeout/i.test(title)) return true;
  }
  return false;
}

function isNotFoundError(err: unknown): boolean {
  if (extractHttpStatus(err) === 404) return true;
  if (err && typeof err === 'object') {
    const name = (err as { name?: unknown }).name;
    if (name === 'NotFoundError') return true;
  }
  return false;
}

function getTransactionHashHex(transaction: SubmittableTransactionLike): string | undefined {
  if (!transaction || typeof transaction.hash !== 'function') return undefined;
  try {
    const raw = transaction.hash();
    if (!raw) return undefined;
    return Array.from(raw, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return undefined;
  }
}

/**
 * Submit a signed Stellar transaction with safe Horizon 504 timeout handling.
 */
export async function submitTransactionWithTimeoutRecovery<
  TResult extends HorizonSubmitResponseLike = HorizonSubmitResponseLike,
>(
  server: HorizonSubmitServerLike,
  transaction: SubmittableTransactionLike,
  options: SubmitWithTimeoutOptions = {},
): Promise<TResult> {
  const pollTimeoutMs = options.pollTimeoutMs ?? DEFAULT_504_POLL_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_504_POLL_INTERVAL_MS;
  const maxResubmits = options.maxResubmits ?? DEFAULT_MAX_RESUBMITS;
  const sleepFn = options.sleep ?? defaultSleep;
  const nowFn = options.now ?? Date.now;
  const txHash = getTransactionHashHex(transaction);

  let attempt = 0;

  while (true) {
    attempt += 1;
    options.onStatusChange?.('submitting', { txHash, attempt });

    try {
      const result = (await server.submitTransaction(transaction)) as TResult;
      options.onStatusChange?.('confirmed', { txHash: result?.hash ?? txHash, attempt });
      return result;
    } catch (err: unknown) {
      const canRecover =
        isHorizonTimeoutError(err) &&
        Boolean(txHash) &&
        typeof server.transactions === 'function';

      if (!canRecover) {
        options.onStatusChange?.('failed', { txHash, attempt });
        throw err;
      }

      // Surface pending state while checking whether the timed-out tx landed.
      options.onStatusChange?.('pending_timeout_check', { txHash, attempt });

      const deadline = nowFn() + Math.max(pollTimeoutMs, 0);
      let confirmedNotFound = false;

      while (true) {
        try {
          const found = (await server.transactions!().transaction(txHash!).call()) as TResult;
          if (found && found.successful === false) {
            options.onStatusChange?.('failed', { txHash, attempt });
            const failedErr = Object.assign(
              new Error(`Transaction ${txHash} failed on-chain after submission timeout.`),
              { response: { status: 400, data: found }, txHash },
            );
            throw failedErr;
          }
          options.onStatusChange?.('confirmed', { txHash: found?.hash ?? txHash, attempt });
          return found;
        } catch (lookupErr: unknown) {
          // If the lookup itself threw our "failed on-chain" error, propagate immediately.
          if (
            lookupErr instanceof Error &&
            lookupErr.message.includes('failed on-chain after submission timeout')
          ) {
            throw lookupErr;
          }
          if (isNotFoundError(lookupErr)) {
            confirmedNotFound = true;
          } else {
            confirmedNotFound = false;
          }
        }

        const remaining = deadline - nowFn();
        if (remaining <= 0) break;
        await sleepFn(Math.min(pollIntervalMs, remaining));
      }

      // Only resubmit the identical envelope when the hash was confirmed not found.
      if (confirmedNotFound && attempt <= maxResubmits) {
        continue;
      }

      options.onStatusChange?.('failed', { txHash, attempt });
      throw err;
    }
  }
}
