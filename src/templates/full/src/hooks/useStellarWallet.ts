'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { 
  Horizon, 
  TransactionBuilder, 
  Operation, 
  Networks, 
  Asset,
  Memo
} from '@stellar/stellar-sdk';
import { ISupportedWallet } from "@creit.tech/stellar-wallets-kit";
import { kit } from '../lib/stellar-wallet-kit';
import { storage } from '../lib/storage';
import { classifyHorizonError } from '../lib/horizon-errors';
import { resolveBaseFee, type FeePercentile } from '../lib/horizon-fees';
import {
  submitTransactionWithTimeoutRecovery,
  type SubmissionStatus,
  type SubmitWithTimeoutOptions,
} from '../lib/horizon-submit';

// Use Horizon.Server instead of just Server
const Server = Horizon.Server;

/**
 * Balance interface for account assets
 */
export interface Balance {
  balance: string;
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
}

/**
 * Payment options for sendPayment function
 */
export interface PaymentOptions {
  to: string;
  amount: string;
  asset?: 'XLM' | { code: string; issuer: string };
  memo?: string;
  secret?: string; // DEV-ONLY: For local signing in development
  /** Explicit base fee override in stroops. Bypasses Horizon `fee_stats` when set. */
  fee?: number | string;
  /** Percentile in Horizon `fee_stats.fee_charged` (default `'p70'`). */
  feePercentile?: FeePercentile;
  /** Maximum fee cap in stroops when using Horizon `fee_stats` (default `100_000`). */
  maxFeeStroops?: number | string;
  /** Options controlling Horizon 504 timeout recovery polling and status callbacks. */
  timeoutRecovery?: SubmitWithTimeoutOptions;
}

/**
 * Return type for the useStellarWallet hook
 */
export interface StellarWalletState {
  connected: boolean;
  publicKey?: string;
  walletName?: string;
  balances: Balance[];
  connect: () => Promise<void>;
  disconnect: () => void;
  refreshBalances: () => Promise<void>;
  sendPayment?: (opts: PaymentOptions) => Promise<Horizon.HorizonApi.SubmitTransactionResponse>;
  paymentStatus?: SubmissionStatus;
}

/**
 * Custom React hook for Stellar wallet integration using Stellar Wallets Kit
 * 
 * This hook provides a clean interface to connect to multiple Stellar wallets
 * including Freighter, Albedo, and Lobstr using the stellar-wallets-kit library.
 * 
 * @param horizonUrl - Stellar Horizon server URL (defaults to testnet)
 * @param network - Stellar network passphrase (defaults to testnet)
 * 
 * @example
 * ```tsx
 * function MyComponent() {
 *   const { connected, publicKey, balances, connect, disconnect } = useStellarWallet();
 *   
 *   return (
 *     <div>
 *       {connected ? (
 *         <p>Connected: {publicKey}</p>
 *       ) : (
 *         <button onClick={connect}>Connect Wallet</button>
 *       )}
 *     </div>
 *   );
 * }
 * ```
 */
export function useStellarWallet(
  horizonUrl: string = 'https://horizon-testnet.stellar.org',
  network: string = Networks.TESTNET
): StellarWalletState {
  const [connected, setConnected] = useState(false);
  const [publicKey, setPublicKey] = useState<string>();
  const [walletName, setWalletName] = useState<string>();
  const [balances, setBalances] = useState<Balance[]>([]);
  const [paymentStatus, setPaymentStatus] = useState<SubmissionStatus>('idle');
  const [server] = useState(() => new Server(horizonUrl));
  const connectionSeqRef = useRef(0);

  /**
   * Connect to a Stellar wallet (modal or explicit walletId)
   */
  const connect = useCallback(async (walletId?: string) => {
    const seq = ++connectionSeqRef.current;
    try {
      if (walletId) {
        kit().setWallet(walletId);
        const { address } = await kit().getAddress();
        if (seq !== connectionSeqRef.current) return;

        setPublicKey(address);
        setWalletName(walletId);
        setConnected(true);

        storage.set('stellar_wallet_connected', 'true');
        storage.set('stellar_wallet_id', walletId);
        storage.set('stellar_wallet_address', address);
        storage.set('stellar_wallet_name', walletId);

        try {
          const account = await server.accounts().accountId(address).call();
          if (seq !== connectionSeqRef.current) return;
          setBalances(account.balances);
        } catch (error: unknown) {
          if (seq !== connectionSeqRef.current) return;
          setBalances([]);
        }
        return;
      }

      await kit().openModal({
        modalTitle: "Connect to your favorite wallet",
        onWalletSelected: async (option: ISupportedWallet) => {
          kit().setWallet(option.id);

          const { address } = await kit().getAddress();
          const { name } = option;

          if (seq !== connectionSeqRef.current) return;

          setPublicKey(address);
          setWalletName(name);
          setConnected(true);
          
          storage.set('stellar_wallet_connected', 'true');
          storage.set('stellar_wallet_id', option.id);
          storage.set('stellar_wallet_address', address);
          storage.set('stellar_wallet_name', name);
          
          try {
            const account = await server.accounts().accountId(address).call();
            if (seq !== connectionSeqRef.current) return;
            setBalances(account.balances);
          } catch (error: unknown) {
            if (seq !== connectionSeqRef.current) return;
            setBalances([]);
          }
        },
      });
    } catch (error) {
      if (seq !== connectionSeqRef.current) return;
      console.error('Failed to connect wallet:', error);
      throw error;
    }
  }, [server]);

  /**
   * Disconnect wallet and clear state
   */
  const disconnect = useCallback(async () => {
    connectionSeqRef.current++;
    try {
      await kit().disconnect();
    } catch (error) {
      console.error('Failed to disconnect wallet:', error);
    } finally {
      setConnected(false);
      setPublicKey(undefined);
      setWalletName(undefined);
      setBalances([]);
      
      storage.remove('stellar_wallet_connected');
      storage.remove('stellar_wallet_id');
      storage.remove('stellar_wallet_address');
      storage.remove('stellar_wallet_name');
    }
  }, []);

  /**
   * Helper function to refresh balances for a given public key
   */
  const refreshBalancesForKey = useCallback(async (key: string) => {
    try {
      const account = await server.accounts().accountId(key).call();
      setBalances(account.balances);
    } catch (error: unknown) {
      // Account doesn't exist on the network yet (needs funding)
      if (classifyHorizonError(error).kind === 'not_found') {
        setBalances([]);
      } else {
        console.error('Failed to load balances:', error);
        setBalances([]);
      }
    }
  }, [server]);

  /**
   * Refresh account balances from Horizon
   */
  const refreshBalances = useCallback(async () => {
    if (!publicKey) return;
    await refreshBalancesForKey(publicKey);
  }, [publicKey, refreshBalancesForKey]);

  /**
   * Send a payment transaction using the connected wallet
   * 
   * @param opts - Payment options including recipient, amount, asset, memo
   * @returns Transaction result from Horizon
   */
  const sendPayment = useCallback(async (opts: PaymentOptions) => {
    if (!publicKey || !connected) {
      throw new Error('Wallet not connected');
    }

    try {
      // Load sender account
      const account = await server.loadAccount(publicKey);
      
      // Determine asset
      const asset = opts.asset === 'XLM' || !opts.asset 
        ? Asset.native() 
        : new Asset(opts.asset.code, opts.asset.issuer);

      // Resolve surge-aware base fee from Horizon fee_stats (or explicit override)
      const fee = await resolveBaseFee(server, {
        fee: opts.fee,
        percentile: opts.feePercentile,
        maxFeeStroops: opts.maxFeeStroops,
      });

      // Build transaction
      const txBuilder = new TransactionBuilder(account, {
        fee,
        networkPassphrase: network,
      });

      // Add payment operation
      txBuilder.addOperation(
        Operation.payment({
          destination: opts.to,
          asset: asset,
          amount: opts.amount,
        })
      );

      // Add memo if provided
      if (opts.memo) {
        txBuilder.addMemo(Memo.text(opts.memo));
      }

      txBuilder.setTimeout(30);
      const transaction = txBuilder.build();

      // Sign transaction using stellar-wallets-kit
      const { signedTxXdr } = await kit().signTransaction(transaction.toXDR(), {
        address: publicKey,
        networkPassphrase: network,
      });

      // Submit to network with Horizon 504 hash-check recovery (#1401)
      const signedTransaction = TransactionBuilder.fromXDR(signedTxXdr, network);
      const result = await submitTransactionWithTimeoutRecovery<Horizon.HorizonApi.SubmitTransactionResponse>(
        server,
        signedTransaction,
        {
          ...opts.timeoutRecovery,
          onStatusChange: (nextStatus, info) => {
            setPaymentStatus(nextStatus);
            opts.timeoutRecovery?.onStatusChange?.(nextStatus, info);
          },
        }
      );
      
      await refreshBalances(); // Refresh balances after successful payment
      return result;
    } catch (error) {
      console.error('Payment failed:', error);
      throw error;
    }
  }, [publicKey, connected, server, network, refreshBalances]);

  // Auto-reconnect wallet on mount if previously connected
  useEffect(() => {
    const autoReconnect = async () => {
      const seq = ++connectionSeqRef.current;
      const wasConnected = storage.get('stellar_wallet_connected');
      const savedWalletId = storage.get('stellar_wallet_id');
      const savedAddress = storage.get('stellar_wallet_address');
      const savedName = storage.get('stellar_wallet_name');
      
      if (wasConnected === 'true' && savedWalletId && savedAddress) {
        try {
          kit().setWallet(savedWalletId);
          const { address } = await kit().getAddress();
          if (seq !== connectionSeqRef.current) return;
          
          if (address === savedAddress) {
            setPublicKey(address);
            setWalletName(savedName || 'Unknown');
            setConnected(true);
            
            try {
              const account = await server.accounts().accountId(address).call();
              if (seq !== connectionSeqRef.current) return;
              setBalances(account.balances);
            } catch (error: unknown) {
              if (seq !== connectionSeqRef.current) return;
              setBalances([]);
            }
          }
        } catch {
          if (seq !== connectionSeqRef.current) return;
          storage.remove('stellar_wallet_connected');
          storage.remove('stellar_wallet_id');
          storage.remove('stellar_wallet_address');
          storage.remove('stellar_wallet_name');
        }
      }
    };
    
    autoReconnect();
  }, [server]);

  return {
    connected,
    publicKey,
    walletName,
    balances,
    connect,
    disconnect,
    refreshBalances,
    sendPayment: connected ? sendPayment : undefined,
    paymentStatus,
  };
}
