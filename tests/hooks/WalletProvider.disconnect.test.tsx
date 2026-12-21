/**
 * @jest-environment jsdom
 *
 * WalletProvider disconnect cleanup on rejection (#1410).
 */
import { jest } from "@jest/globals";
import { renderHook, act, waitFor } from "@testing-library/react";
import { ReactNode } from "react";

const mockStorage = new Map<string, string>();
const mockDisconnect = jest.fn<() => Promise<void>>();
const mockGetAddress = jest.fn<() => Promise<{ address: string }>>();
const mockSetWallet = jest.fn();
const mockOpenModal = jest.fn();
const mockGetNetwork = jest.fn<() => Promise<{ networkPassphrase: string }>>();

const kitImpl = () => ({
  openModal: mockOpenModal,
  setWallet: mockSetWallet,
  getAddress: mockGetAddress,
  getNetwork: mockGetNetwork,
  disconnect: mockDisconnect,
  signTransaction: jest.fn(),
});

await jest.unstable_mockModule(
  "../../src/templates/default/src/lib/stellar-wallet-kit",
  () => ({
    kit: jest.fn(kitImpl),
    WalletNetwork: {
      PUBLIC: "Public Global Stellar Network ; September 2015",
      TESTNET: "Test SDF Network ; September 2015",
    },
  }),
);

await jest.unstable_mockModule(
  "../../src/templates/default/src/lib/storage",
  () => ({
    storage: {
      get: (key: string) => mockStorage.get(key) ?? null,
      set: (key: string, value: string) => mockStorage.set(key, value),
      remove: (key: string) => mockStorage.delete(key),
    },
  }),
);

await jest.unstable_mockModule(
  "../../src/templates/js-template/src/lib/stellar-wallet-kit",
  () => ({
    kit: jest.fn(kitImpl),
    WalletNetwork: {
      PUBLIC: "Public Global Stellar Network ; September 2015",
      TESTNET: "Test SDF Network ; September 2015",
    },
  }),
);

await jest.unstable_mockModule(
  "../../src/templates/js-template/src/lib/storage.js",
  () => ({
    storage: {
      get: (key: string) => mockStorage.get(key) ?? null,
      set: (key: string, value: string) => mockStorage.set(key, value),
      remove: (key: string) => mockStorage.delete(key),
    },
  }),
);

await jest.unstable_mockModule("@creit.tech/stellar-wallets-kit", () => ({
  WalletNetwork: {
    PUBLIC: "Public Global Stellar Network ; September 2015",
    TESTNET: "Test SDF Network ; September 2015",
  },
}));

await jest.unstable_mockModule("@stellar/stellar-sdk", () => ({
  Horizon: {
    Server: jest.fn(() => ({
      accounts: () => ({
        accountId: () => ({
          call: jest.fn(() =>
            Promise.resolve({
              balances: [{ balance: "42", asset_type: "native" }],
            }),
          ),
        }),
      }),
      loadAccount: jest.fn(),
      submitTransaction: jest.fn(),
    })),
  },
  TransactionBuilder: jest.fn(),
  Operation: { payment: jest.fn() },
  Networks: {
    PUBLIC: "Public Global Stellar Network ; September 2015",
    TESTNET: "Test SDF Network ; September 2015",
  },
  Asset: jest.fn(),
  Memo: { text: jest.fn() },
  BASE_FEE: "100",
}));

const { WalletProvider: DefaultWalletProvider, useWallet: useDefaultWallet } =
  await import("../../src/templates/default/src/contexts/WalletProvider.tsx");
const { WalletProvider: JsWalletProvider, useWallet: useJsWallet } =
  await import("../../src/templates/js-template/src/contexts/WalletProvider.jsx");

const TEST_ADDRESS = "GDISCONNECT1234567890TESTADDRESS";
const ACCOUNTS_KEY = "stellar_wallet_accounts:testnet:freighter";
const INDEX_KEY = "stellar_wallet_current_account_index:testnet:freighter";

function seedConnectedSession() {
  mockStorage.set("stellar_wallet_connected", "true");
  mockStorage.set("stellar_wallet_id", "freighter");
  mockStorage.set("stellar_wallet_address", TEST_ADDRESS);
  mockStorage.set("stellar_wallet_name", "Freighter");
  mockStorage.set(
    ACCOUNTS_KEY,
    JSON.stringify([{ address: TEST_ADDRESS, displayName: "Freighter" }]),
  );
  mockStorage.set(INDEX_KEY, "0");
}

describe("WalletProvider disconnect cleanup (#1410)", () => {
  beforeEach(() => {
    mockStorage.clear();
    jest.clearAllMocks();
    mockGetAddress.mockResolvedValue({ address: TEST_ADDRESS });
    mockGetNetwork.mockResolvedValue({
      networkPassphrase: "Test SDF Network ; September 2015",
    });
    mockDisconnect.mockResolvedValue(undefined);
  });

  describe("default template WalletProvider.tsx", () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <DefaultWalletProvider>{children}</DefaultWalletProvider>
    );

    it("clears connection state and storage on successful disconnect", async () => {
      seedConnectedSession();
      const { result } = renderHook(() => useDefaultWallet(), { wrapper });

      await waitFor(() => {
        expect(result.current.connected).toBe(true);
      });

      await act(async () => {
        await result.current.disconnect();
      });

      expect(result.current.connected).toBe(false);
      expect(result.current.publicKey).toBeUndefined();
      expect(result.current.walletName).toBeUndefined();
      expect(result.current.balances).toEqual([]);
      expect(result.current.accounts).toEqual([]);
      expect(result.current.currentAccountIndex).toBe(0);
      expect(result.current.walletNetworkPassphrase).toBeUndefined();
      expect(result.current.error).toBeNull();
      expect(mockStorage.has("stellar_wallet_connected")).toBe(false);
      expect(mockStorage.has("stellar_wallet_id")).toBe(false);
      expect(mockStorage.has("stellar_wallet_address")).toBe(false);
      expect(mockStorage.has("stellar_wallet_name")).toBe(false);
      expect(mockStorage.has(ACCOUNTS_KEY)).toBe(false);
      expect(mockStorage.has(INDEX_KEY)).toBe(false);
    });

    it("clears state and storage and records error when kit().disconnect() rejects", async () => {
      const consoleSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      seedConnectedSession();
      mockDisconnect.mockRejectedValueOnce(
        new Error("Wallet extension disconnected"),
      );

      const { result } = renderHook(() => useDefaultWallet(), { wrapper });

      await waitFor(() => {
        expect(result.current.connected).toBe(true);
        expect(result.current.publicKey).toBe(TEST_ADDRESS);
      });

      await act(async () => {
        await result.current.disconnect();
      });

      expect(result.current.connected).toBe(false);
      expect(result.current.publicKey).toBeUndefined();
      expect(result.current.walletName).toBeUndefined();
      expect(result.current.balances).toEqual([]);
      expect(result.current.accounts).toEqual([]);
      expect(result.current.currentAccountIndex).toBe(0);
      expect(result.current.walletNetworkPassphrase).toBeUndefined();
      expect(result.current.error).toBe("Wallet extension disconnected");
      expect(mockStorage.has("stellar_wallet_connected")).toBe(false);
      expect(mockStorage.has("stellar_wallet_id")).toBe(false);
      expect(mockStorage.has("stellar_wallet_address")).toBe(false);
      expect(mockStorage.has("stellar_wallet_name")).toBe(false);
      expect(mockStorage.has(ACCOUNTS_KEY)).toBe(false);
      expect(mockStorage.has(INDEX_KEY)).toBe(false);
      expect(consoleSpy).toHaveBeenCalledWith(
        "Failed to disconnect wallet:",
        expect.any(Error),
      );
      consoleSpy.mockRestore();
    });
  });

  describe("js-template WalletProvider.jsx", () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <JsWalletProvider>{children}</JsWalletProvider>
    );

    it("clears connection state and storage on successful disconnect", async () => {
      seedConnectedSession();
      const { result } = renderHook(() => useJsWallet(), { wrapper });

      await waitFor(() => {
        expect(result.current.connected).toBe(true);
      });

      await act(async () => {
        await result.current.disconnect();
      });

      expect(result.current.connected).toBe(false);
      expect(result.current.publicKey).toBeUndefined();
      expect(result.current.walletName).toBeUndefined();
      expect(result.current.balances).toEqual([]);
      expect(result.current.error).toBeNull();
      expect(mockStorage.has("stellar_wallet_connected")).toBe(false);
      expect(mockStorage.has("stellar_wallet_id")).toBe(false);
      expect(mockStorage.has("stellar_wallet_address")).toBe(false);
      expect(mockStorage.has("stellar_wallet_name")).toBe(false);
    });

    it("clears state and storage and records error when kit().disconnect() rejects", async () => {
      const consoleSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      seedConnectedSession();
      mockDisconnect.mockRejectedValueOnce(new Error("Bridge closed"));

      const { result } = renderHook(() => useJsWallet(), { wrapper });

      await waitFor(() => {
        expect(result.current.connected).toBe(true);
        expect(result.current.publicKey).toBe(TEST_ADDRESS);
      });

      await act(async () => {
        await result.current.disconnect();
      });

      expect(result.current.connected).toBe(false);
      expect(result.current.publicKey).toBeUndefined();
      expect(result.current.walletName).toBeUndefined();
      expect(result.current.balances).toEqual([]);
      expect(result.current.error).toBe("Bridge closed");
      expect(mockStorage.has("stellar_wallet_connected")).toBe(false);
      expect(mockStorage.has("stellar_wallet_id")).toBe(false);
      expect(mockStorage.has("stellar_wallet_address")).toBe(false);
      expect(mockStorage.has("stellar_wallet_name")).toBe(false);
      expect(consoleSpy).toHaveBeenCalledWith(
        "Failed to disconnect wallet:",
        expect.any(Error),
      );
      consoleSpy.mockRestore();
    });
  });
});
