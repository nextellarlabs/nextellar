# Environment Variables Reference

This page lists the environment variables read by the Nextellar CLI (`src/`, `bin/`) and by code shipped in `src/templates/`. Coverage is template-specific: a variable is ignored by templates that do not read it. Standard runtime variables such as `NODE_ENV`, `CI`, and npm configuration variables are not Nextellar settings and are not listed here.

## Scaffolded Application Variables

### Public Client Variables (`NEXT_PUBLIC_*`)

These variables are read by browser-side or build-time code and must keep the `NEXT_PUBLIC_` prefix to be inlined by Next.js.

| Variable | Default | Description |
|---|---|---|
| `NEXT_PUBLIC_HORIZON_URL` | Testnet Horizon URL where a fallback exists | Horizon REST endpoint read by the env-driven WalletProviders, the default template's `/api/horizon` proxy fallback, and the `/api/sep10` fallback. |
| `NEXT_PUBLIC_SOROBAN_URL` | Testnet Soroban RPC URL where a fallback exists | Soroban RPC endpoint read by the env-driven WalletProviders for contract simulation and submissions. |
| `NEXT_PUBLIC_NETWORK` | Testnet | Network selector read by the env-driven WalletProviders (minimal and JS templates) and the default template's `/api/sep10` fallback. `PUBLIC` selects the Stellar public network; any other value selects testnet. The default and DeFi TypeScript WalletProviders use built-in network profiles and the in-app network switcher instead. |
| `NEXT_PUBLIC_HORIZON_PROXY` | Unset (disabled) | Set to `1`, `true`, `yes`, or `on` (case-insensitive) to route client Horizon reads through the default template's `/api/horizon` proxy. See [horizon-proxy.md](./horizon-proxy.md). |
| `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` | None (WalletConnect hidden) | Required to enable WalletConnect in the default/full templates. Must be the 32-character hex project ID from a project created at [cloud.reown.com](https://cloud.reown.com) (formerly WalletConnect Cloud). When unset, the WalletConnect option is not offered and other wallet adapters are unaffected. See [custom-wallet-adapter-guide.md](./custom-wallet-adapter-guide.md). |
| `NEXT_PUBLIC_WALLETCONNECT_APP_URL` | Current page origin (`http://localhost:3000` during server-side rendering) | Optional `https://` URL of your dApp shown inside the user's wallet during a WalletConnect pairing request. Ignored when `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` is unset. |
| `NEXT_PUBLIC_WALLETCONNECT_ICON` | None (no icon shown) | Optional `https://` URL of a square icon shown during WalletConnect pairing. Ignored when `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` is unset. |
| `NEXT_PUBLIC_APP_NAME` | `Nextellar dApp` | Display name shown to the user inside their wallet during WalletConnect pairing. |

There is no `NEXT_PUBLIC_*_PASSPHRASE` variable. Env-driven providers derive the passphrase from `NEXT_PUBLIC_NETWORK`; templates keep the passphrase values in `src/config/networks.ts` (testnet: `Test SDF Network ; September 2015`).

### Soroban Contract Overlay Variables

These variables are read only when the contracts overlay is included (`--with-contracts`, the `defi` template default, or `full`). Replace the placeholder with the `C...` contract ID returned by deployment.

| Variable | Default | Description |
|---|---|---|
| `NEXT_PUBLIC_HELLO_WORLD_CONTRACT_ID` | `C_REPLACE_WITH_YOUR_CONTRACT_ID` | Contract ID used by the Hello World Soroban demo. |
| `NEXT_PUBLIC_COUNTER_CONTRACT_ID` | `C_REPLACE_WITH_YOUR_CONTRACT_ID` | Contract ID used by the Counter Soroban demo. |
| `NEXT_PUBLIC_TOKEN_CONTRACT_ID` | `C_REPLACE_WITH_YOUR_CONTRACT_ID` | Contract ID used by the Token Soroban demo. |
| `NEXT_PUBLIC_ESCROW_CONTRACT_ID` | `C_REPLACE_WITH_YOUR_CONTRACT_ID` | Contract ID used by the Escrow Soroban demo. |

## Server-Only Horizon Proxy Variables (Default Template)

These variables are read only by the `/api/horizon/[...path]` route handler. They must **not** be prefixed with `NEXT_PUBLIC_`, so provider credentials never reach the browser.

| Variable | Default | Description |
|---|---|---|
| `HORIZON_PROXY_URL` | `NEXT_PUBLIC_HORIZON_URL`, then `https://horizon-testnet.stellar.org` | Upstream Horizon base URL used by the proxy. |
| `HORIZON_PROXY_API_KEY` | None | Provider API key injected server-side. |
| `HORIZON_PROXY_API_KEY_HEADER` | `Authorization` | Header that carries the key (`Authorization` is sent as `Bearer <key>`). |
| `HORIZON_PROXY_CACHE_TTL_MS` | `3000` | In-memory cache TTL for successful proxied GETs; `0` disables caching. |
| `HORIZON_PROXY_TIMEOUT_MS` | `10000` | Upstream request timeout; `0` disables the timeout. |

## Server-Only SEP-10 Variables (Default Template)

These variables configure the optional `/api/sep10` Web Authentication endpoint. The route stays disabled unless `SEP10_SIGNING_SEED`, `SEP10_HOME_DOMAIN`, and a JWT secret of at least 32 characters are all set.

| Variable | Default | Description |
|---|---|---|
| `SEP10_SIGNING_SEED` | None (required) | Ed25519 secret seed for the server's SEP-10 signing key. |
| `SEP10_HOME_DOMAIN` | None (required) | Home domain placed in SEP-10 challenges. |
| `SEP10_WEB_AUTH_DOMAIN` | `SEP10_HOME_DOMAIN` | WebAuth domain used when it differs from the home domain. |
| `SEP10_JWT_SECRET` | None (required) | HMAC-SHA256 secret used to sign SEP-10 JWTs; must be at least 32 characters. |
| `SEP10_NETWORK_PASSPHRASE` | Derived from `NEXT_PUBLIC_NETWORK` | Network passphrase for challenge verification; defaults to the Stellar public or testnet passphrase. |
| `SEP10_HORIZON_URL` | `NEXT_PUBLIC_HORIZON_URL`, then the derived network default | Horizon endpoint used to load account signers during POST verification. |
| `SEP10_CHALLENGE_TTL_SECONDS` | `300` | Challenge transaction time-to-live in seconds. |
| `SEP10_JWT_TTL_SECONDS` | `86400` | Issued JWT time-to-live in seconds. |

## CLI Environment Variables

These variables configure Nextellar CLI behavior on the machine running the CLI.

| Variable | Default | Description |
|---|---|---|
| `NEXTELLAR_TELEMETRY_DISABLED` | `0` | Opts out of anonymous CLI usage telemetry and also suppresses the update-available notice. Accepts `1`, `true`, `yes`, or `on` (case-insensitive) as truthy; any other value is treated as unset. |
| `NEXTELLAR_TELEMETRY_ENDPOINT` | `https://nextellar.dev/api/telemetry` | Overrides the URL anonymous telemetry events are sent to. Accepts `https://` URLs, or `http://` only for `localhost` and `127.0.0.1`. Any other value is rejected: the event is skipped rather than sent, and a single warning is printed when `--verbose` is set. An empty value is treated as unset. See [telemetry.md](./telemetry.md#custom-endpoint-override). |
| `NEXTELLAR_NO_UPDATE_NOTIFIER` | `0` | Suppresses only the "a new version of nextellar is available" notice without affecting telemetry. Accepts the same truthy spellings as `NEXTELLAR_TELEMETRY_DISABLED`. Also suppressed automatically when `CI` is set. |
| `NEXTELLAR_HOME_OVERRIDE` | Unset (uses the OS home directory) | Overrides the directory Nextellar treats as "home" for CLI state such as `<home>/.nextellar/config.json` and the update-check cache. Primarily used by tests and sandboxed CI. |

Verbose diagnostics are enabled with the CLI `--verbose` (or `--debug`) flag, not an environment variable.
