'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { Horizon } from '@stellar/stellar-sdk';
import { useWalletConfig } from '../contexts';
import { isHorizonProxyEnabled, resolveHorizonUrl } from '../lib/horizonProxy';
import { useHorizonStreaming } from './useHorizonStreaming';
import { classifyHorizonError, toThrowableHorizonError } from '../lib/horizon-errors';
import { useNetworkPaused } from '../contexts/NetworkStatusContext';

/**
 * Balance interface matching Stellar Horizon API format
 */
export type Balance = {
  asset_type: string;         // e.g., 'native', 'credit_alphanum4', 'liquidity_pool_shares'
  asset_code?: string;
  asset_issuer?: string;
  balance: string;
  limit?: string;
  buying_liabilities?: string;
  selling_liabilities?: string;
  liquidity_pool_id?: string;
  pool_assets?: string[];
};

/**
 * Options for the useStellarBalances hook
 */
export interface UseStellarBalancesOptions {
  horizonUrl?: string;
  pollIntervalMs?: number | null;
  /** When true, subscribe to Horizon SSE and refresh on live payment events (#949). */
  enableStreaming?: boolean;
}

/**
 * Return type for the useStellarBalances hook
 */
export interface StellarBalancesState {
  balances: Balance[];
  reserveXlm?: string;
  loading: boolean;
  error?: Error | null;
  refresh: () => Promise<void>;
  stopPolling: () => void;
}

// Minimum polling interval safeguard (5 seconds)
const MIN_POLL_INTERVAL = 5000;
// Default Horizon URLs
const DEFAULT_HORIZON_URL = 'https://horizon-testnet.stellar.org';

// Module-level request coordination to prevent duplicate requests
let globalRequestInFlight = false;

/**
 * Custom React hook for fetching and managing Stellar account balances
 * 
 * Provides typed balance objects, optional polling, and handles account absence gracefully.
 * Designed to be fast, safe, and suitable for UI components and dashboards.
 * 
 * @param publicKey - Stellar public key to fetch balances for (optional)
 * @param options - Configuration options including Horizon URL and polling interval
 * 
 * @example
 * ```tsx
 * function WalletBalance({ publicKey }: { publicKey?: string }) {
 *   const { balances, loading, error, refresh, stopPolling } = useStellarBalances(publicKey, {
 *     horizonUrl: 'https://horizon.stellar.org',
 *     pollIntervalMs: 10000 // Poll every 10 seconds
 *   });
 *   
 *   if (loading) return <div>Loading balances...</div>;
 *   if (error) return <div>Error: {error.message} <button onClick={refresh}>Retry</button></div>;
 *   
 *   return (
 *     <div>
 *       <h3>Account Balances</h3>
 *       {balances.length === 0 ? (
 *         <p>No balances found. Account may need funding.</p>
 *       ) : (
 *         balances.map((balance, index) => (
 *           <div key={index}>
 *             <strong>
 *               {balance.asset_type === 'native' ? 'XLM' : balance.asset_code}
 *               {balance.asset_issuer && ` (${balance.asset_issuer.substring(0, 8)}...)`}
 *             </strong>
 *             : {balance.balance}
 *             {balance.limit && ` (Limit: ${balance.limit})`}
 *           </div>
 *         ))
 *       )}
 *       <button onClick={refresh}>Refresh</button>
 *       <button onClick={stopPolling}>Stop Auto-Refresh</button>
 *     </div>
 *   );
 * }
 * ```
 */
export function useStellarBalances(
  publicKey?: string | null,
  options: UseStellarBalancesOptions = {}
): StellarBalancesState {
  // Auto-consume provider config as fallback
  const providerConfig = useWalletConfig();
  // Horizon known to be down (NetworkStatusProvider): stop polling, resume on recovery.
  const paused = useNetworkPaused('horizon');
  const { 
    horizonUrl = providerConfig?.horizonUrl ?? DEFAULT_HORIZON_URL, 
    pollIntervalMs,
    enableStreaming = false,
  } = options;

  // Opt-in (#1461): route reads through the same-origin proxy so a hosted
  // provider's key stays server-side. With the flag unset this is a no-op.
  const effectiveHorizonUrl = resolveHorizonUrl(horizonUrl);
  
  // State management
  const [balances, setBalances] = useState<Balance[]>([]);
  const [reserveXlm, setReserveXlm] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  
  // Refs for cleanup and instance management
  const pollIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const serverRef = useRef<Horizon.Server | null>(null);
  const lastHorizonUrlRef = useRef<string>('');
  const isRequestInFlightRef = useRef(false);
  
  // Initialize Horizon server instance when URL changes
  useEffect(() => {
    if (lastHorizonUrlRef.current !== effectiveHorizonUrl) {
      try {
        serverRef.current = new Horizon.Server(effectiveHorizonUrl);
        lastHorizonUrlRef.current = effectiveHorizonUrl;
      } catch (err) {
        console.error('Failed to initialize Horizon server:', err);
        setError(new Error(`Invalid Horizon URL: ${effectiveHorizonUrl}`));
      }
    }
  }, [effectiveHorizonUrl]);

  /**
   * Stop polling if active
   */
  const stopPolling = useCallback(() => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
  }, []);

  /**
   * Validate Stellar public key format
   */
  const isValidPublicKey = useCallback((key: string): boolean => {
    // Stellar public keys are exactly 56 characters and start with 'G'
    return key.length === 56 && key.startsWith('G');
  }, []);

  /**
   * Fetch balances for the given public key
   */
  const fetchBalances = useCallback(async (key: string): Promise<Balance[]> => {
    if (!serverRef.current) {
      throw new Error('Horizon server not initialized');
    }

    if (!isValidPublicKey(key)) {
      throw new Error('Invalid Stellar public key format');
    }

    try {
      const account = await serverRef.current.accounts().accountId(key).call();
      
      // Validate account structure
      if (!account || !account.balances || !Array.isArray(account.balances)) {
        throw new Error('Invalid account structure received from Horizon');
      }
      
      // Compute base reserve requirement when account subentry metadata is provided
      const accountMeta = account as unknown as {
        subentry_count?: number;
        num_sponsoring?: number;
        num_sponsored?: number;
      };
      if (typeof accountMeta.subentry_count === 'number') {
        const sponsoring = typeof accountMeta.num_sponsoring === 'number' ? accountMeta.num_sponsoring : 0;
        const sponsored = typeof accountMeta.num_sponsored === 'number' ? accountMeta.num_sponsored : 0;
        const entries = Math.max(2, 2 + accountMeta.subentry_count + sponsoring - sponsored);
        setReserveXlm((entries * 0.5).toFixed(7));
      } else {
        setReserveXlm(undefined);
      }

      // Resolve liquidity pool asset symbols when the SDK supports liquidityPools()
      const serverWithPools = serverRef.current as unknown as {
        liquidityPools?: () => {
          liquidityPoolId: (id: string) => {
            call: () => Promise<{ reserves?: Array<{ asset: string }> }>;
          };
        };
      };

      const resolvePoolAssets = async (poolId: string): Promise<string[] | undefined> => {
        if (typeof serverWithPools.liquidityPools !== 'function') return undefined;
        try {
          const pool = await serverWithPools.liquidityPools().liquidityPoolId(poolId).call();
          if (!pool || !Array.isArray(pool.reserves)) return undefined;
          return pool.reserves.map((r) => (r.asset === 'native' ? 'XLM' : r.asset.split(':')[0] || r.asset));
        } catch {
          return undefined;
        }
      };

      // Map Horizon balance format to our Balance interface
      const mappedBalances: Balance[] = await Promise.all(
        account.balances.map(async (balance) => {
          const raw = balance as unknown as {
            buying_liabilities?: string;
            selling_liabilities?: string;
            liquidity_pool_id?: string;
            pool_assets?: string[];
          };
          const poolId = 'liquidity_pool_id' in balance ? raw.liquidity_pool_id : undefined;
          let poolAssets = Array.isArray(raw.pool_assets) ? raw.pool_assets : undefined;
          if (balance.asset_type === 'liquidity_pool_shares' && poolId && !poolAssets) {
            poolAssets = await resolvePoolAssets(poolId);
          }

          return {
            asset_type: balance.asset_type,
            asset_code: 'asset_code' in balance ? balance.asset_code : undefined,
            asset_issuer: 'asset_issuer' in balance ? balance.asset_issuer : undefined,
            balance: balance.balance,
            limit: 'limit' in balance ? balance.limit : undefined,
            buying_liabilities: 'buying_liabilities' in balance ? raw.buying_liabilities : undefined,
            selling_liabilities: 'selling_liabilities' in balance ? raw.selling_liabilities : undefined,
            liquidity_pool_id: poolId,
            ...(poolAssets ? { pool_assets: poolAssets } : {}),
          };
        }),
      );

      return mappedBalances;
    } catch (err: unknown) {
      const horizonError = classifyHorizonError(err, { context: 'read' });

      // Account doesn't exist on network (needs funding) - this is not an error
      if (horizonError.kind === 'not_found') {
        return [];
      }

      // Client errors (400-499, excluding 404 and 429, which have their own kinds)
      if (horizonError.kind === 'bad_request' || horizonError.kind === 'client_error') {
        console.error('Horizon client error details:', {
          status: horizonError.status,
          message: err instanceof Error ? err.message : undefined,
          publicKey: key,
          horizonUrl: lastHorizonUrlRef.current
        });
      }

      throw toThrowableHorizonError(err, horizonError, 'Unknown error fetching balances');
    }
  }, [isValidPublicKey]);

  /**
   * Refresh balances from Horizon
   */
  const refresh = useCallback(async (): Promise<void> => {
    // If no public key, clear state and return
    if (!publicKey) {
      setBalances([]);
      setReserveXlm(undefined);
      setLoading(false);
      setError(null);
      return;
    }

    // Prevent duplicate requests across hook instances
    if (globalRequestInFlight || isRequestInFlightRef.current) {
      return;
    }

    // Browser environment check
    if (typeof window === 'undefined') {
      setError(new Error('Browser environment required'));
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null); // Clear previous errors
    globalRequestInFlight = true;
    isRequestInFlightRef.current = true;
    
    try {
      const newBalances = await fetchBalances(publicKey);
      setBalances(newBalances);
      // Clear error state on successful fetch
      setError(null);
    } catch (err) {
      const error = err instanceof Error ? err : new Error('Failed to fetch balances');
      setError(error);
      console.error('Error fetching Stellar balances:', error);
      // Keep previous balances on error (don't wipe them) - per requirements
    } finally {
      setLoading(false);
      globalRequestInFlight = false;
      isRequestInFlightRef.current = false;
    }
  }, [publicKey, fetchBalances]);

  useHorizonStreaming(publicKey, refresh, {
    horizonUrl: effectiveHorizonUrl,
    // The proxy caches and buffers reads; it is not an SSE endpoint, so keep
    // streaming on the direct URL path (polling refresh still works through
    // the proxy).
    enabled: enableStreaming && !isHorizonProxyEnabled(),
    pollIntervalMs: pollIntervalMs ?? 15_000,
    streamType: 'payments',
  });

  // Effect to handle publicKey changes and initial load
  useEffect(() => {
    // Stop any existing polling when publicKey changes
    stopPolling();
    
    // Clear error state when publicKey changes
    setError(null);
    
    if (!publicKey) {
      setBalances([]);
      setReserveXlm(undefined);
      setLoading(false);
      setError(null);
      return;
    }

    // Horizon is down: stay idle. This effect re-runs when `paused` clears,
    // which refreshes once and restarts polling.
    if (paused) {
      return;
    }

    // Initial load
    refresh();

    // Start polling if interval is specified and valid
    if (pollIntervalMs && pollIntervalMs > 0) {
      const safeInterval = Math.max(pollIntervalMs, MIN_POLL_INTERVAL);
      
      pollIntervalRef.current = setInterval(() => {
        // Double-check publicKey is still valid before polling
        if (publicKey) {
          refresh();
        }
      }, safeInterval);
    }

    // Cleanup function for this effect
    return () => {
      stopPolling();
    };
  }, [publicKey, pollIntervalMs, paused, refresh, stopPolling]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopPolling();
      // Reset global state on unmount
      if (isRequestInFlightRef.current) {
        globalRequestInFlight = false;
        isRequestInFlightRef.current = false;
      }
    };
  }, [stopPolling]);

  return {
    balances,
    reserveXlm,
    loading,
    error,
    refresh,
    stopPolling,
  };
}