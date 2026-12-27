'use client';

import React, { createContext, useContext, useState, useCallback, useEffect, useRef, useMemo, ReactNode } from 'react';
import {
  Horizon,
  TransactionBuilder,
  Operation,
  Networks,
  Asset,
} from '@stellar/stellar-sdk';
// `ISupportedWallet`/`WalletNetwork` are only imported for their types below;
// the runtime enum value is read off the lazily-loaded module at call sites
// (see `loadWalletKit`) so this file never eagerly pulls in
// `@creit.tech/stellar-wallets-kit`.
import type { ISupportedWallet, WalletNetwork } from "@creit.tech/stellar-wallets-kit";
import { NETWORKS, NetworkConfig, assertValidNetworkUrl } from '../config/networks';
import { storage } from '../lib/storage';
import { toStellarMemo, type PaymentMemo } from '../lib/memo';
import { resolveBaseFee, type FeePercentile } from '../lib/horizon-fees';
import {
  submitTransactionWithTimeoutRecovery,
  type SubmissionStatus,
  type SubmitWithTimeoutOptions,
} from '../lib/horizon-submit';

// `@creit.tech/stellar-wallets-kit` pulls in every wallet connector module
// (Freighter, Albedo, Lobstr, xBull, Hana). None of that is needed for the
// initial render, so it's loaded lazily and only when a wallet action is
// actually invoked (connect, disconnect, or the mount-time auto-reconnect).
// Once loaded, cache the module so subsequent `connect()` calls can invoke
// `openModal()` synchronously within the click handler's user gesture (#1416).
type WalletKitModule = typeof import('../lib/stellar-wallet-kit');
let cachedWalletKitModule: WalletKitModule | null = null;

const loadWalletKit = async (): Promise<WalletKitModule> => {
  if (!cachedWalletKitModule) {
    cachedWalletKitModule = await import('../lib/stellar-wallet-kit');
  }
  return cachedWalletKitModule;
};

const Server = Horizon.Server;

// ── Connection retry backoff (#1070) ────────────────────────────────────────
// Repeated connection failures (extension not installed, user rejects, RPC
// unreachable, etc.) back off exponentially instead of retrying eagerly.
// Same shape as useSorobanEvents' backoff: 1s → 3s → 9s → ... capped at 30s.
// The counter resets on a successful connect (or an explicit disconnect), so
// a fresh session always gets an eager first attempt.
const CONNECT_BACKOFF_BASE_MS = 1_000;
const CONNECT_BACKOFF_FACTOR = 3;
const CONNECT_MAX_BACKOFF_MS = 30_000;

function connectBackoffDelayMs(failureCount: number): number {
  if (failureCount <= 0) return 0;
  return Math.min(
    CONNECT_BACKOFF_BASE_MS * Math.pow(CONNECT_BACKOFF_FACTOR, failureCount - 1),
    CONNECT_MAX_BACKOFF_MS
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
  /**
   * A plain string is a text memo (backwards compatible). Use
   * `{ type: 'id' | 'hash' | 'return' | 'text' | 'none', value }` for the
   * other memo types; it is validated before signing (see lib/memo.ts).
   */
  memo?: string | PaymentMemo;
  secret?: string;
  /**
   * Public key of a third party who will cover this transaction's fee via a
   * CAP-15 fee-bump wrapper. A fee-bump's outer envelope must be signed by
   * the sponsor's own key, which this wallet has no way to obtain — there is
   * no sponsor-signing channel here, only their public key. So when set,
   * sendPayment signs the inner payment as usual but does NOT submit it:
   * it returns the *unsigned* fee-bump envelope's XDR for the caller to hand
   * to the sponsor out-of-band (e.g. paste into another wallet) to sign and
   * submit themselves.
   */
  sponsor?: string;
  /** Explicit base fee override in stroops. Bypasses Horizon `fee_stats` when set. */
  fee?: number | string;
  /** Explicit fee-bump maxFee override in stroops when `sponsor` is set. */
  maxFee?: number | string;
  /** Percentile in Horizon `fee_stats.fee_charged` (default `'p70'`). */
  feePercentile?: FeePercentile;
  /** Maximum fee cap in stroops when using Horizon `fee_stats` (default `100_000`). */
  maxFeeStroops?: number | string;
  /** Options controlling Horizon 504 timeout recovery polling and status callbacks. */
  timeoutRecovery?: SubmitWithTimeoutOptions;
}

/** Result of a fee-bumped sendPayment call — the sponsor still needs to sign and submit this. */
export interface UnsignedFeeBumpResult {
  requiresSponsorSignature: true;
  feeBumpXdr: string;
}

export function isUnsignedFeeBumpResult(
  value: Horizon.HorizonApi.SubmitTransactionResponse | UnsignedFeeBumpResult
): value is UnsignedFeeBumpResult {
  return (value as UnsignedFeeBumpResult).requiresSponsorSignature === true;
}

/**
 * Account interface for multi-account support
 */
export interface WalletAccount {
  address: string;
  displayName?: string;
}

/**
 * A wallet the user can pick in the connect modal (#911), as reported by the
 * wallet kit for the active network.
 */
export interface WalletOption {
  id: string;
  name: string;
  /** Icon URL (or data URL) supplied by the wallet kit module. */
  icon: string;
  /** False when the wallet's browser extension / app isn't installed. */
  isAvailable: boolean;
  /** Where to get the wallet when it isn't installed. */
  url?: string;
}

/**
 * Wallet context state
 */
interface WalletContextState {
  connected: boolean;
  publicKey?: string;
  walletName?: string;
  /** @deprecated Read balances from `useWalletBalances()` to avoid re-rendering on every balance refresh. */
  balances: Balance[];
  accounts: WalletAccount[];
  currentAccountIndex: number;
  /**
   * Connect a wallet. With no argument the wallet kit's own selection modal
   * opens; pass a wallet id (from `getWallets()`) to connect that wallet
   * directly, e.g. from the built-in `WalletSelectModal` (#911).
   */
  connect: (walletId?: string) => Promise<void>;
  disconnect: () => void;
  /**
   * Every wallet the kit was configured with, including its name, icon and
   * whether it is installed (#911). Optional so hand-built context values
   * (tests, stories) predating it still type-check.
   */
  getWallets?: () => Promise<WalletOption[]>;
  /**
   * True while a session persisted by a previous visit is being restored on
   * load (#910), so the UI can say "Reconnecting..." instead of flashing a
   * Connect button. Optional for the same reason as `getWallets`.
   */
  reconnecting?: boolean;
  refreshBalances: () => Promise<void>;
  switchAccount: (address: string) => Promise<void>;
  sendPayment?: (opts: PaymentOptions) => Promise<Horizon.HorizonApi.SubmitTransactionResponse | UnsignedFeeBumpResult>;
  /** Current payment submission lifecycle status (surfaces `'pending_timeout_check'` on Horizon 504). */
  paymentStatus?: SubmissionStatus;
  /**
   * The network passphrase the connected wallet itself reports, or undefined
   * if not connected or the wallet couldn't answer getNetwork(). Compare
   * against WalletConfigContextState.network to detect a mismatch yourself,
   * or just read networkMismatch below.
   */
  walletNetworkPassphrase?: string;
  /**
   * True only when a wallet is connected, reported its network, AND that
   * network's passphrase differs from this app's configured network (#1072).
   * False (not true) when the wallet's network is simply unknown — an
   * unknown network is not evidence of a mismatch.
   */
  networkMismatch: boolean;
}

/**
 * Wallet config context - exposes provider settings to hooks
 */
interface WalletConfigContextState {
  activeNetworkKey: string;
  horizonUrl: string;
  sorobanUrl: string;
  network: string;
  switchNetwork: (networkKey: string) => void;
  /**
   * Every selectable network, built-in presets plus any added via
   * `addCustomNetwork` (issue #1107). `NetworkSwitcher` renders this instead
   * of the static `NETWORKS` import so a custom entry appears immediately.
   *
   * Optional so a `WalletConfigContextState` value built against a provider
   * version predating issue #1107 (or a hand-rolled test/story mock) still
   * type-checks — consumers fall back to the static `NETWORKS` import.
   */
  networks?: Record<string, NetworkConfig>;
  /**
   * Register a custom Horizon/Soroban RPC pair as a selectable network.
   * Validates both URLs the same way the CLI's `doctor --horizon-url`/
   * `--soroban-url` does (issue #831) and throws with the same message
   * shape on failure. Persists across reloads; does not switch to it —
   * call `switchNetwork(key)` afterwards to activate it.
   *
   * Optional for the same backward-compatibility reason as `networks`.
   */
  addCustomNetwork?: (key: string, config: Omit<NetworkConfig, 'isCustom'>) => void;
  /**
   * Remove a previously-added custom network. A no-op for `testnet`/
   * `mainnet` or any key that isn't marked `isCustom` — the built-in
   * presets can't be removed this way. Optional for the same reason as
   * `networks`/`addCustomNetwork`.
   */
  removeCustomNetwork?: (key: string) => void;
}

/**
 * Wallet provider props
 */
interface WalletProviderProps {
  children: ReactNode;
  horizonUrl?: string;
  sorobanUrl?: string;
  network?: string;
  /**
   * Opt-in inactivity timeout, in milliseconds. When set, the wallet
   * automatically disconnects after this long with no user activity
   * (mouse, keyboard, touch, or scroll input). Disabled (`undefined`) by
   * default — integrators building security-sensitive apps can opt in,
   * e.g. `inactivityTimeoutMs={15 * 60 * 1000}` for a 15-minute auto-lock.
   */
  inactivityTimeoutMs?: number;
}

// Activity events that reset the inactivity timer. Deliberately excludes
// `mousemove`, which fires too often to be a meaningful "the user is still
// here" signal and would defeat the point of the timeout.
const ACTIVITY_EVENTS = ['mousedown', 'keydown', 'touchstart', 'scroll'] as const;

// Create contexts
export const WalletContext = createContext<WalletContextState | undefined>(undefined);
export const WalletConfigContext = createContext<WalletConfigContextState | undefined>(undefined);

/**
 * Separate context that only holds the frequently-changing balances array.
 * Components that only display balances can subscribe here without re-rendering
 * on every wallet state change (#1415).
 */
export const WalletBalancesContext = createContext<Balance[]>([]);

/**
 * Wallet Provider Component
 * 
 * Wraps your app to provide wallet functionality throughout the component tree.
 * Handles wallet connection, persistence, and state management.
 * 
 * @example
 * ```tsx
 * // In your app layout or root
 * <WalletProvider>
 *   <YourApp />
 * </WalletProvider>
 * ```
 *
 * @example
 * ```tsx
 * // Opt in to an inactivity auto-lock — disconnects after 15 minutes with
 * // no mouse, keyboard, touch, or scroll activity. Useful for
 * // security-sensitive apps; disabled by default.
 * <WalletProvider inactivityTimeoutMs={15 * 60 * 1000}>
 *   <YourApp />
 * </WalletProvider>
 * ```
 */
export function WalletProvider({
  children,
  horizonUrl: horizonUrlProp,
  sorobanUrl: sorobanUrlProp,
  network: networkPassphraseProp,
  inactivityTimeoutMs
}: WalletProviderProps) {
  const [activeNetworkKey, setActiveNetworkKey] = useState<string>('testnet');
  const [connected, setConnected] = useState(false);
  const [publicKey, setPublicKey] = useState<string>();
  const [walletName, setWalletName] = useState<string>();
  const [balances, setBalances] = useState<Balance[]>([]);
  const [accounts, setAccounts] = useState<WalletAccount[]>([]);
  const [currentAccountIndex, setCurrentAccountIndex] = useState(0);
  const [customNetworks, setCustomNetworks] = useState<Record<string, NetworkConfig>>({});
  // The network passphrase the connected wallet itself reports (via the kit's
  // getNetwork()), as opposed to activeNetworkPassphrase below, which is the
  // app's configured network. They can disagree if the wallet extension is
  // set to a different network than this app (#1072) — e.g. Freighter set to
  // mainnet while the app is configured for testnet.
  const [walletNetworkPassphrase, setWalletNetworkPassphrase] = useState<string>();
  // True only while the mount-time auto-reconnect of a persisted session is
  // in flight (#910).
  const [reconnecting, setReconnecting] = useState(false);
  const [paymentStatus, setPaymentStatus] = useState<SubmissionStatus>('idle');

  // Consecutive connect() failures, used to compute the backoff delay for
  // the *next* attempt. Not component state — it must not trigger a
  // re-render, and needs to persist across renders without resetting.
  const connectFailureCountRef = useRef(0);

  // Load persisted custom networks, then the saved active network — in that
  // order, since a saved active key may itself be a custom network that
  // only just became known.
  useEffect(() => {
    const savedCustom = storage.get('stellar_custom_networks');
    let loadedCustom: Record<string, NetworkConfig> = {};
    if (savedCustom) {
      try {
        loadedCustom = JSON.parse(savedCustom) as Record<string, NetworkConfig>;
        setCustomNetworks(loadedCustom);
      } catch {
        // Corrupt/foreign localStorage value — ignore rather than throw on mount.
      }
    }

    const savedNetwork = storage.get('stellar_network');
    if (savedNetwork && (NETWORKS[savedNetwork] || loadedCustom[savedNetwork])) {
      setActiveNetworkKey(savedNetwork);
    }
  }, []);

  // Every selectable network: built-in presets plus custom entries.
  const networks = useMemo(
    () => ({ ...NETWORKS, ...customNetworks }),
    [customNetworks],
  );

  const addCustomNetwork = useCallback(
    (key: string, networkConfig: Omit<NetworkConfig, 'isCustom'>) => {
      if (!key.trim()) {
        throw new Error('Invalid network key: must not be empty.');
      }
      if (NETWORKS[key]) {
        throw new Error(`Invalid network key: "${key}" is a reserved built-in network name.`);
      }
      assertValidNetworkUrl(networkConfig.horizonUrl, 'Horizon URL');
      assertValidNetworkUrl(networkConfig.sorobanUrl, 'Soroban URL');

      setCustomNetworks((prev) => {
        const next = { ...prev, [key]: { ...networkConfig, isCustom: true } };
        storage.set('stellar_custom_networks', JSON.stringify(next));
        return next;
      });
    },
    []
  );

  const removeCustomNetwork = useCallback((key: string) => {
    setCustomNetworks((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      storage.set('stellar_custom_networks', JSON.stringify(next));
      return next;
    });
  }, []);

  // Derive active settings from the selected network; explicit props override.
  const config = networks[activeNetworkKey] || NETWORKS.testnet;
  const activeHorizonUrl = horizonUrlProp ?? config.horizonUrl;
  const activeSorobanUrl = sorobanUrlProp ?? config.sorobanUrl;
  const activeNetworkPassphrase = networkPassphraseProp ?? config.passphrase;

  const [server, setServer] = useState(() => new Server(activeHorizonUrl));
  const serverRef = useRef(server);

  // Update server when the active Horizon URL changes.
  useEffect(() => {
    const nextServer = new Server(activeHorizonUrl);
    setServer(nextServer);
    serverRef.current = nextServer;
  }, [activeHorizonUrl]);

  /**
   * The active account list/index is persisted per wallet extension *and*
   * per network (#1067): a Freighter account selected on testnet has no
   * bearing on which account should be active for Albedo on mainnet, so
   * each combination gets its own storage key rather than one global pair
   * that the next wallet/network to connect would silently inherit or
   * clobber. Falls back to `stellar_wallet_id` in storage when no id is
   * passed explicitly, since some call sites run before (or without ever
   * having) a fresh id of their own to pass in.
   */
  const accountsStorageKey = useCallback(
    (walletId?: string) => {
      const scopeWalletId = walletId ?? storage.get('stellar_wallet_id') ?? 'unknown';
      return `stellar_wallet_accounts:${activeNetworkKey}:${scopeWalletId}`;
    },
    [activeNetworkKey]
  );
  const accountIndexStorageKey = useCallback(
    (walletId?: string) => {
      const scopeWalletId = walletId ?? storage.get('stellar_wallet_id') ?? 'unknown';
      return `stellar_wallet_current_account_index:${activeNetworkKey}:${scopeWalletId}`;
    },
    [activeNetworkKey]
  );

  /**
   * Helper function to save accounts to storage
   */
  const saveAccountsToStorage = useCallback(
    (accts: WalletAccount[], currentIndex: number, walletId?: string) => {
      storage.set(accountsStorageKey(walletId), JSON.stringify(accts));
      storage.set(accountIndexStorageKey(walletId), currentIndex.toString());
    },
    [accountsStorageKey, accountIndexStorageKey]
  );

  /**
   * Helper function to load accounts from storage
   */
  const loadAccountsFromStorage = useCallback(
    (walletId?: string) => {
      const saved = storage.get(accountsStorageKey(walletId));
      const savedIndex = storage.get(accountIndexStorageKey(walletId));
      if (saved) {
        try {
          const accts = JSON.parse(saved) as WalletAccount[];
          const index = savedIndex ? parseInt(savedIndex, 10) : 0;
          return { accounts: accts, index: Math.max(0, Math.min(index, accts.length - 1)) };
        } catch {
          return { accounts: [], index: 0 };
        }
      }
      return { accounts: [], index: 0 };
    },
    [accountsStorageKey, accountIndexStorageKey]
  );

  /**
   * Connect to a Stellar wallet using the modal interface.
   *
   * Opens the wallet selection modal immediately (without waiting on any
   * retry backoff delay first) so the browser's transient user activation
   * from the click gesture is preserved (#1416). Retries back off
   * exponentially (#1070) on the connection attempt itself (`setWallet` /
   * `getAddress`) once a wallet is selected — or when `connect(walletId)` is
   * called directly: if previous attempt(s) failed — extension not installed,
   * user rejected, RPC unreachable, etc. — the connection attempt waits
   * `connectBackoffDelayMs(failureCount)` before invoking the wallet adapter.
   * Errors thrown inside `onWalletSelected` are caught and counted toward
   * backoff rather than escaping the kit's DOM event listener. A successful
   * connection (or explicit `disconnect()`) resets the counter, so a fresh
   * session is always eager.
   */
  const connect = useCallback(async (walletId?: string) => {
    try {
      // Get fresh kit instance (handles dynamic options).
      // When the kit module is already cached, avoid yielding before
      // openModal() so the modal opens synchronously in the user's click
      // handler (#1416).
      const { kit, WalletNetwork } = cachedWalletKitModule ?? (await loadWalletKit());
      const walletNetwork = activeNetworkKey === 'mainnet' ? WalletNetwork.PUBLIC : WalletNetwork.TESTNET;
      const currentKit = kit(walletNetwork);

      const attemptConnect = async (option: ISupportedWallet) => {
        const backoffDelay = connectBackoffDelayMs(connectFailureCountRef.current);
        if (backoffDelay > 0) {
          await sleep(backoffDelay);
        }

        currentKit.setWallet(option.id);

        const { address } = await currentKit.getAddress();
        const { name } = option;

        // Reached a real address — the connection succeeded. Reset the
        // backoff counter so the next connect() (e.g. after a future
        // disconnect) starts eager again.
        connectFailureCountRef.current = 0;

        // Not every wallet can answer getNetwork() (some, notably
        // hardware wallets, throw or omit it) — a failure here must not
        // fail the whole connection, it just means the mismatch banner
        // has nothing to compare and stays hidden.
        try {
          const { networkPassphrase } = await currentKit.getNetwork();
          setWalletNetworkPassphrase(networkPassphrase);
        } catch {
          setWalletNetworkPassphrase(undefined);
        }

        // Create or update account list
        const newAccount: WalletAccount = {
          address,
          displayName: `${name} - ${address.slice(0, 6)}...${address.slice(-6)}`,
        };

        setPublicKey(address);
        setWalletName(name);
        setConnected(true);

        // Check if account already exists in list
        setAccounts((prevAccounts) => {
          const existingIndex = prevAccounts.findIndex((acc) => acc.address === address);
          let updatedAccounts: WalletAccount[];
          let newIndex: number;

          if (existingIndex >= 0) {
            // Account already exists, switch to it
            updatedAccounts = prevAccounts;
            newIndex = existingIndex;
          } else {
            // New account, add to list
            updatedAccounts = [...prevAccounts, newAccount];
            newIndex = updatedAccounts.length - 1;
          }

          setCurrentAccountIndex(newIndex);
          saveAccountsToStorage(updatedAccounts, newIndex, option.id);
          return updatedAccounts;
        });

        storage.set('stellar_wallet_connected', 'true');
        storage.set('stellar_wallet_id', option.id);
        storage.set('stellar_wallet_address', address);
        storage.set('stellar_wallet_name', name);

        // Load balances
        try {
          const account = await serverRef.current.accounts().accountId(address).call();
          setBalances(account.balances);
        } catch (error: unknown) {
          if (error && typeof error === 'object' && 'response' in error && (error as { response?: { status?: number } }).response?.status === 404) {
            setBalances([]);
          } else {
            console.error('Failed to load balances:', error);
            setBalances([]);
          }
        }
      };

      // `openModal()` invokes `onWalletSelected` from a DOM event listener
      // without awaiting it, so any error thrown here would escape the outer
      // try/catch as an unhandled rejection and fail to increment backoff
      // (#1416). Catch and count connection failures directly inside the
      // callback.
      const onWalletSelected = async (option: ISupportedWallet) => {
        try {
          await attemptConnect(option);
        } catch (error) {
          connectFailureCountRef.current += 1;
          console.error('Failed to connect wallet:', error);
        }
      };

      // `typeof` guard: `<button onClick={connect}>` (the documented usage)
      // passes a click event here, which must keep opening the kit modal.
      if (typeof walletId === 'string' && walletId.length > 0) {
        // Direct connect from the built-in selection modal (#911): skip the
        // kit's modal and connect the chosen wallet.
        const wallets = await currentKit.getSupportedWallets();
        const option = wallets.find((w) => w.id === walletId);
        if (!option) {
          throw new Error(`Wallet "${walletId}" is not configured for this app.`);
        }
        if (!option.isAvailable) {
          throw new Error(`${option.name} is not installed.`);
        }
        await attemptConnect(option);
        return;
      }

      await currentKit.openModal({
        modalTitle: "Connect to your favorite wallet",
        onWalletSelected,
      });
    } catch (error) {
      connectFailureCountRef.current += 1;
      console.error('Failed to connect wallet:', error);
      throw error;
    }
  }, [activeNetworkKey, saveAccountsToStorage]);

  /**
   * Disconnect wallet and clear state
   */
  const disconnect = useCallback(async () => {
    try {
      const { kit } = await loadWalletKit();
      await kit().disconnect();
      setConnected(false);
      setPublicKey(undefined);
      setWalletName(undefined);
      setBalances([]);
      setAccounts([]);
      setCurrentAccountIndex(0);
      setWalletNetworkPassphrase(undefined);
      // An explicit disconnect is a clean slate — the next connect() should
      // be eager, not penalized by failures from a previous session.
      connectFailureCountRef.current = 0;

      // Read the wallet id before clearing it: the accounts/index keys are
      // scoped by wallet id + network (#1067), so removing them needs the
      // same id that was used to save them.
      storage.remove(accountsStorageKey());
      storage.remove(accountIndexStorageKey());
      storage.remove('stellar_wallet_connected');
      storage.remove('stellar_wallet_id');
      storage.remove('stellar_wallet_address');
      storage.remove('stellar_wallet_name');
    } catch (error) {
      console.error('Failed to disconnect wallet:', error);
    }
  }, [accountsStorageKey, accountIndexStorageKey]);

  /**
   * List the configured wallets with icon, name and install state for the
   * active network (#911). Feeds `WalletSelectModal`.
   */
  const getWallets = useCallback(async (): Promise<WalletOption[]> => {
    const { kit, WalletNetwork } = await loadWalletKit();
    const walletNetwork = activeNetworkKey === 'mainnet' ? WalletNetwork.PUBLIC : WalletNetwork.TESTNET;
    const wallets = await kit(walletNetwork).getSupportedWallets();
    return wallets.map((w) => ({
      id: w.id,
      name: w.name,
      icon: w.icon,
      isAvailable: w.isAvailable,
      url: w.url,
    }));
  }, [activeNetworkKey]);

  /**
   * Inactivity auto-lock (opt-in via `inactivityTimeoutMs`).
   *
   * Disconnects the wallet after the configured period with no user
   * activity. The timer only runs while a wallet is connected, and resets
   * on every tracked activity event; disconnecting stops it entirely.
   */
  useEffect(() => {
    if (!inactivityTimeoutMs || inactivityTimeoutMs <= 0 || !connected) {
      return;
    }

    if (typeof window === 'undefined') {
      return;
    }

    let timeoutId: ReturnType<typeof setTimeout>;

    const resetTimer = () => {
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        disconnect();
      }, inactivityTimeoutMs);
    };

    resetTimer();
    ACTIVITY_EVENTS.forEach((event) => {
      window.addEventListener(event, resetTimer, { passive: true });
    });

    return () => {
      clearTimeout(timeoutId);
      ACTIVITY_EVENTS.forEach((event) => {
        window.removeEventListener(event, resetTimer);
      });
    };
  }, [inactivityTimeoutMs, connected, disconnect]);

  /**
   * Switch to a different account in the accounts list
   */
  const switchAccount = useCallback(
    async (address: string) => {
      const accountIndex = accounts.findIndex((acc) => acc.address === address);
      if (accountIndex < 0) {
        console.error('Account not found:', address);
        return;
      }

      setPublicKey(address);
      setCurrentAccountIndex(accountIndex);
      saveAccountsToStorage(accounts, accountIndex);

      // Update storage with new active address
      storage.set('stellar_wallet_address', address);

      // Load balances for the new account
      try {
        const account = await serverRef.current.accounts().accountId(address).call();
        setBalances(account.balances);
      } catch (error: unknown) {
        if (error && typeof error === 'object' && 'response' in error && (error as { response?: { status?: number } }).response?.status === 404) {
          setBalances([]);
        } else {
          console.error('Failed to load balances for account:', error);
          setBalances([]);
        }
      }
    },
    [accounts, saveAccountsToStorage]
  );

  /**
   * Switch the active network.
   */
  const switchNetwork = useCallback((networkKey: string) => {
    if (!NETWORKS[networkKey] && !customNetworks[networkKey]) return;

    // Changing network requires disconnecting the current session
    // since accounts and balances are network-specific.
    if (connected) {
      disconnect();
    }

    storage.set('stellar_network', networkKey);
    setActiveNetworkKey(networkKey);
  }, [connected, disconnect, customNetworks]);

  /**
   * Refresh balances for the connected wallet
   */
  const refreshBalances = useCallback(async () => {
    if (!publicKey) return;

    try {
      const account = await serverRef.current.accounts().accountId(publicKey).call();
      setBalances(account.balances);
    } catch (error: unknown) {
      if (error && typeof error === 'object' && 'response' in error && (error as { response?: { status?: number } }).response?.status === 404) {
        setBalances([]);
      } else {
        console.error('Failed to load balances:', error);
        setBalances([]);
      }
    }
  }, [publicKey]);

  /**
   * Send a payment transaction
   */
  const sendPayment = useCallback(async (opts: PaymentOptions): Promise<Horizon.HorizonApi.SubmitTransactionResponse | UnsignedFeeBumpResult> => {
    if (!publicKey || !connected) {
      throw new Error('Wallet not connected');
    }

    try {
      const account = await serverRef.current.loadAccount(publicKey);
      const asset = opts.asset === 'XLM' || !opts.asset
        ? Asset.native()
        : new Asset(opts.asset.code, opts.asset.issuer);

      const fee = await resolveBaseFee(serverRef.current, {
        fee: opts.fee,
        percentile: opts.feePercentile,
        maxFeeStroops: opts.maxFeeStroops,
      });

      const txBuilder = new TransactionBuilder(account, {
        fee,
        networkPassphrase: activeNetworkPassphrase,
      }).addOperation(
        Operation.payment({
          destination: opts.to,
          asset,
          amount: opts.amount,
        })
      );

      const memo = toStellarMemo(opts.memo);
      if (memo) {
        txBuilder.addMemo(memo);
      }

      const transaction = txBuilder.setTimeout(30).build();

      let signedTxXdr: string;
      if (opts.secret) {
        // DEV-ONLY: Sign with secret key
        const { Keypair } = await import('@stellar/stellar-sdk');
        const keypair = Keypair.fromSecret(opts.secret);
        transaction.sign(keypair);
        signedTxXdr = transaction.toXDR();
      } else {
        // Sign with wallet
        const { signTransaction } = await loadWalletKit();
        signedTxXdr = await signTransaction({
          unsignedTransaction: transaction.toXDR(),
          address: publicKey,
        });
      }

      const signedTransaction = TransactionBuilder.fromXDR(signedTxXdr, activeNetworkPassphrase);

      if (opts.sponsor) {
        // A fee-bump envelope must itself be signed by the sponsor, which
        // this wallet has no channel to obtain — only their public key was
        // supplied. Build the unsigned fee-bump wrapper and hand its XDR
        // back to the caller; it's the sponsor's own wallet that needs to
        // sign and submit it from here.
        const feeBumpMaxFee = await resolveBaseFee(serverRef.current, {
          fee: opts.maxFee ?? opts.fee,
          percentile: opts.feePercentile,
          maxFeeStroops: opts.maxFeeStroops,
        });
        const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
          opts.sponsor,
          feeBumpMaxFee,
          signedTransaction as import('@stellar/stellar-sdk').Transaction,
          activeNetworkPassphrase
        );
        return { requiresSponsorSignature: true, feeBumpXdr: feeBumpTx.toXDR() };
      }

      const result = await submitTransactionWithTimeoutRecovery<Horizon.HorizonApi.SubmitTransactionResponse>(
        serverRef.current,
        signedTransaction,
        {
          ...opts.timeoutRecovery,
          onStatusChange: (nextStatus, info) => {
            setPaymentStatus(nextStatus);
            opts.timeoutRecovery?.onStatusChange?.(nextStatus, info);
          },
        }
      );

      await refreshBalances();
      return result;
    } catch (error) {
      console.error('Payment failed:', error);
      throw error;
    }
  }, [publicKey, connected, activeNetworkPassphrase, refreshBalances]);

  // Auto-reconnect wallet on mount if previously connected
  useEffect(() => {
    const autoReconnect = async () => {
      const wasConnected = storage.get('stellar_wallet_connected');
      const savedWalletId = storage.get('stellar_wallet_id');
      const savedAddress = storage.get('stellar_wallet_address');
      const savedName = storage.get('stellar_wallet_name');

      if (wasConnected === 'true' && savedWalletId && savedAddress) {
        setReconnecting(true);
        try {
          const { kit, WalletNetwork } = await loadWalletKit();
          const walletNetwork = activeNetworkKey === 'mainnet' ? WalletNetwork.PUBLIC : WalletNetwork.TESTNET;
          const currentKit = kit(walletNetwork);
          currentKit.setWallet(savedWalletId);
          const { address } = await currentKit.getAddress();

          if (address !== savedAddress) {
            // The wallet now reports a different account than the one that
            // was persisted (#910). Restoring silently would connect an
            // account the user never chose here, and leaving the stale
            // session in storage would retry on every reload — so forget it
            // and let the user connect explicitly.
            throw new Error('Persisted wallet session no longer matches the wallet.');
          }

          if (address === savedAddress) {
            setPublicKey(address);
            setWalletName(savedName || 'Unknown');
            setConnected(true);

            try {
              const { networkPassphrase } = await currentKit.getNetwork();
              setWalletNetworkPassphrase(networkPassphrase);
            } catch {
              setWalletNetworkPassphrase(undefined);
            }

            // Load saved accounts or create new account list
            const { accounts: savedAccounts, index: savedIndex } = loadAccountsFromStorage(savedWalletId);
            if (savedAccounts.length > 0) {
              setAccounts(savedAccounts);
              setCurrentAccountIndex(savedIndex);
            } else {
              // Create initial account list if none saved
              const newAccounts: WalletAccount[] = [
                {
                  address,
                  displayName: `${savedName} - ${address.slice(0, 6)}...${address.slice(-6)}`,
                },
              ];
              setAccounts(newAccounts);
              setCurrentAccountIndex(0);
              saveAccountsToStorage(newAccounts, 0, savedWalletId);
            }

            try {
              const account = await serverRef.current.accounts().accountId(address).call();
              setBalances(account.balances);
            } catch (error: unknown) {
              if (error && typeof error === 'object' && 'response' in error && (error as { response?: { status?: number } }).response?.status === 404) {
                setBalances([]);
              } else {
                setBalances([]);
              }
            }
          }
        } catch {
          storage.remove(accountsStorageKey(savedWalletId));
          storage.remove(accountIndexStorageKey(savedWalletId));
          storage.remove('stellar_wallet_connected');
          storage.remove('stellar_wallet_id');
          storage.remove('stellar_wallet_address');
          storage.remove('stellar_wallet_name');
        } finally {
          setReconnecting(false);
        }
      }
    };

    autoReconnect();
  }, [activeNetworkKey, loadAccountsFromStorage, saveAccountsToStorage, accountsStorageKey, accountIndexStorageKey]);

  const networkMismatch =
    connected &&
    !!walletNetworkPassphrase &&
    walletNetworkPassphrase !== activeNetworkPassphrase;

  const walletValue: WalletContextState = useMemo(
    () => ({
      connected,
      publicKey,
      walletName,
      balances,
      accounts,
      currentAccountIndex,
      connect,
      disconnect,
      getWallets,
      reconnecting,
      refreshBalances,
      switchAccount,
      sendPayment: connected ? sendPayment : undefined,
      paymentStatus,
      walletNetworkPassphrase,
      networkMismatch,
    }),
    // `balances` is intentionally included here: the deprecated field on
    // WalletContextState must stay in sync. Components that re-render too
    // often on balance changes should migrate to `useWalletBalances()`.
    [
      connected,
      publicKey,
      walletName,
      balances,
      accounts,
      currentAccountIndex,
      connect,
      disconnect,
      getWallets,
      reconnecting,
      refreshBalances,
      switchAccount,
      sendPayment,
      paymentStatus,
      walletNetworkPassphrase,
      networkMismatch,
    ],
  );

  const configValue: WalletConfigContextState = useMemo(
    () => ({
      activeNetworkKey,
      horizonUrl: activeHorizonUrl,
      sorobanUrl: activeSorobanUrl,
      network: activeNetworkPassphrase,
      switchNetwork,
      networks,
      addCustomNetwork,
      removeCustomNetwork,
    }),
    [
      activeNetworkKey,
      activeHorizonUrl,
      activeSorobanUrl,
      activeNetworkPassphrase,
      switchNetwork,
      networks,
      addCustomNetwork,
      removeCustomNetwork,
    ],
  );

  return (
    <WalletConfigContext.Provider value={configValue}>
      <WalletBalancesContext.Provider value={balances}>
        <WalletContext.Provider value={walletValue}>
          {children}
        </WalletContext.Provider>
      </WalletBalancesContext.Provider>
    </WalletConfigContext.Provider>
  );
}

/**
 * Hook to use wallet context
 * 
 * Must be used within a WalletProvider
 * 
 * @example
 * ```tsx
 * function MyComponent() {
 *   const { connected, publicKey, connect, disconnect } = useWallet();
 *   
 *   return (
 *     <div>
 *       {connected ? (
 *         <div>
 *           <p>Connected: {publicKey}</p>
 *           <button onClick={disconnect}>Disconnect</button>
 *         </div>
 *       ) : (
 *         <button onClick={connect}>Connect Wallet</button>
 *       )}
 *     </div>
 *   );
 * }
 * ```
 */
export function useWallet(): WalletContextState {
  const context = useContext(WalletContext);
  if (context === undefined) {
    throw new Error('useWallet must be used within a WalletProvider');
  }
  return context;
}

/**
 * Hook to access wallet provider configuration
 * 
 * Use this in standalone hooks to consume the provider's horizonUrl and network settings.
 * Returns undefined if not within a WalletProvider (allows standalone usage).
 * 
 * @example
 * ```tsx
 * function MyComponent() {
 *   const config = useWalletConfig();
 *   const balances = useStellarBalances({ 
 *     horizonUrl: config?.horizonUrl // Falls back to the hook's default if no provider
 *   });
 * }
 * ```
 */
export function useWalletConfig(): WalletConfigContextState | undefined {
  return useContext(WalletConfigContext);
}

/**
 * Hook to subscribe only to the wallet's balance list (#1415).
 *
 * Balances refresh frequently (after every payment, on reconnect, etc.).
 * Consuming from this dedicated context instead of `useWallet().balances`
 * means only components that actually display balances re-render on each
 * refresh — components that only need `connected`, `publicKey`, or the
 * callbacks are unaffected.
 *
 * Must be used within a `WalletProvider`.
 *
 * @example
 * ```tsx
 * function BalanceDisplay() {
 *   const balances = useWalletBalances();
 *   return <ul>{balances.map(b => <li key={b.asset_code}>{b.balance}</li>)}</ul>;
 * }
 * ```
 */
export function useWalletBalances(): Balance[] {
  return useContext(WalletBalancesContext);
}
