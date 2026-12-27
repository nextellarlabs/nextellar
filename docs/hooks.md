# React Hooks Reference

This document provides a reference for all the React hooks shipped with Nextellar for building Stellar and Soroban applications. 

## Wallet Hooks

### `useWallet()`

Provides access to the current wallet connection state and actions.

**Signature:**
```typescript
function useWallet(): WalletContextState
```

**Returns:**
An object containing:
- `connected` (boolean): True if a wallet is currently connected.
- `publicKey` (string | undefined): The public key of the connected wallet.
- `walletName` (string | undefined): The name of the connected wallet.
- `connect` (function): Function to initiate a connection.
- `disconnect` (function): Function to disconnect the current wallet.

**Example:**
```tsx
import { useWallet } from 'nextellar/contexts';

function MyComponent() {
  const { connected, publicKey, connect, disconnect } = useWallet();

  if (connected) {
    return (
      <div>
        <p>Connected as: {publicKey}</p>
        <button onClick={disconnect}>Disconnect</button>
      </div>
    );
  }

  return <button onClick={connect}>Connect Wallet</button>;
}
```

### `useStellarWallet(horizonUrl, network)`

A standalone wallet hook built directly on Stellar Wallets Kit (Freighter, Albedo, Lobstr, …). Unlike `useWallet()`, it does not need `WalletProvider` — each call owns its own connection state. The connection is persisted to `localStorage` and restored on mount if the kit still reports the same address.

**Signature:**
```typescript
function useStellarWallet(horizonUrl?: string, network?: string): StellarWalletState
```

**Parameters:**
- `horizonUrl` (string, optional): Horizon server used for balances and payment submission. Defaults to `'https://horizon-testnet.stellar.org'`. Read once on mount; later changes are ignored.
- `network` (string, optional): Network **passphrase** used to build and sign payments. Defaults to `Networks.TESTNET`.

**Returns:**
An object containing:
- `connected` (boolean): True once a wallet has been selected and its address read.
- `publicKey` (string | undefined): The connected account's address.
- `walletName` (string | undefined): The selected wallet's display name.
- `balances` (Balance[]): Raw Horizon balance lines (`balance`, `asset_type`, `asset_code?`, `asset_issuer?`). Empty for an unfunded account.
- `connect` (`() => Promise<void>`): Opens the Stellar Wallets Kit selection modal; state updates when the user picks a wallet. Rethrows if the kit fails.
- `disconnect` (`() => void`): Disconnects the kit, clears state and the persisted connection.
- `refreshBalances` (`() => Promise<void>`): Re-fetches balances for `publicKey`; a no-op while disconnected.
- `sendPayment` (`((opts: PaymentOptions) => Promise<Horizon.HorizonApi.SubmitTransactionResponse>) | undefined`): Only defined while connected. Builds a payment (`to`, `amount`, optional `asset` — `'XLM'` or `{ code, issuer }` — and `memo`), signs it through the wallet, submits it to Horizon, refreshes balances and resolves with the Horizon response. Throws on failure.

**Example:**
```tsx
import { useStellarWallet } from '@/hooks/useStellarWallet';

function QuickPay() {
  const { connected, publicKey, balances, connect, sendPayment } = useStellarWallet();

  if (!connected) return <button onClick={() => connect()}>Connect Wallet</button>;

  const xlm = balances.find((b) => b.asset_type === 'native');

  const handlePay = async () => {
    const result = await sendPayment?.({
      to: 'GDQJUTQYK2MQX2VGDR2FYWLIYAQIEGXTQVTFEMGH2BEWFG4BRUY4XBKT',
      amount: '5',
      memo: 'coffee',
    });
    console.log('Submitted:', result?.hash);
  };

  return (
    <div>
      <p>{publicKey} — {xlm?.balance ?? '0'} XLM</p>
      <button onClick={handlePay}>Send 5 XLM</button>
    </div>
  );
}
```

---

## Balance Hooks

### `useStellarBalances(publicKey)`

Fetches and manages balances for a specific Stellar account.

**Signature:**
```typescript
function useStellarBalances(publicKey?: string): { balances: Balance[], loading: boolean, error: Error | null, refresh: () => void }
```

**Returns:**
An object containing:
- `balances` (array): Array of balance objects (asset_type, balance, etc.).
- `loading` (boolean): True while balances are being fetched.
- `error` (Error | null): Any error encountered during fetching.
- `refresh` (function): Function to manually trigger a balance refresh.

**Example:**
```tsx
import { useStellarBalances } from 'nextellar/hooks';

function BalanceDisplay({ publicKey }) {
  const { balances, loading, error } = useStellarBalances(publicKey);

  if (loading) return <p>Loading balances...</p>;
  if (error) return <p>Error: {error.message}</p>;

  return (
    <ul>
      {balances.map((b) => (
        <li key={b.asset_code || 'XLM'}>
          {b.balance} {b.asset_code || 'XLM'}
        </li>
      ))}
    </ul>
  );
}
```

---

## Account Hooks

### `useStellarAccount(publicKey, options?)`

Fetches typed account authority and metadata from Horizon, including signers,
thresholds, authorization flags, home domain, and sponsorship counts/details.
An unfunded account (Horizon 404) resolves with `account: null` and no error.

**Signature:**
```typescript
function useStellarAccount(
  publicKey?: string | null,
  options?: { horizonUrl?: string; network?: 'TESTNET' | 'PUBLIC' }
): {
  account: StellarAccount | null;
  loading: boolean;
  error: Error | null;
  networkPassphrase: string;
  refresh: () => Promise<void>;
}
```

The Horizon URL defaults to the wallet provider's configured URL, then
`https://horizon-testnet.stellar.org`. The network defaults to `TESTNET`;
`networkPassphrase` is the corresponding Stellar network passphrase.
`refresh()` re-fetches account details on demand.

**Example:**
```tsx
import { useStellarAccount } from '@/hooks/useStellarAccount';

function AccountSecurity({ publicKey }: { publicKey: string }) {
  const { account, loading, error, refresh } = useStellarAccount(publicKey);

  if (loading) return <p>Loading account...</p>;
  if (error) return <p>Error: {error.message}</p>;
  if (!account) return <p>This account is not funded yet.</p>;

  return (
    <section>
      <p>Home domain: {account.home_domain || 'Not set'}</p>
      <p>Medium threshold: {account.thresholds.med_threshold}</p>
      <ul>
        {account.signers.map((signer) => (
          <li key={signer.key}>{signer.key} (weight {signer.weight})</li>
        ))}
      </ul>
      <button onClick={refresh}>Refresh</button>
    </section>
  );
}
```

### `useAccountMerge()`

Builds an unsigned `accountMerge` transaction only after a pre-flight safety
check. Account merge is irreversible, so the hook blocks the operation while
the source account still has open offers, non-zero non-native balances, or
sponsored entries, and requires an explicit `confirm: true` flag.

**Signature:**
```typescript
function useAccountMerge(options?: { horizonUrl?: string, network?: 'TESTNET' | 'PUBLIC' }): {
  loading: boolean,
  error: Error | null,
  blockers: AccountMergeBlocker[],
  checkSafety: (source: string) => Promise<AccountMergeSafetyReport>,
  buildAccountMergeXDR: (params: AccountMergeParams) => Promise<string>
}
```

**Parameters:**
- `options` (object, optional): `horizonUrl` defaults to the wallet provider URL
  or testnet Horizon; `network` selects the transaction passphrase.

**Returns:**
An object containing:
- `loading` (boolean): True while a safety check or XDR build is in flight.
- `error` (Error | null): The latest Horizon, validation, or blocked-merge error.
- `blockers` (array): Any pre-flight blockers, each with a `type`, `message`,
  and human-readable `details`.
- `checkSafety` (function): Runs the pre-flight check without building a
  transaction. Useful for rendering the blockers before asking for consent.
- `buildAccountMergeXDR` (function): Runs the same check, then returns an
  unsigned XDR for the connected wallet to sign.

`AccountMergeParams` requires `source`, `destination`, and `confirm: true`; an
optional `fee` overrides the base fee.

**Example:**
```tsx
import { useAccountMerge } from 'nextellar/hooks';

function MergeAccount({ publicKey, destination }) {
  const { loading, error, blockers, buildAccountMergeXDR } = useAccountMerge();

  const handleMerge = async () => {
    const xdr = await buildAccountMergeXDR({
      source: publicKey,
      destination,
      confirm: true
    });
    // Pass `xdr` to the wallet for signing.
  };

  if (loading) return <p>Checking account safety...</p>;
  if (error) return <p role="alert">{error.message}</p>;
  if (blockers.length) {
    return (
      <ul>
        {blockers.map((blocker) => (
          <li key={blocker.type}>{blocker.message}</li>
        ))}
      </ul>
    );
  }

  return <button onClick={handleMerge}>Merge account</button>;
}
```

---

## Payment Hooks

### `useStellarPayment()`

Provides functions to construct and submit Stellar payment transactions.

**Signature:**
```typescript
function useStellarPayment(): { 
  sendPayment: (params: PaymentParams) => Promise<TransactionResult>, 
  loading: boolean, 
  error: Error | null 
}
```

**Returns:**
An object containing:
- `sendPayment` (function): Function that takes payment parameters and submits a transaction.
- `loading` (boolean): True while the payment is being processed.
- `error` (Error | null): Any error encountered during the transaction.

**Example:**
```tsx
import { useStellarPayment } from 'nextellar/hooks';

function PaymentForm() {
  const { sendPayment, loading } = useStellarPayment();

  const handleSend = async () => {
    await sendPayment({
      destination: 'GABC...',
      amount: '10',
      assetCode: 'XLM'
    });
  };

  return (
    <button onClick={handleSend} disabled={loading}>
      {loading ? 'Sending...' : 'Send 10 XLM'}
    </button>
  );
}
```

---

## History Hooks

### `useTransactionHistory(publicKey)`

Retrieves the transaction history for a specified account.

**Signature:**
```typescript
function useTransactionHistory(publicKey?: string, limit?: number): { history: Transaction[], loading: boolean, error: Error | null }
```

**Returns:**
An object containing:
- `history` (array): Array of transaction records.
- `loading` (boolean): True while fetching history.
- `error` (Error | null): Any error encountered during fetching.

**Example:**
```tsx
import { useTransactionHistory } from 'nextellar/hooks';

function History({ publicKey }) {
  const { history, loading } = useTransactionHistory(publicKey, 5);

  if (loading) return <p>Loading history...</p>;

  return (
    <ul>
      {history.map((tx) => (
        <li key={tx.id}>Tx: {tx.id} - Hash: {tx.hash}</li>
      ))}
    </ul>
  );
}
```

### `useHorizonStreaming(publicKey, onUpdate, options?)`

Subscribes to account payments or operations through Horizon's event stream. If streaming fails, the hook polls as a fallback and attempts to reconnect with backoff.

**Signature:**
```typescript
function useHorizonStreaming(
  publicKey: string | null | undefined,
  onUpdate: () => void,
  options?: UseHorizonStreamingOptions
): HorizonStreamingState
```

**Parameters:**
- `publicKey` (string | null | undefined): Account to subscribe to. A missing key disables the stream.
- `onUpdate` (function): Called when a streamed record arrives or on each polling tick.
- `options.horizonUrl` (string, optional): Horizon URL. Uses the `WalletProvider` URL when configured, otherwise the public testnet endpoint.
- `options.pollIntervalMs` (number, optional): Poll fallback interval in milliseconds; defaults to `15000` and is clamped to at least `5000`.
- `options.streamType` (`'payments' | 'operations'`, optional): Record type to subscribe to. Defaults to `'payments'`.
- `options.enabled` (boolean, optional): Whether to run the subscription. Defaults to `true`.

**Returns:**
- `streaming` (boolean): True while a Horizon event stream is active.
- `polling` (boolean): True while polling fallback is active.
- `stop()`: Stops streaming, reconnect attempts, and polling. The effect also cleans up on unmount or when its inputs change.

**Example:**
```tsx
import { useCallback } from 'react';
import { useHorizonStreaming } from '@/hooks/useHorizonStreaming';

function LivePayments({ publicKey }: { publicKey: string }) {
  const refreshPayments = useCallback(() => {
    // Refresh the account's payment data.
  }, []);
  const { streaming, polling } = useHorizonStreaming(publicKey, refreshPayments);

  return <p>{streaming ? 'Live updates' : polling ? 'Polling for updates' : 'Offline'}</p>;
}
```

### `useAccountEffects(publicKey, options?)`

Fetches, paginates, and optionally streams Horizon account effects (trades, trustline changes, signer changes, account credits/debits) for a specified account.

**Signature:**
```typescript
function useAccountEffects(
  publicKey?: string | null,
  options?: UseAccountEffectsOptions,
): AccountEffectsState
```

**Options:**
- `horizonUrl` (string, optional): Horizon server URL. Falls back to `useWalletConfig()?.horizonUrl` or `'https://horizon-testnet.stellar.org'`.
- `network` (`'TESTNET' | 'PUBLIC'`, optional): Selects the network passphrase. Defaults to `'TESTNET'`.
- `pageSize` (number, optional): Number of effect records per page. Defaults to `10`.
- `order` (`'asc' | 'desc'`, optional): Sort order. Defaults to `'desc'`.
- `enableStreaming` (boolean, optional): When `true`, subscribes to live Horizon SSE effect updates via `useHorizonStreaming`. Defaults to `false`.
- `pollIntervalMs` (number, optional): Polling fallback interval (ms) when SSE streaming is unavailable.

**Returns:**
An object containing:
- `effects` (`AccountEffect[]`): Typed effect records (`trade`, `trustline_created`, `trustline_removed`, `trustline_updated`, `trustline_flags_updated`, `signer_created`, `signer_removed`, `signer_updated`, `account_created`, `account_credited`, `account_debited`, `account_thresholds_updated`, `account_flags_updated`, plus a fallback record type).
- `loading` (boolean): True while fetching effects.
- `error` (`Error | null`): Any error encountered during fetching.
- `hasMore` (boolean): True when another page of effects can be loaded.
- `streaming` (boolean): True when an active Horizon SSE stream is connected.
- `polling` (boolean): True when live updates are using the polling fallback.
- `networkPassphrase` (string): Active Stellar network passphrase.
- `fetchNextPage` (`() => Promise<void>`): Loads the next page using Horizon cursor pagination.
- `refresh` (`() => Promise<void>`): Re-fetches effects from the beginning.
- `stopStreaming` (`() => void`): Stops the active stream or polling fallback.

**Example:**
```tsx
import { useAccountEffects } from '@/hooks/useAccountEffects';

function AccountEffectsFeed({ publicKey }: { publicKey?: string }) {
  const { effects, loading, error, hasMore, fetchNextPage, refresh } =
    useAccountEffects(publicKey, { pageSize: 10, enableStreaming: true });

  if (loading && effects.length === 0) return <p>Loading effects...</p>;
  if (error) return <p>Error: {error.message}</p>;

  return (
    <div>
      <button onClick={refresh} disabled={loading}>Refresh</button>
      <ul>
        {effects.map((effect) => (
          <li key={effect.id}>
            {effect.type} — {effect.created_at}
          </li>
        ))}
      </ul>
      {hasMore && (
        <button onClick={fetchNextPage} disabled={loading}>
          Load More
        </button>
      )}
    </div>
  );
}
```

---

## Claimable Balance Hooks

### `useClaimableBalances(options?)`

Fetches claimable balances for the connected wallet, evaluates each claimant's
predicate locally, and provides a wallet-signed claim action. Use this hook
inside `WalletProvider`.

**Signature:**

```typescript
function useClaimableBalances(
  options?: UseClaimableBalancesOptions,
): ClaimableBalancesState;
```

**Parameters:**

| Parameter | Type | Description |
| --- | --- | --- |
| `options.horizonUrl` | `string` (optional) | Horizon server URL. Defaults to the wallet provider's URL, then `https://horizon-testnet.stellar.org`. |
| `options.network` | `'TESTNET' \| 'PUBLIC'` (optional) | Network selector for transaction construction and parsing. Defaults to the wallet provider's active network, then testnet. |

**Returns:**

| Property | Type | Description |
| --- | --- | --- |
| `balances` | `ClaimableBalance[]` | Horizon records with parsed asset details, sponsor, claimants, predicates, and an `isClaimable` flag for the connected account. |
| `loading` | `boolean` | True while balances are being fetched. |
| `error` | `Error \| null` | Fetch or claim error, if one occurred. |
| `refresh` | `() => Promise<void>` | Re-fetches claimable balances for the connected account. |
| `claimBalance` | `(balanceId: string) => Promise<SubmitTransactionResponse>` | Verifies current claimability, signs the claim transaction with the connected wallet, submits it, and refreshes the list. Rejects if disconnected, unclaimable, signing fails, or submission fails. |

`ClaimableBalance` exposes `id`, the canonical Horizon `asset` string, parsed
`asset_type`/`asset_code`/`asset_issuer`, `amount`, optional `sponsor` and
`last_modified_time`, `claimants`, and `isClaimable`. Each claimant includes
its `destination`, original `predicate`, and an `isClaimable` flag. Relative
predicates are evaluated from `last_modified_time`; an unknown or invalid
predicate is treated as unclaimable.

**Example:**

```tsx
import { useClaimableBalances } from "@/hooks";

function ClaimableBalancesList() {
  const { balances, loading, error, refresh, claimBalance } =
    useClaimableBalances();

  if (loading) return <p>Loading claimable balances...</p>;
  if (error) return <p>Error: {error.message}</p>;

  return (
    <ul>
      {balances.map((balance) => (
        <li key={balance.id}>
          {balance.amount} {balance.asset_code ?? balance.asset}
          {balance.isClaimable ? (
            <button onClick={() => claimBalance(balance.id)}>Claim</button>
          ) : (
            <span>Not yet claimable</span>
          )}
        </li>
      ))}
      <button onClick={refresh}>Refresh</button>
    </ul>
  );
}
```

### `useCreateClaimableBalance(options?)`

Builds and submits Stellar `createClaimableBalance` transactions with one or more claimants and composable time predicates (`unconditional`, `absBefore`, `relBefore`, `not`, `and`, `or`). Validates asset, 7-decimal amount, and claimant addresses before loading the source account from Horizon.

**Signature:**
```typescript
function useCreateClaimableBalance(options?: UseCreateClaimableBalanceOptions): UseCreateClaimableBalanceReturn
```

**Options:**
- `horizonUrl` (string, optional): Horizon server URL. Falls back to `WalletProvider` config or `'https://horizon-testnet.stellar.org'`.
- `network` (`'TESTNET' | 'PUBLIC'`, optional): Selects the network passphrase. Defaults to `'TESTNET'`.

**Returns:**
- `buildCreateClaimableBalanceXDR(params)`: Validates inputs, loads `params.source` from Horizon, and resolves with the unsigned transaction XDR.
- `submitSignedXDR(signedXdrBase64)`: Submits a signed transaction XDR to Horizon and resolves with `{ success, txHash?, raw?, error?, resultCodes? }`.
- `signAndSubmitWithSecret(params)`: **Development only.** Builds, signs with `params.secret`, and submits the transaction.
- `loading` (boolean): True while building or submitting.
- `error` (Error | null): Error from the most recent operation.
- `reset()`: Clears `error`.

**Example:**
```tsx
import { useCreateClaimableBalance } from '@/hooks/useCreateClaimableBalance';

function CreateEscrow({ source, recipient }: { source: string; recipient: string }) {
  const { buildCreateClaimableBalanceXDR, loading, error } = useCreateClaimableBalance({
    network: 'TESTNET',
  });

  const handleCreate = async () => {
    const xdr = await buildCreateClaimableBalanceXDR({
      source,
      asset: 'XLM',
      amount: '50.0000000',
      claimants: [
        {
          destination: recipient,
          predicate: {
            type: 'and',
            left: { type: 'not', predicate: { type: 'relBefore', seconds: 3600 } },
            right: { type: 'absBefore', timestamp: 1900000000 },
          },
        },
      ],
    });
    // Hand `xdr` to your wallet adapter for signing, then pass to submitSignedXDR(signedXdr)
  };

  return (
    <div>
      <button onClick={handleCreate} disabled={loading}>
        Create Claimable Balance
      </button>
      {error && <p>{error.message}</p>}
    </div>
  );
}
```

---

## Account Data Hooks

### `useAccountData(publicKey, options)`

Fetches and manages data entries (key-value pairs) stored on a Stellar account via the `manageData` operation. Provides decoded values, XDR building for set/remove operations, and dev-only signing/submission.

**Signature:**
```typescript
function useAccountData(
  publicKey?: string,
  options?: { horizonUrl?: string; network?: 'TESTNET' | 'PUBLIC' }
): {
  entries: AccountDataEntry[];
  loading: boolean;
  error: Error | null;
  refresh: () => Promise<void>;
  buildSetDataXDR: (key: string, value: string | Uint8Array) => Promise<string>;
  buildRemoveDataXDR: (key: string) => Promise<string>;
  submitSignedXDR: (signedXdrBase64: string) => Promise<{ success: boolean; hash?: string; raw?: unknown; error?: string }>;
  submitSetDataWithSecret: (key: string, value: string | Uint8Array, secret: string) => Promise<{ success: boolean; hash?: string; raw?: unknown; error?: string }>;
  submitRemoveDataWithSecret: (key: string, secret: string) => Promise<{ success: boolean; hash?: string; raw?: unknown; error?: string }>;
}
```

**Parameters:**
- `publicKey` (string, optional): Stellar public key to fetch data entries for. When `undefined` or `null`, the hook stays idle.
- `options.horizonUrl` (string, optional): Horizon server URL. Defaults to `'https://horizon-testnet.stellar.org'`.
- `options.network` (`'TESTNET' | 'PUBLIC'`, optional): Network passphrase for transaction building. Defaults to `'TESTNET'`.

**Returns:**
An object containing:
- `entries` (AccountDataEntry[]): Array of data entries with `key`, `value` (base64), and `valueDecoded` (UTF-8 string if valid).
- `loading` (boolean): True while fetching entries.
- `error` (Error | null): Any error encountered during fetching.
- `refresh` (function): Manually re-fetch data entries.
- `buildSetDataXDR(key, value)` (function): Builds unsigned XDR for setting a data entry. Enforces 64-byte key/value limits.
- `buildRemoveDataXDR(key)` (function): Builds unsigned XDR for removing a data entry. Enforces 64-byte key limit.
- `submitSignedXDR(signedXdr)` (function): Submits a wallet-signed XDR to the network.
- `submitSetDataWithSecret(key, value, secret)` (function): **Dev-only.** Signs and submits a set-data transaction with a secret key.
- `submitRemoveDataWithSecret(key, secret)` (function): **Dev-only.** Signs and submits a remove-data transaction with a secret key.

**Example:**
```tsx
import { useAccountData } from 'nextellar/hooks';

function DataManager({ publicKey }: { publicKey?: string }) {
  const { 
    entries, 
    loading, 
    error, 
    refresh, 
    buildSetDataXDR,
    buildRemoveDataXDR,
    submitSignedXDR,
    submitSetDataWithSecret,
    submitRemoveDataWithSecret 
  } = useAccountData(publicKey, {
    horizonUrl: 'https://horizon.stellar.org',
    network: 'PUBLIC'
  });
  
  if (loading) return <div>Loading data entries...</div>;
  if (error) return <div>Error: {error.message} <button onClick={refresh}>Retry</button></div>;
  
  const handleSetData = async () => {
    try {
      // Build unsigned XDR for external wallet signing
      const xdr = await buildSetDataXDR('config', '{"theme": "dark"}');
      // Pass XDR to wallet for signing...
    } catch (err) {
      console.error('Failed to build XDR:', err);
    }
  };
  
  const handleRemoveData = async (key: string) => {
    try {
      const xdr = await buildRemoveDataXDR(key);
      // Pass XDR to wallet for signing...
    } catch (err) {
      console.error('Failed to build XDR:', err);
    }
  };
  
  // DEV-ONLY: Direct signing and submission
  const handleDevSetData = async () => {
    try {
      const result = await submitSetDataWithSecret('config', '{"theme": "dark"}', 'SABC123...'); // Never use in production
    } catch (err) {
      console.error('Failed to set data:', err);
    }
  };
  
  return (
    <div>
      <h3>Account Data Entries</h3>
      {entries.length === 0 ? (
        <p>No data entries found.</p>
      ) : (
        entries.map((entry, index) => (
          <div key={index}>
            <strong>{entry.key}</strong>
            <span> Value: {entry.valueDecoded ?? entry.value}</span>
            <button onClick={() => handleRemoveData(entry.key)}>Remove</button>
          </div>
        ))
      )}
      <button onClick={refresh}>Refresh</button>
      <button onClick={handleSetData}>Set Data (External Wallet)</button>
      <button onClick={handleDevSetData}>Set Data (Dev Only)</button>
    </div>
  );
}
```

---

## Trustline Hooks

### `useTrustlines()`

Provides functions for checking and establishing trustlines for Stellar assets.

**Signature:**
```typescript
function useTrustlines(): { 
  addTrustline: (assetCode: string, issuer: string) => Promise<TransactionResult>, 
  loading: boolean, 
  error: Error | null 
}
```

**Returns:**
An object containing:
- `addTrustline` (function): Submits a transaction to establish a new trustline.
- `loading` (boolean): True while the transaction is processing.
- `error` (Error | null): Any error encountered.

**Example:**
```tsx
import { useTrustlines } from 'nextellar/hooks';

function AddTrustline() {
  const { addTrustline, loading } = useTrustlines();

  const handleAdd = () => {
    addTrustline('USDC', 'GABC...');
  };

  return (
    <button onClick={handleAdd} disabled={loading}>
      Add USDC Trustline
    </button>
  );
}
```

---

## Offer Book Hooks

### `useOfferBook(selling, buying)`

Fetches the current order book for a given trading pair.

**Signature:**
```typescript
function useOfferBook(sellingAsset: Asset, buyingAsset: Asset): { 
  offers: { bids: Offer[], asks: Offer[] }, 
  loading: boolean, 
  error: Error | null 
}
```

**Returns:**
An object containing:
- `offers` (object): Contains arrays of `bids` and `asks`.
- `loading` (boolean): True while fetching.
- `error` (Error | null): Any error encountered.

**Example:**
```tsx
import { useOfferBook } from 'nextellar/hooks';

function OrderBook({ selling, buying }) {
  const { offers, loading } = useOfferBook(selling, buying);

  if (loading) return <p>Loading offers...</p>;

  return (
    <div>
      <h3>Bids</h3>
      {offers.bids.map(bid => <p key={bid.price}>{bid.amount} @ {bid.price}</p>)}
      <h3>Asks</h3>
      {offers.asks.map(ask => <p key={ask.price}>{ask.amount} @ {ask.price}</p>)}
    </div>
  );
}
```

---

## Soroban Hooks

### `useSorobanEvents(contractId)`

Listens for or fetches events emitted by a specific Soroban smart contract.

**Signature:**
```typescript
function useSorobanEvents(contractId: string, topics?: string[]): { 
  events: SorobanEvent[], 
  loading: boolean, 
  error: Error | null 
}
```

**Returns:**
An object containing:
- `events` (array): A list of Soroban events matching the contract.
- `loading` (boolean): True while fetching.
- `error` (Error | null): Any error encountered.

**Example:**
```tsx
import { useSorobanEvents } from 'nextellar/hooks';

function ContractEvents({ contractId }) {
  const { events, loading } = useSorobanEvents(contractId);

  if (loading) return <p>Listening for events...</p>;

  return (
    <ul>
      {events.map((evt, idx) => (
        <li key={idx}>Event Topic: {evt.topic}</li>
      ))}
    </ul>
  );
}
```

### `useContractEventHistory(contractId, opts?)`

Fetches historical events for a Soroban contract one page at a time. Unlike `useSorobanEvents`, it does not poll for live events; call `fetchNextPage()` to load the next page.

**Signature:**
```typescript
function useContractEventHistory(
  contractId: string,
  opts?: ContractEventHistoryOptions
): UseContractEventHistoryReturn
```

**Parameters:**
- `contractId` (string): Soroban contract address.
- `opts.sorobanRpc` (string, optional): Soroban RPC URL. Uses the `WalletProvider` URL when configured, otherwise the public testnet endpoint.
- `opts.startLedger` (number, optional): Inclusive starting ledger for the first page. Defaults to `1`; ignored after a pagination cursor is established.
- `opts.topics` (`string[][]`, optional): XDR-encoded ScVal topic filters, in the same format as `useSorobanEvents`.
- `opts.limit` (number, optional): Maximum events per page. Defaults to `100`.

**Returns:**
- `events` (`SorobanEvent[]`): Events accumulated across all fetched pages.
- `loading` (boolean), `error` (`Error | null`).
- `isDone` (boolean): True when a page contains fewer events than the requested limit.
- `fetchNextPage()`: Fetches and appends the next page, returning `{ events, cursor, isDone }`; returns `undefined` while loading or after completion. Errors are stored and rethrown.
- `reset()`: Clears events and returns pagination to the starting ledger.

**Example:**
```tsx
import { useContractEventHistory } from '@/hooks/useContractEventHistory';

function EventHistory({ contractId }: { contractId: string }) {
  const { events, loading, isDone, fetchNextPage } =
    useContractEventHistory(contractId, { startLedger: 100000 });

  return (
    <>
      {events.map((event) => <p key={event.id}>{event.type} @ ledger {event.ledger}</p>)}
      {!isDone && <button disabled={loading} onClick={fetchNextPage}>Load more</button>}
    </>
  );
}
```

### `useContractStorage(opts)`

Reads a contract instance entry or one contract data entry from Soroban RPC,
decodes its ScVal, and exposes the entry's TTL metadata.

```tsx
import { xdr } from '@stellar/stellar-sdk';
import { useContractStorage } from '@/hooks/useContractStorage';

const { value, liveUntilLedgerSeq, loading, error, refresh } =
  useContractStorage({
    contractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQAHHXK3AWCM',
    key: xdr.ScVal.scvSymbol('counter'),
    durability: 'persistent',
    network: 'TESTNET',
  });
```

Pass an `xdr.ScVal` key to read a persistent or temporary data entry. Omit the
key to read the contract instance. Data entries default to persistent
durability. `sorobanRpc` defaults to the provider's Soroban URL or the testnet
RPC URL. Set `enabled` to `false` to skip the initial request and call
`refresh()` manually. The decoded `value` is also returned in `entry`, with
`lastModifiedLedgerSeq`, `liveUntilLedgerSeq` (null when absent),
`latestLedger`, and `durability`. A missing entry and RPC failure are reported
through `error`.

### `useSorobanContract(opts)`

Simulates, builds and (dev-only) submits calls to a Soroban smart contract, encoding plain JavaScript arguments to XDR `ScVal`s and decoding return values back. No provider is required.

**Signature:**
```typescript
function useSorobanContract(opts: SorobanContractOptions): SorobanContractReturn
```

**Parameters:**
- `opts.contractId` (string): StrKey contract address (`C…`, 56 characters). Validated on every render — an invalid or empty ID (e.g. an unset env var) **throws during render**.
- `opts.sorobanRpc` (string, optional): Soroban RPC URL. Defaults to `'https://soroban-testnet.stellar.org'`.
- `opts.network` (`'TESTNET' | 'PUBLIC'`, optional): Selects the network passphrase. Defaults to `'TESTNET'`.

Contract arguments are `TypedArg` values: plain JS values are auto-detected (`boolean` → bool, `bigint` → i128, `number` → i32, 56-char `G…`/`C…` string → address, other `string` → string, `Uint8Array` → bytes, array → vec, object → map), or pass `{ value, type }` to force a type (`'u32'`, `'u64'`, `'u128'`, `'symbol'`, `'bytes'`, `'enum'`, …).

**Returns:**
An object containing:
- `callFunction` (`(name: string, args?: TypedArg[]) => Promise<unknown>`): Read-only call via simulation; resolves with the decoded return value (`null` if none). If the footprint has expired it resolves with `{ requiresRestore: true, restorePreamble, transactionData }` and sets `error`. Throws on a simulation error.
- `simulateContractCall` (`(name: string, args?: TypedArg[]) => Promise<SimulateContractCallResult>`): Resolves with `{ result, minResourceFee, latestLedger }` — the decoded return value, the minimum resource fee in stroops (string) and the simulation ledger — for showing a preview before submitting. Throws `Simulation failed: …` on error.
- `buildInvokeXDR` (`(name: string, args?: TypedArg[]) => Promise<string>`): Resolves with the unsigned invocation transaction XDR for a wallet to sign. It is built against a throwaway source account with a flat 100-stroop fee.
- `submitInvokeWithSecret` (`(xdr: string, secret: string) => Promise<rpc.Api.SendTransactionResponse>`): **Development only.** Signs `xdr` with `secret` and sends it via RPC `sendTransaction`, resolving with the send response (it does not poll for the final status).
- `loading` (boolean): True while any of the calls above is in flight.
- `error` (Error | null | undefined): Error from the most recent call; cleared when the next call starts.

**Example:**
```tsx
import { useState } from 'react';
import {
  useSorobanContract,
  type SimulateContractCallResult,
} from '@/hooks/useSorobanContract';

function Transfer({ from, to }: { from: string; to: string }) {
  const { simulateContractCall, buildInvokeXDR, loading, error } = useSorobanContract({
    contractId: process.env.NEXT_PUBLIC_CONTRACT_ID!,
  });
  const [preview, setPreview] = useState<SimulateContractCallResult>();

  const args = [from, to, { value: '1000000', type: 'i128' as const }];

  const handlePreview = async () => {
    setPreview(await simulateContractCall('transfer', args));
  };

  const handleConfirm = async () => {
    const xdr = await buildInvokeXDR('transfer', args);
    // Hand `xdr` to your wallet adapter for signing and submission.
  };

  return (
    <div>
      <button onClick={handlePreview} disabled={loading}>Preview</button>
      {preview && (
        <p>
          Fee: {preview.minResourceFee} stroops (ledger #{preview.latestLedger})
          <button onClick={handleConfirm}>Confirm</button>
        </p>
      )}
      {error && <p>{error.message}</p>}
    </div>
  );
}
```

### `useContractRead<T>(options)`

Cached, read-only Soroban contract calls with stale-while-revalidate (SWR) behaviour. Calls are executed strictly via `rpc.Server.simulateTransaction` (no signing or submission) and cached in memory by `(network, sorobanRpc, contractId, method, args)`.

**Signature:**
```typescript
function useContractRead<T = unknown>(options: UseContractReadOptions): UseContractReadReturn<T>
```

**Options:**
- `contractId` (string, required): StrKey contract address (`C…`, 56 characters).
- `method` (string, required): Contract function name to simulate.
- `args` (`TypedArg[]`, optional): Arguments passed to the method (same encoding rules as `useSorobanContract`). Defaults to `[]`.
- `sorobanRpc` (string, optional): Soroban RPC URL. Falls back to `WalletProvider`'s `sorobanUrl`, then `'https://soroban-testnet.stellar.org'`.
- `network` (`'TESTNET' | 'PUBLIC'`, optional): Selects the network passphrase. Defaults to `'TESTNET'`.
- `staleTime` (number, optional): Milliseconds a cached entry stays fresh before background revalidation is triggered. Defaults to `30000`.
- `cacheTime` (number, optional): Milliseconds an entry is kept in cache before eviction. Defaults to `300000`.
- `refetchInterval` (number, optional): Interval in milliseconds for automatic background refetching. Disabled when omitted or `<= 0`.
- `enabled` (boolean, optional): Set to `false` to defer simulation until ready. Defaults to `true`.

**Returns:**
- `data` (`T | undefined`): Decoded return value from the most recent successful simulation.
- `loading` (boolean): True during an initial fetch when no cached data is available.
- `isValidating` (boolean): True whenever any simulation (initial or background revalidation) is in flight.
- `error` (`Error | null`): Error from the most recent failed simulation; cleared on success.
- `isStale` (boolean): True when `data` is older than `staleTime`.
- `refetch` (`() => Promise<T | undefined>`): Triggers an immediate re-simulation and updates the cache.
- `invalidate` (`() => Promise<T | undefined>`): Evicts this call's cache entry and immediately re-simulates (when `enabled`).

The module also exports `invalidateContractReadCache(keyOrContractId?)` to invalidate matching entries across mounted hooks (e.g. after a write transaction) and `clearContractReadCache()`.

**Example:**
```tsx
import { useContractRead } from '@/hooks/useContractRead';

function TokenBalance({ contractId, account }: { contractId: string; account: string }) {
  const { data, loading, error, isValidating, invalidate } = useContractRead<bigint>({
    contractId,
    method: 'balance',
    args: [{ value: account, type: 'address' }],
    staleTime: 15_000,
    refetchInterval: 30_000,
  });

  if (loading) return <p>Loading balance...</p>;
  if (error) return <p>Error: {error.message}</p>;

  return (
    <div>
      <p>Balance: {data?.toString()}{isValidating ? ' (updating...)' : ''}</p>
      <button onClick={() => invalidate()}>Refresh</button>
    </div>
  );
}
```

### `useContractDeploy(opts?)`

Builds unsigned Soroban transactions to upload WASM and create a contract instance, with an optional constructor invocation. The hook does not sign or submit the transactions.

**Signature:**
```typescript
function useContractDeploy(opts?: ContractDeployOptions): ContractDeployReturn
```

**Parameters:**
- `opts.network` (`'TESTNET' | 'PUBLIC'`, optional): Network passphrase to use. Defaults to `'TESTNET'`.
- `opts.sorobanRpc` (string, optional): Accepted as a configuration option; building these XDRs is client-side and does not make an RPC request.
- `buildDeployXDR` accepts `{ wasm: Buffer, sourcePublicKey: string, salt?: Buffer, constructorArgs?: xdr.ScVal[], constructorInvoke?: { functionName: string; args: xdr.ScVal[] } }`. If omitted, `salt` is generated randomly.

**Returns:**
- `buildDeployXDR(params)`: Resolves with `{ wasmHash, contractId, uploadXdr, deployXdr, constructorXdr? }`. The XDR strings are unsigned; `constructorXdr` is present only when `constructorInvoke` is supplied.
- `loading` (boolean), `error` (`Error | null`).

**Example:**
```tsx
import { useContractDeploy } from '@/hooks/useContractDeploy';

function Deploy({ wasm, sourcePublicKey }: { wasm: Buffer; sourcePublicKey: string }) {
  const { buildDeployXDR, loading, error } = useContractDeploy();

  async function deploy() {
    const result = await buildDeployXDR({ wasm, sourcePublicKey });
    // Sign and submit uploadXdr, then deployXdr with a wallet.
    console.log(result.contractId, result.wasmHash);
  }

  return <button disabled={loading} onClick={deploy}>Build deployment</button>;
}
```

### `useContractUpgrade(opts)`

Builds unsigned Soroban transactions to invoke a contract's own upgrade entrypoint or extend the TTL of its instance and WASM ledger entries. Upgrading requires the deployed contract to implement an upgrade function; this hook does not directly replace contract WASM.

**Signature:**
```typescript
function useContractUpgrade(opts: ContractUpgradeOptions): ContractUpgradeReturn
```

**Parameters:**
- `opts.contractId` (string, required): Valid StrKey contract address.
- `opts.sorobanRpc` (string, optional): Soroban RPC URL. Defaults to the public testnet endpoint.
- `opts.network` (`'TESTNET' | 'PUBLIC'`, optional): Network passphrase. Defaults to `'TESTNET'`.
- `buildUpgradeXDR(newWasmHash)`: Accepts the new WASM hash as a 32-byte `Buffer` or a 64-character hexadecimal string.
- `buildExtendTtlXDR(extendTo)`: Accepts the positive ledger count to extend the contract's instance and WASM code entries.

**Returns:**
- `buildUpgradeXDR(newWasmHash)`: Resolves with unsigned transaction XDR invoking the contract's `upgrade` function with the hash.
- `buildExtendTtlXDR(extendTo)`: Resolves with unsigned transaction XDR extending the TTL; fetches the deployed contract's current WASM hash from Soroban RPC.
- `loading` (boolean), `error` (`Error | null | undefined`).

**Example:**
```tsx
import { useContractUpgrade } from '@/hooks/useContractUpgrade';

function Upgrade() {
  const { buildUpgradeXDR, buildExtendTtlXDR, loading, error } =
    useContractUpgrade({ contractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQAHHXK3AWCM' });

  async function prepare() {
    const upgradeXdr = await buildUpgradeXDR('a'.repeat(64));
    const ttlXdr = await buildExtendTtlXDR(500000);
    // Pass the unsigned XDR to a wallet for signing and submission.
    console.log(upgradeXdr, ttlXdr);
  }

  return <button disabled={loading} onClick={prepare}>{error?.message ?? 'Prepare'}</button>;
}
```

For standard Soroban token calls, see the [SEP-41 token cookbook](./cookbook/useSep41Token.md).

### `useSep41Token(opts)`

Provides typed reads and unsigned transaction builders for contracts implementing the [SEP-41 token interface](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0041.md). It delegates Soroban RPC, XDR encoding, and network passphrase handling to `useSorobanContract`.

**Signature:**
```typescript
function useSep41Token(opts: SorobanContractOptions): Sep41TokenReturn
```

**Methods:**
- `getDecimals()`: Reads and validates the token's decimals. This hook supports 0–38 decimals so integer conversions remain practical.
- `getBalance(account)`: Reads `balance(account)` and returns `{ raw, formatted, decimals }`. `raw` is a `bigint` in smallest units; `formatted` is an exact decimal string.
- `getAllowance(from, spender)`: Reads and formats the SEP-41 allowance in the same shape.
- `buildTransferXDR({ from, to, amount })`: Builds an unsigned XDR for `transfer`; `amount` is a human-readable decimal string.
- `buildApproveXDR({ from, spender, amount, liveUntilLedger })`: Builds an unsigned XDR for `approve`. The amount is decimal and the ledger is a `u32`.
- `buildTransferFromXDR({ spender, from, to, amount })`: Builds an unsigned XDR for `transfer_from`.
- `loading` / `error`: Track in-flight calls and the latest error. Methods rethrow failures after updating `error`.

Write methods only build unsigned XDR. A wallet adapter must prepare/authorize, sign, and submit it; the `from` account signs `transfer` and `approve`, while the `spender` signs `transfer_from`. Do not use secret-key signing in production.

```tsx
import { useSep41Token } from '@/hooks/useSep41Token';

function TokenActions({
  contractId,
  ownerAddress,
  recipientAddress,
}: {
  contractId: string;
  ownerAddress: string;
  recipientAddress: string;
}) {
  const { getBalance, buildTransferXDR, loading, error } = useSep41Token({
    contractId,
    network: 'TESTNET',
  });

  const readBalance = async () => {
    const balance = await getBalance(ownerAddress);
    console.log(balance.formatted, balance.raw, balance.decimals);
  };

  const prepareTransfer = async () => {
    const unsignedXdr = await buildTransferXDR({
      from: ownerAddress,
      to: recipientAddress,
      amount: '1.25',
    });
    // Pass unsignedXdr to the app's Soroban wallet flow.
  };

  return (
    <div>
      <button onClick={readBalance} disabled={loading}>Read balance</button>
      <button onClick={prepareTransfer} disabled={loading}>Prepare transfer</button>
      {error && <p>{error.message}</p>}
    </div>
  );
}
```

`parseSep41Amount` and `formatSep41Amount` are also exported for exact `bigint` conversion outside the hook.


---

## SEP Hooks

### `useSep10Auth(options)`

Signs the user in to an anchor with [SEP-10](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0010.md) web authentication and returns the JWT that `useSep6`, `useSep24Interactive`, `useSep31Send` and `useSep38Quote` take as `authToken`:

1. Reads `WEB_AUTH_ENDPOINT` and `SIGNING_KEY` from the home domain's `stellar.toml`, unless you pass `authEndpoint` and `serverSigningKey`.
2. Fetches the challenge transaction for the account.
3. Verifies it before anything signs it: the anchor's signature, sequence number 0, current time bounds, the home domain, the `web_auth_domain` (the endpoint's host), the network, and that the challenge is for the requested account. The checks use the SDK's `WebAuth.readChallengeTx`.
4. Has the connected wallet sign it. Pass `signTransaction` to use another signer.
5. Posts it back and returns the JWT.

The JWT is cached until its `exp` (minus 30 seconds), in memory and in `localStorage` unless `persist: false`. Calling `authenticate` again for the same account and home domain returns it without asking the wallet to sign again. Nothing runs on mount, because signing needs the user.

**Signature:**
```typescript
function useSep10Auth(options: {
  homeDomain: string;
  authEndpoint?: string;       // WEB_AUTH_ENDPOINT; read from stellar.toml when omitted
  serverSigningKey?: string;   // SIGNING_KEY; read from stellar.toml when omitted
  networkPassphrase?: string;  // default: WalletProvider's network, then testnet
  signTransaction?: (xdr: string, opts: { address: string; networkPassphrase: string }) => Promise<string>;
  clientDomain?: string;
  allowHttp?: boolean;         // plain-HTTP stellar.toml, local development only
  persist?: boolean;           // default true
  fetchImpl?: typeof fetch;
}): UseSep10AuthReturn
```

**Returns:**
- `authenticate(account, { memo? })`: resolves to the JWT, or rejects (and sets `error`) if a check fails, the wallet declines, or the anchor refuses.
- `logout()`: forgets the JWT in memory and storage.
- `token`, `account`, `expiresAt` (ms), `isAuthenticated`
- `loading`, `error`

The protocol steps are also exported on their own from `@/lib/sep10`: `discoverSep10Endpoint`, `fetchSep10Challenge`, `verifySep10Challenge`, `submitSep10Challenge` and `sep10TokenExpiry`.

**Example:**
```tsx
import { useWallet } from '@/contexts';
import { useSep10Auth } from '@/hooks/useSep10Auth';
import { useSep24Interactive } from '@/hooks/useSep24Interactive';
import { discoverSep24TransferServer } from '@/lib/sep24';

function Deposit() {
  const { publicKey } = useWallet();
  const auth = useSep10Auth({ homeDomain: 'testanchor.stellar.org' });
  const sep24 = useSep24Interactive();

  async function onDeposit() {
    const jwt = await auth.authenticate(publicKey!);
    const transferServer = await discoverSep24TransferServer('testanchor.stellar.org');
    await sep24.start({ transferServer, kind: 'deposit', authToken: jwt, assetCode: 'USDC', account: publicKey });
  }

  return (
    <>
      <button onClick={onDeposit} disabled={!publicKey || auth.loading}>Deposit USDC</button>
      {auth.isAuthenticated && <button onClick={auth.logout}>Sign out of anchor</button>}
      {auth.error && <p role="alert">{auth.error.message}</p>}
    </>
  );
}
```

Only classic `G...` accounts are covered. Contract accounts (`C...`) authenticate with SEP-45 (`@/lib/sep45`).

### `useSep38Quote(options?)`

Requests indicative (non-binding) prices and firm (binding) quotes from a [SEP-38](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0038.md) anchor quote server. Discover the quote server first with `discoverSep38QuoteServer(homeDomain)` (`@/lib/sep38`), which resolves `ANCHOR_QUOTE_SERVER` from the domain's `stellar.toml`.

Does not fetch on mount, and never fetches automatically as parameters change — a quote is only requested when `getIndicativePrice`/`getFirmQuote` is called, since anchor quote requests can be rate-limited and a firm quote should never be requested unintentionally.

**Signature:**
```typescript
function useSep38Quote(options?: UseSep38QuoteOptions): UseSep38QuoteReturn
```

**Parameters:**
- `options.fetchImpl` (`typeof fetch`, optional): Custom fetch implementation, useful for tests.
- Both request methods accept `quoteServer` (string), `sellAsset` and `buyAsset` (SEP-38 asset identifiers), `context` (`'sep6' | 'sep31'`), and exactly one of `sellAmount` or `buyAmount`.
- `getFirmQuote` additionally requires `authToken` (SEP-10 JWT) and accepts optional `expireAfter` (ISO 8601 timestamp).

**Returns:**
An object containing:
- `getIndicativePrice(params)`: Requests `GET /price`. Returns a `Sep38IndicativePrice` (`kind: 'indicative'`) — informational only, never binding.
- `getFirmQuote(params)`: Requests `POST /quote` (requires a SEP-10 `authToken`). Returns a `Sep38FirmQuote` (`kind: 'firm'`) with an `id` and an `expiresAt` taken as-is from the anchor — never fabricated or extended client-side.
- `quote` (`Sep38IndicativePrice | Sep38FirmQuote | undefined`): The most recently resolved result. Check `quote.kind` before treating it as executable.
- `loading` (boolean), `error` (Error | null).
- `isExpired` (boolean): True once a firm quote's `expiresAt` has passed. Always `false` for an indicative price.
- `reset()`: Clears `quote` and `error`.

**Example:**
```tsx
import { useSep38Quote } from '@/hooks/useSep38Quote';
import { discoverSep38QuoteServer } from '@/lib/sep38';

function PriceLookup() {
  const { getIndicativePrice, quote, loading, error } = useSep38Quote();

  async function getPrice() {
    const quoteServer = await discoverSep38QuoteServer('anchor.example.com');
    await getIndicativePrice({
      quoteServer,
      sellAsset: 'iso4217:USD',
      buyAsset: 'stellar:XLM:GISSUER...',
      sellAmount: '100',
      context: 'sep6',
    });
  }

  return (
    <>
      <button disabled={loading} onClick={getPrice}>Get price</button>
      {quote?.kind === 'indicative' && <p>{quote.buyAmount} XLM</p>}
      {error && <p role="alert">{error.message}</p>}
    </>
  );
}
```

### `useSep6(options)`

Non-interactive [SEP-6](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0006.md) deposits and withdrawals (on/off-ramp) against a configured anchor `TRANSFER_SERVER`. Discover the server with `discoverSep6TransferServer(homeDomain)` (`@/lib/sep6`), which resolves `TRANSFER_SERVER` from the domain's `stellar.toml`.

Nothing is fetched on mount: deposit and withdraw requests create transactions on the anchor, so every call is explicit.

**Signature:**
```typescript
function useSep6(options: UseSep6Options): UseSep6Return
```

**Options:**
- `transferServer` (string, required): The anchor's SEP-6 base URL.
- `authToken` (string): SEP-10 JWT, sent as `Authorization: Bearer` on every request. Required for assets whose `/info` entry has `authenticationRequired: true`.
- `lang` (string): Language for anchor-provided descriptions.
- `fetchImpl` (`typeof fetch`): Custom fetch, e.g. for tests.

**Returns:**
- `getInfo()`: `GET /info`. Stores a `Sep6Info` (`deposit`/`withdraw` keyed by asset code, with `enabled`, `authenticationRequired`, limits, fees, and required `fields`/`types`) in `info`.
- `deposit(params)`: `GET /deposit` with `assetCode` and `account` (required) plus optional `type`, `amount`, `memo`, `memoType`, `emailAddress`, `claimableBalanceSupported`, `customerId`, etc.
- `withdraw(params)`: `GET /withdraw` with `assetCode` and `type` (required) plus optional `account`, `amount`, `dest`, `destExtra`, `refundMemo`, etc.
- `getTransaction(id)`: `GET /transaction?id=` for status polling. Stored in `transaction`.
- `result`: the last deposit/withdraw result, one of:
  - `{ kind: 'deposit', how, instructions, id, eta, minAmount, maxAmount, feeFixed, feePercent, extraInfo }`
  - `{ kind: 'withdraw', accountId, memoType, memo, id, eta, ... }` — send the Stellar payment to `accountId` with that memo.
  - `{ kind: 'customer_info_needed', fields }` — the anchor answered 403 and needs these SEP-9 fields via SEP-12 first.
  - `{ kind: 'customer_info_status', status, moreInfoUrl, eta }` — KYC was submitted and is `pending` or `denied`.
- `needsCustomerInfo` (boolean): True for either KYC result. KYC responses are results, not errors.
- `loading` (boolean), `error` (Error | null): Any other non-2xx response, network failure, or malformed body becomes a `Sep6Error` (with `status` and the parsed `body`) in `error`, and the call rejects.
- `reset()`: Clears state and ignores in-flight responses.

**Example:**
```tsx
import { useSep6 } from '@/hooks/useSep6';

function Deposit({ transferServer, jwt, account }: { transferServer: string; jwt: string; account: string }) {
  const { getInfo, deposit, info, result, needsCustomerInfo, loading, error } = useSep6({
    transferServer,
    authToken: jwt,
  });

  return (
    <div>
      <button onClick={() => getInfo()}>Load assets</button>
      {info?.deposit.USDC?.enabled && (
        <button disabled={loading} onClick={() => deposit({ assetCode: 'USDC', account, amount: '100' })}>
          Deposit USDC
        </button>
      )}
      {result?.kind === 'deposit' && <p>{result.how}</p>}
      {needsCustomerInfo && <p>Complete identity verification to continue.</p>}
      {error && <p>{error.message}</p>}
    </div>
  );
}
```

### `useSep31Send(options)`

Sends a [SEP-31](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0031.md) cross-border payment to a receiving anchor. Covers `GET /info`, `POST /transactions`, building the Stellar payment with the memo returned by the anchor, and polling `GET /transactions/:id` until a terminal status is reached.

Discover the server URL from `stellar.toml`'s `DIRECT_PAYMENT_SERVER`. Get the `authToken` from [`useSep10Auth`](#usesep10authoptions). Submit KYC via [`useSep12Kyc`](#usesep12kycoptions) first if the anchor requires it.

**Signature:**
```typescript
function useSep31Send(options: UseSep31SendOptions): UseSep31SendReturn
```

**Options:**
- `directPaymentServer` (string, required): The anchor's SEP-31 base URL (`DIRECT_PAYMENT_SERVER` from `stellar.toml`).
- `horizonUrl` (string): Horizon server used to load the sender account and submit the payment. Defaults to `'https://horizon-testnet.stellar.org'`.
- `network` (`'TESTNET' | 'PUBLIC'`): Stellar network. Defaults to `'TESTNET'`.
- `fetchImpl` (`typeof fetch`): Custom fetch, e.g. for tests.
- `pollIntervalMs` (number): How often to poll `GET /transactions/:id` while `status === 'pending'`. Set to `0` to disable automatic polling. Defaults to `5000`.
- `onUpdate` (`(record: Sep31TransactionRecord) => void`): Called on every transaction status update during polling.

**Returns:**
- `getInfo()`: `GET /info`. Stores a `Sep31Info` (keyed by asset code, with `enabled`, limits, fees, `senderFields`, `receiverFields`) in `info`. Call first to verify the asset is supported.
- `send(params)`: Runs the full flow — `POST /transactions`, builds and submits the Stellar payment to `stellarAccountId` with `stellarMemo`, then starts polling. Accepts a `secret` for dev-only inline signing; without it the hook transitions to `'pending'` and the caller must sign and submit the payment using the `pendingTx` account and memo.
- `pollTransaction(id, authToken)`: Polls `GET /transactions/:id` once. Useful for manual refresh outside the automatic polling loop.
- `stopPolling()`: Stops any in-progress polling without resetting other state.
- `reset()`: Clears all state and stops polling.
- `info`: Last `Sep31Info` from `getInfo()`.
- `pendingTx`: The `Sep31Transaction` returned by `POST /transactions` — has `id`, `stellarAccountId`, `stellarMemoType`, and `stellarMemo`.
- `transaction`: Most recent `Sep31TransactionRecord` from polling.
- `status`: `'idle' | 'loading' | 'pending' | 'completed' | 'failed' | 'error'`.
- `loading` (boolean), `error` (Error | null).

**Example:**
```tsx
import { useSep31Send } from '@/hooks/useSep31Send';

function CrossBorderPayment({
  directPaymentServer,
  jwt,
  senderAccount,
}: {
  directPaymentServer: string;
  jwt: string;
  senderAccount: string;
}) {
  const sep31 = useSep31Send({
    directPaymentServer,
    horizonUrl: 'https://horizon.stellar.org',
    network: 'PUBLIC',
    onUpdate: (tx) => console.log('Status update:', tx.status),
  });

  const handleSend = async () => {
    // 1. Confirm the asset is supported
    await sep31.getInfo();
    if (!sep31.info?.receive.USDC?.enabled) return;

    // 2. Send — POST /transactions + Stellar payment + polling
    //    Omit `secret` in production and sign the payment with an external wallet.
    const tx = await sep31.send({
      assetCode: 'USDC',
      assetIssuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
      amount: '100',
      authToken: jwt,
      senderAccount,
      senderId: 'kyc-sender-id',
      receiverId: 'kyc-receiver-id',
    });
    console.log('Anchor transaction id:', tx.id);
  };

  return (
    <div>
      <button disabled={sep31.loading} onClick={handleSend}>
        Send cross-border payment
      </button>
      {sep31.status === 'pending' && <p>Waiting for anchor confirmation…</p>}
      {sep31.status === 'completed' && <p>Payment completed!</p>}
      {sep31.status === 'failed' && (
        <p>Payment failed: {sep31.transaction?.statusMessage}</p>
      )}
      {sep31.error && <p>Error: {sep31.error.message}</p>}
    </div>
  );
}
```

### `useSep12Kyc(options)`

Reads customer KYC status and submits SEP-9 fields/files to an anchor's [SEP-12](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0012.md) `KYC_SERVER`. No request is made on mount. Both calls require a SEP-10 JWT; SEP-12 is an anchor HTTP API and does not build Stellar transactions or require a network passphrase.

**Signature:**
```typescript
function useSep12Kyc(options: UseSep12KycOptions): UseSep12KycReturn
```

**Options:**
- `kycServer` (string, required): The anchor's SEP-12 base URL.
- `authToken` (string, required): SEP-10 JWT sent as `Authorization: Bearer`.
- `fetchImpl` (`typeof fetch`, optional): Custom fetch implementation, e.g. for tests.

**Returns:**
- `getCustomer(params)`: `GET /customer` with optional `account` or customer `id` (the anchor can infer customer identity from the SEP-10 JWT), and optional `type`, `transactionId`, `memo`, `memoType` and `lang`.
- `submitCustomerInfo(params)`: `PUT /customer` with `fields` and/or `files` as SEP-12 multipart form data. File values use `{ name, contentType, data }`, where `data` is base64 without a data-URL prefix; it is sent as a binary part under the corresponding field name.
- `customer`: The most recently returned SEP-12 customer record.
- `status`: The customer's `NEEDS_INFO`, `PROCESSING`, `ACCEPTED` or `REJECTED` status, populated by `getCustomer`. SEP-12 PUT responses may contain only a customer ID, so call `getCustomer` to read status after submission.
- `fields`: The fields the anchor currently requests.
- `loading` (boolean), `error` (`Error | null`), and `reset()`.

**Example:**
```tsx
import { useSep12Kyc } from '@/hooks/useSep12Kyc';

function VerifyCustomer({ kycServer, jwt, account }: { kycServer: string; jwt: string; account: string }) {
  const { getCustomer, submitCustomerInfo, status, fields, loading, error } = useSep12Kyc({
    kycServer,
    authToken: jwt,
  });

  return (
    <div>
      <button disabled={loading} onClick={() => getCustomer({ account })}>Check KYC</button>
      {status === 'NEEDS_INFO' && (
        <button disabled={loading} onClick={() => submitCustomerInfo({
          account,
          fields: { first_name: 'Ada', last_name: 'Lovelace' },
        })}>Submit requested details</button>
      )}
      {Object.keys(fields).map((field) => <p key={field}>{field}: {fields[field].description}</p>)}
      {status && <p>KYC status: {status}</p>}
      {error && <p>{error.message}</p>}
    </div>
  );
}
```

### `useSep24Interactive(options?)`

Runs the [SEP-24](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0024.md) hosted deposit/withdraw flow:

1. Requests the anchor's interactive URL (`POST /transactions/{deposit|withdraw}/interactive`).
2. Opens it in a popup, or exposes it for `<Sep24InteractiveFrame>`.
3. Listens for the anchor's `postMessage` updates. Only messages from the anchor's origin about this transaction are accepted.
4. Polls `GET /transaction` as a fallback, which covers anchors that redirect instead of posting messages.

Discover the server with `discoverSep24TransferServer(homeDomain)` (`@/lib/sep24`). Get the `authToken` from [`useSep10Auth`](#usesep10authoptions).

**Signature:**
```typescript
function useSep24Interactive(options?: {
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;         // default 5000, 0 disables polling
  closePopupOnComplete?: boolean;  // default true
  openWindow?: (url: string, name: string, features: string) => Window | null;
  onUpdate?: (tx: Sep24Transaction) => void;
}): UseSep24InteractiveReturn
```

**Parameters:**
- `options.fetchImpl` (`typeof fetch`, optional): Custom fetch implementation.
- `options.pollIntervalMs` (number, optional): Poll interval while the flow is open; defaults to `5000`, and `0` disables polling.
- `options.closePopupOnComplete` (boolean, optional): Close the popup after interactive completion; defaults to `true`.
- `options.openWindow` (function, optional): Popup opener override, primarily for tests.
- `options.onUpdate` (callback, optional): Called with each transaction update received by message or poll.
- `start(opts)` requires `transferServer`, `kind` (`'deposit' | 'withdraw'`), `authToken` (SEP-10 JWT), and `assetCode`. Optional fields are `assetIssuer`, `account`, `amount`, `lang`, `extra` (string map), and `mode` (`'popup' | 'iframe'`, defaults to `'popup'`).

**Returns:**
- `start(opts)`: `opts` is `{ transferServer, kind: 'deposit' | 'withdraw', authToken, assetCode, assetIssuer?, account?, amount?, lang?, extra?, mode?: 'popup' | 'iframe' }`.
- `status`: one of
  - `idle`, `starting`, `interactive`
  - `pending`: the user finished the form. For a withdrawal, `transaction.withdraw_anchor_account` / `withdraw_memo` say where to send funds.
  - `completed`, `failed`
  - `closed`: the user closed the window before finishing.
  - `error`: for example a blocked popup. `url` is still set so you can show a link.
- `transaction`, `transactionId`, `url`, `error`
- `cancel()`, `reset()`

**Example:**
```tsx
import { useSep24Interactive } from '@/hooks/useSep24Interactive';
import Sep24InteractiveFrame from '@/components/Sep24InteractiveFrame';
import { discoverSep24TransferServer } from '@/lib/sep24';

function Deposit({ jwt, account }: { jwt: string; account: string }) {
  const sep24 = useSep24Interactive();

  async function onDeposit() {
    const transferServer = await discoverSep24TransferServer('testanchor.stellar.org');
    await sep24.start({ transferServer, kind: 'deposit', authToken: jwt, assetCode: 'USDC', account, mode: 'iframe' });
  }

  return (
    <>
      <button onClick={onDeposit}>Deposit USDC</button>
      {sep24.url && sep24.status === 'interactive' && (
        <Sep24InteractiveFrame url={sep24.url} onClose={sep24.cancel} />
      )}
      {sep24.status === 'completed' && <p>Deposit complete: {sep24.transaction?.amount_out}</p>}
    </>
  );
}
```

`<Sep24InteractiveFrame url onClose? closeLabel? title? height?>` only renders https URLs (or http://localhost). It sandboxes the iframe to `allow-scripts allow-same-origin allow-forms allow-popups`. Passing `onClose` (as above) renders it as a modal dialog over a dimmed overlay, with focus trapped inside and Escape calling `onClose`; without `onClose` it stays a plain inline embed.

### `useSep30Recovery(options?)`

Discovers a SEP-30 recovery server from a domain's `stellar.toml`, registers recovery identities, and requests a recovery signature.

**Signature:**
```typescript
function useSep30Recovery(opts?: UseSep30RecoveryOptions): UseSep30RecoveryReturn
```

**Parameters:**
- `opts.homeDomain` (string, optional): Domain used to discover `RECOVERY_SIGNER` from `stellar.toml` when no server URL is provided.
- `opts.serverUrl` (string, optional): Default recovery server URL; per-call `serverUrl` values override it.
- `discover(homeDomain)`: Resolves the domain's recovery server and optional advertised signing key.
- `register({ accountId, authToken, identities, serverUrl? })`: Registers recovery identities (`POST /accounts/{address}`). Each identity is `{ role, auth_methods: [{ type, value }] }`; `authToken` is a SEP-10 / SEP-45 JWT.
- `recover({ accountId, authToken, signingAddress, transaction, serverUrl? })`: Asks the server to sign `transaction` (`POST /accounts/{address}/sign/{signingAddress}`). `authToken` comes from authenticating as one of the registered identities.

**Returns:**
- `discover(homeDomain)`: Resolves `{ serverUrl, signingKey? }`.
- `register(params)`: Resolves `void` on success.
- `recover(params)`: Resolves `{ signature: string, network_passphrase: string }`.
- `loading` (boolean), `error` (`Error | null`).

**Example:**
```tsx
import { useSep30Recovery } from '@/hooks/useSep30Recovery';

function Recovery({ homeDomain, accountId, identityToken, signingAddress, transaction }: {
  homeDomain: string;
  accountId: string;
  identityToken: string;
  signingAddress: string;
  transaction: string;
}) {
  const { recover, loading, error } = useSep30Recovery({ homeDomain });

  async function beginRecovery() {
    const result = await recover({
      accountId,
      authToken: identityToken,
      signingAddress,
      transaction,
    });
    // Attach the signature to the transaction, then submit it.
    console.log(result.signature);
  }

  return <button disabled={loading} onClick={beginRecovery}>
    {error?.message ?? 'Recover account'}
  </button>;
}
```

---

## Multi-sig Hooks

### `useMultisigTransaction(account, networkPassphrase)`

Collects signatures for a transaction that needs several signers, and tracks
which of the account's signers have signed and whether the threshold is met.
It wraps `createMultisigSession` from `@/lib/multisig`. That module also exports:
- `buildMultisigTransaction({ source, operations, networkPassphrase, fee?, timeoutSeconds?, memo? })`, with a default 1-hour timeout to leave time for collecting signatures
- `evaluateSignatures(tx, account)`
- `thresholdLevelForTransaction(tx)`

`account` is the Horizon account record (`thresholds` + `signers`), e.g. from `server.loadAccount(id)`.

The threshold level (low/medium/high) is derived from the operations, using Stellar's threshold table. A threshold of 0 still needs weight 1.

Supported signer types:
- `ed25519_public_key`: the signature is verified against the transaction hash. A matching hint alone is not enough.
- `preauth_tx`
- `sha256_hash`
- `ed25519_signed_payload` signers are reported with `supported: false` and are not counted.

**Returns:**
- `load(txOrXdr, { thresholdLevel? })`
- `addSignedXdr(xdr)`: merges a co-signer's signed copy. It is rejected if the copy is for a different transaction.
- `addSignature(publicKey, base64Sig)`, `signWith(keypair)`, `reset()`
- `status`: `{ requiredWeight, signedWeight, thresholdMet, signers[], pendingSigners[], unknownSignatures }`
- `xdr`: the envelope with every collected signature
- `thresholdMet`, `error`

`unknownSignatures > 0` means the envelope carries a signature from a non-signer. The network rejects that with `tx_bad_auth_extra`.

**Example:**
```tsx
import { Networks } from '@stellar/stellar-sdk';
import { useMultisigTransaction } from '@/hooks/useMultisigTransaction';

const multisig = useMultisigTransaction(accountRecord, Networks.TESTNET);
multisig.load(unsignedXdr);
multisig.addSignedXdr(signedByAlice);
multisig.addSignedXdr(signedByBob);
if (multisig.thresholdMet) await server.submitTransaction(TransactionBuilder.fromXDR(multisig.xdr!, Networks.TESTNET));
```

Limitation: only the transaction source account's signers are evaluated.
Operations with a different `source` also need that account's threshold.

---

### `useSponsoredReserves(options?)`

Custom hook for sponsoring base reserves for other accounts via Stellar's `beginSponsoringFutureReserves` and `endSponsoringFutureReserves` operations. Automatically wraps arbitrary inner operations (such as creating trustlines, creating accounts, or setting options) and handles the dual-signature flow required between the sponsor and the sponsored account.

**Signature:**
```typescript
function useSponsoredReserves(options?: UseSponsoredReservesOptions): SponsoredReservesState
```

**Parameters:**
- `options.horizonUrl` (string, optional): Horizon server URL. Defaults to testnet or provider config.
- `options.network` ('TESTNET' | 'PUBLIC', optional): Network preset. Defaults to `'TESTNET'`.
- `options.networkPassphrase` (string, optional): Explicit network passphrase.

**Returns:**
- `loading` (boolean): True while building or submitting.
- `error` (Error | null): The last error encountered, if any.
- `buildSponsoredTransaction(params)`: Builds the transaction with inner operations wrapped in begin/end sponsorship and returns the unsigned transaction XDR.
- `signAsSponsor(unsignedXdr, secretOrKeypair)`: Signs the transaction with the sponsor's key.
- `signAsSponsored(unsignedXdr, secretOrKeypair)`: Signs the transaction with the sponsored account's key, fulfilling the dual-signature requirement.
- `submitSponsoredTransaction(signedXdr)`: Submits the dual-signed transaction to Horizon.
- `submitWithSecrets(params, sponsorSecret, sponsoredSecret)`: Dev-only helper to build, dual-sign, and submit in one call.
- `clearError()`: Clears active error state.

**Example:**
```tsx
import { Operation, Asset } from '@stellar/stellar-sdk';
import { useSponsoredReserves } from '@/hooks/useSponsoredReserves';

function SponsorTrustline() {
  const { buildSponsoredTransaction, signAsSponsor, signAsSponsored, submitSponsoredTransaction, loading, error } = useSponsoredReserves();

  const handleSponsor = async () => {
    // 1. Build transaction wrapping inner changeTrust operation
    const unsignedXdr = await buildSponsoredTransaction({
      sponsor: 'GSPONSOR...',
      sponsored: 'GSPONSORED...',
      operations: [
        Operation.changeTrust({
          asset: new Asset('USDC', 'GISSUER...'),
          source: 'GSPONSORED...',
        }),
      ],
    });

    // 2. Dual-signature flow: sponsor signs first
    const sponsorSignedXdr = signAsSponsor(unsignedXdr, sponsorKeypair);

    // 3. The sponsored account co-signs (signAsSponsored or a wallet), then submit the dual-signed XDR
    const dualSignedXdr = signAsSponsored(sponsorSignedXdr, sponsoredKeypair);
    await submitSponsoredTransaction(dualSignedXdr);
  };

  return <button onClick={handleSponsor} disabled={loading}>{error?.message ?? 'Sponsor trustline'}</button>;
}
```

### `useAccountOperations(publicKey?, options?)`

Fetches, paginates with cursors, and filters operations for a Stellar account. Decodes raw Horizon records into strongly-typed objects with extracted amounts, assets, and counterparties.

**Signature:**
```typescript
function useAccountOperations(
  publicKey?: string | null,
  options?: UseAccountOperationsOptions
): AccountOperationsState
```

**Parameters:**
- `publicKey` (string, optional): Account address to fetch operations for (`G...` public key or `M...` muxed account).
- `options.horizonUrl` (string, optional): Horizon server URL.
- `options.pageSize` (number, optional): Records per page. Defaults to `10`.
- `options.order` ('asc' | 'desc', optional): Sort order. Defaults to `'desc'`.
- `options.typeFilter` (string | string[], optional): Filter records by operation type(s) (e.g., `'payment'`, `['payment', 'change_trust']`).

**Returns:**
- `operations` (DecodedOperation[]): Parsed records with strongly-typed `amount`, `asset`, `counterparty`, and `type`.
- `loading` (boolean): True while query is in flight.
- `error` (Error | null): Network or client error, if any.
- `hasMore` (boolean): True if subsequent pages are available.
- `nextCursor` (string | null): Paging token for the next page.
- `prevCursor` (string | null): Paging token for the previous page.
- `fetchNextPage()`: Loads the next page using cursor navigation.
- `fetchPreviousPage()`: Returns to the previous page.
- `refresh()`: Reloads the latest page.
- `setFilter(typeFilter)`: Updates operation type filter dynamically.

**Example:**
```tsx
import { useAccountOperations } from '@/hooks/useAccountOperations';

function OperationsList({ accountId }: { accountId: string }) {
  const { operations, loading, error, hasMore, fetchNextPage, setFilter } = useAccountOperations(accountId, {
    pageSize: 15,
    typeFilter: 'payment',
  });

  if (loading && operations.length === 0) return <p>Loading operations...</p>;
  if (error) return <p role="alert">{error.message}</p>;

  return (
    <div>
      <button onClick={() => setFilter(['payment', 'create_account'])}>Show Payments & Account Creation</button>
      <ul>
        {operations.map((op) => (
          <li key={op.id}>
            {op.type}: {op.amount ?? 'N/A'} {op.asset?.code ?? ''} (Tx: {op.transaction_hash.slice(0, 8)}...)
          </li>
        ))}
      </ul>
      {hasMore && <button onClick={fetchNextPage}>Load More</button>}
    </div>
  );
}
```

---

## Asset Issuer Hooks

### `useAssetIssuerTools(issuerPublicKey, options)`

Provides transaction builders and submission helpers for Stellar asset issuer operations: updating account authorization flags (`setOptions`), clawing back issued asset balances (`clawback`), and updating holder trustline flags (`setTrustLineFlags`).

Uses the same `loading`, `error`, and network-passphrase conventions as `useTrustlines` and `useStellarPayment`. Refuses irreversible flag changes (such as `AUTH_IMMUTABLE`) unless `confirmIrreversible: true` is explicitly passed.

**Signature:**
```typescript
function useAssetIssuerTools(
  issuerPublicKey?: string | null,
  options?: { horizonUrl?: string; network?: 'TESTNET' | 'PUBLIC' }
): AssetIssuerToolsState
```

**Parameters:**
- `issuerPublicKey` (string | null, optional): Public key of the asset issuer account.
- `options.horizonUrl` (string, optional): Horizon server URL. Falls back to `WalletProvider` config, then `'https://horizon-testnet.stellar.org'`.
- `options.network` (`'TESTNET' | 'PUBLIC'`, optional): Network used for the transaction passphrase. Defaults to `'TESTNET'`.

**Returns:**
An object containing:
- `loading` (boolean): True while building or submitting a transaction.
- `error` (Error | null): Last error encountered during validation, building, or submission.
- `clearError` (`() => void`): Clears the current `error` state.
- `buildSetFlagsXDR` (`(params: SetFlagsParams) => Promise<string>`): Builds an unsigned `setOptions` XDR to set/clear `AUTH_REQUIRED`, `AUTH_REVOCABLE`, `AUTH_IMMUTABLE`, or `AUTH_CLAWBACK_ENABLED`. Throws if `AUTH_IMMUTABLE` is requested without `confirmIrreversible: true`.
- `buildClawbackXDR` (`(params: ClawbackParams) => Promise<string>`): Builds an unsigned `clawback` XDR to reclaim an issued asset balance from a holder account.
- `buildSetTrustLineFlagsXDR` (`(params: SetTrustLineFlagsParams) => Promise<string>`): Builds an unsigned `setTrustLineFlags` XDR to set or clear `authorized`, `authorizedToMaintainLiabilities`, or `clawbackEnabled` on a trustor's trustline.
- `submitSignedXDR` (`(signedXdrBase64: string) => Promise<IssuerOperationResult>`): Submits a wallet-signed XDR to Horizon and decodes Stellar result codes on failure.
- `submitWithSecret` (`(xdr: string, secret: string) => Promise<IssuerOperationResult>`): Development-only helper to sign and submit an unsigned XDR with a local secret key.

**Example:**
```tsx
import { useAssetIssuerTools } from '@/hooks/useAssetIssuerTools';

function IssuerControls({ issuerPublicKey, holderPublicKey }: { issuerPublicKey: string; holderPublicKey: string }) {
  const {
    loading,
    error,
    buildSetFlagsXDR,
    buildSetTrustLineFlagsXDR,
    buildClawbackXDR,
    submitSignedXDR,
  } = useAssetIssuerTools(issuerPublicKey, { network: 'TESTNET' });

  const enableClawback = async () => {
    const xdr = await buildSetFlagsXDR({
      setFlags: ['AUTH_REVOCABLE', 'AUTH_CLAWBACK_ENABLED'],
    });
    // Sign `xdr` with the issuer's wallet, then submit:
    // await submitSignedXDR(signedXdr);
  };

  const authorizeHolder = async () => {
    const xdr = await buildSetTrustLineFlagsXDR({
      trustor: holderPublicKey,
      assetCode: 'USDC',
      flags: { authorized: true },
    });
    return xdr;
  };

  const clawbackTokens = async () => {
    const xdr = await buildClawbackXDR({
      assetCode: 'USDC',
      from: holderPublicKey,
      amount: '10',
    });
    return xdr;
  };

  return (
    <div>
      {error && <p role="alert">{error.message}</p>}
      <button disabled={loading} onClick={enableClawback}>Enable Clawback</button>
      <button disabled={loading} onClick={authorizeHolder}>Authorize Holder</button>
      <button disabled={loading} onClick={clawbackTokens}>Clawback 10 USDC</button>
    </div>
  );
}
```

---

## Utility Hooks

### `usePrefersReducedMotion()`

Reads the user's operating-system `prefers-reduced-motion` setting after mount. The initial value is `false` for server/client render consistency; call `refresh()` to re-check the setting later.

**Signature:**
```typescript
function usePrefersReducedMotion(): {
  prefersReducedMotion: boolean;
  refresh: () => boolean;
}
```

**Parameters:** None.

**Returns:**
- `prefersReducedMotion` (boolean): Whether the OS currently requests reduced motion. Returns `false` when `matchMedia` is unavailable.
- `refresh()`: Reads the media query again, updates state, and returns the current value.

**Example:**
```tsx
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion';

function AnimatedPanel() {
  const { prefersReducedMotion } = usePrefersReducedMotion();
  return <div className={prefersReducedMotion ? '' : 'transition-all'}>Panel</div>;
}
```

### `useClipboard(options)`

Copies text to the clipboard and exposes a timed `copied` flag for "Copied!" feedback. Used by `CopyButton`; no provider is required.

**Signature:**
```typescript
function useClipboard(options?: UseClipboardOptions): UseClipboardResult
```

**Parameters:**
- `options.resetDelayMs` (number, optional): How long `copied` stays `true` after a successful copy, in milliseconds. Defaults to `2000`.

**Returns:**
An object containing:
- `copied` (boolean): True for `resetDelayMs` after the most recent successful copy. Copying again restarts the timer.
- `error` (Error | null): Set when the last attempt failed — the Clipboard API is unavailable (e.g. an insecure context) or the write was rejected. Cleared by the next successful copy.
- `copy` (`(text: string) => Promise<boolean>`): Writes `text` to the clipboard and resolves `true` on success, `false` otherwise. An empty string resolves `false` without touching the clipboard.

**Example:**
```tsx
import { useClipboard } from '@/hooks/useClipboard';

function CopyTxHash({ hash }: { hash: string }) {
  const { copied, error, copy } = useClipboard({ resetDelayMs: 1500 });

  return (
    <div>
      <button onClick={() => copy(hash)}>{copied ? 'Copied!' : 'Copy hash'}</button>
      {error && <p role="alert">{error.message}</p>}
    </div>
  );
}
```

### `useFeeEstimate(options)`

A React hook for surge-aware fee estimation using Horizon's `fee_stats`. Automatically polls and calculates low, standard, and high fee presets with percentile configuration, falling back safely to `BASE_FEE` on network or Horizon errors.

**Signature:**
```typescript
function useFeeEstimate(options?: UseFeeEstimateOptions): FeeEstimateState
```

**Parameters:**
- `options.horizonUrl` (string, optional): Horizon endpoint. Defaults to wallet context configuration or testnet.
- `options.refreshInterval` (number, optional): Milliseconds between polls (default: 30000; 0 to disable).
- `options.lowPercentile` (string, optional): Percentile for low preset (default: 'p20').
- `options.standardPercentile` (string, optional): Percentile for standard preset (default: 'p50').
- `options.highPercentile` (string, optional): Percentile for high preset (default: 'p95').

**Returns:**
- `loading` (boolean): True while fetching fee stats.
- `error` (Error | null): Network or parsing error, if any.
- `baseFee` (string): Latest base fee in stroops.
- `presets` (`{ low: string, standard: string, high: string }`): Estimated fees in stroops.
- `rawStats` (object | null): Raw fee_stats response from Horizon.
- `refresh` (`() => Promise<void>`): Manually re-fetch fee stats.
- `getFeeForPreset` (`(preset: 'low' | 'standard' | 'high') => string`): Get fee in stroops.
- `stroopsToXlm` (`(stroops: string | number) => string`): Convert stroops to XLM string.

**Example:**
```tsx
import { useFeeEstimate } from '@/hooks/useFeeEstimate';

function FeeDisplay() {
  const { presets, loading, stroopsToXlm } = useFeeEstimate();

  if (loading) return <div>Estimating fees...</div>;

  return (
    <div>
      <p>Low: {stroopsToXlm(presets.low)} XLM</p>
      <p>Standard: {stroopsToXlm(presets.standard)} XLM</p>
      <p>High: {stroopsToXlm(presets.high)} XLM</p>
    </div>
  );
}
```

### `usePathPayment(options)`

A React hook for DEX swaps and path payments (strict-send and strict-receive) using Horizon's path-finding endpoints.

**Signature:**
```typescript
function usePathPayment(options?: { horizonUrl?: string; network?: 'TESTNET' | 'PUBLIC' }): {
  findPaths: (params: FindPathsParams) => Promise<PathQuote[]>;
  findBestPath: (params: FindPathsParams) => Promise<PathQuote | null>;
  buildPathPaymentXDR: (params: PathPaymentParams) => Promise<string>;
  submitSignedXDR: (signedXdrBase64: string) => Promise<PathPaymentResult>;
  signAndSubmitWithSecret: (params: PathPaymentParams & { secret: string }) => Promise<PathPaymentResult>;
}
```

**Parameters:**
- `options.horizonUrl` (string, optional): Horizon endpoint.
- `options.network` ('TESTNET' | 'PUBLIC', optional): Stellar network.

**Example:**
```tsx
import { usePathPayment } from '@/hooks/usePathPayment';

function SwapComponent() {
  const { findBestPath, buildPathPaymentXDR } = usePathPayment();
  // Fetch best path quote and build unsigned XDR for wallet signing
}
```

### `useLiquidityPool(options)`

A React hook for depositing and withdrawing from Stellar AMM liquidity pools with min/max price bounds and automatic pool-share trustline establishment.

**Signature:**
```typescript
function useLiquidityPool(options?: UseLiquidityPoolOptions): {
  loading: boolean;
  error: Error | null;
  checkPoolShareTrustline: (account: string, poolId: string) => Promise<boolean>;
  buildDepositXDR: (params: LiquidityPoolDepositParams) => Promise<string>;
  buildWithdrawXDR: (params: LiquidityPoolWithdrawParams) => Promise<string>;
  submitSignedXDR: (signedXdr: string) => Promise<LiquidityPoolResult>;
  depositWithSecret: (params: LiquidityPoolDepositParams & { secret: string }) => Promise<LiquidityPoolResult>;
  withdrawWithSecret: (params: LiquidityPoolWithdrawParams & { secret: string }) => Promise<LiquidityPoolResult>;
}
```

**Parameters:**
- `options.horizonUrl` (string, optional): Horizon endpoint.
- `options.network` ('TESTNET' | 'PUBLIC', optional): Stellar network.

**Example:**
```tsx
import { useLiquidityPool } from '@/hooks/useLiquidityPool';

function LiquidityDeposit() {
  const { buildDepositXDR, loading } = useLiquidityPool();
  // Build deposit XDR with price protection
}
```

