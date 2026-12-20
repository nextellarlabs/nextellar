/**
 * Feature registry for nextellar add.
 * Each feature lists relative paths from the default template (src/...) and optional npm deps.
 * Dependencies are other feature keys that must be added first.
 */

export type FeatureKind = "hook" | "component";

export interface FeatureDef {
  id: string;
  description: string;
  /** Relative paths under template src (e.g. "contexts/WalletProvider.tsx") */
  files: string[];
  /** Other feature ids that must be installed first */
  dependsOn: string[];
  /** npm packages to ensure installed (e.g. @stellar/stellar-sdk) */
  npmDependencies: string[];
  /** How the feature is grouped in `nextellar add --list` (default: "hook") */
  kind?: FeatureKind;
}

/** Imported by the default template's Horizon hooks. */
/** Files hooks import that do not themselves identify a feature. */
export const SUPPORT_FILES = [
  "lib/horizon-errors.ts",
  "lib/stellarResultCodes.ts",
  "lib/horizonProxy.ts",
  "contexts/NetworkStatusContext.ts",
];

export const HORIZON_ERROR_LIBS = [
  "lib/horizon-errors.ts",
  "lib/stellarResultCodes.ts",
  "lib/horizonProxy.ts",
];

const FEATURES: Record<string, FeatureDef> = {
  wallet: {
    id: "wallet",
    description:
      "Wallet connection: WalletProvider, WalletConnectButton, stellar-wallet-kit, useStellarWallet",
    files: [
      "contexts/WalletProvider.tsx",
      "components/WalletConnectButton.tsx",
      "lib/stellar-wallet-kit.ts",
      "hooks/useStellarWallet.ts",
      "lib/memo.ts",
      ...HORIZON_ERROR_LIBS,
    ],
    dependsOn: [],
    npmDependencies: [
      "@stellar/stellar-sdk",
      "@creit.tech/stellar-wallets-kit",
    ],
  },
  balances: {
    id: "balances",
    description: "Account balances: useStellarBalances hook",
    files: [
      "contexts/NetworkStatusContext.ts",
      "hooks/useStellarBalances.ts",
      ...HORIZON_ERROR_LIBS,
    ],
    dependsOn: ["wallet"],
    npmDependencies: ["@stellar/stellar-sdk"],
  },
  "account-details": {
    id: "account-details",
    description: "Account details: useStellarAccount hook",
    files: ["hooks/useStellarAccount.ts"],
    dependsOn: ["wallet"],
    npmDependencies: ["@stellar/stellar-sdk"],
  },
  payments: {
    id: "payments",
    description: "Send payments: useStellarPayment hook",
    files: ["hooks/useStellarPayment.ts", ...HORIZON_ERROR_LIBS],
    dependsOn: ["wallet"],
    npmDependencies: ["@stellar/stellar-sdk"],
  },
  history: {
    id: "history",
    description: "Transaction history: useTransactionHistory hook",
    files: ["hooks/useTransactionHistory.ts", ...HORIZON_ERROR_LIBS],
    dependsOn: [],
    npmDependencies: ["@stellar/stellar-sdk"],
  },
  trustlines: {
    id: "trustlines",
    description: "Trust lines: useTrustlines hook",
    files: ["hooks/useTrustlines.ts", ...HORIZON_ERROR_LIBS],
    dependsOn: ["wallet"],
    npmDependencies: ["@stellar/stellar-sdk"],
  },
  defi: {
    id: "defi",
    description: "DEX / order book: useOfferBook and useTrustlines",
    files: [
      "contexts/NetworkStatusContext.ts",
      "hooks/useOfferBook.ts",
      "hooks/useTrustlines.ts",
      ...HORIZON_ERROR_LIBS,
    ],
    dependsOn: ["wallet"],
    npmDependencies: ["@stellar/stellar-sdk"],
  },
  contracts: {
    id: "contracts",
    description: "Soroban contracts: useSorobanContract, useSorobanEvents, useContractStorage",
    files: [
      "contexts/NetworkStatusContext.ts",
      "hooks/useSorobanContract.ts",
      "hooks/useSorobanEvents.ts",
      "hooks/useContractStorage.ts",
    ],
    dependsOn: ["wallet"],
    npmDependencies: ["@stellar/stellar-sdk"],
  },
  "contract-event-history": {
    id: "contract-event-history",
    description:
      "Historical Soroban contract events with pagination: useContractEventHistory hook",
    files: ["hooks/useContractEventHistory.ts"],
    dependsOn: ["contracts"],
    npmDependencies: ["@stellar/stellar-sdk"],
  },
  multisig: {
    id: "multisig",
    description:
      "Multisig transaction builder: useMultisigTransaction hook (collect co-signer signatures until an account's signing threshold is met)",
    // useMultisigTransaction imports lib/multisig.ts directly, which no
    // other feature ships, so it must be bundled here rather than left to
    // a dependsOn.
    files: ["hooks/useMultisigTransaction.ts", "lib/multisig.ts"],
    dependsOn: ["wallet"],
    npmDependencies: ["@stellar/stellar-sdk"],
  },
  "ledger-wallet": {
    id: "ledger-wallet",
    description:
      "Ledger hardware wallet adapter for stellar-wallet-kit (lib/wallets/ledger-module.ts)",
    // lib/stellar-wallet-kit.ts (shipped by "wallet") imports this module
    // unconditionally, but "wallet"'s own files list predates the
    // wallets/ subdirectory and never copies it. A project scaffolded
    // from an older template, or one that added "wallet" before this
    // feature existed, is missing this file even though its code already
    // references it. This feature backfills exactly that file.
    files: ["lib/wallets/ledger-module.ts"],
    dependsOn: ["wallet"],
    npmDependencies: [
      "@stellar/stellar-sdk",
      "@creit.tech/stellar-wallets-kit",
    ],
  },
  walletconnect: {
    id: "walletconnect",
    description:
      "WalletConnect adapter for stellar-wallet-kit (lib/wallets/walletconnect-module.ts)",
    // Same backfill rationale as "ledger-wallet" above: stellar-wallet-kit.ts
    // already imports this module, "wallet" never ships it.
    files: ["lib/wallets/walletconnect-module.ts"],
    dependsOn: ["wallet"],
    npmDependencies: ["@creit.tech/stellar-wallets-kit"],
  },

  // UI components. Each one is addable on its own so a project can pull in a
  // single widget, and each depends on the hook feature it imports from — that
  // is what guarantees the hooks land before the component that needs them.
  "network-switcher": {
    id: "network-switcher",
    description: "NetworkSwitcher component (testnet/mainnet toggle)",
    files: ["components/NetworkSwitcher.tsx"],
    dependsOn: ["wallet"],
    npmDependencies: [],
    kind: "component",
  },
  "balance-display": {
    id: "balance-display",
    description: "BalanceDisplay component (renders useStellarBalances)",
    files: ["components/BalanceDisplay.tsx"],
    dependsOn: ["balances"],
    npmDependencies: [],
    kind: "component",
  },
  "send-form": {
    id: "send-form",
    description:
      "SendForm component (renders useStellarPayment; memo types and SEP-2 federation addresses)",
    files: [
      "lib/memo.ts",
      "lib/sep1.ts",
      "lib/sep2.ts",
      "hooks/useFederationLookup.ts",
      "components/SendForm.tsx",
    ],
    dependsOn: ["payments"],
    npmDependencies: [],
    kind: "component",
  },
  "receive-form": {
    id: "receive-form",
    description:
      "ReceiveForm component (QR code + address display for incoming payments)",
    // QR codes are rendered by the dependency-free lib/qr.ts (#662).
    files: ["lib/sep7.ts", "lib/qr.ts", "components/ReceiveForm.tsx"],
    dependsOn: ["wallet"],
    npmDependencies: [],
    kind: "component",
  },
  "transaction-list": {
    id: "transaction-list",
    description: "TransactionList component (renders useTransactionHistory)",
    files: ["components/TransactionList.tsx"],
    dependsOn: ["wallet", "history"],
    npmDependencies: [],
    kind: "component",
  },
  "network-mismatch-banner": {
    id: "network-mismatch-banner",
    description:
      "NetworkMismatchBanner component (warns when the connected wallet's network differs from the app's configured network)",
    files: ["components/NetworkMismatchBanner.tsx"],
    dependsOn: ["wallet"],
    npmDependencies: [],
    kind: "component",
  },
  "sep24-interactive": {
    id: "sep24-interactive",
    description:
      "SEP-24 interactive deposit/withdrawal: Sep24InteractiveFrame component + useSep24Interactive hook",
    // Both the hook and the component import lib/sep24.ts directly, and
    // sep24.ts itself imports lib/sep1.ts (for fetchStellarToml) — neither
    // is shipped by any other feature, so both are bundled here.
    files: [
      "hooks/useSep24Interactive.ts",
      "components/Sep24InteractiveFrame.tsx",
      "lib/sep24.ts",
      "lib/sep1.ts",
    ],
    dependsOn: ["wallet"],
    npmDependencies: ["@stellar/stellar-sdk"],
    kind: "component",
  },
  "sep10-auth": {
    id: "sep10-auth",
    description:
      "SEP-10 web authentication: useSep10Auth hook (challenge, verification, wallet signing, cached JWT)",
    // The hook imports lib/sep10.ts (protocol steps) and lib/storage.ts (JWT
    // cache). The wallet feature doesn't list storage.ts, so it ships here too.
    files: ["hooks/useSep10Auth.ts", "lib/sep10.ts", "lib/storage.ts"],
    dependsOn: ["wallet"],
    npmDependencies: ["@stellar/stellar-sdk"],
    kind: "hook",
  },
  "contract-call": {
    id: "contract-call",
    description:
      "ContractCallForm + ContractCallPreview components (build, simulate, and submit a Soroban contract call)",
    // ContractCallForm imports contract-spec.ts directly (not shipped by the
    // "contracts" feature, which only covers the two hooks), plus the
    // ContractCallPreview it renders. useSorobanContract/useSorobanEvents
    // come from the "contracts" dependency below.
    files: [
      "lib/contract-spec.ts",
      "components/ContractCallPreview.tsx",
      "components/ContractCallForm.tsx",
    ],
    dependsOn: ["contracts"],
    npmDependencies: [],
    kind: "component",
  },
  components: {
    id: "components",
    description: "All Nextellar UI components and the hooks they render",
    // No files of its own: the umbrella exists so `nextellar add components`
    // pulls every component feature (and transitively their hooks) at once.
    files: [],
    dependsOn: [
      "wallet",
      "network-switcher",
      "network-mismatch-banner",
      "balance-display",
      "send-form",
      "receive-form",
      "transaction-list",
      "contract-call",
    ],
    npmDependencies: [],
    kind: "component",
  },
};

/**
 * Returns all registered feature ids.
 */
export function getFeatureIds(): string[] {
  return Object.keys(FEATURES);
}

/**
 * Returns the feature definition for an id, or undefined.
 */
export function getFeature(id: string): FeatureDef | undefined {
  return FEATURES[id];
}

/**
 * Returns feature definitions for listing (id, description, kind).
 */
export function listFeatures(): {
  id: string;
  description: string;
  kind: FeatureKind;
}[] {
  return getFeatureIds().map((id) => {
    const f = FEATURES[id];
    return { id, description: f.description, kind: f.kind ?? "hook" };
  });
}

/**
 * Resolves a feature and its dependencies in install order (deps first).
 * No duplicates; order is valid for installation.
 */
export function resolveFeatureWithDeps(
  featureId: string,
  registry: Record<string, FeatureDef> = FEATURES,
): FeatureDef[] {
  const id = featureId.toLowerCase();
  const def = registry[id] ?? registry[featureId];
  if (!def) return [];

  const seen = new Set<string>();
  const visiting = new Set<string>();
  const ordered: FeatureDef[] = [];

  function visit(f: FeatureDef) {
    const nodeId = f.id.toLowerCase();
    if (seen.has(nodeId) || visiting.has(nodeId)) return;

    visiting.add(nodeId);

    for (const depId of f.dependsOn) {
      const depKey = depId.toLowerCase();
      const dep = registry[depKey] ?? registry[depId];
      if (dep) visit(dep);
    }

    visiting.delete(nodeId);

    if (!seen.has(nodeId)) {
      seen.add(nodeId);
      ordered.push(f);
    }
  }

  visit(def);
  return ordered;
}
