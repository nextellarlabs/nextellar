/**
 * Horizon transaction submission with 504 timeout recovery (#1401).
 */

export const DEFAULT_504_POLL_TIMEOUT_MS = 30_000;
export const DEFAULT_504_POLL_INTERVAL_MS = 3_000;
export const DEFAULT_MAX_RESUBMITS = 1;

function defaultSleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractHttpStatus(err) {
    if (!err || typeof err !== 'object') return undefined;
    for (const candidate of [err.response?.status, err.status, err.statusCode]) {
        if (typeof candidate === 'number' && Number.isFinite(candidate)) {
            return candidate;
        }
    }
    return undefined;
}

export function isHorizonTimeoutError(err) {
    if (extractHttpStatus(err) === 504) return true;
    if (err && typeof err === 'object') {
        const title = err.response?.data?.title;
        if (typeof title === 'string' && /transaction timeout/i.test(title)) return true;
    }
    return false;
}

function isNotFoundError(err) {
    if (extractHttpStatus(err) === 404) return true;
    if (err && typeof err === 'object' && err.name === 'NotFoundError') return true;
    return false;
}

function getTransactionHashHex(transaction) {
    if (!transaction || typeof transaction.hash !== 'function') return undefined;
    try {
        const raw = transaction.hash();
        if (!raw) return undefined;
        return Array.from(raw, (b) => b.toString(16).padStart(2, '0')).join('');
    }
    catch {
        return undefined;
    }
}

export async function submitTransactionWithTimeoutRecovery(server, transaction, options = {}) {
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
            const result = await server.submitTransaction(transaction);
            options.onStatusChange?.('confirmed', { txHash: result?.hash ?? txHash, attempt });
            return result;
        }
        catch (err) {
            const canRecover = isHorizonTimeoutError(err) &&
                Boolean(txHash) &&
                typeof server.transactions === 'function';

            if (!canRecover) {
                options.onStatusChange?.('failed', { txHash, attempt });
                throw err;
            }

            options.onStatusChange?.('pending_timeout_check', { txHash, attempt });

            const deadline = nowFn() + Math.max(pollTimeoutMs, 0);
            let confirmedNotFound = false;

            while (true) {
                try {
                    const found = await server.transactions().transaction(txHash).call();
                    if (found && found.successful === false) {
                        options.onStatusChange?.('failed', { txHash, attempt });
                        throw Object.assign(
                            new Error(`Transaction ${txHash} failed on-chain after submission timeout.`),
                            { response: { status: 400, data: found }, txHash },
                        );
                    }
                    options.onStatusChange?.('confirmed', { txHash: found?.hash ?? txHash, attempt });
                    return found;
                }
                catch (lookupErr) {
                    if (lookupErr instanceof Error &&
                        lookupErr.message.includes('failed on-chain after submission timeout')) {
                        throw lookupErr;
                    }
                    confirmedNotFound = isNotFoundError(lookupErr);
                }

                const remaining = deadline - nowFn();
                if (remaining <= 0) break;
                await sleepFn(Math.min(pollIntervalMs, remaining));
            }

            if (confirmedNotFound && attempt <= maxResubmits) {
                continue;
            }

            options.onStatusChange?.('failed', { txHash, attempt });
            throw err;
        }
    }
}
