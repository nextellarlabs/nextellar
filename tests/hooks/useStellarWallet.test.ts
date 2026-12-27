/**
 * @jest-environment jsdom
 */
import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderHook, act } from "@testing-library/react";
import { jest } from "@jest/globals";
import * as StellarSDK from "@stellar/stellar-sdk";
import { USDC_ISSUER as WALLET_ADDRESS } from "../helpers/fixtures";

const SDK = ((StellarSDK as unknown as { default?: unknown }).default ||
  StellarSDK) as typeof StellarSDK;

const mockGetAddress = jest.fn<() => Promise<{ address: string }>>();
const mockSetWallet = jest.fn();
const mockOpenModal = jest.fn();
const mockDisconnect = jest.fn<() => Promise<void>>();
const mockGetNetwork = jest.fn<() => Promise<{ networkPassphrase: string }>>();
const mockGetSupportedWallets =
  jest.fn<
    () => Promise<
      Array<{ id: string; name: string; icon: string; isAvailable: boolean }>
    >
  >();

await jest.unstable_mockModule(
  "../../src/templates/default/src/lib/stellar-wallet-kit.ts",
  async () => ({
    WalletNetwork: {
      TESTNET: "Test SDF Network ; September 2015",
      PUBLIC: "Public Global Stellar Network ; September 2015",
    },
    kit: () => ({
      setWallet: mockSetWallet,
      getAddress: mockGetAddress,
      openModal: mockOpenModal,
      disconnect: mockDisconnect,
      getNetwork: mockGetNetwork,
      getSupportedWallets: mockGetSupportedWallets,
    }),
    signTransaction: jest.fn(),
  }),
);

const store = new Map<string, string>();
await jest.unstable_mockModule(
  "../../src/templates/default/src/lib/storage.ts",
  async () => ({
    storage: {
      get: (key: string) => store.get(key) ?? null,
      set: (key: string, val: string) => store.set(key, val),
      remove: (key: string) => store.delete(key),
      clear: () => store.clear(),
    },
  }),
);

const WalletProviderModule =
  await import("../../src/templates/default/src/contexts/WalletProvider.tsx");
const { WalletProvider, useWallet } = WalletProviderModule;

// jest.config.mjs maps `../contexts/WalletProvider` to `src/mocks/wallet-contexts-mock.ts`.
// Forward that alias to the real WalletProvider module so useStellarWallet and useWallet
// share the exact same React context in this test suite.
await jest.unstable_mockModule(
  "../../src/mocks/wallet-contexts-mock.ts",
  () => WalletProviderModule,
);

const { useStellarWallet } =
  await import("../../src/templates/default/src/hooks/useStellarWallet.ts");

const wrapper = ({ children }: { children: React.ReactNode }) =>
  React.createElement(WalletProvider, null, children);

describe("useStellarWallet Hook", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    store.clear();

    mockGetAddress.mockResolvedValue({
      address: WALLET_ADDRESS,
    });
    mockDisconnect.mockResolvedValue(undefined);
    mockGetNetwork.mockResolvedValue({
      networkPassphrase: "Test SDF Network ; September 2015",
    });
    mockGetSupportedWallets.mockResolvedValue([
      {
        id: "freighter",
        name: "Freighter",
        icon: "freighter.svg",
        isAvailable: true,
      },
      {
        id: "albedo",
        name: "Albedo",
        icon: "albedo.svg",
        isAvailable: false,
      },
    ]);

    jest.spyOn(SDK.Horizon.Server.prototype, "accounts").mockImplementation(
      () =>
        ({
          accountId: () => ({
            call: jest.fn().mockResolvedValue({
              balances: [{ asset_type: "native", balance: "100.0000000" }],
            }),
          }),
        }) as any,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("connects directly when target walletId is supplied and loads balances", async () => {
    const { result } = renderHook(() => useStellarWallet(), { wrapper });

    await act(async () => {
      await result.current.connect("freighter");
    });

    expect(mockSetWallet).toHaveBeenCalledWith("freighter");
    expect(result.current.connected).toBe(true);
    expect(result.current.walletName).toBe("Freighter");
    expect(result.current.publicKey).toBe(WALLET_ADDRESS);
    expect(result.current.balances).toEqual([
      { asset_type: "native", balance: "100.0000000" },
    ]);
    expect(typeof result.current.sendPayment).toBe("function");
  });

  it("shares state between useStellarWallet and useWallet", async () => {
    const { result } = renderHook(
      () => ({
        stellar: useStellarWallet(),
        wallet: useWallet(),
      }),
      { wrapper },
    );

    expect(result.current.stellar.connected).toBe(false);
    expect(result.current.wallet.connected).toBe(false);

    // Connect via useStellarWallet -> useWallet reflects the same state
    await act(async () => {
      await result.current.stellar.connect("freighter");
    });

    expect(result.current.wallet.connected).toBe(true);
    expect(result.current.wallet.publicKey).toBe(WALLET_ADDRESS);
    expect(result.current.wallet.walletName).toBe("Freighter");
    expect(result.current.stellar.connected).toBe(true);
    expect(result.current.stellar.publicKey).toBe(WALLET_ADDRESS);
    expect(result.current.stellar.balances).toEqual(
      result.current.wallet.balances,
    );

    // Disconnect via useWallet -> useStellarWallet reflects disconnected state
    await act(async () => {
      await result.current.wallet.disconnect();
    });

    expect(result.current.stellar.connected).toBe(false);
    expect(result.current.stellar.publicKey).toBeUndefined();
    expect(result.current.stellar.walletName).toBeUndefined();
    expect(result.current.stellar.balances).toEqual([]);
    expect(result.current.stellar.sendPayment).toBeUndefined();
  });

  it("throws when used outside WalletProvider", () => {
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});

    expect(() => renderHook(() => useStellarWallet())).toThrow(
      "useWallet must be used within a WalletProvider",
    );

    consoleErrorSpy.mockRestore();
  });

  it("propagates connection failure for unavailable wallet without corrupting state", async () => {
    const consoleErrorSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const { result } = renderHook(
      () => ({
        stellar: useStellarWallet(),
        wallet: useWallet(),
      }),
      { wrapper },
    );

    await expect(
      act(async () => {
        await result.current.stellar.connect("albedo");
      }),
    ).rejects.toThrow("Albedo is not installed.");

    expect(result.current.stellar.connected).toBe(false);
    expect(result.current.wallet.connected).toBe(false);
    expect(result.current.stellar.publicKey).toBeUndefined();

    consoleErrorSpy.mockRestore();
  });

  it("keeps storage key ownership in WalletProvider and removes unused secret option", () => {
    const source = readFileSync(
      join(
        process.cwd(),
        "src",
        "templates",
        "default",
        "src",
        "hooks",
        "useStellarWallet.ts",
      ),
      "utf8",
    );

    expect(source).not.toMatch(/stellar_wallet_/);
    expect(source).not.toMatch(/from\s+['"]\.\.\/lib\/storage['"]/);
    expect(source).not.toMatch(/new\s+Server\(/);
    expect(source).toMatch(/Omit<WalletPaymentOptions,\s*['"]secret['"]>/);
  });
});
