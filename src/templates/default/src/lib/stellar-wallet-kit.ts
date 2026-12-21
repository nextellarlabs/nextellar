import {
  StellarWalletsKit,
  FREIGHTER_ID,
  FreighterModule,
  AlbedoModule,
  LobstrModule,
  xBullModule,
  HanaModule,
  WalletNetwork,
  type ISupportedWallet,
} from '@creit.tech/stellar-wallets-kit';
import { LedgerWalletModule } from './wallets/ledger-module';
import { createWalletConnectModule } from './wallets/walletconnect-module';

// Placeholder for injected wallets. During scaffold-time this token is replaced
// with an array literal.
const INJECTED_WALLETS: string[] = {{WALLETS}};

const SSR_KIT_ERROR =
  'StellarWalletsKit can only be used in a browser environment (window is undefined).';

function createSsrStub(): StellarWalletsKit {
  return new Proxy({} as StellarWalletsKit, {
    get(_target, prop) {
      if (prop === 'then' || typeof prop === 'symbol') return undefined;
      return () => {
        throw new Error(`${SSR_KIT_ERROR} Cannot invoke "${String(prop)}" during SSR.`);
      };
    },
  });
}

let kitInstance: StellarWalletsKit | null = null;
let currentNetwork: WalletNetwork | null = null;

export const getKit = (network?: WalletNetwork): StellarWalletsKit => {
  if (typeof window === 'undefined') {
    return createSsrStub();
  }

  // Re-initialize if network has changed
  if (kitInstance && network && network !== currentNetwork) {
    kitInstance = null;
  }

  if (!kitInstance) {
    // Dynamic module loading based on INJECTED_WALLETS
    // or fallback to defaults if placeholder not replaced
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const modules: any[] = [];
    const walletList = Array.isArray(INJECTED_WALLETS)
      ? INJECTED_WALLETS
      : ['freighter', 'albedo', 'lobstr']; // Default fallback

    if (walletList.includes('freighter')) modules.push(new FreighterModule());
    if (walletList.includes('albedo')) modules.push(new AlbedoModule());
    if (walletList.includes('lobstr')) modules.push(new LobstrModule());
    if (walletList.includes('xbull')) modules.push(new xBullModule());
    if (walletList.includes('hana')) modules.push(new HanaModule());

    // Determine network: priority to passed param, then injected placeholder, then default to TESTNET
    const targetNetwork =
      network ||
      (('{{NETWORK}}' as string) === 'PUBLIC' ? WalletNetwork.PUBLIC : WalletNetwork.TESTNET);
    currentNetwork = targetNetwork;

    // Hardware wallet (WebUSB). See docs/custom-wallet-adapter-guide.md.
    if (walletList.includes('ledger')) {
      modules.push(
        new LedgerWalletModule({
          network: {
            network: targetNetwork === WalletNetwork.PUBLIC ? 'PUBLIC' : 'TESTNET',
            networkPassphrase: targetNetwork,
          },
        })
      );
    }

    // WalletConnect only appears once NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is set.
    // Env vars are listed one by one so Next.js can inline them in the browser bundle.
    if (walletList.includes('walletconnect')) {
      const walletConnect = createWalletConnectModule(
        {
          NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID,
          NEXT_PUBLIC_WALLETCONNECT_APP_URL: process.env.NEXT_PUBLIC_WALLETCONNECT_APP_URL,
          NEXT_PUBLIC_WALLETCONNECT_ICON: process.env.NEXT_PUBLIC_WALLETCONNECT_ICON,
          NEXT_PUBLIC_APP_NAME: process.env.NEXT_PUBLIC_APP_NAME,
        },
        targetNetwork
      );
      if (walletConnect) modules.push(walletConnect);
    }

    kitInstance = new StellarWalletsKit({
      // Build for the resolved network (#797, #1411): previously this re-read
      // the scaffold-time placeholder, so a re-created kit still targeted the
      // original network after a switch.
      network: targetNetwork,
      selectedWalletId: FREIGHTER_ID,
      modules:
        modules.length > 0
          ? modules
          : [new FreighterModule(), new AlbedoModule(), new LobstrModule()],
    });
  }

  return kitInstance;
};

// Export as function to ensure lazy evaluation
export const kit = (network?: WalletNetwork) => getKit(network);

/** The network the current kit instance was built for (`null` before first browser use). */
export const getKitNetwork = (): WalletNetwork | null => currentNetwork;

// Re-exported so callers (e.g. WalletProvider) can read the enum's runtime
// value off this already dynamically-imported module instead of importing
// `@creit.tech/stellar-wallets-kit` directly at module scope.
export { WalletNetwork, type ISupportedWallet };

export interface SignTransactionProps {
  unsignedTransaction: string;
  address: string;
  network?: WalletNetwork;
  networkPassphrase?: string;
}

export const signTransaction = async ({
  unsignedTransaction,
  address,
  network,
  networkPassphrase,
}: SignTransactionProps): Promise<string> => {
  const activeKit = getKit(network);
  const resolvedPassphrase = networkPassphrase ?? network ?? currentNetwork ?? undefined;
  const { signedTxXdr } = await activeKit.signTransaction(unsignedTransaction, {
    address,
    ...(resolvedPassphrase ? { networkPassphrase: resolvedPassphrase } : {}),
  });

  return signedTxXdr;
};

export interface SignAuthEntryProps {
  authEntry: string;
  address: string;
  network?: WalletNetwork;
  networkPassphrase?: string;
}

export const signAuthEntry = async ({
  authEntry,
  address,
  network,
  networkPassphrase,
}: SignAuthEntryProps): Promise<string> => {
  const activeKit = getKit(network);
  const resolvedPassphrase = networkPassphrase ?? network ?? currentNetwork ?? undefined;
  const { signedAuthEntry } = await activeKit.signAuthEntry(authEntry, {
    address,
    ...(resolvedPassphrase ? { networkPassphrase: resolvedPassphrase } : {}),
  });

  return signedAuthEntry;
};
