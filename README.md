# Nextellar

[![GitHub Actions Workflow Status](https://img.shields.io/github/actions/workflow/status/nextellarlabs/nextellar/ci.yml?branch=main&label=CI&style=flat-square)](https://github.com/nextellarlabs/nextellar/actions/workflows/ci.yml)
[![Coverage Status](https://img.shields.io/badge/coverage-95%25-brightgreen.svg?style=flat-square)](https://github.com/nextellarlabs/nextellar)
[![Dependency Audit](https://img.shields.io/github/actions/workflow/status/nextellarlabs/nextellar/audit.yml?branch=main&label=Security%20Audit&style=flat-square)](https://github.com/nextellarlabs/nextellar/actions/workflows/audit.yml)
[![npm Version](https://img.shields.io/npm/v/nextellar.svg?style=flat-square)](https://www.npmjs.com/package/nextellar)
[![License](https://img.shields.io/badge/license-MIT-blue.svg?style=flat-square)](LICENSE)

Nextellar is a one-step CLI toolkit that bootstraps a production-ready Next.js + TypeScript application with built-in Stellar blockchain support. Scaffold a full-stack dApp starter—complete with wallet connection, payment hooks, smart-contract integration, UI components, and best-practice defaults—so you can focus on features, not setup.

---

## 🚀 Features

- **One-step scaffold**
  ```bash
  npx nextellar my-app
  ```
- **Built-in Stellar support**
  - Horizon & Soroban endpoints configured
  - Wallet-adapter plugin system (Freighter, Albedo, Lobstr, XBull, and more)
- **React Hooks** (9 shipped)
  - `useStellarWallet()`, `useStellarBalances()`, `useStellarAccount()`, `useStellarPayment()`, `useTransactionHistory()`, `useTrustlines()`, `useOfferBook()`, `useSorobanContract()`, `useSorobanEvents()`
- **UI Components** (2 shipped)
  - `<WalletConnectButton>`, `<NetworkSwitcher>`
  - Additional components (`BalanceDisplay`, `SendForm`, `TransactionList`, and more) are installable via `nextellar add <feature>` — see the [Roadmap](#roadmap) for planned components not yet available
- **Smart contracts overlay** (`--with-contracts`)
  - Soroban Rust contracts scaffolded alongside the frontend
- **PWA option** (`--with-pwa`)
  - Manifest, 192/512/maskable icons, offline shell and a service worker
  - The worker never caches signed transactions, API/auth responses or
    cross-origin Horizon/Soroban traffic — see [docs/pwa-guide.md](docs/pwa-guide.md)
- **Opinionated stack**
  - Next.js 16 (App Router) + TypeScript
  - Tailwind CSS v4 (inline shadcn/ui-inspired components)
  - ESLint, Prettier, Jest + React Testing Library
- **🔒 Security First**
  - Automated dependency auditing (daily)
  - Strict severity gates (fail on critical/high)
  - Dependabot auto-updates for security patches
  - CodeQL static analysis
  - See [SECURITY.md](SECURITY.md) for details

---

## 📦 Installation

_No global install required:_

```bash
npx nextellar my-app
cd my-app
npm run dev
```

_Or install globally:_

```bash
npm install -g nextellar
nextellar my-app
```

**Shell completions:** Tab completion is available for bash, zsh, fish, and PowerShell. See [docs/shell-completions.md](docs/shell-completions.md) for installation instructions.

---

## ⚙️ CLI Usage

```
Usage: nextellar [options] [command] <project-name>

CLI to scaffold a Next.js + Stellar starter

Arguments:
  project-name                 name of the new Nextellar project

Options:
  -v, --version                 output the current version
  -t, --typescript               generate a TypeScript project (default)
  -j, --javascript                generate a JavaScript project
  --template <name>              project template to use (default, minimal, defi, full)
  --horizon-url <url>            custom Horizon endpoint
  --soroban-url <url>            custom Soroban RPC endpoint
  -w, --wallets <list>           comma-separated wallet adapters (freighter, xbull)
  -d, --defaults                  skip prompts and use defaults
  -y, --yes                       alias for --defaults: skip prompts and use defaults
  --skip-install                  skip dependency installation after scaffolding
  --package-manager <manager>    choose package manager (npm, yarn, pnpm, bun)
  -c, --with-contracts            scaffold Soroban smart contracts alongside the frontend
  --with-devcontainer            add a Dev Container setup with a local Stellar network
  --with-pwa                      add a PWA manifest, icons, offline shell and service worker
  --force                         overwrite existing directory
  --workspace                     scaffold into the nearest npm/yarn/pnpm/bun workspace (monorepo) root
  --workspace-root <dir>          workspace root to scaffold into (implies --workspace)
  --no-git                        skip initializing a git repository in the new project (defaults to on)
  --git-init                      explicitly initialize a git repository in the new project
  --install-timeout <ms>         timeout in ms for package install (default: 1200000 / 20 minutes)
  --no-telemetry                  disable telemetry for this invocation
  -h, --help                      display help for command
```

### Subcommands

| Command | Description |
| --- | --- |
| `nextellar add [feature]` | Add a Stellar feature to an existing project (`--list` to see all, `--force` to overwrite, `--skip-install`, `--package-manager`) |
| `nextellar templates [name]` | Preview each template's file tree and description without scaffolding (name to preview just one, `--json` for machine-readable output) |
| `nextellar doctor` | Run environment diagnostics (`--json` for CI, `--fix` to auto-remediate safe issues) |
| `nextellar status` | Show a scaffolded project's health score: outdated deps, missing env vars, telemetry status, git init (`--json` for CI) |
| `nextellar upgrade` | Upgrade an existing project to the latest template (`--dry-run` to preview, `--check` for a changelog preview, `--diff` for a full file-by-file diff without applying anything, `-i`/`--interactive` to review each file with apply/skip/quit, `--yes` to skip prompts) |
| `nextellar status` | Show project health, template, language, detected features, and template drift (`--json` for CI) |
| `nextellar upgrade` | Upgrade an existing project to the latest template (`--dry-run` to preview, `--check` for a changelog preview, `--diff` for a full file-by-file diff without applying anything, `--yes` to skip prompts) |
| `nextellar deploy` | Validate and prepare a deployment bundle for Nextellar Cloud (`--dry-run` to preview) |
| `nextellar clean` | Remove `.nextellar/` build artifacts |
| `nextellar config get\|set\|list` | Read or edit `.nextellar/config.json` by dotted key; `--json` for scripting |
| `nextellar telemetry <status\|enable\|disable>` | Manage anonymous telemetry settings |

`nextellar status` detects registered features from their local source files and
compares the starter's `src/` files with the version bundled with your installed
CLI. It reports modified or missing starter files and ignores new project files.
The `--json` output includes a `usage` object. Its `drift` field is `null` if
the starter or language cannot be resolved. The usage summary runs offline
and does not affect the health score or exit code.

---

## 🧩 Templates

`--template <name>` selects which starter to scaffold. It defaults to
`default` when omitted. Every template supports both TypeScript and JavaScript.

| Template  | Description                                                                    | TypeScript | JavaScript |
| --------- | ------------------------------------------------------------------------------ | :--------: | :--------: |
| `default` | Full starter: wallet provider, network switcher, balances, transaction history  |     ✅     |     ✅     |
| `minimal` | Bare starter: wallet connection only, no extra UI                               |     ✅     |     ✅     |
| `defi`    | DeFi starter: swap, liquidity pool and price-feed components                    |     ✅     |     ✅     |
| `full`    | Everything: the `default` component set plus defi's Soroban `CounterDemo`, with `--with-contracts` pre-enabled |     ✅     |     ✅     |

```bash
npx nextellar my-app                          # default template, TypeScript
npx nextellar my-app --template minimal       # minimal starter
npx nextellar my-app --template minimal -j    # minimal starter, JavaScript
npx nextellar my-app --template defi -j       # DeFi starter, JavaScript
npx nextellar my-app --template full          # default + defi demo + contracts overlay
npx nextellar my-app --with-devcontainer      # Node, Rust, Stellar CLI, and local Stellar network
npx nextellar my-app --with-pwa               # installable PWA (manifest, icons, service worker)
```

The optional `--with-devcontainer` flag adds a `.devcontainer` configuration and
Docker Compose setup for a local Stellar network. Opening the project in VS Code
Dev Containers installs npm dependencies and the Stellar CLI after the container
is created. The app container includes Node and Rust; the local network exposes
Horizon on port `8000` and Soroban RPC on port `8001`.

An unrecognised name fails before anything is written, and the error lists
every valid option:

```bash
$ npx nextellar my-app --template nope
Unknown template "nope". Available templates: default, minimal, defi, full.
```

> Soroban smart contracts are added with `--with-contracts`, not with
> `--template`. The two flags compose: `--template defi --with-contracts`.
> The `full` template always includes the contracts overlay.

`full` is composed rather than copied: it scaffolds `default` (or
`js-template` with `-j`), then copies the small `src/templates/full` (or
`src/templates/js-full`) overlay on top, which adds `CounterDemo` and renders
it on the landing page, then applies the contracts overlay.

The component and hook set for every template, including `full` and
`js-full`, is generated from the tree and checked in CI:
[docs/template-comparison.md](docs/template-comparison.md).

### Previewing an upgrade

`nextellar upgrade --diff` prints a complete, untruncated diff for every
template file (`src/hooks`, `src/lib`) that differs from the latest template,
plus Stellar package version changes in `package.json`. It never prompts and
never writes, even with `--yes`. `--check` shows a shorter changelog (diffs
are capped at 20 lines per file).

### Upgrading interactively

`nextellar upgrade --interactive` (`-i`) walks through each drifted file one at
a time. For every candidate it prints the relative path, a `[MODIFIED]` or
`[NEW FILE]` tag, and a diff preview, then asks whether to `apply`, `skip`, or
`quit`. Files whose local bytes already match the template are ignored.

Skip decisions are saved to `.nextellar/upgrade-state.json` (POSIX relative
paths mapped to the incoming template's SHA-256). On a later interactive run,
a file that was skipped and whose template has not changed is auto-skipped
without prompting again; if the template changed, it is shown again. Choosing
`quit` keeps every earlier apply/skip decision and leaves the remaining files
untouched. `--interactive` cannot be combined with `--yes`, and it requires an
interactive terminal (pass `--yes` for non-interactive upgrades).

---

## 📁 Project Structure

```bash
my-app/
├── public/                     # Static assets (logos, icons)
├── src/
│   ├── app/                    # Next.js App Router (Layouts & Pages)
│   ├── components/             # Reusable UI components (WalletButton, etc)
│   ├── contexts/               # React Contexts (WalletProvider)
│   ├── hooks/                  # Custom Stellar hooks (useStellarWallet, etc)
│   └── lib/                    # Core logic and SDK initializations
├── next.config.ts              # Next.js configuration
├── tsconfig.json               # TypeScript configuration
├── postcss.config.mjs          # PostCSS / Tailwind CSS v4
├── eslint.config.mjs           # ESLint configuration
├── package.json                # Project dependencies
└── README.md                   # You are here!
```

---

## 🗺️ Roadmap

The following components and tools are planned but **not yet included** in scaffolded projects. Track progress or contribute via their issue links:

| Feature | Status | Issue |
| --- | --- | --- |
| `<BalanceDisplay>` component | Installable via `nextellar add balance-display` | — |
| `<SendForm>` component | Installable via `nextellar add send-form` | — |
| `<TransactionList>` component | Installable via `nextellar add transaction-list` | — |
| `<ContractCallForm>` / `<ContractCallPreview>` components | Installable via `nextellar add contract-call` | — |
| `<ReceiveForm>` component | Ships in the default template (`nextellar add receive-form` elsewhere) | #662 |
| `<TransactionStatusBadge>` component | Planned | — |
| Full `shadcn/ui` integration | Templates ship inline shadcn/ui-inspired components; full setup is manual | — |
| Storybook for component previews | Planned | — |
| GitHub Actions CI in generated apps | Planned (repo-level CI: [#679](https://github.com/nextellarlabs/nextellar/issues/679), [#680](https://github.com/nextellarlabs/nextellar/issues/680)) | — |

> 💡 Use `nextellar add --list` to see all currently installable features.

---

## 📖 Documentation

Full API reference, guides, and examples live at:  
🔗 https://docs.nextellar.dev

Telemetry and privacy details:  
🔗 [docs/telemetry.md](docs/telemetry.md)

Per-template bundle analysis and size budgets:  
🔗 [docs/bundle-budgets.md](docs/bundle-budgets.md)

Deployment bundle guide (`nextellar deploy`):  
🔗 [docs/deploy-guide.md](docs/deploy-guide.md)

Network and environment configuration (Horizon/Soroban, testnet/mainnet, NetworkSwitcher):  
🔗 [docs/network-environment-guide.md](docs/network-environment-guide.md)

Authoring a custom wallet adapter (the `ModuleInterface`, a worked example, and where to register it):  
🔗 [docs/custom-wallet-adapter-guide.md](docs/custom-wallet-adapter-guide.md)

Ledger hardware wallet setup (browser/OS caveats, udev rules, connect and signing flow, troubleshooting):  
🔗 [docs/ledger-wallet-guide.md](docs/ledger-wallet-guide.md)

Soroban contracts overlay guide (`--with-contracts`):  
🔗 [docs/soroban-contracts-overlay-guide.md](docs/soroban-contracts-overlay-guide.md)

PWA option guide (`--with-pwa`: manifest, icons, offline shell, service worker):  
🔗 [docs/pwa-guide.md](docs/pwa-guide.md)

Adding an app to an existing monorepo (npm/yarn/pnpm workspaces, Turborepo):  
🔗 [docs/monorepo-workspaces.md](docs/monorepo-workspaces.md)

Anchor discovery & KYC fields (SEP-1 / SEP-6 / SEP-9 / SEP-38):  
🔗 [docs/anchor-discovery-and-kyc.md](docs/anchor-discovery-and-kyc.md)

Issuing assets — the stellar.toml template, its CORS headers, and doctor validation:  
🔗 [docs/stellar-toml.md](docs/stellar-toml.md)

Web authentication & payment request URIs (SEP-7 / SEP-10 server route / SEP-45):  
🔗 [docs/web-auth-and-payments.md](docs/web-auth-and-payments.md)

Doctor diagnostic & troubleshooting guide:  
🔗 [docs/troubleshooting.md](docs/troubleshooting.md)

Testing guide for generated apps (Storybook interaction tests, and adding Jest/Vitest if you need it):  
🔗 [docs/testing-guide.md](docs/testing-guide.md)

Shell completions for bash, zsh, fish, and PowerShell (tab completion for commands, options, and arguments):  
🔗 [docs/shell-completions.md](docs/shell-completions.md)
Horizon rate limiter configuration and tuning:  
🔗 [docs/horizon-rate-limiter-guide.md](docs/horizon-rate-limiter-guide.md)

Cookbook: worked recipes for payments, claimable balances, liquidity pools and Soroban contracts:  
🔗 [docs/cookbook/README.md](docs/cookbook/README.md)

Cookbook: creating and claiming claimable balances with predicates:  
🔗 [docs/cookbook/claimable-balances.md](docs/cookbook/claimable-balances.md)

Cookbook: deploying and upgrading a Soroban contract end-to-end:  
🔗 [docs/cookbook/contract-deploy-and-upgrade.md](docs/cookbook/contract-deploy-and-upgrade.md)

Cookbook: depositing into and withdrawing from liquidity pools:  
🔗 [docs/cookbook/liquidity-pools.md](docs/cookbook/liquidity-pools.md)

Cookbook index & path payments (`usePathPayment` strict-send/receive + slippage):  
🔗 [docs/cookbook/README.md](docs/cookbook/README.md) · [docs/cookbook/usePathPayment.md](docs/cookbook/usePathPayment.md)

---

## 🚀 Backend & Stellar Wave Routes

The Nextellar backend API and Stellar Wave contributor routes have been moved to a separate repository for clearer project governance and independent maintenance:

🔗 **[nextellarlabs/nextellar-backend](https://github.com/nextellarlabs/nextellar-backend)**

This repo contains:
- Express API server with authentication, payments, orders, and middleware
- ~150 route files from the Stellar Wave contributor program
- Full test suites and documentation

---

## 🤝 Contributing

We welcome your help! Please read [CONTRIBUTING.md](./CONTRIBUTING.md) for:

- Issue & PR workflow
- Branch naming conventions
- Testing & linting guidelines

---

## 📜 License

MIT © 2025 [Nextellar Labs](https://github.com/nextellarlabs)
