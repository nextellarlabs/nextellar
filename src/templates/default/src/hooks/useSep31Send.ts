'use client';

import { useCallback, useRef, useState } from 'react';
import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Memo,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { useWalletConfig } from '../contexts';
import {
  fetchSep31Info,
  fetchSep31Transaction,
  isSep31Terminal,
  postSep31Transaction,
  type Sep31Info,
  type Sep31PostTransactionRequest,
  type Sep31Transaction,
  type Sep31TransactionRecord,
  type Sep31TransactionStatus,
} from '../lib/sep31';

// ── Types ──────────────────────────────────────────────────────────────────────

/**
 * - `idle`         nothing started
 * - `loading`      an HTTP call or Horizon submission is in progress
 * - `pending`      the Stellar payment was sent; waiting for anchor confirmation
 * - `completed`    the anchor confirmed successful receipt (`status: 'completed'`)
 * - `failed`       the anchor reported an error or refund, or the payment failed
 * - `error`        a protocol or network error — see `error`
 */
export type Sep31SendStatus =
  | 'idle'
  | 'loading'
  | 'pending'
  | 'completed'
  | 'failed'
  | 'error';

export interface Sep31SendParams {
  /** Asset code the sender is sending (e.g. `'USDC'`). */
  assetCode: string;
  /** Asset issuer Stellar public key. */
  assetIssuer: string;
  /** Amount to send, as a string decimal. */
  amount: string;
  /** SEP-10 JWT authorizing the request. */
  authToken: string;
  /** Sending account Stellar public key. */
  senderAccount: string;
  /** Anchor-assigned sender id (from SEP-12 `GET /customer`), if required. */
  senderId?: string;
  /** Anchor-assigned receiver id (from SEP-12 `GET /customer`), if required. */
  receiverId?: string;
  /** Firm SEP-38 quote id, if the anchor requires or supports one. */
  quoteId?: string;
  /** Language for anchor-provided descriptions. */
  lang?: string;
  /** Extra fields the anchor requires from `/info` `sender_fields`/`receiver_fields`. */
  fields?: Sep31PostTransactionRequest['fields'];
}

export interface UseSep31SendOptions {
  /** The anchor's `DIRECT_PAYMENT_SERVER` URL (from `stellar.toml`). */
  directPaymentServer: string;
  /**
   * Horizon URL used to load the sender account and submit the payment.
   * Defaults to `'https://horizon-testnet.stellar.org'`.
   */
  horizonUrl?: string;
  /**
   * Stellar network.
   * Defaults to `'TESTNET'`.
   */
  network?: 'TESTNET' | 'PUBLIC';
  /** Custom fetch implementation, e.g. for tests. */
  fetchImpl?: typeof fetch;
  /**
   * How often to poll `GET /transactions/:id` while `status === 'pending'`.
   * Set to `0` to disable automatic polling. Defaults to `5000` ms.
   */
  pollIntervalMs?: number;
  /** Called on every transaction status update during polling. */
  onUpdate?: (record: Sep31TransactionRecord) => void;
}

export interface UseSep31SendReturn {
  /**
   * Loads `GET /info` and stores it in `info`.
   * Call this first to verify the asset is supported and read required fields.
   */
  getInfo: () => Promise<Sep31Info>;
  /**
   * Runs the full SEP-31 send flow:
   *  1. `POST /transactions` to create the anchor transaction.
   *  2. Build and submit a Stellar payment to `stellarAccountId` with the
   *     `stellarMemo` returned by the anchor.
   *  3. Poll `GET /transactions/:id` until a terminal status is reached.
   *
   * Returns the initial `Sep31Transaction` (account + memo) immediately after
   * step 1 so the caller can display the transaction id while polling continues.
   */
  send: (params: Sep31SendParams) => Promise<Sep31Transaction>;
  /**
   * Polls `GET /transactions/:id` once and stores the result in `transaction`.
   * Useful for manual refresh outside the automatic polling loop.
   */
  pollTransaction: (id: string, authToken: string) => Promise<Sep31TransactionRecord>;
  /** Stops any in-progress polling without resetting other state. */
  stopPolling: () => void;
  /** Clears all state and stops polling. */
  reset: () => void;

  info: Sep31Info | undefined;
  /** The initial transaction returned by `POST /transactions` (account + memo). */
  pendingTx: Sep31Transaction | undefined;
  /** The most recent status record from `GET /transactions/:id`. */
  transaction: Sep31TransactionRecord | undefined;
  status: Sep31SendStatus;
  loading: boolean;
  error: Error | null;
}

// ── Defaults ──────────────────────────────────────────────────────────────────

const DEFAULT_HORIZON_URL = 'https://horizon-testnet.stellar.org';
const DEFAULT_NETWORK = 'TESTNET';
const DEFAULT_POLL_MS = 5000;

// ── Hook ──────────────────────────────────────────────────────────────────────

/**
 * React hook for the SEP-31 cross-border payment flow.
 *
 * Covers `GET /info`, `POST /transactions`, building and submitting the
 * Stellar payment to the receiving anchor, and polling `GET /transactions/:id`.
 *
 * Uses the same `loading`/`error`/`network` conventions as the sibling hooks
 * (`useSep6`, `useStellarPayment`, `useSep38Quote`).
 *
 * @example
 * ```tsx
 * const sep31 = useSep31Send({
 *   directPaymentServer: 'https://anchor.example.org/sep31',
 *   horizonUrl: 'https://horizon.stellar.org',
 *   network: 'PUBLIC',
 * });
 *
 * // 1. Load anchor info
 * await sep31.getInfo();
 * const assetInfo = sep31.info?.receive['USDC'];
 *
 * // 2. Send — builds and submits the Stellar tx, then polls status
 * const tx = await sep31.send({
 *   assetCode: 'USDC',
 *   assetIssuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
 *   amount: '100',
 *   authToken: jwt,
 *   senderAccount: 'GABC...',
 *   senderId: 'sender-kyc-id',
 *   receiverId: 'receiver-kyc-id',
 *   // ⚠️ DEV-ONLY: pass secret to sign inline; omit it to build XDR for an external wallet
 *   secret: 'SABC...',
 * });
 * console.log('Transaction id:', tx.id);
 * ```
 */
export function useSep31Send(options: UseSep31SendOptions): UseSep31SendReturn {
  const providerConfig = useWalletConfig();
  const {
    directPaymentServer,
    horizonUrl = providerConfig?.horizonUrl ?? DEFAULT_HORIZON_URL,
    network = DEFAULT_NETWORK,
    fetchImpl,
    pollIntervalMs = DEFAULT_POLL_MS,
    onUpdate,
  } = options;

  // ── State ──────────────────────────────────────────────────────────────────

  const [info, setInfo] = useState<Sep31Info | undefined>(undefined);
  const [pendingTx, setPendingTx] = useState<Sep31Transaction | undefined>(undefined);
  const [transaction, setTransaction] = useState<Sep31TransactionRecord | undefined>(undefined);
  const [status, setStatus] = useState<Sep31SendStatus>('idle');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  // Guards against stale responses overwriting a newer request's result.
  const requestIdRef = useRef(0);
  // Polling timer handle.
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Track latest authToken for polling callbacks without re-creating the timer.
  const authTokenRef = useRef<string>('');
  // onUpdate ref so the caller can swap it without restarting the timer.
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;

  // ── Helpers ────────────────────────────────────────────────────────────────

  const getNetworkPassphrase = useCallback((): string => {
    return network === 'PUBLIC' ? Networks.PUBLIC : Networks.TESTNET;
  }, [network]);

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  // ── run — shared loading/error wrapper ────────────────────────────────────

  const run = useCallback(
    async <T>(task: () => Promise<T>, apply: (value: T) => void): Promise<T> => {
      const requestId = ++requestIdRef.current;
      setLoading(true);
      setError(null);
      try {
        const value = await task();
        if (requestIdRef.current === requestId) apply(value);
        return value;
      } catch (err) {
        const e = err instanceof Error ? err : new Error(String(err));
        if (requestIdRef.current === requestId) {
          setError(e);
          setStatus('error');
        }
        throw e;
      } finally {
        if (requestIdRef.current === requestId) setLoading(false);
      }
    },
    [],
  );

  // ── getInfo ───────────────────────────────────────────────────────────────

  const getInfo = useCallback(
    () =>
      run(
        () => fetchSep31Info({ directPaymentServer, authToken: '', fetchImpl }),
        setInfo,
      ),
    [run, directPaymentServer, fetchImpl],
  );

  // ── pollTransaction ───────────────────────────────────────────────────────

  const pollTransaction = useCallback(
    (id: string, authToken: string) =>
      run(
        () => fetchSep31Transaction({ directPaymentServer, authToken, id, fetchImpl }),
        setTransaction,
      ),
    [run, directPaymentServer, fetchImpl],
  );

  // ── startPolling ──────────────────────────────────────────────────────────

  const startPolling = useCallback(
    (id: string) => {
      if (pollIntervalMs <= 0) return;
      clearPollTimer();

      const tick = async () => {
        const authToken = authTokenRef.current;
        let record: Sep31TransactionRecord;
        try {
          record = await fetchSep31Transaction({ directPaymentServer, authToken, id, fetchImpl });
        } catch {
          // Transient failures are ignored; next tick retries.
          return;
        }

        setTransaction(record);
        onUpdateRef.current?.(record);

        if (isSep31Terminal(record.status)) {
          clearPollTimer();
          const terminalStatus: Sep31TransactionStatus = record.status;
          setStatus(terminalStatus === 'completed' ? 'completed' : 'failed');
        }
      };

      pollTimerRef.current = setInterval(() => {
        void tick();
      }, pollIntervalMs);
    },
    [clearPollTimer, directPaymentServer, fetchImpl, pollIntervalMs],
  );

  // ── send ──────────────────────────────────────────────────────────────────

  const send = useCallback(
    async (params: Sep31SendParams & { secret?: string }): Promise<Sep31Transaction> => {
      clearPollTimer();
      const requestId = ++requestIdRef.current;
      authTokenRef.current = params.authToken;

      setLoading(true);
      setError(null);
      setStatus('loading');
      setPendingTx(undefined);
      setTransaction(undefined);

      try {
        // ── Step 1: Create the anchor transaction ──────────────────────────
        const anchorTx = await postSep31Transaction({
          directPaymentServer,
          authToken: params.authToken,
          assetCode: params.assetCode,
          assetIssuer: params.assetIssuer,
          amount: params.amount,
          senderId: params.senderId,
          receiverId: params.receiverId,
          quoteId: params.quoteId,
          lang: params.lang,
          fields: params.fields,
          fetchImpl,
        });

        if (requestIdRef.current !== requestId) {
          throw new Error('Request superseded.');
        }

        setPendingTx(anchorTx);

        // ── Step 2: Build and submit the Stellar payment ───────────────────
        const server = new Horizon.Server(horizonUrl);
        const account = await server.loadAccount(params.senderAccount);

        const asset = new Asset(params.assetCode, params.assetIssuer);

        const txBuilder = new TransactionBuilder(account, {
          fee: BASE_FEE,
          networkPassphrase: getNetworkPassphrase(),
        });

        txBuilder.addOperation(
          Operation.payment({
            destination: anchorTx.stellarAccountId,
            asset,
            amount: params.amount,
          }),
        );

        // Apply the memo returned by the anchor.
        const { stellarMemoType, stellarMemo } = anchorTx;
        if (stellarMemoType === 'text') {
          txBuilder.addMemo(Memo.text(stellarMemo));
        } else if (stellarMemoType === 'id') {
          txBuilder.addMemo(Memo.id(stellarMemo));
        } else {
          // 'hash' — the anchor returns a base64-encoded 32-byte value.
          txBuilder.addMemo(Memo.hash(Buffer.from(stellarMemo, 'base64')));
        }

        txBuilder.setTimeout(30);
        const stellarTx = txBuilder.build();

        if (params.secret) {
          // Dev-only inline signing path.
          const keypair = Keypair.fromSecret(params.secret);
          stellarTx.sign(keypair);
          await server.submitTransaction(stellarTx);
        } else {
          // Return unsigned XDR for the caller to sign externally.
          // The hook still transitions to 'pending' — the caller owns submission.
          if (requestIdRef.current === requestId) {
            setLoading(false);
            setStatus('pending');
            startPolling(anchorTx.id);
          }
          return anchorTx;
        }

        if (requestIdRef.current !== requestId) {
          throw new Error('Request superseded.');
        }

        // ── Step 3: Transition to pending and start polling ────────────────
        setStatus('pending');
        startPolling(anchorTx.id);

        return anchorTx;
      } catch (err) {
        const e = err instanceof Error ? err : new Error(String(err));
        if (requestIdRef.current === requestId) {
          setError(e);
          setStatus('error');
        }
        throw e;
      } finally {
        if (requestIdRef.current === requestId) {
          setLoading(false);
        }
      }
    },
    [
      clearPollTimer,
      directPaymentServer,
      fetchImpl,
      getNetworkPassphrase,
      horizonUrl,
      startPolling,
    ],
  );

  // ── stopPolling / reset ───────────────────────────────────────────────────

  const stopPolling = useCallback(() => {
    clearPollTimer();
  }, [clearPollTimer]);

  const reset = useCallback(() => {
    requestIdRef.current += 1;
    clearPollTimer();
    setInfo(undefined);
    setPendingTx(undefined);
    setTransaction(undefined);
    setStatus('idle');
    setLoading(false);
    setError(null);
  }, [clearPollTimer]);

  return {
    getInfo,
    send,
    pollTransaction,
    stopPolling,
    reset,
    info,
    pendingTx,
    transaction,
    status,
    loading,
    error,
  };
}
