/**
 * @jest-environment jsdom
 */
import { jest } from "@jest/globals";
import { renderHook, act } from "@testing-library/react";

let streamHandlers: {
  onopen?: () => void;
  onmessage?: (record?: { paging_token?: string }) => void;
  onerror?: (err: unknown) => void;
} = {};

const cursorCalls: string[] = [];
const closeStreamMock = jest.fn();

await jest.unstable_mockModule("@stellar/stellar-sdk", () => ({
  Horizon: {
    Server: jest.fn(() => ({
      payments: () => ({
        forAccount: () => ({
          cursor: (token: string) => {
            cursorCalls.push(token);
            return {
              stream: (handlers: typeof streamHandlers) => {
                streamHandlers = handlers;
                return closeStreamMock;
              },
            };
          },
        }),
      }),
      operations: () => ({
        forAccount: () => ({
          cursor: (token: string) => {
            cursorCalls.push(token);
            return {
              stream: (handlers: typeof streamHandlers) => {
                streamHandlers = handlers;
                return closeStreamMock;
              },
            };
          },
        }),
      }),
    })),
  },
}));

await jest.unstable_mockModule(
  "../../src/templates/default/src/contexts/index.ts",
  () => ({
    useWalletConfig: () => ({
      horizonUrl: "https://horizon-testnet.stellar.org",
    }),
  }),
);

const { useHorizonStreaming } =
  await import("../../src/templates/default/src/hooks/useHorizonStreaming");

describe("useHorizonStreaming (#949)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    streamHandlers = {};
    cursorCalls.length = 0;
    closeStreamMock.mockClear();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("keeps streaming false until open or first message, then flips to true", () => {
    const onUpdate = jest.fn();
    const { result } = renderHook(() =>
      useHorizonStreaming(
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        onUpdate,
      ),
    );

    expect(result.current.streaming).toBe(false);
    expect(cursorCalls).toEqual(["now"]);

    act(() => {
      streamHandlers.onopen?.();
    });
    expect(result.current.streaming).toBe(true);

    act(() => {
      streamHandlers.onmessage?.({ paging_token: "1001" });
    });

    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(result.current.streaming).toBe(true);
  });

  it("resumes reconnects from the last seen paging_token instead of cursor 'now'", () => {
    const onUpdate = jest.fn();
    renderHook(() =>
      useHorizonStreaming(
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        onUpdate,
      ),
    );

    act(() => {
      streamHandlers.onmessage?.({ paging_token: "cursor-42" });
    });
    act(() => {
      streamHandlers.onmessage?.({ paging_token: "cursor-99" });
    });

    act(() => {
      streamHandlers.onerror?.(new Error("stream dropped"));
    });
    act(() => {
      jest.advanceTimersByTime(2000);
    });

    expect(cursorCalls).toEqual(["now", "cursor-99"]);
  });

  it("clears fallback polling once the stream recovers on open or message", () => {
    const onUpdate = jest.fn();
    const { result } = renderHook(() =>
      useHorizonStreaming(
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        onUpdate,
        { pollIntervalMs: 5000 },
      ),
    );

    act(() => {
      streamHandlers.onerror?.(new Error("stream dropped"));
    });
    expect(result.current.polling).toBe(true);
    expect(result.current.streaming).toBe(false);

    act(() => {
      jest.advanceTimersByTime(2000);
    });
    // Stream reconnected; polling remains until stream actually opens/delivers.
    act(() => {
      streamHandlers.onmessage?.({ paging_token: "tok-5" });
    });
    expect(result.current.polling).toBe(false);
    expect(result.current.streaming).toBe(true);

    onUpdate.mockClear();
    act(() => {
      jest.advanceTimersByTime(20_000);
    });
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("ignores repeated onerror bursts without stacking reconnect or polling timers", () => {
    const onUpdate = jest.fn();
    renderHook(() =>
      useHorizonStreaming(
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        onUpdate,
        { pollIntervalMs: 5000 },
      ),
    );

    const staleHandlers = streamHandlers;
    act(() => {
      // Simulate multiple rapid error callbacks on the same failing stream.
      staleHandlers.onerror?.(new Error("drop-1"));
      staleHandlers.onerror?.(new Error("drop-2"));
      staleHandlers.onerror?.(new Error("drop-3"));
    });

    // Only one reconnect attempt and one polling interval should be active.
    act(() => {
      jest.advanceTimersByTime(2000);
    });
    expect(cursorCalls).toEqual(["now", "now"]);

    onUpdate.mockClear();
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it("clears all reconnect and polling timers on unmount", () => {
    const onUpdate = jest.fn();
    const { unmount } = renderHook(() =>
      useHorizonStreaming(
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        onUpdate,
        { pollIntervalMs: 5000 },
      ),
    );

    act(() => {
      streamHandlers.onerror?.(new Error("stream dropped"));
    });

    unmount();
    expect(closeStreamMock).toHaveBeenCalled();

    onUpdate.mockClear();
    act(() => {
      jest.advanceTimersByTime(60_000);
    });
    expect(onUpdate).not.toHaveBeenCalled();
    expect(cursorCalls).toEqual(["now"]);
  });

  it("falls back to polling after a stream error", () => {
    const onUpdate = jest.fn();
    renderHook(() =>
      useHorizonStreaming(
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        onUpdate,
        { pollIntervalMs: 5000 },
      ),
    );

    act(() => {
      streamHandlers.onerror?.(new Error("stream dropped"));
    });

    act(() => {
      jest.advanceTimersByTime(5000);
    });

    expect(onUpdate).toHaveBeenCalled();
  });

  it("reconnects the stream with exponential backoff and resumes streaming (#1274)", () => {
    const onUpdate = jest.fn();
    renderHook(() =>
      useHorizonStreaming(
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        onUpdate,
      ),
    );

    // Initial connection drops.
    act(() => {
      streamHandlers.onerror?.(new Error("stream dropped"));
    });

    // First reconnect attempt is scheduled at 2^1 * 1000ms = 2000ms.
    act(() => {
      jest.advanceTimersByTime(2000);
    });

    // The backoff timer has now fired and reconnected the stream (stream()
    // was invoked again, reassigning streamHandlers to a fresh handler set).
    // Firing onmessage on that fresh handler proves the stream itself
    // resumed, not just the polling fallback.
    onUpdate.mockClear();
    act(() => {
      streamHandlers.onmessage?.();
    });

    expect(onUpdate).toHaveBeenCalled();
  });

  it("caps the reconnect backoff delay rather than growing it unbounded", () => {
    const onUpdate = jest.fn();
    renderHook(() =>
      useHorizonStreaming(
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        onUpdate,
      ),
    );

    // Drop the stream repeatedly so the backoff would grow unbounded
    // (2^1, 2^2, 2^3, ... seconds) without a cap.
    for (let i = 0; i < 6; i += 1) {
      act(() => {
        streamHandlers.onerror?.(new Error("stream dropped"));
      });
      act(() => {
        jest.advanceTimersByTime(30_000);
      });
    }

    // After 6 consecutive drops, an uncapped exponential backoff would be
    // waiting on a delay far longer than MAX_RECONNECT_MS (30s). Firing one
    // more error and advancing by exactly the capped delay must still
    // trigger the next reconnect attempt.
    act(() => {
      streamHandlers.onerror?.(new Error("stream dropped"));
    });
    act(() => {
      jest.advanceTimersByTime(30_000);
    });

    onUpdate.mockClear();
    act(() => {
      streamHandlers.onmessage?.();
    });

    expect(onUpdate).toHaveBeenCalled();
  });
});
