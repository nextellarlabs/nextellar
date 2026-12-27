/**
 * @jest-environment jsdom
 *
 * WalletProvider connect() exponential backoff (#1070) & gesture-order (#1416)
 *
 * Verifies that:
 * - `connect()` opens the wallet modal immediately (synchronously once the
 *   kit module is loaded) without waiting on backoff delays first, preserving
 *   the browser's transient user activation (#1416).
 * - Exponential backoff (`1s → 3s → 9s → ...`, capped at 30s) applies only
 *   to the connection attempt (`setWallet` / `getAddress`) once a wallet is
 *   selected (or on direct `connect(walletId)` calls).
 * - Errors thrown inside `onWalletSelected` (including when `openModal`
 *   invokes it from a detached DOM event listener) are caught, logged, and
 *   counted toward backoff rather than escaping as unhandled rejections.
 * - A successful connection or an explicit `disconnect()` resets the counter
 *   so a fresh session is eager again.
 *
 * See the sibling WalletProvider.inactivityTimeout.test.tsx for why this
 * lives under tests/hooks/ (two `../` segments) rather than directly beside
 * WalletProvider's own __tests__ directory: jest.config.mjs's
 * moduleNameMapper rewrites any *single*-`../`-relative import of
 * `../contexts` / `../contexts/WalletProvider` to the component-test mock
 * in src/mocks/wallet-contexts-mock.ts, which would hijack WalletProvider's
 * own self-reference. Importing from two directories up resolves to the
 * real module instead.
 */
import { jest } from "@jest/globals";
import { renderHook, act } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  useFakeHookTimers,
  useRealHookTimers,
  flush,
  advanceAndFlush,
} from "../helpers/fake-timers.js";

// ── Mocks ───────────────────────────────────────────────────────────────────

const TEST_ADDRESS = "GTEST1234567890";

type WalletSelectOption = { id: string; name: string };
type OpenModalOpts = {
  onWalletSelected: (option: WalletSelectOption) => Promise<void> | void;
};

let openModalImpl: (opts: OpenModalOpts) => Promise<void>;
let setWalletImpl: (id: string) => void;
let getAddressImpl: () => Promise<{ address: string }>;

const openModalMock = jest.fn((opts: OpenModalOpts) => openModalImpl(opts));
const setWalletMock = jest.fn((id: string) => setWalletImpl(id));
const getAddressMock = jest.fn(() => getAddressImpl());
const getSupportedWalletsMock = jest.fn(async () => [
  {
    id: "freighter",
    name: "Freighter",
    icon: "https://example.test/freighter.png",
    isAvailable: true,
    url: "https://freighter.app",
    type: "HOT_WALLET",
  },
]);

await jest.unstable_mockModule(
  "../../src/templates/default/src/lib/stellar-wallet-kit",
  () => ({
    kit: jest.fn(() => ({
      openModal: openModalMock,
      setWallet: setWalletMock,
      getAddress: getAddressMock,
      getSupportedWallets: getSupportedWalletsMock,
      disconnect: jest.fn(() => Promise.resolve()),
      signTransaction: jest.fn(),
    })),
    WalletNetwork: { PUBLIC: "PUBLIC", TESTNET: "TESTNET" },
  }),
);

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
    },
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
  Networks: { PUBLIC: "PUBLIC", TESTNET: "TESTNET" },
  Asset: jest.fn(),
  Memo: { text: jest.fn() },
  BASE_FEE: "100",
}));

const { WalletProvider, useWallet } =
  await import("../../src/templates/default/src/contexts/WalletProvider");

// ── Helpers ─────────────────────────────────────────────────────────────────

function Wrapper({ children }: { children: ReactNode }) {
  return <WalletProvider>{children}</WalletProvider>;
}

/** Modal immediately selects Freighter and `getAddress` resolves. */
function succeed() {
  setWalletImpl = () => {};
  getAddressImpl = () => Promise.resolve({ address: TEST_ADDRESS });
  openModalImpl = async ({ onWalletSelected }) => {
    await onWalletSelected({ id: "freighter", name: "Freighter" });
  };
}

/** Modal selects Freighter and `getAddress` rejects inside `onWalletSelected`. */
function failInWalletSelection(message = "User rejected") {
  setWalletImpl = () => {};
  getAddressImpl = () => Promise.reject(new Error(message));
  openModalImpl = async ({ onWalletSelected }) => {
    await onWalletSelected({ id: "freighter", name: "Freighter" });
  };
}

/** `openModal` itself rejects before a wallet can be selected. */
function failInOpenModal(message = "Modal failed to open") {
  openModalImpl = async () => {
    throw new Error(message);
  };
}

/**
 * Simulates the real `@creit.tech/stellar-wallets-kit` `openModal` lifecycle:
 * `openModal` resolves immediately after mounting the modal, and invokes
 * `onWalletSelected` later from a fire-and-forget callback without awaiting
 * its return value.
 */
function setupDetachedModal() {
  let pendingSelect:
    ((option: WalletSelectOption) => Promise<void> | void) | null = null;
  openModalImpl = async ({ onWalletSelected }) => {
    pendingSelect = onWalletSelected;
  };
  return {
    selectWallet: (
      option: WalletSelectOption = { id: "freighter", name: "Freighter" },
    ) => {
      if (!pendingSelect) {
        throw new Error("Modal is not open");
      }
      const cb = pendingSelect;
      pendingSelect = null;
      // Intentionally ignore the returned Promise, matching the real kit's
      // DOM `wallet-selected` event listener.
      void cb(option);
    },
  };
}

/**
 * Kicks off `connect()` without awaiting it directly (so the caller can
 * advance fake timers while the backoff delay is pending), and returns a
 * settled-state promise plus a way to inspect whether/how it resolved.
 */
function startConnect(
  result: ReturnType<
    typeof renderHook<ReturnType<typeof useWallet>, unknown>
  >["result"],
  walletId?: string,
) {
  let status: "pending" | "resolved" | "rejected" = "pending";
  let rejection: unknown;
  const promise = result.current
    .connect(walletId)
    .then(() => {
      status = "resolved";
    })
    .catch((err: unknown) => {
      status = "rejected";
      rejection = err;
    });
  return {
    promise,
    getStatus: () => status,
    getRejection: () => rejection,
  };
}

describe("WalletProvider - connect() exponential backoff (#1070) & gesture preservation (#1416)", () => {
  let consoleErrorSpy: jest.SpiedFunction<typeof console.error>;

  beforeEach(() => {
    mockStorage.clear();
    jest.clearAllMocks();
    useFakeHookTimers();
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    succeed();
  });

  afterEach(() => {
    useRealHookTimers();
    consoleErrorSpy.mockRestore();
  });

  it("attempts the first connect immediately, with no backoff delay", async () => {
    succeed();
    const { result } = renderHook(() => useWallet(), { wrapper: Wrapper });

    const { promise, getStatus } = startConnect(result);
    await flush();

    expect(getStatus()).toBe("resolved");
    expect(openModalMock).toHaveBeenCalledTimes(1);
    expect(setWalletMock).toHaveBeenCalledTimes(1);
    expect(getAddressMock).toHaveBeenCalledTimes(1);
    expect(result.current.connected).toBe(true);
    await promise;
  });

  it("waits ~1s before the connection attempt right after a single failure while opening the modal immediately", async () => {
    failInWalletSelection();
    const { result } = renderHook(() => useWallet(), { wrapper: Wrapper });

    // First attempt fails immediately (no prior failures => no delay).
    const first = startConnect(result);
    await flush();
    await first.promise;
    expect(openModalMock).toHaveBeenCalledTimes(1);
    expect(getAddressMock).toHaveBeenCalledTimes(1);
    expect(result.current.connected).toBe(false);

    // Second attempt: modal opens immediately, but the connection attempt
    // (`setWallet` / `getAddress`) waits ~1s.
    succeed();
    const second = startConnect(result);
    await flush();
    expect(openModalMock).toHaveBeenCalledTimes(2);
    expect(getAddressMock).toHaveBeenCalledTimes(1); // still just the first call
    expect(second.getStatus()).toBe("pending");

    await advanceAndFlush(999);
    expect(getAddressMock).toHaveBeenCalledTimes(1); // just under the 1s delay
    expect(second.getStatus()).toBe("pending");

    await advanceAndFlush(1);
    await second.promise;
    expect(getAddressMock).toHaveBeenCalledTimes(2);
    expect(second.getStatus()).toBe("resolved");
    expect(result.current.connected).toBe(true);
  });

  it("increases the delay exponentially across consecutive failures (1s -> 3s -> 9s)", async () => {
    failInWalletSelection();
    const { result } = renderHook(() => useWallet(), { wrapper: Wrapper });

    // Failure #1 (eager, no delay).
    await startConnect(result).promise;
    await flush();
    expect(getAddressMock).toHaveBeenCalledTimes(1);

    // Attempt after failure #1: modal opens immediately, connection waits 1s,
    // then fails again (failure #2).
    const attempt2 = startConnect(result);
    await flush();
    expect(openModalMock).toHaveBeenCalledTimes(2);
    expect(getAddressMock).toHaveBeenCalledTimes(1);
    await advanceAndFlush(1_000);
    await attempt2.promise;
    expect(getAddressMock).toHaveBeenCalledTimes(2);
    expect(result.current.connected).toBe(false);

    // Attempt after failure #2: modal opens immediately, connection waits 3s,
    // not firing early.
    const attempt3 = startConnect(result);
    await flush();
    expect(openModalMock).toHaveBeenCalledTimes(3);
    await advanceAndFlush(2_999);
    expect(getAddressMock).toHaveBeenCalledTimes(2);
    await advanceAndFlush(1);
    await attempt3.promise;
    expect(getAddressMock).toHaveBeenCalledTimes(3);
    expect(result.current.connected).toBe(false);

    // Attempt after failure #3: modal opens immediately, connection waits 9s.
    succeed();
    const attempt4 = startConnect(result);
    await flush();
    expect(openModalMock).toHaveBeenCalledTimes(4);
    await advanceAndFlush(8_999);
    expect(getAddressMock).toHaveBeenCalledTimes(3);
    await advanceAndFlush(1);
    await attempt4.promise;
    expect(getAddressMock).toHaveBeenCalledTimes(4);
    expect(attempt4.getStatus()).toBe("resolved");
    expect(result.current.connected).toBe(true);
  });

  it("caps the backoff delay at 30s even after many failures", async () => {
    failInWalletSelection();
    const { result } = renderHook(() => useWallet(), { wrapper: Wrapper });

    // Drive enough consecutive failures that the formula (1s * 3^(n-1)) would
    // exceed the 30s cap (3^4 = 81s uncapped): failure #1 is eager, then
    // each subsequent attempt waits its predecessor's full delay before
    // attempting `getAddress` (and failing again) — 0s, 1s, 3s, 9s, 27s.
    const delaysBeforeEachFailure = [0, 1_000, 3_000, 9_000, 27_000];
    for (const delay of delaysBeforeEachFailure) {
      const attempt = startConnect(result);
      if (delay > 0) {
        await advanceAndFlush(delay);
      } else {
        await flush();
      }
      await attempt.promise;
    }
    expect(getAddressMock).toHaveBeenCalledTimes(
      delaysBeforeEachFailure.length,
    );

    // The 6th attempt, after 5 consecutive failures, would be 1s * 3^4 =
    // 81s uncapped — it must instead wait exactly the 30s cap while still
    // opening the modal immediately.
    const addressCallsBefore = getAddressMock.mock.calls.length;
    const modalCallsBefore = openModalMock.mock.calls.length;
    succeed();
    const nextAttempt = startConnect(result);
    await flush();
    expect(openModalMock).toHaveBeenCalledTimes(modalCallsBefore + 1);

    // Just under the 30s cap: must not have attempted yet.
    await advanceAndFlush(29_999);
    expect(getAddressMock).toHaveBeenCalledTimes(addressCallsBefore);

    // At the 30s cap: the connection attempt fires.
    await advanceAndFlush(1);
    await nextAttempt.promise;
    expect(getAddressMock).toHaveBeenCalledTimes(addressCallsBefore + 1);
    expect(nextAttempt.getStatus()).toBe("resolved");
    expect(result.current.connected).toBe(true);
  });

  it("resets the backoff counter after a successful connection", async () => {
    failInWalletSelection();
    const { result } = renderHook(() => useWallet(), { wrapper: Wrapper });

    await startConnect(result).promise; // failure #1, eager, no delay
    succeed();
    const secondAttempt = startConnect(result);
    await advanceAndFlush(1_000); // failure #1's 1s backoff
    await secondAttempt.promise;
    expect(secondAttempt.getStatus()).toBe("resolved");
    expect(result.current.connected).toBe(true);

    // Now disconnect and reconnect — should be eager again (no leftover
    // backoff from the earlier failure).
    await act(async () => {
      await result.current.disconnect();
    });

    const addressCallsBefore = getAddressMock.mock.calls.length;
    succeed();
    const thirdAttempt = startConnect(result);
    await flush();
    await thirdAttempt.promise;
    expect(getAddressMock).toHaveBeenCalledTimes(addressCallsBefore + 1);
    expect(thirdAttempt.getStatus()).toBe("resolved");
    expect(result.current.connected).toBe(true);
  });

  it("opens the modal synchronously before any backoff delay on retry so transient user activation is preserved", async () => {
    failInWalletSelection();
    const { result } = renderHook(() => useWallet(), { wrapper: Wrapper });

    // Drive one failure so backoff is active (1s) and the kit module is loaded.
    await startConnect(result).promise;
    await flush();

    const events: string[] = [];
    setWalletImpl = () => {
      events.push("setWallet");
    };
    getAddressImpl = async () => {
      events.push("getAddress");
      return { address: TEST_ADDRESS };
    };
    openModalImpl = async ({ onWalletSelected }) => {
      events.push("openModal");
      await onWalletSelected({ id: "freighter", name: "Freighter" });
    };

    // Invoke connect() without awaiting or advancing timers: `openModal` must
    // run synchronously inside the click handler's turn before any sleep().
    const retry = startConnect(result);
    expect(events).toEqual(["openModal"]);
    expect(setWalletMock).toHaveBeenCalledTimes(1); // only from failure #1
    expect(getAddressMock).toHaveBeenCalledTimes(1); // only from failure #1

    // Still waiting on the 1s backoff right up until it expires.
    await advanceAndFlush(999);
    expect(events).toEqual(["openModal"]);

    // Once backoff elapses, the connection attempt runs in order.
    await advanceAndFlush(1);
    await retry.promise;
    expect(events).toEqual(["openModal", "setWallet", "getAddress"]);
    expect(result.current.connected).toBe(true);
  });

  it("does not schedule a backoff timer while the modal is open waiting for selection", async () => {
    const modal = setupDetachedModal();
    setWalletImpl = () => {};
    getAddressImpl = () => Promise.reject(new Error("User rejected"));
    const { result } = renderHook(() => useWallet(), { wrapper: Wrapper });

    // First attempt: open modal, user selects wallet, getAddress fails.
    await act(async () => {
      await result.current.connect();
    });
    modal.selectWallet();
    await flush();
    expect(result.current.connected).toBe(false);

    // Second attempt: modal opens synchronously and resolves without
    // scheduling the 1s backoff timer while the user is still choosing a
    // wallet.
    const setTimeoutSpy = jest.spyOn(globalThis, "setTimeout");
    try {
      getAddressImpl = () => Promise.resolve({ address: TEST_ADDRESS });
      const modalCallsBefore = openModalMock.mock.calls.length;
      const secondOpen = result.current.connect();
      expect(openModalMock).toHaveBeenCalledTimes(modalCallsBefore + 1);
      await secondOpen;
      const backoffCallsBeforeSelect = setTimeoutSpy.mock.calls.filter(
        ([, delay]) => delay === 1_000,
      );
      expect(backoffCallsBeforeSelect).toHaveLength(0);

      // User picks a wallet: backoff now applies to the connection attempt only.
      modal.selectWallet();
      await flush();
      const backoffCallsAfterSelect = setTimeoutSpy.mock.calls.filter(
        ([, delay]) => delay === 1_000,
      );
      expect(backoffCallsAfterSelect).toHaveLength(1);
      expect(getAddressMock).toHaveBeenCalledTimes(1);

      await advanceAndFlush(999);
      expect(getAddressMock).toHaveBeenCalledTimes(1);

      await advanceAndFlush(1);
      expect(getAddressMock).toHaveBeenCalledTimes(2);
      expect(result.current.connected).toBe(true);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it("catches errors thrown in detached onWalletSelected and counts them toward backoff", async () => {
    const modal = setupDetachedModal();
    const { result } = renderHook(() => useWallet(), { wrapper: Wrapper });

    // Failure #1 inside detached onWalletSelected (fire-and-forget callback).
    setWalletImpl = () => {};
    getAddressImpl = () => Promise.reject(new Error("User rejected"));
    await act(async () => {
      await result.current.connect();
    });
    modal.selectWallet();
    await flush();

    expect(result.current.connected).toBe(false);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "Failed to connect wallet:",
      expect.objectContaining({ message: "User rejected" }),
    );
    expect(getAddressMock).toHaveBeenCalledTimes(1);

    // Failure #2: modal opens immediately; detached selection waits 1s, then
    // fails again and increments backoff to 3s.
    await act(async () => {
      await result.current.connect();
    });
    modal.selectWallet();
    await advanceAndFlush(999);
    expect(getAddressMock).toHaveBeenCalledTimes(1);
    await advanceAndFlush(1);
    expect(getAddressMock).toHaveBeenCalledTimes(2);
    expect(result.current.connected).toBe(false);

    // Attempt #3: succeeds after the 3s backoff (proving both detached
    // onWalletSelected failures were counted).
    getAddressImpl = () => Promise.resolve({ address: TEST_ADDRESS });
    await act(async () => {
      await result.current.connect();
    });
    modal.selectWallet();
    await advanceAndFlush(2_999);
    expect(getAddressMock).toHaveBeenCalledTimes(2);
    await advanceAndFlush(1);
    expect(getAddressMock).toHaveBeenCalledTimes(3);
    expect(result.current.connected).toBe(true);
  });

  it("catches synchronous setWallet errors in detached onWalletSelected and counts them toward backoff", async () => {
    const modal = setupDetachedModal();
    const { result } = renderHook(() => useWallet(), { wrapper: Wrapper });

    setWalletImpl = () => {
      throw new Error('Wallet id "bad" is not supported');
    };
    await act(async () => {
      await result.current.connect();
    });
    modal.selectWallet({ id: "bad", name: "Bad Wallet" });
    await flush();

    expect(result.current.connected).toBe(false);
    expect(getAddressMock).not.toHaveBeenCalled();
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "Failed to connect wallet:",
      expect.objectContaining({ message: 'Wallet id "bad" is not supported' }),
    );

    // Next attempt must wait 1s before calling setWallet/getAddress.
    setWalletImpl = () => {};
    getAddressImpl = () => Promise.resolve({ address: TEST_ADDRESS });
    await act(async () => {
      await result.current.connect();
    });
    modal.selectWallet();
    await advanceAndFlush(999);
    expect(getAddressMock).not.toHaveBeenCalled();
    await advanceAndFlush(1);
    expect(getAddressMock).toHaveBeenCalledTimes(1);
    expect(result.current.connected).toBe(true);
  });

  it("counts openModal rejections toward backoff while still opening the next modal immediately", async () => {
    failInOpenModal("Modal already open");
    const { result } = renderHook(() => useWallet(), { wrapper: Wrapper });

    const first = startConnect(result);
    await flush();
    await first.promise;
    expect(first.getStatus()).toBe("rejected");
    expect(first.getRejection()).toEqual(
      expect.objectContaining({ message: "Modal already open" }),
    );
    expect(openModalMock).toHaveBeenCalledTimes(1);

    // Next attempt: modal opens synchronously without waiting, and the 1s
    // backoff applies only to the connection attempt inside onWalletSelected.
    succeed();
    const second = startConnect(result);
    expect(openModalMock).toHaveBeenCalledTimes(2);
    await flush();
    expect(getAddressMock).not.toHaveBeenCalled();

    await advanceAndFlush(999);
    expect(getAddressMock).not.toHaveBeenCalled();

    await advanceAndFlush(1);
    await second.promise;
    expect(getAddressMock).toHaveBeenCalledTimes(1);
    expect(second.getStatus()).toBe("resolved");
    expect(result.current.connected).toBe(true);
  });

  it("applies backoff and counts errors once for direct connect(walletId) calls", async () => {
    setWalletImpl = () => {};
    getAddressImpl = () => Promise.reject(new Error("Extension locked"));
    const { result } = renderHook(() => useWallet(), { wrapper: Wrapper });

    const first = startConnect(result, "freighter");
    await flush();
    await first.promise;
    expect(first.getStatus()).toBe("rejected");
    expect(getAddressMock).toHaveBeenCalledTimes(1);

    // After 1 failure, direct connect must wait 1s (not 3s — proving no
    // double-counting between attemptConnect and connect's outer catch).
    getAddressImpl = () => Promise.resolve({ address: TEST_ADDRESS });
    const second = startConnect(result, "freighter");
    await flush();
    expect(openModalMock).not.toHaveBeenCalled();
    expect(getAddressMock).toHaveBeenCalledTimes(1);

    await advanceAndFlush(999);
    expect(getAddressMock).toHaveBeenCalledTimes(1);

    await advanceAndFlush(1);
    await second.promise;
    expect(getAddressMock).toHaveBeenCalledTimes(2);
    expect(second.getStatus()).toBe("resolved");
    expect(result.current.connected).toBe(true);
  });

  it("resets the backoff counter on explicit disconnect even after failures", async () => {
    failInWalletSelection();
    const { result } = renderHook(() => useWallet(), { wrapper: Wrapper });

    await startConnect(result).promise;
    await flush();
    expect(getAddressMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.disconnect();
    });

    succeed();
    const afterDisconnect = startConnect(result);
    await flush();
    await afterDisconnect.promise;
    expect(getAddressMock).toHaveBeenCalledTimes(2);
    expect(result.current.connected).toBe(true);
  });
});
