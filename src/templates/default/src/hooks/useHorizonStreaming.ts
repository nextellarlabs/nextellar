'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Horizon } from '@stellar/stellar-sdk';
import { useWalletConfig } from '../contexts';
import type { HorizonTrafficClass } from '../lib/horizonRateLimiter';
import { useNetworkPaused } from '../contexts/NetworkStatusContext';

const DEFAULT_HORIZON_URL = 'https://horizon-testnet.stellar.org';
const MIN_POLL_MS = 5000;
const MAX_RECONNECT_MS = 30_000;

/**
 * What triggered an update.
 *
 * `stream` — a live Horizon SSE event arrived.
 * `poll`   — the stream is unavailable and the polling fallback fired.
 *
 * The source tells the caller which traffic class the resulting Horizon
 * request belongs to, so the shared rate-limit budget (#1289) can charge it
 * to the right bucket instead of letting one side starve the other.
 */
export type HorizonUpdateSource = HorizonTrafficClass;

export interface UseHorizonStreamingOptions {
  horizonUrl?: string;
  /** Poll interval when streaming is unavailable (ms). */
  pollIntervalMs?: number;
  streamType?: 'payments' | 'operations' | 'effects';
  enabled?: boolean;
}

export interface HorizonStreamingState {
  /** True when an active Horizon SSE stream is connected. */
  streaming: boolean;
  /** True when updates are driven by polling fallback. */
  polling: boolean;
  stop: () => void;
}

/**
 * Subscribes to Horizon live updates for an account (EventSource-backed `.stream()`).
 * Reconnects with backoff on drop and falls back to polling when streaming fails.
 *
 * `onUpdate` receives the source of the update (`stream` for a live SSE
 * event, `poll` for the polling fallback) so the caller can charge the
 * resulting request to the matching rate-limit traffic class (#1289).
 */
export function useHorizonStreaming(
  publicKey: string | null | undefined,
  onUpdate: (source: HorizonUpdateSource) => void,
  options: UseHorizonStreamingOptions = {},
): HorizonStreamingState {
  const providerConfig = useWalletConfig();
  // Horizon known to be down (NetworkStatusProvider): drop the stream and the
  // polling fallback, then reconnect when it recovers.
  const paused = useNetworkPaused('horizon');
  const {
    horizonUrl = providerConfig?.horizonUrl ?? DEFAULT_HORIZON_URL,
    pollIntervalMs = 15_000,
    streamType = 'payments',
    enabled = true,
  } = options;

  const [streaming, setStreaming] = useState(false);
  const [polling, setPolling] = useState(false);
  const closeStreamRef = useRef<(() => void) | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = useRef(0);
  const lastPagingTokenRef = useRef<string | null>(null);
  const streamTargetRef = useRef<string | null>(null);
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;
  // Keep the callback stable: the stream effect must not tear down and
  // reconnect the EventSource every time the caller re-renders.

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
    // The fallback is a scheduled refresh, not a live event: it is charged
    // to the `poll` traffic class of the shared rate-limit budget.
    pollRef.current = setInterval(() => onUpdateRef.current('poll'), interval);
    setPolling(true);
  }, [pollIntervalMs]);

  useEffect(() => {
    const targetKey = `${horizonUrl}|${streamType}|${publicKey ?? ''}`;
    if (streamTargetRef.current !== targetKey) {
      streamTargetRef.current = targetKey;
      lastPagingTokenRef.current = null;
    }

    if (!enabled || paused || !publicKey || typeof window === 'undefined') {
      stop();
      return;
    }

    let cancelled = false;
    let streamGeneration = 0;
    const server = new Horizon.Server(horizonUrl);
    const requestBuilder =
      streamType === 'effects'
        ? server.effects().forAccount(publicKey)
        : streamType === 'operations'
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
        type StreamHandlers = {
          onopen?: () => void;
          onmessage?: (record?: { paging_token?: string }) => void;
          onerror?: (err?: unknown) => void;
        };
        const handlers: StreamHandlers = {
          onopen: () => {
            if (!isCurrent()) return;
            reconnectAttemptRef.current = 0;
            clearPoll();
            setStreaming(true);
          },
          onmessage: (record?: { paging_token?: string }) => {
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
            // A live event is charged to the `stream` traffic class so a
            // burst of updates cannot starve the polling hooks (#1289).
            onUpdateRef.current('stream');
          },
          onerror: () => {
            if (!isCurrent()) return;
            // Invalidate this generation so duplicate onerror events on a closing
            // stream cannot overwrite or stack reconnect timers.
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
        };
        const close = requestBuilder.cursor(cursor).stream(
          handlers as unknown as Parameters<typeof requestBuilder.stream>[0],
        );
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
    paused,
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
