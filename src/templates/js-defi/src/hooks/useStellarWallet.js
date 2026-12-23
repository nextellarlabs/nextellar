'use client';

import { useWallet } from '../contexts/WalletProvider';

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
export function useStellarWallet(_horizonUrl, _network) {
  const {
    connected,
    publicKey,
    walletName,
    balances,
    connect,
    disconnect,
    refreshBalances,
    sendPayment,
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
  };
}
