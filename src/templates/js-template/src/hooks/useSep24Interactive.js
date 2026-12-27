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
} from '../lib/sep24';

const POPUP_FEATURES = 'popup=yes,width=500,height=800';

/**
 * - `idle`         nothing started
 * - `starting`     requesting the interactive URL from the anchor
 * - `interactive`  the anchor's form is open (popup or iframe)
 * - `pending`      the user finished the form; the anchor/wallet still has work
 *                  to do (e.g. `pending_user_transfer_start` for a withdrawal)
 * - `completed`    terminal success (`completed` or `refunded`)
 * - `failed`       terminal failure (`error`, `expired`, `no_market`, ...)
 * - `closed`       the user closed the window before finishing
 * - `auth_expired` anchor returned HTTP 401 (expired SEP-10 JWT); polling stopped
 * - `error`        the request or popup failed (see `error`)
 */
function statusFor(tx) {
    if (isSep24Terminal(tx.status)) {
        return tx.status === 'completed' || tx.status === 'refunded' ? 'completed' : 'failed';
    }
    if (isSep24InteractiveComplete(tx.status)) return 'pending';
    return null;
}

function isAuthExpiredError(err) {
    if (err instanceof Sep24Error && err.status === 401) return true;
    if (err && typeof err === 'object') {
        const status = err.status ?? err.response?.status;
        if (status === 401) return true;
    }
    return false;
}

function safeClosePopup(popup) {
    if (!popup || popup.closed) return;
    try {
        popup.close();
    }
    catch {
        /* cross-origin close can throw in some browsers */
    }
}

function navigatePopup(popup, targetUrl, severOpener) {
    if (severOpener) {
        try {
            popup.opener = null;
        }
        catch {
            /* read-only in some environments */
        }
    }
    const loc = popup.location;
    if (loc && typeof loc.replace === 'function') {
        loc.replace(targetUrl);
    }
    else if (loc) {
        loc.href = targetUrl;
    }
}

function buildUrlForStart(rawUrl, opts) {
    const full = buildSep24InteractiveUrl(rawUrl, { lang: opts.lang });
    if (opts.callback === 'none') {
        const parsed = new URL(full);
        parsed.searchParams.delete('callback');
        return parsed.toString();
    }
    return full;
}

/**
 * Drives the SEP-24 interactive deposit/withdraw flow: opens the popup
 * synchronously during user activation, requests the anchor's interactive URL,
 * navigates the popup (or closes it on failure), listens for origin- and
 * id-checked `postMessage` updates, and polls `GET /transaction` via a
 * non-overlapping self-scheduling timeout that halts on HTTP 401.
 *
 * @param {{fetchImpl?: typeof fetch, pollIntervalMs?: number, closePopupOnComplete?: boolean, openWindow?: (url: string, name: string, features: string) => Window|null, onUpdate?: (transaction: object) => void, onWithdrawalReady?: (instructions: object, transaction: object) => void|Promise<void>, onAuthExpired?: (error: Error) => void}} [options]
 */
export function useSep24Interactive(options = {}) {
    const {
        fetchImpl,
        pollIntervalMs = 5000,
        closePopupOnComplete = true,
        openWindow,
        onUpdate,
        onWithdrawalReady,
        onAuthExpired,
    } = options;

    const [status, setStatusState] = useState('idle');
    const statusRef = useRef('idle');
    const setStatus = useCallback((next) => {
        statusRef.current = next;
        setStatusState(next);
    }, []);
    const [url, setUrl] = useState(null);
    const [transactionId, setTransactionId] = useState(null);
    const [transaction, setTransaction] = useState(null);
    const [withdrawalInstructions, setWithdrawalInstructions] = useState(null);
    const [error, setError] = useState(null);

    const session = useRef(null);
    const startSeq = useRef(0);
    const onUpdateRef = useRef(onUpdate);
    onUpdateRef.current = onUpdate;
    const onWithdrawalReadyRef = useRef(onWithdrawalReady);
    onWithdrawalReadyRef.current = onWithdrawalReady;
    const onAuthExpiredRef = useRef(onAuthExpired);
    onAuthExpiredRef.current = onAuthExpired;

    const stop = useCallback((closePopup) => {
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

    const apply = useCallback((tx) => {
        const s = session.current;
        if (!s || s.done || tx.id !== s.id) return;
        setTransaction(tx);
        onUpdateRef.current?.(tx);

        if (tx.status === 'pending_user_transfer_start' &&
            (tx.kind === 'withdraw' || s.kind === 'withdraw') &&
            tx.withdraw_anchor_account) {
            const instructions = {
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
                }
                catch {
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
    }, [closePopupOnComplete, setStatus, stop]);

    const scheduleNextPoll = useCallback((s, runPoll) => {
        if (pollIntervalMs <= 0 || s.done || session.current !== s) return;
        if (s.timer !== null) {
            clearTimeout(s.timer);
        }
        s.timer = setTimeout(() => {
            s.timer = null;
            void runPoll();
        }, pollIntervalMs);
    }, [pollIntervalMs]);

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
        }
        catch (err) {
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
        }
        finally {
            s.inFlight = false;
        }
        const current = session.current;
        if (current === s && !current.done && current.popup?.closed && statusRef.current === 'interactive') {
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
        const handler = (event) => {
            const s = session.current;
            if (!s) return;
            const tx = parseSep24Message(event, { origin: s.origin, transactionId: s.id });
            if (tx) apply(tx);
        };
        window.addEventListener('message', handler);
        return () => window.removeEventListener('message', handler);
    }, [transactionId, apply]);

    // Tear everything down on unmount.
    useEffect(() => () => {
        startSeq.current += 1;
        if (session.current) session.current.done = true;
        stop(false);
    }, [stop]);

    const start = useCallback(async (opts) => {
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

        let popup = null;
        if (mode === 'popup') {
            const open = openWindow ?? ((u, n, f) => window.open(u, n, f));
            popup = open('about:blank', 'sep24-interactive', POPUP_FEATURES);
        }

        try {
            const res = await startSep24Interactive({ ...opts, fetchImpl });
            const interactiveUrl = buildUrlForStart(res.url, opts);

            if (seq !== startSeq.current) {
                safeClosePopup(popup);
                return;
            }

            if (mode === 'popup' && popup) {
                navigatePopup(popup, interactiveUrl, severOpener);
            }

            const nextSession = {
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
                setError(new Error('The browser blocked the SEP-24 popup. Open the link manually or use iframe mode.'));
            }
            else {
                setStatus('interactive');
            }

            scheduleNextPoll(nextSession, poll);
        }
        catch (err) {
            safeClosePopup(popup);
            if (seq !== startSeq.current) return;
            const normalized = err instanceof Error ? err : new Error(String(err));
            setError(normalized);
            if (isAuthExpiredError(err)) {
                setStatus('auth_expired');
                onAuthExpiredRef.current?.(normalized);
            }
            else {
                setStatus('error');
            }
        }
    }, [fetchImpl, openWindow, poll, scheduleNextPoll, setStatus, stop]);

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

    return { start, cancel, reset, status, url, transactionId, transaction, withdrawalInstructions, error };
}
