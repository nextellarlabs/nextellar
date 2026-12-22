'use client';

import type { Horizon } from '@stellar/stellar-sdk';
import {
  useWallet,
  type Balance,
  type PaymentOptions as WalletPaymentOptions,
  type UnsignedFeeBumpResult,
} from '../contexts/WalletProvider';
import type { SubmissionStatus } from '../lib/horizon-submit';

export type { Balance };

/**
 * Payment options for sendPayment function
 */
export type PaymentOptions = Omit<WalletPaymentOptions, 'secret'>;

/**
 * Return type for the useStellarWallet hook
 */
export interface StellarWalletState {
  connected: boolean;
  publicKey?: string;
  walletName?: string;
  balances: Balance[];
  connect: (walletId?: string) => Promise<void>;
  disconnect: () => void;
  refreshBalances: () => Promise<void>;
  sendPayment?: (
    opts: PaymentOptions
  ) => Promise<Horizon.HorizonApi.SubmitTransactionResponse | UnsignedFeeBumpResult>;
  paymentStatus?: SubmissionStatus;
}

/**
 * Custom React hook for Stellar wallet integration using Stellar Wallets Kit.
 *
 * @deprecated Use `useWallet()` from `../contexts/WalletProvider` directly.
 *
 * Thin compatibility wrapper over `useWallet()` so both entry points share a
 * single source of truth for wallet state, Horizon server configuration, and
 * storage persistence (owned exclusively by `WalletProvider`).
 *
 * Must be called within a `<WalletProvider>`.
 *
 * @param _horizonUrl - Ignored; configure `horizonUrl` on `<WalletProvider>`.
 * @param _network - Ignored; configure `network` on `<WalletProvider>`.
 */
export function useStellarWallet(
  _horizonUrl?: string,
  _network?: string
): StellarWalletState {
  const {
    connected,
    publicKey,
    walletName,
    balances,
    connect,
    disconnect,
    refreshBalances,
    sendPayment,
    paymentStatus,
  } = useWallet();

  return {
    connected,
    publicKey,
    walletName,
    balances,
    connect,
    disconnect,
    refreshBalances,
    sendPayment,
    paymentStatus,
  };
}
