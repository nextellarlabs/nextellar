'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Horizon } from '@stellar/stellar-sdk';
import { useWalletConfig } from '../contexts';

const DEFAULT_HORIZON_URL = 'https://horizon-testnet.stellar.org';
const MIN_POLL_MS = 5000;
const MAX_RECONNECT_MS = 30_000;

/**
 * @typedef {Object} UseHorizonStreamingOptions
 * @property {string} [horizonUrl]
 * @property {number} [pollIntervalMs] - Poll interval when streaming is unavailable (ms).
 * @property {'payments'|'operations'} [streamType]
 * @property {boolean} [enabled]
 */

/**
 * @typedef {Object} HorizonStreamingState
 * @property {boolean} streaming - True when an active Horizon SSE stream is connected.
 * @property {boolean} polling - True when updates are driven by polling fallback.
 * @property {() => void} stop
 */

/**
 * Subscribes to Horizon live updates for an account (EventSource-backed `.stream()`).
 * Reconnects with backoff on drop and falls back to polling when streaming fails.
 *
 * @param {string|null|undefined} publicKey
 * @param {() => void} onUpdate
 * @param {UseHorizonStreamingOptions} [options]
 * @returns {HorizonStreamingState}
 */
export function useHorizonStreaming(publicKey, onUpdate, options = {}) {
  const providerConfig = useWalletConfig();
  const {
    horizonUrl = providerConfig?.horizonUrl ?? DEFAULT_HORIZON_URL,
    pollIntervalMs = 15_000,
    streamType = 'payments',
    enabled = true,
  } = options;

  const [streaming, setStreaming] = useState(false);
  const [polling, setPolling] = useState(false);
  const closeStreamRef = useRef(null);
  const pollRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const reconnectAttemptRef = useRef(0);
  const lastPagingTokenRef = useRef(null);
  const streamTargetRef = useRef(null);
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const clearPoll = useCallback(() => {
    if (pollRef.current !== null) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    setPolling(false);
  }, []);

  const stop = useCallback(() => {
    closeStreamRef.current?.();
    closeStreamRef.current = null;
    clearReconnectTimer();
    clearPoll();
    reconnectAttemptRef.current = 0;
    setStreaming(false);
  }, [clearPoll, clearReconnectTimer]);

  const startPolling = useCallback(() => {
    if (pollRef.current !== null) return;
    const interval = Math.max(pollIntervalMs, MIN_POLL_MS);
    pollRef.current = setInterval(() => onUpdateRef.current(), interval);
    setPolling(true);
  }, [pollIntervalMs]);

  useEffect(() => {
    const targetKey = `${horizonUrl}|${streamType}|${publicKey ?? ''}`;
    if (streamTargetRef.current !== targetKey) {
      streamTargetRef.current = targetKey;
      lastPagingTokenRef.current = null;
    }

    if (!enabled || !publicKey || typeof window === 'undefined') {
      stop();
      return;
    }

    let cancelled = false;
    let streamGeneration = 0;
    const server = new Horizon.Server(horizonUrl);
    const requestBuilder =
      streamType === 'operations'
        ? server.operations().forAccount(publicKey)
        : server.payments().forAccount(publicKey);

    const connectStream = () => {
      if (cancelled) return;
      clearReconnectTimer();
      closeStreamRef.current?.();
      closeStreamRef.current = null;

      streamGeneration += 1;
      const currentGen = streamGeneration;
      const isCurrent = () => !cancelled && currentGen === streamGeneration;
      const cursor = lastPagingTokenRef.current ?? 'now';

      try {
        const close = requestBuilder.cursor(cursor).stream({
          onopen: () => {
            if (!isCurrent()) return;
            reconnectAttemptRef.current = 0;
            clearPoll();
            setStreaming(true);
          },
          onmessage: (record) => {
            if (!isCurrent()) return;
            if (
              record &&
              typeof record === 'object' &&
              typeof record.paging_token === 'string' &&
              record.paging_token.length > 0
            ) {
              lastPagingTokenRef.current = record.paging_token;
            }
            reconnectAttemptRef.current = 0;
            clearPoll();
            setStreaming(true);
            onUpdateRef.current();
          },
          onerror: () => {
            if (!isCurrent()) return;
            streamGeneration += 1;
            closeStreamRef.current?.();
            closeStreamRef.current = null;
            setStreaming(false);
            startPolling();
            clearReconnectTimer();
            reconnectAttemptRef.current += 1;
            const delay = Math.min(
              1000 * 2 ** reconnectAttemptRef.current,
              MAX_RECONNECT_MS,
            );
            reconnectTimerRef.current = setTimeout(() => {
              reconnectTimerRef.current = null;
              connectStream();
            }, delay);
          },
        });
        closeStreamRef.current = close;
      } catch {
        closeStreamRef.current = null;
        clearReconnectTimer();
        setStreaming(false);
        startPolling();
      }
    };

    connectStream();

    return () => {
      cancelled = true;
      streamGeneration += 1;
      stop();
    };
  }, [
    enabled,
    publicKey,
    horizonUrl,
    streamType,
    startPolling,
    clearPoll,
    clearReconnectTimer,
    stop,
  ]);

  return { streaming, polling, stop };
}
