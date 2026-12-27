/**
 * @jest-environment jsdom
 *
 * WalletProvider useMemo / useCallback memoization tests (#1415)
 *
 * Verifies that:
 * 1. walletValue and configValue are stable objects — the same reference is
 *    returned across renders when no relevant state changed.
 * 2. The WalletBalancesContext starts as an empty array and can be consumed
 *    independently of WalletContext.
 * 3. The public useWallet() shape is unchanged.
 * 4. Stable callbacks: connect/disconnect/switchNetwork do not change
 *    reference when unrelated state changes.
 *
 * Lives in tests/hooks/ (two ../ segments) so the moduleNameMapper that
 * rewrites single-segment ../contexts imports to the mock doesn't fire here.
 */
import { jest } from "@jest/globals";
import { renderHook, act } from "@testing-library/react";
import React from "react";
import type { ReactNode } from "react";

// ── Mocks ────────────────────────────────────────────────────────────────────

const mockStorage = new Map<string, string>();
await jest.unstable_mockModule(
  "../../src/templates/default/src/lib/storage",
  () => ({
    storage: {
      get: (key: string) => mockStorage.get(key) ?? null,
      set: (key: string, value: string) => {
        mockStorage.set(key, value);
      },
      remove: (key: string) => {
        mockStorage.delete(key);
      },
      get persistent() {
        return false;
      },
    },
    storagePersistent: false,
  }),
);

await jest.unstable_mockModule("@stellar/stellar-sdk", () => ({
  Horizon: {
    Server: jest.fn(() => ({
      accounts: () => ({
        accountId: () => ({
          call: jest.fn(() =>
            Promise.resolve({
              balances: [{ balance: "100", asset_type: "native" }],
            }),
          ),
        }),
      }),
      loadAccount: jest.fn(() => Promise.resolve({})),
      submitTransaction: jest.fn(() => Promise.resolve({})),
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

await jest.unstable_mockModule(
  "../../src/templates/default/src/lib/stellar-wallet-kit",
  () => ({
    kit: jest.fn(() => ({
      openModal: jest.fn(
        async (opts: {
          onWalletSelected: (o: { id: string; name: string }) => Promise<void>;
        }) => {
          await opts.onWalletSelected({ id: "freighter", name: "Freighter" });
        },
      ),
      setWallet: jest.fn(),
      getAddress: jest.fn(() => Promise.resolve({ address: "GTEST123" })),
      getNetwork: jest.fn(() =>
        Promise.resolve({
          networkPassphrase: "Test SDF Network ; September 2015",
        }),
      ),
      disconnect: jest.fn(() => Promise.resolve()),
      getSupportedWallets: jest.fn(() => Promise.resolve([])),
    })),
    WalletNetwork: { PUBLIC: "PUBLIC", TESTNET: "TESTNET" },
  }),
);

const { WalletProvider, useWallet, useWalletConfig, useWalletBalances } =
  await import("../../src/templates/default/src/contexts/WalletProvider");

// ── Wrapper ──────────────────────────────────────────────────────────────────

function Wrapper({ children }: { children: ReactNode }) {
  return React.createElement(WalletProvider, null, children);
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("WalletProvider memoization (#1415)", () => {
  beforeEach(() => {
    mockStorage.clear();
    jest.clearAllMocks();
  });

  it("useWallet() is accessible and has the correct shape", () => {
    const { result } = renderHook(() => useWallet(), { wrapper: Wrapper });

    expect(result.current).not.toBeNull();
    expect(result.current).toHaveProperty("connected");
    expect(result.current).toHaveProperty("balances");
    expect(result.current).toHaveProperty("accounts");
    expect(result.current).toHaveProperty("currentAccountIndex");
    expect(result.current).toHaveProperty("connect");
    expect(result.current).toHaveProperty("disconnect");
    expect(result.current).toHaveProperty("refreshBalances");
    expect(result.current).toHaveProperty("switchAccount");
    expect(result.current).toHaveProperty("networkMismatch");
  });

  it("useWallet() returns a stable object reference when no state changes", () => {
    const { result, rerender } = renderHook(() => useWallet(), {
      wrapper: Wrapper,
    });

    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  it("useWalletConfig() returns a stable object reference when no state changes", () => {
    const { result, rerender } = renderHook(() => useWalletConfig(), {
      wrapper: Wrapper,
    });

    const first = result.current;
    rerender();
    // useMemo means same reference when nothing changed.
    expect(result.current).toBe(first);
  });

  it("connect callback is stable across renders", () => {
    const { result, rerender } = renderHook(() => useWallet(), {
      wrapper: Wrapper,
    });

    const c1 = result.current.connect;
    rerender();
    expect(result.current.connect).toBe(c1);
  });

  it("disconnect callback is stable across renders", () => {
    const { result, rerender } = renderHook(() => useWallet(), {
      wrapper: Wrapper,
    });

    const d1 = result.current.disconnect;
    rerender();
    expect(result.current.disconnect).toBe(d1);
  });

  it("switchNetwork callback is stable across renders", () => {
    const { result, rerender } = renderHook(() => useWalletConfig(), {
      wrapper: Wrapper,
    });

    const fn1 = result.current?.switchNetwork;
    rerender();
    expect(result.current?.switchNetwork).toBe(fn1);
  });

  it("walletValue reference changes when connected state changes", async () => {
    const { result } = renderHook(() => useWallet(), { wrapper: Wrapper });

    const before = result.current;
    expect(before.connected).toBe(false);

    await act(async () => {
      await result.current.connect();
    });

    expect(result.current.connected).toBe(true);
    expect(result.current.publicKey).toBe("GTEST123");
    // Reference changed because connected and publicKey flipped.
    expect(result.current).not.toBe(before);
  });

  it("useWalletBalances() starts as an empty array", () => {
    const { result } = renderHook(() => useWalletBalances(), {
      wrapper: Wrapper,
    });
    expect(result.current).toEqual([]);
  });

  it("useWalletBalances() reflects balances after a successful connect", async () => {
    // Render both hooks inside the same provider tree via a combined hook.
    const { result } = renderHook(
      () => ({ wallet: useWallet(), balances: useWalletBalances() }),
      { wrapper: Wrapper },
    );

    expect(result.current.balances).toEqual([]);

    await act(async () => {
      await result.current.wallet.connect();
    });

    expect(result.current.balances).toEqual([
      { balance: "100", asset_type: "native" },
    ]);
  });
});
