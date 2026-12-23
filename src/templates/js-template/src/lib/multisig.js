/**
 * Multi-signature transaction helpers.
 *
 * Builds a transaction, collects signatures from several signers (each signing
 * the same XDR on their own device), and tells you which of the account's
 * signers have signed and whether the account's threshold is met. Works for
 * classic and Soroban transactions: both are signed over the same transaction
 * hash. Soroban *auth entries* are separate and are not covered here.
 *
 * Signer types counted toward the threshold:
 *   - ed25519_public_key — a signature whose hint matches and that verifies
 *     against the transaction hash
 *   - preauth_tx         — when the pre-authorized hash equals this transaction's hash
 *   - sha256_hash        — when a "signature" is the preimage of the signer's hash
 * ed25519_signed_payload signers are reported but not counted.
 *
 * Thresholds follow Stellar's rules: each operation needs the low, medium or
 * high threshold of its effective source account (`op.source ?? tx.source`),
 * and the transaction source always needs at least its low threshold. A
 * threshold of 0 still needs at least one valid signature, so the effective
 * required weight is max(threshold, 1).
 *
 * Fee-bump transactions are unwrapped so signature evaluation, threshold
 * derivation, and signature merging consistently operate on the inner
 * transaction's hash, operations, and signatures.
 *
 * Stellar enforces a maximum of 20 signatures per transaction envelope.
 */

import {
    BASE_FEE,
    FeeBumpTransaction,
    Keypair,
    StrKey,
    TransactionBuilder,
    hash,
} from '@stellar/stellar-sdk';
import { resolveBaseFee } from './horizon-fees';

// ── Thresholds ─────────────────────────────────────────────────────────────────

export const MAX_SIGNATURES = 20;

const LOW_THRESHOLD_OPS = new Set(['allowTrust', 'bumpSequence', 'setTrustLineFlags']);

const LEVEL_RANK = { low: 0, medium: 1, high: 2 };

/**
 * Threshold level a single operation requires, per Stellar's operation list.
 * @param {{type: string, [key: string]: unknown}} op
 * @returns {'low'|'medium'|'high'}
 */
export function thresholdLevelForOperation(op) {
    if (op.type === 'accountMerge') return 'high';
    if (op.type === 'setOptions') {
        const changesAuth = ['signer', 'masterWeight', 'lowThreshold', 'medThreshold', 'highThreshold'].some(
            (field) => op[field] !== undefined,
        );
        return changesAuth ? 'high' : 'medium';
    }
    if (LOW_THRESHOLD_OPS.has(op.type)) return 'low';
    return 'medium';
}

function unwrapTransaction(tx) {
    return tx instanceof FeeBumpTransaction ? tx.innerTransaction : tx;
}

/**
 * Highest threshold level required for each effective source account in the
 * transaction. The transaction source always requires at least `'low'`.
 * @param {import('@stellar/stellar-sdk').Transaction | import('@stellar/stellar-sdk').FeeBumpTransaction} tx
 * @returns {Record<string, 'low'|'medium'|'high'>}
 */
export function thresholdLevelsBySource(tx) {
    const inner = unwrapTransaction(tx);
    const levels = { [inner.source]: 'low' };
    for (const op of inner.operations) {
        const effectiveSource = op.source ?? inner.source;
        const next = thresholdLevelForOperation(op);
        const current = levels[effectiveSource];
        if (!current || LEVEL_RANK[next] > LEVEL_RANK[current]) {
            levels[effectiveSource] = next;
        }
    }
    return levels;
}

/**
 * Highest threshold level required by any operation in the transaction.
 * @param {import('@stellar/stellar-sdk').Transaction | import('@stellar/stellar-sdk').FeeBumpTransaction} tx
 * @returns {'low'|'medium'|'high'}
 */
export function thresholdLevelForTransaction(tx) {
    const inner = unwrapTransaction(tx);
    return inner.operations.reduce((level, op) => {
        const next = thresholdLevelForOperation(op);
        return LEVEL_RANK[next] > LEVEL_RANK[level] ? next : level;
    }, 'low');
}

/**
 * @param {{thresholds: {low_threshold: number, med_threshold: number, high_threshold: number}}} account
 * @param {'low'|'medium'|'high'} level
 * @returns {number}
 */
export function requiredWeightFor(account, level) {
    const { low_threshold, med_threshold, high_threshold } = account.thresholds;
    const threshold = level === 'high' ? high_threshold : level === 'medium' ? med_threshold : low_threshold;
    return Math.max(Number(threshold) || 0, 1);
}

// ── Signature evaluation ───────────────────────────────────────────────────────

function sameBytes(a, b) {
    return Buffer.from(a).equals(Buffer.from(b));
}

function evaluateAccountSignatures(txHash, signatures, account, level, matched) {
    const signers = account.signers.map((signer) => {
        let signed = false;
        let supported = true;

        try {
            if (signer.type === 'ed25519_public_key') {
                const kp = Keypair.fromPublicKey(signer.key);
                const hint = kp.signatureHint();
                signatures.forEach((sig, i) => {
                    if (!signed && sameBytes(sig.hint(), hint) && kp.verify(txHash, sig.signature())) {
                        signed = true;
                        matched.add(i);
                    }
                });
            }
            else if (signer.type === 'preauth_tx') {
                signed = sameBytes(StrKey.decodePreAuthTx(signer.key), txHash);
            }
            else if (signer.type === 'sha256_hash') {
                const expected = StrKey.decodeSha256Hash(signer.key);
                const hint = expected.subarray(expected.length - 4);
                signatures.forEach((sig, i) => {
                    if (!signed && sameBytes(sig.hint(), hint) && sameBytes(hash(sig.signature()), expected)) {
                        signed = true;
                        matched.add(i);
                    }
                });
            }
            else {
                supported = false;
            }
        }
        catch {
            // A malformed signer key cannot have signed.
            signed = false;
        }

        return { ...signer, signed, supported };
    });

    const requiredWeight = requiredWeightFor(account, level);
    const signedWeight = signers.filter((s) => s.signed).reduce((sum, s) => sum + s.weight, 0);

    return {
        source: account.id,
        thresholdLevel: level,
        requiredWeight,
        signedWeight,
        thresholdMet: signedWeight >= requiredWeight,
        signers,
        pendingSigners: signers.filter((s) => s.supported && !s.signed && s.weight > 0),
    };
}

/**
 * Evaluate which signers have validly signed `tx` across all effective source
 * accounts. Fee-bump transactions are evaluated against their inner transaction
 * hash, operations, and signatures.
 *
 * @param {import('@stellar/stellar-sdk').Transaction | import('@stellar/stellar-sdk').FeeBumpTransaction} tx
 * @param {object | Array<object>} account
 * @param {'low'|'medium'|'high'} [level]
 */
export function evaluateSignatures(tx, account, level) {
    const inner = unwrapTransaction(tx);
    const txHash = inner.hash();
    const signatures = inner.signatures;
    const matched = new Set();

    const accountList = Array.isArray(account) ? account : [account];
    const accountsById = new Map(accountList.map((a) => [a.id, a]));
    const levelsBySource = thresholdLevelsBySource(inner);

    const sourceStatuses = Object.entries(levelsBySource).map(([sourceId, sourceLevel]) => {
        const effectiveLevel = level !== undefined && sourceId === inner.source ? level : sourceLevel;
        const acct = accountsById.get(sourceId);
        if (!acct) {
            return {
                source: sourceId,
                thresholdLevel: effectiveLevel,
                requiredWeight: 1,
                signedWeight: 0,
                thresholdMet: false,
                signers: [],
                pendingSigners: [],
                missingAccount: true,
            };
        }
        return evaluateAccountSignatures(txHash, signatures, acct, effectiveLevel, matched);
    });

    const primaryStatus =
        sourceStatuses.find((s) => s.source === inner.source && !s.missingAccount) ??
        (accountList[0]
            ? evaluateAccountSignatures(
                txHash,
                signatures,
                accountList[0],
                level ?? thresholdLevelForTransaction(inner),
                matched,
            )
            : sourceStatuses[0]);

    return {
        thresholdLevel: primaryStatus.thresholdLevel,
        requiredWeight: primaryStatus.requiredWeight,
        signedWeight: primaryStatus.signedWeight,
        thresholdMet: sourceStatuses.every((s) => s.thresholdMet),
        signers: primaryStatus.signers,
        pendingSigners: primaryStatus.pendingSigners,
        unknownSignatures: signatures.length - matched.size,
        sourceStatuses,
    };
}

// ── Building ───────────────────────────────────────────────────────────────────

/**
 * @param {{source: import('@stellar/stellar-sdk').Account, operations: Array, networkPassphrase: string, fee?: string, timeoutSeconds?: number, memo?: import('@stellar/stellar-sdk').Memo}} params
 * @returns {import('@stellar/stellar-sdk').Transaction}
 */
export function buildMultisigTransaction(params) {
    const { source, operations, networkPassphrase, fee = BASE_FEE, timeoutSeconds = 3600, memo } = params;
    if (!operations.length) {
        throw new MultisigError('buildMultisigTransaction: at least one operation is required.');
    }
    const builder = new TransactionBuilder(source, { fee, networkPassphrase });
    operations.forEach((op) => builder.addOperation(op));
    if (memo) builder.addMemo(memo);
    return builder.setTimeout(timeoutSeconds).build();
}

export async function buildMultisigTransactionWithFeeStats(params) {
    const { server, fee, feePercentile, maxFeeStroops, ...rest } = params;
    const resolvedFee = await resolveBaseFee(server, {
        fee,
        percentile: feePercentile,
        maxFeeStroops,
    });
    return buildMultisigTransaction({ ...rest, fee: resolvedFee });
}

export class MultisigError extends Error {
    constructor(message) {
        super(message);
        this.name = 'MultisigError';
    }
}

// ── Session ────────────────────────────────────────────────────────────────────

function parse(txOrXdr, networkPassphrase) {
    if (typeof txOrXdr !== 'string') return txOrXdr;
    try {
        return TransactionBuilder.fromXDR(txOrXdr, networkPassphrase);
    }
    catch (err) {
        throw new MultisigError(`Invalid transaction XDR: ${err.message}`);
    }
}

function signatureKey(sig) {
    return `${Buffer.from(sig.hint()).toString('hex')}:${Buffer.from(sig.signature()).toString('hex')}`;
}

/**
 * Track signature collection for one transaction.
 *
 * @param {{transaction: string|object, networkPassphrase: string, account: object, thresholdLevel?: 'low'|'medium'|'high'}} params
 *
 * @example
 * const session = createMultisigSession({ transaction: xdr, networkPassphrase, account });
 * session.addSignedXdr(signedByAlice);
 * session.addSignedXdr(signedByBob);
 * if (session.status().thresholdMet) await server.submitTransaction(session.transaction);
 */
export function createMultisigSession(params) {
    const { networkPassphrase, account, accounts = [] } = params;
    const allAccounts = [...(Array.isArray(account) ? account : [account]), ...accounts];
    const tx = parse(params.transaction, networkPassphrase);
    const inner = unwrapTransaction(tx);
    const txHash = inner.hash();

    const status = () => evaluateSignatures(tx, allAccounts, params.thresholdLevel);

    return {
        transaction: tx,
        addSignedXdr(signedXdr) {
            const signed = unwrapTransaction(parse(signedXdr, networkPassphrase));
            if (!sameBytes(signed.hash(), txHash)) {
                throw new MultisigError('Signed XDR is for a different transaction (hash mismatch).');
            }
            const existing = new Set(inner.signatures.map(signatureKey));
            const toAdd = [];
            for (const sig of signed.signatures) {
                const key = signatureKey(sig);
                if (!existing.has(key)) {
                    toAdd.push(sig);
                    existing.add(key);
                }
            }
            if (inner.signatures.length + toAdd.length > MAX_SIGNATURES) {
                throw new MultisigError(
                    `Transaction cannot have more than ${MAX_SIGNATURES} signatures.`,
                );
            }
            inner.signatures.push(...toAdd);
            return status();
        },
        addSignature(publicKey, signatureBase64) {
            if (inner.signatures.length >= MAX_SIGNATURES) {
                throw new MultisigError(
                    `Transaction cannot have more than ${MAX_SIGNATURES} signatures.`,
                );
            }
            try {
                inner.addSignature(publicKey, signatureBase64);
            }
            catch (err) {
                throw new MultisigError(`Invalid signature for ${publicKey}: ${err.message}`);
            }
            return status();
        },
        signWith(keypair) {
            if (inner.signatures.length >= MAX_SIGNATURES) {
                throw new MultisigError(
                    `Transaction cannot have more than ${MAX_SIGNATURES} signatures.`,
                );
            }
            inner.sign(keypair);
            return status();
        },
        status,
        toXDR: () => {
            if (tx instanceof FeeBumpTransaction) {
                const envelope = tx.toEnvelope();
                envelope.feeBump().tx().innerTx().v1().signatures([...inner.signatures]);
                return envelope.toXDR('base64');
            }
            return tx.toXDR();
        },
    };
}
