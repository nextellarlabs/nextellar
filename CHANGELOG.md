# Changelog

All notable changes to Nextellar are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

Pull requests that change files under `src/templates/` must add an entry under
**Unreleased** (or carry the `skip-changelog` label). See
[CONTRIBUTING.md](CONTRIBUTING.md#changelog-entries-for-template-changes).

## [Unreleased]

### Fixed

- Rewrote `contracts/counter/src/lib.rs` unit tests to register `CounterContract` with `env.register` and use the generated `CounterClient` (covering `initialize`, `increment`, `decrement`, `add`, `reset`, and overflow/underflow panics), added `counter` to the `contracts-template` Cargo workspace, and wired `cargo test` into `contracts:test`. (#1381)
- SEP-10 fallback now treats `NEXT_PUBLIC_NETWORK=PUBLIC` as mainnet (#1434).
- Fixed the default template's SEP-10 route failing to build because of a BigInt literal.
- Updated `WalletProvider.connect()` (`default` template) to open the wallet selection modal synchronously before applying retry backoff delays (preserving transient user activation), apply exponential backoff only to the connection attempt, and catch and count errors thrown inside `onWalletSelected` toward backoff; documented the behavior in `docs/custom-wallet-adapter-guide.md`. (#1416)
- Hardened the default template's transaction CSV export against spreadsheet formula injection, included credit-asset issuers in exported labels, and revoked download object URLs after use. (#1430)
- Extended `stellarResultCodes` across templates with `tx_fee_bump_inner_failed`, `tx_bad_sponsorship`, `tx_bad_min_seq_age_or_gap`, `tx_malformed`, `tx_soroban_invalid`, `op_src_no_trust`, `op_src_not_authorized`, `op_under_dest_min`, `op_over_source_max`, and `op_not_supported`, added `inner_transaction` decoding for fee-bump errors, and switched `useTrustlines` to `decodeResultCodes`. (#1402)
- Updated `useHorizonStreaming` (`default` and `js-template`) to resume reconnects from the last received `paging_token`, clear fallback polling and reconnect timers across transitions and unmounts, guard against repeated `onerror` timer stacking, and mark `streaming` true only after stream open or first message. (#1406)
- Updated `HorizonRateLimiter` to parse both delta-seconds and HTTP-date `Retry-After` values safely, extract headers from both Fetch `Headers` and plain Axios-style objects, record requests after completion, and report the true wait time until the sliding window or cooldown clears; updated `docs/horizon-rate-limiter-guide.md`. (#1408)

### Added

- Surfaced `buying_liabilities`, `selling_liabilities`, `liquidity_pool_id`, resolved pool assets, and account base reserve requirements in `useStellarBalances` (`default`, `full`, `defi`, `minimal`, `js-template`, `js-defi`, `js-minimal`), and updated `BalanceDisplay` to show available balances net of selling liabilities/reserves and render liquidity pool shares with their pool assets. (#1409)
- Surge-aware Horizon `fee_stats` helper (`lib/horizon-fees`) with per-server
  caching, configurable percentile, fee cap, and explicit caller fee override
  wired across classic transaction builders (`useStellarPayment`,
  `useStellarWallet`, `WalletProvider`, `multisig`, `usePathPayment`,
  `useTrustlines`, `useAccountData`, `useAccountMerge`, `useBumpSequence`,
  `useClaimableBalanceList`). (#1400)
- Horizon 504 submission timeout recovery helper (`lib/horizon-submit`) that
  surfaces a `pending_timeout_check` state, polls Horizon by transaction hash
  for a bounded window, and only resubmits the identical signed envelope if the
  hash is confirmed not found (404). (#1401)
- `useSep24Interactive` now opens a blank popup synchronously during user
  activation before navigating to the anchor URL (closing it on error and
  supporting `noopener` semantics), stops polling on HTTP 401 with an
  `auth_expired` state, replaces `setInterval` with a non-overlapping
  self-scheduling timeout, and surfaces withdrawal transfer instructions via
  `withdrawalInstructions` / `onWithdrawalReady` on
  `pending_user_transfer_start`. (#1423, #1424)
- `nextellar add wallet-adapter <name>` generates a custom wallet adapter
  (`src/lib/wallets/<name>-module.ts` plus a test stub) and registers it in
  `src/lib/stellar-wallet-kit.ts`. Names are normalized to kebab-case and
  built-in wallet names are rejected; existing files are only overwritten with
  `--force`, and `--dry-run` previews the result. (#1481)
- `full` template now ships the wallet and account components
  (`WalletConnectButton`, `AccountSwitcher`, `NetworkSwitcher`,
  `NetworkMismatchBanner`), the UI utilities (`CopyButton`, `EmptyState`,
  `ErrorBoundary`, `LoadingBoundary`, `Skeleton`/`SkeletonList`,
  `ThemeToggle`) and the Soroban hooks (`useSorobanEvents`,
  `useContractDeploy`, `useContractUpgrade`, `useContractEventHistory`), with
  a parity test that keeps them identical to `default`. (#1199, #1201, #1204)
- Scaffold matrix job that scaffolds into a directory path longer than 260
  characters on `windows-latest` and checks placeholder replacement and
  `.gitignore` handling with `scripts/verify-scaffold-output.mjs`. (#1492)
- `AddressInput` component (`src/templates/default/src/components/AddressInput.tsx`) in the `default` template with `@stellar/stellar-sdk` `StrKey` checksum validation for `G...` classic accounts, `M...` muxed accounts, and `C...` Soroban contracts, copy/paste/clear controls, `I18nProvider` localization, Storybook stories, and unit/accessibility tests. (#1467)
- `SignerManager` component (`src/templates/default/src/components/SignerManager.tsx`) and `useStellarAccount` hook (`src/templates/default/src/hooks/useStellarAccount.ts`) in the `default` template for inspecting signers/thresholds, detecting account lockout risks before building `Operation.setOptions` transactions, `I18nProvider` localization, Storybook stories, and unit/accessibility tests. (#1465)
- Default template: a same-origin `/api/horizon/[...path]` proxy forwards an
  allowlisted set of read-only Horizon paths with the provider API key injected
  server-side, short-lived GET caching, and rate-limit header passthrough.
  Client hooks opt in with `NEXT_PUBLIC_HORIZON_PROXY=true`, keeping hosted
  Horizon keys out of `NEXT_PUBLIC_*` variables. See `docs/horizon-proxy.md`.
  (#1461)
- `useSep10Auth` hook in the default template (feature `sep10-auth`): fetches
  the SEP-10 challenge from the anchor's `WEB_AUTH_ENDPOINT`, verifies it
  before signing, signs it with the connected wallet and returns the JWT,
  cached until it expires, with `logout`. The protocol steps are exported from
  `lib/sep10.ts`. (#1448)
- `useAccountMerge` hook in the default template builds account-merge XDRs only
  after pre-flight checks for open offers, non-zero non-native balances, and
  sponsored entries, and only when the caller passes `confirm: true`. (#1442)
- `lib/xdr-summary.ts` decodes transactions (classic operations and invokeHostFunction) into readable summaries. (#1459)
- `useStellarAccount` hook (signers, thresholds, flags, sponsorship) and the `account-details` add feature. (#1445)
- `useAssetIssuerTools` hook (authorization flags, clawback, trustline flags) in the default template. (#1447)
- `useSep12Kyc` hook (SEP-12 customer status and field/file submission) in the default template. (#1449)
- `useBumpSequence` hook in the default template, with a wallet-signing flow. (#1443)
- Repaired `ReceiveForm` and `SendForm` in the default template, which contained unresolved merge splices and did not compile.
- `ContractEventFeed` component: virtualized, filterable Soroban events. (#1472)
- `nextellar add-contract <name>` scaffolds a Soroban contract with bindings and a hook (TypeScript projects). (#1482)
- `TrustlineManager` component in the default template. (#1464)
- `useAccountEffects` hook in the default template, with effects streaming. (#1456)
- `useCreateClaimableBalance` hook in the default template. (#1438)
- Network status indicator for Horizon/Soroban RPC that pauses polling hooks while a backend is down. (#1502)
- Localized `AssetPicker` component in the default template. (#1463)
- Localized transaction toasts (`ToastProvider`, `useToast`) in the default template. (#1475)
- `lib/horizon-errors.ts` in the default template classifies Horizon failures
  into a typed `HorizonError`, used by the Horizon hooks and copied by
  `nextellar add`. Rate limits now report their own message. (#1501)
- `--with-devcontainer` adds a Dev Container (Node, Rust, Stellar CLI) with a
  local Stellar network via Docker Compose. The Dev Container and
  `docker-compose.local-stellar.yml` files that the default and minimal templates
  previously always shipped are now only added with this flag. (#1495)
- `--with-pwa` scaffolds an installable PWA on top of any starter: a web app
  manifest with 192/512/maskable PNG icons, an offline shell, and a service
  worker whose caching gate never stores signed transactions, authorized or
  API responses, cross-origin Horizon/Soroban traffic, or `private`/`no-store`
  responses. CI builds the option and runs Lighthouse plus the PWA
  installability checks. (#1496)
- `contracts/token` in the contracts template: a SEP-41 fungible token with
  admin-only `mint`, expiring allowances, and `burn`/`burn_from`, plus Rust
  unit tests covering transfer, approve, burn and auth failures. The generated
  `TokenClient` bindings are wired into `CONTRACTS.TOKEN`, and the bindings
  generator no longer emits invalid argument interfaces for zero-argument
  functions. (#1498)
- SEP-7 helpers in the default template now throw a typed `Sep7Error` with a
  stable `code` (`INVALID_INPUT`, `INVALID_URI`, `UNSUPPORTED_OPERATION`,
  `MISSING_DESTINATION`, `INVALID_ASSET`, `INVALID_MEMO_TYPE`, `MSG_TOO_LONG`)
  instead of a plain `Error`. It is still an `Error` and the messages are
  unchanged, so existing `catch` blocks keep working. (#1512)
- CI check that fails pull requests changing `src/templates/**` without a
  changelog entry, with a `skip-changelog` opt-out label. (#1519)

### Fixed

- `sep30.ts` and `sep45.ts` (`default`, and `sep30.ts` in `defi`) now resolve `stellar.toml` through the shared `sep1.ts`
  helper instead of calling `StellarToml.Resolver` directly, so they get its domain validation
  and caching. `sep1.ts` (`default`, `defi`, `full`) now shares one in-flight request between
  concurrent refreshes, lets only the owning call clear its in-flight entry, discards stale cache
  writes, keys the cache on `allowHttp`, caps it at 100 domains, and briefly caches failures
  (30s, `negativeCacheTtlMs`). (#1426)
- `contracts-template/contracts/counter`: store an admin address on first
  `initialize` (rejecting reinitialization with `CounterError::AlreadyInitialized`),
  require admin authorization for `reset`, extend instance TTL on every write
  with documented ledger thresholds, and add Rust unit tests covering double
  initialize, unauthorized reset, and TTL extension. (#1382)
- `contracts-template/src/lib/contracts`, `useSorobanContract`, and `CounterDemo`:
  validate contract IDs with `validateContractId` semantics into a structured
  unconfigured state, return an error state from `useSorobanContract` instead of
  throwing during render, and render a `ContractSetupHint` component when the
  placeholder or an invalid contract ID is configured. (#1384)
- `js-template/src/hooks/useSorobanEvents.js`: define and export
  `MAX_BACKOFF_MS = 30000` (matching the TS and `js-defi` templates) to fix the
  `ReferenceError` on the first retry, and add a `no-undef` test suite across
  all JS templates plus fake-timer retry tests. (#1392)
- `default/src/lib/soroban-helpers.ts`: handle `TRY_AGAIN_LATER` (with
  exponential backoff) and `DUPLICATE` (treated as already submitted) via
  `sendTransactionWithRetry`, tolerate transient network errors up to a
  configurable limit in `pollTransactionStatus`, and accept `timeout`/`timeoutMs`
  and `AbortSignal` options. (#1393)
- `default` template `package.json` had a missing comma and a duplicate
  `lucide-react` entry, so scaffolded apps could not install and Jest could not
  resolve any file under the template.
- `src/mocks/wallet-contexts-mock.ts` declared `isUnsignedFeeBumpResult` twice,
  which stopped every test importing the mock from parsing.
- `nextellar upgrade --interactive` (`-i`) reviews each drifted template file
  individually with a diff preview and an `apply` / `skip` / `quit` prompt.
  Skip decisions are persisted in `.nextellar/upgrade-state.json` keyed by the
  incoming template's SHA-256, so unchanged templates are auto-skipped on later
  runs and a changed template is prompted again. (#1487)

### Fixed

- Repaired a malformed `src/templates/default/package.json` (missing comma and
  duplicate `lucide-react` key) that made the default template's package
  metadata unreadable.

### Fixed

- The default template's `package.json` was invalid JSON (a duplicated
  `lucide-react` entry missing its comma), which broke installs of scaffolded
  apps and module resolution for the default-template hook tests. (#1448)
