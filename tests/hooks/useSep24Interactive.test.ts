/**
 * @jest-environment jsdom
 */
import { renderHook, act, waitFor } from "@testing-library/react";
import { useSep24Interactive } from "../../src/templates/default/src/hooks/useSep24Interactive";

const SERVER = "https://anchor.example.com/sep24";
const ORIGIN = "https://anchor.example.com";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "",
    json: async () => body,
  } as unknown as Response;
}

function fakePopup() {
  const location = {
    href: "about:blank",
    replace: jest.fn(function (this: { href: string }, url: string) {
      this.href = url;
    }),
  };
  return {
    closed: false,
    opener: window as unknown,
    location,
    close: jest.fn(function (this: { closed: boolean }) {
      this.closed = true;
    }),
  };
}

const START = {
  transferServer: SERVER,
  kind: "withdraw" as const,
  authToken: "jwt",
  assetCode: "USDC",
  account: "GABC",
};

function interactiveFetch(txStatus?: string) {
  return jest.fn(async (url: string) => {
    if (String(url).includes("/interactive")) {
      return jsonResponse({
        type: "interactive_customer_info_needed",
        url: `${ORIGIN}/kyc?token=t`,
        id: "tx-1",
      });
    }
    return jsonResponse({
      transaction: { id: "tx-1", status: txStatus ?? "incomplete" },
    });
  });
}

function post(data: unknown, origin = ORIGIN) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin, data }));
  });
}

describe("useSep24Interactive (#1051)", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("opens a blank popup synchronously and navigates it to the interactive URL with callback=postMessage (#1423)", async () => {
    const order: string[] = [];
    const popup = fakePopup();
    popup.location.replace.mockImplementation(function (
      this: { href: string },
      url: string,
    ) {
      order.push(`navigate:${url}`);
      this.href = url;
    });

    let resolveInteractive!: (res: Response) => void;
    const fetchImpl = jest.fn(
      (url: string) =>
        new Promise<Response>((resolve) => {
          order.push(`fetch:${url}`);
          resolveInteractive = resolve;
        }),
    );

    const openWindow = jest.fn((url: string, _name: string, features: string) => {
      order.push(`open:${url}`);
      expect(features).not.toContain("noopener=no");
      return popup as unknown as Window;
    });

    const { result } = renderHook(() =>
      useSep24Interactive({
        fetchImpl,
        openWindow,
        pollIntervalMs: 0,
      }),
    );

    let startPromise!: Promise<void>;
    act(() => {
      startPromise = result.current.start(START);
    });

    // Popup MUST be opened synchronously BEFORE the interactive request resolves.
    expect(openWindow).toHaveBeenCalledTimes(1);
    expect(openWindow.mock.calls[0][0]).toBe("about:blank");
    expect(popup.location.replace).not.toHaveBeenCalled();

    await act(async () => {
      resolveInteractive(
        jsonResponse({
          type: "interactive_customer_info_needed",
          url: `${ORIGIN}/kyc?token=t`,
          id: "tx-1",
        }),
      );
      await startPromise;
    });

    expect(result.current.status).toBe("interactive");
    expect(result.current.transactionId).toBe("tx-1");
    expect(popup.location.replace).toHaveBeenCalledTimes(1);
    const opened = new URL(popup.location.href);
    expect(opened.origin).toBe(ORIGIN);
    expect(opened.searchParams.get("callback")).toBe("postMessage");
    expect(result.current.url).toBe(opened.toString());
    expect(order[0]).toBe("open:about:blank");
    expect(order[1]).toContain("/interactive");
    expect(order[2]).toBe(`navigate:${opened.toString()}`);
  });

  it("closes the blank popup when the interactive request fails (#1423)", async () => {
    const popup = fakePopup();
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(jsonResponse({ error: "anchor down" }, 500));

    const { result } = renderHook(() =>
      useSep24Interactive({
        fetchImpl,
        openWindow: () => popup as unknown as Window,
        pollIntervalMs: 0,
      }),
    );

    await act(async () => {
      await result.current.start(START);
    });

    expect(popup.close).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe("error");
    expect(result.current.error?.message).toMatch(/anchor down/);
  });

  it("enforces noopener semantics when callback is none or noopener is enabled (#1423)", async () => {
    const popup = fakePopup();
    const { result } = renderHook(() =>
      useSep24Interactive({
        fetchImpl: interactiveFetch(),
        openWindow: () => popup as unknown as Window,
        pollIntervalMs: 0,
      }),
    );

    await act(async () => {
      await result.current.start({ ...START, callback: "none" });
    });

    expect(popup.opener).toBeNull();
    expect(result.current.url).not.toContain("callback=postMessage");
  });

  it("moves to pending and closes the popup when the anchor posts pending_user_transfer_start", async () => {
    const popup = fakePopup();
    const onUpdate = jest.fn();
    const { result } = renderHook(() =>
      useSep24Interactive({
        fetchImpl: interactiveFetch(),
        openWindow: () => popup as unknown as Window,
        pollIntervalMs: 0,
        onUpdate,
      }),
    );
    await act(async () => {
      await result.current.start(START);
    });

    post({
      transaction: {
        id: "tx-1",
        status: "pending_user_transfer_start",
        withdraw_anchor_account: "GANCHOR",
        withdraw_memo: "123",
      },
    });

    expect(result.current.status).toBe("pending");
    expect(result.current.transaction?.withdraw_anchor_account).toBe("GANCHOR");
    expect(popup.close).toHaveBeenCalled();
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it("ignores messages from other origins or for other transactions", async () => {
    const { result } = renderHook(() =>
      useSep24Interactive({
        fetchImpl: interactiveFetch(),
        openWindow: () => fakePopup() as unknown as Window,
        pollIntervalMs: 0,
      }),
    );
    await act(async () => {
      await result.current.start(START);
    });

    post(
      { transaction: { id: "tx-1", status: "completed" } },
      "https://evil.example",
    );
    post({ transaction: { id: "tx-other", status: "completed" } });

    expect(result.current.status).toBe("interactive");
    expect(result.current.transaction).toBeNull();
  });

  it.each([
    ["completed", "completed"],
    ["refunded", "completed"],
    ["error", "failed"],
    ["expired", "failed"],
  ])("maps terminal status %s to %s", async (txStatus, flowStatus) => {
    const { result } = renderHook(() =>
      useSep24Interactive({
        fetchImpl: interactiveFetch(),
        openWindow: () => fakePopup() as unknown as Window,
        pollIntervalMs: 0,
      }),
    );
    await act(async () => {
      await result.current.start(START);
    });
    post({ transaction: { id: "tx-1", status: txStatus } });
    expect(result.current.status).toBe(flowStatus);

    // Later messages are ignored once the flow is finished.
    post({ transaction: { id: "tx-1", status: "pending_anchor" } });
    expect(result.current.status).toBe(flowStatus);
  });

  it("falls back to polling GET /transaction (redirect-style anchors)", async () => {
    jest.useFakeTimers();
    const fetchImpl = interactiveFetch("completed");
    const { result } = renderHook(() =>
      useSep24Interactive({
        fetchImpl,
        openWindow: () => fakePopup() as unknown as Window,
        pollIntervalMs: 1000,
      }),
    );
    await act(async () => {
      await result.current.start(START);
    });

    await act(async () => {
      jest.advanceTimersByTime(1000);
    });

    await waitFor(() => expect(result.current.status).toBe("completed"));
    expect(
      fetchImpl.mock.calls.some(([url]) =>
        String(url).includes("/transaction?id=tx-1"),
      ),
    ).toBe(true);
  });

  it("reports closed when the user closes the popup before finishing", async () => {
    jest.useFakeTimers();
    const popup = fakePopup();
    const { result } = renderHook(() =>
      useSep24Interactive({
        fetchImpl: interactiveFetch("incomplete"),
        openWindow: () => popup as unknown as Window,
        pollIntervalMs: 1000,
      }),
    );
    await act(async () => {
      await result.current.start(START);
    });

    popup.closed = true;
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });

    await waitFor(() => expect(result.current.status).toBe("closed"));
  });

  it("reports a blocked popup but still exposes the URL as a fallback", async () => {
    const { result } = renderHook(() =>
      useSep24Interactive({
        fetchImpl: interactiveFetch(),
        openWindow: () => null,
        pollIntervalMs: 0,
      }),
    );
    await act(async () => {
      await result.current.start(START);
    });
    expect(result.current.status).toBe("error");
    expect(result.current.error?.message).toMatch(/blocked/);
    expect(result.current.url).toContain("callback=postMessage");
  });

  it("does not open a popup in iframe mode", async () => {
    const openWindow = jest.fn();
    const { result } = renderHook(() =>
      useSep24Interactive({
        fetchImpl: interactiveFetch(),
        openWindow,
        pollIntervalMs: 0,
      }),
    );
    await act(async () => {
      await result.current.start({ ...START, mode: "iframe" });
    });
    expect(openWindow).not.toHaveBeenCalled();
    expect(result.current.status).toBe("interactive");
  });

  it("surfaces anchor errors", async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(jsonResponse({ error: "unsupported asset" }, 400));
    const { result } = renderHook(() =>
      useSep24Interactive({ fetchImpl, pollIntervalMs: 0 }),
    );
    await act(async () => {
      await result.current.start(START);
    });
    expect(result.current.status).toBe("error");
    expect(result.current.error?.message).toMatch(/unsupported asset/);
  });

  it("cancel closes the popup and reset returns to idle", async () => {
    const popup = fakePopup();
    const { result } = renderHook(() =>
      useSep24Interactive({
        fetchImpl: interactiveFetch(),
        openWindow: () => popup as unknown as Window,
        pollIntervalMs: 0,
      }),
    );
    await act(async () => {
      await result.current.start(START);
    });
    act(() => result.current.cancel());
    expect(popup.close).toHaveBeenCalled();
    expect(result.current.status).toBe("closed");

    act(() => result.current.reset());
    expect(result.current.status).toBe("idle");
    expect(result.current.url).toBeNull();
  });

  it("stops polling on HTTP 401 and surfaces auth_expired state (#1424)", async () => {
    jest.useFakeTimers();
    const onAuthExpired = jest.fn();
    let pollCalls = 0;
    const fetchImpl = jest.fn(async (url: string) => {
      if (String(url).includes("/interactive")) {
        return jsonResponse({
          type: "interactive_customer_info_needed",
          url: `${ORIGIN}/kyc?token=t`,
          id: "tx-1",
        });
      }
      pollCalls += 1;
      return jsonResponse({ error: "token expired" }, 401);
    });

    const { result } = renderHook(() =>
      useSep24Interactive({
        fetchImpl,
        openWindow: () => fakePopup() as unknown as Window,
        pollIntervalMs: 1000,
        onAuthExpired,
      }),
    );

    await act(async () => {
      await result.current.start(START);
    });

    await act(async () => {
      jest.advanceTimersByTime(1000);
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.status).toBe("auth_expired"));
    expect(result.current.error?.message).toMatch(/token expired/i);
    expect(onAuthExpired).toHaveBeenCalledTimes(1);
    expect(pollCalls).toBe(1);

    // Advancing timers well past several intervals must not poll again.
    await act(async () => {
      jest.advanceTimersByTime(10_000);
      await Promise.resolve();
    });
    expect(pollCalls).toBe(1);
  });

  it("uses self-scheduling timeout so slow polls never overlap (#1424)", async () => {
    jest.useFakeTimers();
    let pollCount = 0;
    let resolveFirstPoll!: (res: Response) => void;

    const fetchImpl = jest.fn((url: string) => {
      if (String(url).includes("/interactive")) {
        return Promise.resolve(
          jsonResponse({
            type: "interactive_customer_info_needed",
            url: `${ORIGIN}/kyc?token=t`,
            id: "tx-1",
          }),
        );
      }
      pollCount += 1;
      if (pollCount === 1) {
        return new Promise<Response>((resolve) => {
          resolveFirstPoll = resolve;
        });
      }
      return Promise.resolve(
        jsonResponse({ transaction: { id: "tx-1", status: "completed" } }),
      );
    });

    const { result } = renderHook(() =>
      useSep24Interactive({
        fetchImpl,
        openWindow: () => fakePopup() as unknown as Window,
        pollIntervalMs: 1000,
      }),
    );

    await act(async () => {
      await result.current.start(START);
    });

    // Trigger first poll, then advance 5x pollIntervalMs while it is still pending.
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(pollCount).toBe(1);

    // Resolve first poll -> schedules the next poll 1000ms later.
    await act(async () => {
      resolveFirstPoll(
        jsonResponse({ transaction: { id: "tx-1", status: "incomplete" } }),
      );
      await Promise.resolve();
    });

    await act(async () => {
      jest.advanceTimersByTime(999);
    });
    expect(pollCount).toBe(1);

    await act(async () => {
      jest.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(pollCount).toBe(2);
    await waitFor(() => expect(result.current.status).toBe("completed"));
  });

  it("acts on pending_user_transfer_start for withdrawals once across repeated polls (#1424)", async () => {
    jest.useFakeTimers();
    const onWithdrawalReady = jest.fn();
    const fetchImpl = jest.fn(async (url: string) => {
      if (String(url).includes("/interactive")) {
        return jsonResponse({
          type: "interactive_customer_info_needed",
          url: `${ORIGIN}/kyc?token=t`,
          id: "tx-1",
        });
      }
      return jsonResponse({
        transaction: {
          id: "tx-1",
          kind: "withdraw",
          status: "pending_user_transfer_start",
          amount_in: "50.00",
          withdraw_anchor_account: "GANCHORACCOUNT",
          withdraw_memo: "memo-42",
          withdraw_memo_type: "text",
        },
      });
    });

    const { result } = renderHook(() =>
      useSep24Interactive({
        fetchImpl,
        openWindow: () => fakePopup() as unknown as Window,
        pollIntervalMs: 1000,
        onWithdrawalReady,
      }),
    );

    await act(async () => {
      await result.current.start(START);
    });

    await act(async () => {
      jest.advanceTimersByTime(1000);
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.status).toBe("pending"));
    expect(result.current.withdrawalInstructions).toEqual({
      transactionId: "tx-1",
      destination: "GANCHORACCOUNT",
      amount: "50.00",
      memo: "memo-42",
      memoType: "text",
      assetCode: "USDC",
      assetIssuer: undefined,
    });
    expect(onWithdrawalReady).toHaveBeenCalledTimes(1);

    // Subsequent poll returning the same status must not trigger duplicate withdrawal action.
    await act(async () => {
      jest.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(onWithdrawalReady).toHaveBeenCalledTimes(1);
  });
});
