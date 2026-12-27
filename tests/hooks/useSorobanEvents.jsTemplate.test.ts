/**
 * @jest-environment jsdom
 *
 * Fake-timer tests for the `js-template` copy of `useSorobanEvents` (#1392).
 * Verifies that `MAX_BACKOFF_MS` is defined and that retries execute with
 * exponential backoff instead of throwing a `ReferenceError` on the first retry.
 */
import { jest } from "@jest/globals";
import { renderHook } from "@testing-library/react";

import {
  useFakeHookTimers,
  useRealHookTimers,
  flush,
  advanceAndFlush,
  exhaustPendingTimers,
} from "../helpers/fake-timers.js";
import { CONTRACT_ID, makeSdkEvent } from "../helpers/fixtures";

const mockGetEvents = jest.fn() as jest.Mock<
  (...args: unknown[]) => Promise<unknown>
>;
const mockServerConstructor = jest.fn(() => ({
  getEvents: mockGetEvents,
}));

const mockSdk = () => ({
  rpc: {
    Server: mockServerConstructor,
  },
});

// `jest.config.mjs` compiles `js-template` `.js` sources to CJS, so register
// the SDK mock for both module systems (same pattern as useSorobanContract.jsTemplate.test.ts).
jest["mock"]("@stellar/stellar-sdk", () => mockSdk());
await jest.unstable_mockModule("@stellar/stellar-sdk", mockSdk);

const { useSorobanEvents, MAX_BACKOFF_MS } =
  await import("../../src/templates/js-template/src/hooks/useSorobanEvents.js");

const { MAX_BACKOFF_MS: JS_DEFI_MAX_BACKOFF_MS } =
  await import("../../src/templates/js-defi/src/hooks/useSorobanEvents.js");

const sdkEvent1 = makeSdkEvent({ id: "evt-js-001", ledger: 100 });
const sdkEvent2 = makeSdkEvent({ id: "evt-js-002", ledger: 101 });

describe("useSorobanEvents (js-template) (#1392)", () => {
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    mockServerConstructor.mockImplementation(() => ({
      getEvents: mockGetEvents,
    }));
    useFakeHookTimers();
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    useRealHookTimers();
    consoleErrorSpy.mockRestore();
  });

  it("exports MAX_BACKOFF_MS matching the TS and js-defi templates", () => {
    expect(MAX_BACKOFF_MS).toBe(30_000);
    expect(JS_DEFI_MAX_BACKOFF_MS).toBe(30_000);
  });

  it("fetches and maps events on the happy path", async () => {
    mockGetEvents.mockResolvedValue({
      events: [sdkEvent1],
      latestLedger: 100,
    });

    const { result } = renderHook(() => useSorobanEvents(CONTRACT_ID));
    await flush();

    expect(result.current.events).toHaveLength(1);
    expect(result.current.events[0].id).toBe("evt-js-001");
    expect(result.current.error).toBeNull();
    expect(result.current.isRecovering).toBe(false);
    expect(result.current.loading).toBe(false);
  });

  it("retries on first failure with fake timers without throwing ReferenceError for MAX_BACKOFF_MS", async () => {
    mockGetEvents
      .mockRejectedValueOnce(new Error("Transient RPC failure"))
      .mockResolvedValueOnce({
        events: [sdkEvent1],
        latestLedger: 100,
      });

    const { result } = renderHook(() => useSorobanEvents(CONTRACT_ID));

    // Initial attempt fails and schedules first backoff retry (1000ms)
    await flush();
    expect(mockGetEvents).toHaveBeenCalledTimes(1);

    // Advance past the 1s backoff delay to trigger the retry
    await advanceAndFlush(1_000);

    expect(mockGetEvents).toHaveBeenCalledTimes(2);
    expect(result.current.events).toHaveLength(1);
    expect(result.current.events[0].id).toBe("evt-js-001");
    expect(result.current.error).toBeNull();
    expect(result.current.isRecovering).toBe(false);
  });

  it("retries up to MAX_RETRIES with exponential backoff and surfaces the RPC error (not ReferenceError)", async () => {
    mockGetEvents.mockRejectedValue(new Error("503 Service Unavailable"));

    const { result } = renderHook(() => useSorobanEvents(CONTRACT_ID));
    await flush();
    expect(mockGetEvents).toHaveBeenCalledTimes(1);

    // 1st retry after 1s
    await advanceAndFlush(1_000);
    expect(mockGetEvents).toHaveBeenCalledTimes(2);

    // 2nd retry after 3s
    await advanceAndFlush(3_000);
    expect(mockGetEvents).toHaveBeenCalledTimes(3);

    expect(result.current.error).toBeInstanceOf(Error);
    expect(result.current.error).not.toBeInstanceOf(ReferenceError);
    expect(result.current.error?.message).toBe("503 Service Unavailable");
    expect(result.current.isRecovering).toBe(true);

    // Recover on the subsequent error-mode poll (2x interval = 20s)
    mockGetEvents.mockResolvedValue({
      events: [sdkEvent2],
      latestLedger: 101,
    });
    await advanceAndFlush(20_000);
    await exhaustPendingTimers();

    expect(result.current.error).toBeNull();
    expect(result.current.isRecovering).toBe(false);
    expect(result.current.events.map((e: { id: string }) => e.id)).toEqual([
      "evt-js-002",
    ]);
  });

  it("cancels scheduled retry timers cleanly on unmount", async () => {
    mockGetEvents.mockRejectedValue(new Error("RPC down"));

    const { unmount } = renderHook(() => useSorobanEvents(CONTRACT_ID));
    await flush();

    const callsBeforeUnmount = mockGetEvents.mock.calls.length;
    unmount();

    await advanceAndFlush(60_000);
    expect(mockGetEvents.mock.calls.length).toBe(callsBeforeUnmount);
  });
});
