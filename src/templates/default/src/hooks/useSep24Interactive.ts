'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Sep24Error,
  buildSep24InteractiveUrl,
  fetchSep24Transaction,
  isSep24InteractiveComplete,
  isSep24Terminal,
  parseSep24Message,
  startSep24Interactive,
  type Sep24Kind,
  type Sep24Transaction,
} from '../lib/sep24';

// ── Types ──────────────────────────────────────────────────────────────────────

/**
 * - `idle`         nothing started
 * - `starting`     requesting the interactive URL from the anchor
 * - `interactive`  the anchor's form is open (popup or iframe)
 * - `pending`      the user finished the form; the anchor/wallet still has work
 *                  to do (e.g. `pending_user_transfer_start` for a withdrawal)
 * - `completed`    terminal success (`completed` or `refunded`)
 * - `failed`       terminal failure (`error`, `expired`, `no_market`, …)
 * - `closed`       the user closed the window before finishing
 * - `auth_expired` anchor returned HTTP 401 (expired SEP-10 JWT); polling stopped
 * - `error`        the request or popup failed (see `error`)
 */
export type Sep24FlowStatus =
  | 'idle'
  | 'starting'
  | 'interactive'
  | 'pending'
  | 'completed'
  | 'failed'
  | 'closed'
  | 'auth_expired'
  | 'error';

export interface Sep24WithdrawalInstructions {
  transactionId: string;
  destination: string;
  amount?: string;
  memo?: string;
  memoType?: string;
  assetCode?: string;
  assetIssuer?: string;
}

export interface Sep24StartOptions {
  transferServer: string;
  kind: Sep24Kind;
  authToken: string;
  assetCode: string;
  assetIssuer?: string;
  account?: string;
  amount?: string;
  lang?: string;
  extra?: Record<string, string>;
  /** `popup` opens a window (default); `iframe` only exposes `url` for <Sep24InteractiveFrame>. */
  mode?: 'popup' | 'iframe';
  /**
   * When `true` (or when `callback === 'none'`), sever `popup.opener = null`
   * before navigating so the anchor page cannot access `window.opener`.
   * Leave `false`/unset when relying on `callback=postMessage` from the popup.
   */
  noopener?: boolean;
  /** `'postMessage'` (default) appends `callback=postMessage`; `'none'` relies on polling and enforces `noopener`. */
  callback?: 'postMessage' | 'none';
}

export interface UseSep24InteractiveOptions {
  fetchImpl?: typeof fetch;
  /** Poll GET /transaction every N ms while the flow is open. 0 disables polling. Default 5000. */
  pollIntervalMs?: number;
  /** Close the popup once the user finishes the form. Default true. */
  closePopupOnComplete?: boolean;
  /** Injected for tests; defaults to `window.open`. */
  openWindow?: (url: string, name: string, features: string) => Window | null;
  /** Called on every transaction update (message or poll). */
  onUpdate?: (transaction: Sep24Transaction) => void;
  /**
   * Called once when a withdrawal reaches `pending_user_transfer_start` with
   * anchor deposit/transfer instructions (`withdraw_anchor_account`, memo, amount).
   */
  onWithdrawalReady?: (
    instructions: Sep24WithdrawalInstructions,
    transaction: Sep24Transaction,
  ) => void | Promise<void>;
  /** Called when the anchor rejects a request with HTTP 401 (expired SEP-10 JWT). */
  onAuthExpired?: (error: Error) => void;
}

export interface UseSep24InteractiveReturn {
  start: (options: Sep24StartOptions) => Promise<void>;
  cancel: () => void;
  reset: () => void;
  status: Sep24FlowStatus;
  /** Interactive URL (with callback=postMessage unless callback='none') — render in an iframe or as a fallback link if the popup was blocked. */
  url: string | null;
  transactionId: string | null;
  transaction: Sep24Transaction | null;
  /** Populated when a withdrawal reaches `pending_user_transfer_start` and provides transfer details. */
  withdrawalInstructions: Sep24WithdrawalInstructions | null;
  error: Error | null;
}

const POPUP_FEATURES = 'popup=yes,width=500,height=800';

function statusFor(tx: Sep24Transaction): Sep24FlowStatus | null {
  if (isSep24Terminal(tx.status)) {
    return tx.status === 'completed' || tx.status === 'refunded' ? 'completed' : 'failed';
  }
  if (isSep24InteractiveComplete(tx.status)) return 'pending';
  return null;
}

function isAuthExpiredError(err: unknown): boolean {
  if (err instanceof Sep24Error && err.status === 401) return true;
  if (err && typeof err === 'object') {
    const status =
      (err as { status?: unknown }).status ??
      (err as { response?: { status?: unknown } }).response?.status;
    if (status === 401) return true;
  }
  return false;
}

function safeClosePopup(popup: Window | null | undefined): void {
  if (!popup || popup.closed) return;
  try {
    popup.close();
  } catch {
    /* cross-origin close can throw in some browsers */
  }
}

function navigatePopup(popup: Window, targetUrl: string, severOpener: boolean): void {
  if (severOpener) {
    try {
      (popup as { opener: unknown }).opener = null;
    } catch {
      /* read-only in some environments */
    }
  }
  const loc = popup.location as { replace?: (url: string) => void; href?: string } | undefined;
  if (loc && typeof loc.replace === 'function') {
    loc.replace(targetUrl);
  } else if (loc) {
    loc.href = targetUrl;
  }
}

function buildUrlForStart(rawUrl: string, opts: Sep24StartOptions): string {
  const full = buildSep24InteractiveUrl(rawUrl, { lang: opts.lang });
  if (opts.callback === 'none') {
    const parsed = new URL(full);
    parsed.searchParams.delete('callback');
    return parsed.toString();
  }
  return full;
}

interface ActiveSession {
  id: string;
  origin: string;
  transferServer: string;
  authToken: string;
  kind: Sep24Kind;
  assetCode: string;
  assetIssuer?: string;
  popup: Window | null;
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: boolean;
  withdrawalNotified: boolean;
  done: boolean;
}

/**
 * Drives the SEP-24 interactive deposit/withdraw flow: opens the popup
 * synchronously during user activation, requests the anchor's interactive URL,
 * navigates the popup (or closes it on failure), listens for origin- and
 * id-checked `postMessage` updates, and polls `GET /transaction` via a
 * non-overlapping self-scheduling timeout that halts on HTTP 401.
 *
 * @example
 * const sep24 = useSep24Interactive({
 *   onWithdrawalReady: async (instructions) => {
 *     // Submit the Stellar withdrawal payment to instructions.destination
 *   },
 * });
 * await sep24.start({ transferServer, kind: 'withdraw', authToken: jwt, assetCode: 'USDC', account });
 */
export function useSep24Interactive(
  options: UseSep24InteractiveOptions = {},
): UseSep24InteractiveReturn {
  const {
    fetchImpl,
    pollIntervalMs = 5000,
    closePopupOnComplete = true,
    openWindow,
    onUpdate,
    onWithdrawalReady,
    onAuthExpired,
  } = options;

  const [status, setStatusState] = useState<Sep24FlowStatus>('idle');
  const statusRef = useRef<Sep24FlowStatus>('idle');
  const setStatus = useCallback((next: Sep24FlowStatus) => {
    statusRef.current = next;
    setStatusState(next);
  }, []);
  const [url, setUrl] = useState<string | null>(null);
  const [transactionId, setTransactionId] = useState<string | null>(null);
  const [transaction, setTransaction] = useState<Sep24Transaction | null>(null);
  const [withdrawalInstructions, setWithdrawalInstructions] =
    useState<Sep24WithdrawalInstructions | null>(null);
  const [error, setError] = useState<Error | null>(null);

  const session = useRef<ActiveSession | null>(null);
  const startSeq = useRef(0);
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;
  const onWithdrawalReadyRef = useRef(onWithdrawalReady);
  onWithdrawalReadyRef.current = onWithdrawalReady;
  const onAuthExpiredRef = useRef(onAuthExpired);
  onAuthExpiredRef.current = onAuthExpired;

  const stop = useCallback((closePopup: boolean) => {
    const s = session.current;
    if (!s) return;
    if (s.timer !== null) {
      clearTimeout(s.timer);
      s.timer = null;
    }
    if (closePopup) {
      safeClosePopup(s.popup);
    }
  }, []);

  const apply = useCallback(
    (tx: Sep24Transaction) => {
      const s = session.current;
      if (!s || s.done || tx.id !== s.id) return;
      setTransaction(tx);
      onUpdateRef.current?.(tx);

      if (
        tx.status === 'pending_user_transfer_start' &&
        (tx.kind === 'withdraw' || s.kind === 'withdraw') &&
        tx.withdraw_anchor_account
      ) {
        const instructions: Sep24WithdrawalInstructions = {
          transactionId: tx.id,
          destination: tx.withdraw_anchor_account,
          amount: tx.amount_in,
          memo: tx.withdraw_memo,
          memoType: tx.withdraw_memo_type,
          assetCode: s.assetCode,
          assetIssuer: s.assetIssuer,
        };
        setWithdrawalInstructions(instructions);
        if (!s.withdrawalNotified) {
          s.withdrawalNotified = true;
          try {
            void onWithdrawalReadyRef.current?.(instructions, tx);
          } catch {
            /* caller callback errors are isolated from flow state */
          }
        }
      }

      const next = statusFor(tx);
      if (!next) return;
      setStatus(next);
      if (next === 'pending' && closePopupOnComplete) {
        safeClosePopup(s.popup);
      }
      if (next === 'completed' || next === 'failed') {
        s.done = true;
        stop(closePopupOnComplete);
      }
    },
    [closePopupOnComplete, setStatus, stop],
  );

  const scheduleNextPoll = useCallback(
    (s: ActiveSession, runPoll: () => Promise<void>) => {
      if (pollIntervalMs <= 0 || s.done || session.current !== s) return;
      if (s.timer !== null) {
        clearTimeout(s.timer);
      }
      s.timer = setTimeout(() => {
        s.timer = null;
        void runPoll();
      }, pollIntervalMs);
    },
    [pollIntervalMs],
  );

  const poll = useCallback(async () => {
    const s = session.current;
    if (!s || s.done || s.inFlight) return;
    s.inFlight = true;
    try {
      const tx = await fetchSep24Transaction({
        transferServer: s.transferServer,
        authToken: s.authToken,
        id: s.id,
        fetchImpl,
      });
      if (session.current !== s || s.done) return;
      apply(tx);
    } catch (err: unknown) {
      if (session.current !== s || s.done) return;
      if (isAuthExpiredError(err)) {
        const authErr = err instanceof Error ? err : new Error(String(err));
        s.done = true;
        stop(false);
        setError(authErr);
        setStatus('auth_expired');
        onAuthExpiredRef.current?.(authErr);
        return;
      }
      // Transient non-401 poll failures are retried on the next scheduled timeout.
    } finally {
      s.inFlight = false;
    }

    const current = session.current;
    if (
      current === s &&
      !current.done &&
      current.popup?.closed &&
      statusRef.current === 'interactive'
    ) {
      // The user closed the popup before finishing the anchor's form.
      // (Once the form is finished — `pending` — polling continues so the
      // final status still arrives after the popup closes.)
      current.done = true;
      stop(false);
      setStatus('closed');
      return;
    }

    if (current === s && !current.done) {
      scheduleNextPoll(current, poll);
    }
  }, [apply, fetchImpl, scheduleNextPoll, setStatus, stop]);

  // postMessage listener, active while a session exists.
  useEffect(() => {
    if (!transactionId) return undefined;
    const handler = (event: MessageEvent) => {
      const s = session.current;
      if (!s) return;
      const tx = parseSep24Message(event, { origin: s.origin, transactionId: s.id });
      if (tx) apply(tx);
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [transactionId, apply]);

  // Tear everything down on unmount.
  useEffect(
    () => () => {
      startSeq.current += 1;
      if (session.current) session.current.done = true;
      stop(false);
    },
    [stop],
  );

  const start = useCallback(
    async (opts: Sep24StartOptions) => {
      const seq = ++startSeq.current;
      stop(true);
      if (session.current) session.current.done = true;
      session.current = null;
      setStatus('starting');
      setError(null);
      setTransaction(null);
      setWithdrawalInstructions(null);
      setUrl(null);
      setTransactionId(null);

      const mode = opts.mode ?? 'popup';
      const severOpener = Boolean(opts.noopener || opts.callback === 'none');

      // Open a blank window synchronously during user activation so browsers
      // do not block the popup after awaiting the anchor request (#1423).
      let popup: Window | null = null;
      if (mode === 'popup') {
        const open = openWindow ?? ((u: string, n: string, f: string) => window.open(u, n, f));
        popup = open('about:blank', 'sep24-interactive', POPUP_FEATURES);
      }

      try {
        const res = await startSep24Interactive({ ...opts, fetchImpl });
        const interactiveUrl = buildUrlForStart(res.url, opts);

        // If cancel/reset/another start ran while awaiting, close our blank window.
        if (seq !== startSeq.current) {
          safeClosePopup(popup);
          return;
        }

        if (mode === 'popup' && popup) {
          navigatePopup(popup, interactiveUrl, severOpener);
        }

        const nextSession: ActiveSession = {
          id: res.id,
          origin: new URL(interactiveUrl).origin,
          transferServer: opts.transferServer,
          authToken: opts.authToken,
          kind: opts.kind,
          assetCode: opts.assetCode,
          assetIssuer: opts.assetIssuer,
          popup,
          timer: null,
          inFlight: false,
          withdrawalNotified: false,
          done: false,
        };
        session.current = nextSession;
        setUrl(interactiveUrl);
        setTransactionId(res.id);

        if (mode === 'popup' && !popup) {
          setStatus('error');
          setError(
            new Error(
              'The browser blocked the SEP-24 popup. Open the link manually or use iframe mode.',
            ),
          );
        } else {
          setStatus('interactive');
        }

        scheduleNextPoll(nextSession, poll);
      } catch (err: unknown) {
        safeClosePopup(popup);
        if (seq !== startSeq.current) return;
        const normalized = err instanceof Error ? err : new Error(String(err));
        setError(normalized);
        if (isAuthExpiredError(err)) {
          setStatus('auth_expired');
          onAuthExpiredRef.current?.(normalized);
        } else {
          setStatus('error');
        }
      }
    },
    [fetchImpl, openWindow, poll, scheduleNextPoll, setStatus, stop],
  );

  const cancel = useCallback(() => {
    startSeq.current += 1;
    stop(true);
    if (session.current) session.current.done = true;
    if (statusRef.current !== 'completed' && statusRef.current !== 'failed') setStatus('closed');
  }, [setStatus, stop]);

  const reset = useCallback(() => {
    startSeq.current += 1;
    stop(true);
    if (session.current) session.current.done = true;
    session.current = null;
    setStatus('idle');
    setUrl(null);
    setTransactionId(null);
    setTransaction(null);
    setWithdrawalInstructions(null);
    setError(null);
  }, [setStatus, stop]);

  return {
    start,
    cancel,
    reset,
    status,
    url,
    transactionId,
    transaction,
    withdrawalInstructions,
    error,
  };
}
