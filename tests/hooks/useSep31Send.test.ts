/**
 * @jest-environment jsdom
 *
 * Tests for useSep31Send — SEP-31 cross-border payment hook.
 *
 * Uses jest.unstable_mockModule (the ESM-native equivalent of jest.mock) to
 * stub out @stellar/stellar-sdk so no real Horizon RPC is ever needed.
 * fetchImpl is injected per-test to intercept all anchor HTTP calls.
 */
import { jest } from "@jest/globals";
import { act, renderHook, waitFor } from "@testing-library/react";

// ── Stellar SDK mock ──────────────────────────────────────────────────────────

const MockServer = jest.fn();
const MockTransactionBuilder = jest.fn();
const MockTransaction = jest.fn();
const MockAsset = Object.assign(jest.fn(), { native: jest.fn() });
const MockMemo = {
  text: jest.fn(),
  id: jest.fn(),
  hash: jest.fn(),
};
const MockOperation = { payment: jest.fn() };
const MockKeypair = { fromSecret: jest.fn() };

const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
const PUBLIC_PASSPHRASE = "Public Global Stellar Network ; September 2015";

await jest.unstable_mockModule("@stellar/stellar-sdk", () => ({
  Horizon: { Server: MockServer },
  Keypair: MockKeypair,
  TransactionBuilder: MockTransactionBuilder,
  Operation: MockOperation,
  Networks: { TESTNET: TESTNET_PASSPHRASE, PUBLIC: PUBLIC_PASSPHRASE },
  Asset: MockAsset,
  Memo: MockMemo,
  BASE_FEE: "100",
  Transaction: MockTransaction,
}));

const { useSep31Send } =
  await import("../../src/templates/default/src/hooks/useSep31Send.js");

// ── Constants ─────────────────────────────────────────────────────────────────

const SERVER = "https://anchor.example.org/sep31";
const AUTH_TOKEN = "jwt-token";
const SENDER_ACCOUNT =
  "GAKAESXZZO3PJPEI5FNXGFOIANZJU7NAMNU753SGVSY7GF2KK55DALUQ";
const ASSET_CODE = "USDC";
const ASSET_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

// A shape-valid (56 chars, 'S' prefix) but non-real secret — Keypair is mocked.
const SECRET = "SDEV000000000000000000000000000000000000000000000000000000";

/** Minimal Stellar account stub returned by loadAccount. */
const MOCK_ACCOUNT = {
  id: SENDER_ACCOUNT,
  accountId: () => SENDER_ACCOUNT,
  sequenceNumber: () => BigInt(1000),
  incrementSequenceNumber: () => {},
};

/** `POST /transactions` response — base64-encoded hash memo. */
const TX_RESPONSE = {
  id: "sep31-tx-1",
  stellar_account_id: "GBZGF3YYQTF4GPHTMVZ6YRNNMHKR6EFXCBYNXC2YBHZABYXYWRUJF7P",
  stellar_memo_type: "hash",
  stellar_memo: Buffer.alloc(32, 0x01).toString("base64"),
};

const TX_STATUS_PENDING = {
  transaction: { id: "sep31-tx-1", status: "pending_stellar" },
};
const TX_STATUS_COMPLETED = {
  transaction: { id: "sep31-tx-1", status: "completed" },
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

type SetupOptions = {
  pollIntervalMs?: number;
  onUpdate?: jest.Mock;
};

/** mockLoadAccount and mockSubmitTransaction are shared across tests. */
let mockLoadAccount: jest.Mock;
let mockSubmitTransaction: jest.Mock;

function setup(opts: SetupOptions = {}) {
  const fetchImpl = jest.fn();
  const { result } = renderHook(() =>
    useSep31Send({
      directPaymentServer: SERVER,
      horizonUrl: "https://horizon-testnet.stellar.org",
      network: "TESTNET",
      fetchImpl,
      pollIntervalMs: opts.pollIntervalMs ?? 0,
      onUpdate: opts.onUpdate,
    }),
  );
  return { result, fetchImpl };
}

// ── Shared builder stub ───────────────────────────────────────────────────────

type Builder = {
  addOperation: jest.Mock;
  addMemo: jest.Mock;
  setTimeout: jest.Mock;
  build: jest.Mock;
};

const UNSIGNED_XDR = "UNSIGNED_XDR_PLACEHOLDER";

function makeBuilder(): Builder {
  const b: Builder = {
    addOperation: jest.fn().mockReturnThis() as jest.Mock,
    addMemo: jest.fn().mockReturnThis() as jest.Mock,
    setTimeout: jest.fn().mockReturnThis() as jest.Mock,
    build: jest.fn(() => ({ toXDR: () => UNSIGNED_XDR, sign: jest.fn() })),
  };
  return b;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("useSep31Send", () => {
  let builder: Builder;

  beforeEach(() => {
    jest.useFakeTimers();

    mockLoadAccount = jest.fn().mockResolvedValue(MOCK_ACCOUNT);
    mockSubmitTransaction = jest
      .fn()
      .mockResolvedValue({ hash: "horizon-tx-hash" });
    MockServer.mockImplementation(() => ({
      loadAccount: mockLoadAccount,
      submitTransaction: mockSubmitTransaction,
    }));

    builder = makeBuilder();
    MockTransactionBuilder.mockImplementation(() => builder);

    MockTransaction.mockImplementation((...args: unknown[]) => {
      const [xdr] = args as [string, string];
      return { xdr, sign: jest.fn(), toXDR: () => xdr };
    });

    const keypair = {
      publicKey: jest.fn(() => SENDER_ACCOUNT),
      sign: jest.fn(),
    };
    MockKeypair.fromSecret.mockReturnValue(keypair);

    MockAsset.mockImplementation((code: unknown, issuer: unknown) => ({
      code,
      issuer,
    }));
    MockAsset.native.mockReturnValue({ code: "XLM" });
    MockOperation.payment.mockImplementation((opts: unknown) => ({
      type: "payment",
      opts,
    }));
    MockMemo.text.mockImplementation((v: unknown) => ({
      type: "text",
      value: v,
    }));
    MockMemo.id.mockImplementation((v: unknown) => ({ type: "id", value: v }));
    MockMemo.hash.mockImplementation((v: unknown) => ({
      type: "hash",
      value: v,
    }));
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  // ── Initial state ──────────────────────────────────────────────────────────

  it("starts in idle state with no data", () => {
    const { result } = setup();
    expect(result.current.status).toBe("idle");
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.info).toBeUndefined();
    expect(result.current.pendingTx).toBeUndefined();
    expect(result.current.transaction).toBeUndefined();
  });

  it("does not fetch on mount", () => {
    const { fetchImpl } = setup();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  // ── getInfo ────────────────────────────────────────────────────────────────

  it("getInfo loads /info and stores it", async () => {
    const { result, fetchImpl } = setup();

    fetchImpl.mockResolvedValueOnce(
      response({
        receive: {
          USDC: {
            enabled: true,
            min_amount: 10,
            max_amount: 10000,
            fee_percent: 0.5,
          },
        },
      }),
    );

    await act(async () => {
      await result.current.getInfo();
    });

    expect(result.current.info?.receive.USDC?.enabled).toBe(true);
    expect(result.current.info?.receive.USDC?.minAmount).toBe(10);
    expect(result.current.info?.receive.USDC?.feePercent).toBe(0.5);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("getInfo hits the right URL", async () => {
    const { result, fetchImpl } = setup();

    fetchImpl.mockResolvedValueOnce(response({ receive: {} }));

    await act(async () => {
      await result.current.getInfo();
    });

    const [url] = fetchImpl.mock.calls[0] as [string];
    expect(url).toBe(`${SERVER}/info`);
  });

  it("getInfo sets error and status=error on a 401 response", async () => {
    const { result, fetchImpl } = setup();

    fetchImpl.mockResolvedValueOnce(response({ error: "unauthorized" }, 401));

    let thrown: unknown;
    await act(async () => {
      thrown = await result.current.getInfo().catch((e) => e);
    });

    expect(thrown).toBeInstanceOf(Error);
    expect(result.current.error?.message).toContain("401");
    expect(result.current.status).toBe("error");
    expect(result.current.loading).toBe(false);
  });

  // ── send — happy path ──────────────────────────────────────────────────────

  it("happy path: creates the anchor tx, submits the Stellar payment, transitions to pending", async () => {
    const { result, fetchImpl } = setup({ pollIntervalMs: 0 });

    fetchImpl.mockResolvedValueOnce(response(TX_RESPONSE));

    await act(async () => {
      await result.current.send({
        assetCode: ASSET_CODE,
        assetIssuer: ASSET_ISSUER,
        amount: "100",
        authToken: AUTH_TOKEN,
        senderAccount: SENDER_ACCOUNT,
        secret: SECRET,
      });
    });

    expect(result.current.pendingTx?.id).toBe("sep31-tx-1");
    expect(result.current.pendingTx?.stellarAccountId).toBe(
      TX_RESPONSE.stellar_account_id,
    );
    expect(result.current.pendingTx?.stellarMemoType).toBe("hash");

    expect(mockLoadAccount).toHaveBeenCalledWith(SENDER_ACCOUNT);
    expect(mockSubmitTransaction).toHaveBeenCalledTimes(1);

    expect(result.current.status).toBe("pending");
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("send hits POST /transactions with correct URL and auth header", async () => {
    const { result, fetchImpl } = setup({ pollIntervalMs: 0 });

    fetchImpl.mockResolvedValueOnce(response(TX_RESPONSE));

    await act(async () => {
      await result.current.send({
        assetCode: ASSET_CODE,
        assetIssuer: ASSET_ISSUER,
        amount: "100",
        authToken: AUTH_TOKEN,
        senderAccount: SENDER_ACCOUNT,
        secret: SECRET,
      });
    });

    const [url, init] = fetchImpl.mock.calls[0] as [
      string,
      RequestInit & { headers: Headers },
    ];
    expect(url).toBe(`${SERVER}/transactions`);
    const authHeader = init.headers.get
      ? (init.headers as Headers).get("Authorization")
      : (init.headers as Record<string, string>)["Authorization"];
    expect(authHeader).toBe(`Bearer ${AUTH_TOKEN}`);
    const body = JSON.parse(init.body as string);
    expect(body.asset_code).toBe(ASSET_CODE);
    expect(body.asset_issuer).toBe(ASSET_ISSUER);
    expect(body.amount).toBe("100");
  });

  it("send uses a hash memo when the anchor returns stellar_memo_type=hash", async () => {
    const { result, fetchImpl } = setup({ pollIntervalMs: 0 });

    fetchImpl.mockResolvedValueOnce(response(TX_RESPONSE)); // memo_type: hash

    await act(async () => {
      await result.current.send({
        assetCode: ASSET_CODE,
        assetIssuer: ASSET_ISSUER,
        amount: "100",
        authToken: AUTH_TOKEN,
        senderAccount: SENDER_ACCOUNT,
        secret: SECRET,
      });
    });

    expect(MockMemo.hash).toHaveBeenCalledTimes(1);
    expect(builder.addMemo).toHaveBeenCalledWith(
      expect.objectContaining({ type: "hash" }),
    );
  });

  it("send uses a text memo when the anchor returns stellar_memo_type=text", async () => {
    const { result, fetchImpl } = setup({ pollIntervalMs: 0 });

    fetchImpl.mockResolvedValueOnce(
      response({
        ...TX_RESPONSE,
        stellar_memo_type: "text",
        stellar_memo: "inv-123",
      }),
    );

    await act(async () => {
      await result.current.send({
        assetCode: ASSET_CODE,
        assetIssuer: ASSET_ISSUER,
        amount: "100",
        authToken: AUTH_TOKEN,
        senderAccount: SENDER_ACCOUNT,
        secret: SECRET,
      });
    });

    expect(MockMemo.text).toHaveBeenCalledWith("inv-123");
    expect(builder.addMemo).toHaveBeenCalledWith(
      expect.objectContaining({ type: "text" }),
    );
  });

  it("send uses an id memo when the anchor returns stellar_memo_type=id", async () => {
    const { result, fetchImpl } = setup({ pollIntervalMs: 0 });

    fetchImpl.mockResolvedValueOnce(
      response({
        ...TX_RESPONSE,
        stellar_memo_type: "id",
        stellar_memo: "99999",
      }),
    );

    await act(async () => {
      await result.current.send({
        assetCode: ASSET_CODE,
        assetIssuer: ASSET_ISSUER,
        amount: "100",
        authToken: AUTH_TOKEN,
        senderAccount: SENDER_ACCOUNT,
        secret: SECRET,
      });
    });

    expect(MockMemo.id).toHaveBeenCalledWith("99999");
    expect(builder.addMemo).toHaveBeenCalledWith(
      expect.objectContaining({ type: "id" }),
    );
  });

  // ── send — failure modes ───────────────────────────────────────────────────

  it("failure: anchor POST /transactions returns 400 — sets error, skips payment", async () => {
    const { result, fetchImpl } = setup();

    fetchImpl.mockResolvedValueOnce(
      response({ error: "asset not supported" }, 400),
    );

    let thrown: unknown;
    await act(async () => {
      thrown = await result.current
        .send({
          assetCode: "NOPE",
          assetIssuer: ASSET_ISSUER,
          amount: "100",
          authToken: AUTH_TOKEN,
          senderAccount: SENDER_ACCOUNT,
          secret: SECRET,
        })
        .catch((e) => e);
    });

    expect(thrown).toBeInstanceOf(Error);
    expect(result.current.error?.message).toContain("asset not supported");
    expect(result.current.status).toBe("error");
    expect(result.current.loading).toBe(false);
    expect(mockSubmitTransaction).not.toHaveBeenCalled();
  });

  it("failure: Horizon loadAccount rejects — sets error, does not submit", async () => {
    const { result, fetchImpl } = setup();

    fetchImpl.mockResolvedValueOnce(response(TX_RESPONSE));
    mockLoadAccount.mockRejectedValueOnce(new Error("Account not found"));

    let thrown: unknown;
    await act(async () => {
      thrown = await result.current
        .send({
          assetCode: ASSET_CODE,
          assetIssuer: ASSET_ISSUER,
          amount: "100",
          authToken: AUTH_TOKEN,
          senderAccount: SENDER_ACCOUNT,
          secret: SECRET,
        })
        .catch((e) => e);
    });

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain("Account not found");
    expect(result.current.status).toBe("error");
    expect(mockSubmitTransaction).not.toHaveBeenCalled();
  });

  it("failure: Horizon submitTransaction rejects — sets error", async () => {
    const { result, fetchImpl } = setup();

    fetchImpl.mockResolvedValueOnce(response(TX_RESPONSE));
    mockSubmitTransaction.mockRejectedValueOnce(new Error("op_no_destination"));

    let thrown: unknown;
    await act(async () => {
      thrown = await result.current
        .send({
          assetCode: ASSET_CODE,
          assetIssuer: ASSET_ISSUER,
          amount: "100",
          authToken: AUTH_TOKEN,
          senderAccount: SENDER_ACCOUNT,
          secret: SECRET,
        })
        .catch((e) => e);
    });

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain("op_no_destination");
    expect(result.current.status).toBe("error");
  });

  // ── no-secret (external wallet) path ──────────────────────────────────────

  it("without a secret, creates the anchor tx, transitions to pending without submitting", async () => {
    const { result, fetchImpl } = setup({ pollIntervalMs: 0 });

    fetchImpl.mockResolvedValueOnce(response(TX_RESPONSE));

    await act(async () => {
      await result.current.send({
        assetCode: ASSET_CODE,
        assetIssuer: ASSET_ISSUER,
        amount: "100",
        authToken: AUTH_TOKEN,
        senderAccount: SENDER_ACCOUNT,
        // no secret — caller owns signing/submission
      });
    });

    expect(result.current.pendingTx?.id).toBe("sep31-tx-1");
    expect(result.current.status).toBe("pending");
    // Stellar submission must NOT have been attempted.
    expect(mockSubmitTransaction).not.toHaveBeenCalled();
    expect(result.current.error).toBeNull();
  });

  // ── polling ────────────────────────────────────────────────────────────────

  it("polls /transactions/:id and updates transaction state", async () => {
    const onUpdate = jest.fn();
    const { result, fetchImpl } = setup({ pollIntervalMs: 1000, onUpdate });

    fetchImpl.mockResolvedValueOnce(response(TX_RESPONSE));
    fetchImpl.mockResolvedValueOnce(response(TX_STATUS_PENDING));
    fetchImpl.mockResolvedValueOnce(response(TX_STATUS_COMPLETED));

    await act(async () => {
      await result.current.send({
        assetCode: ASSET_CODE,
        assetIssuer: ASSET_ISSUER,
        amount: "100",
        authToken: AUTH_TOKEN,
        senderAccount: SENDER_ACCOUNT,
        secret: SECRET,
      });
    });

    expect(result.current.status).toBe("pending");

    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    await waitFor(() =>
      expect(result.current.transaction?.status).toBe("pending_stellar"),
    );
    expect(onUpdate).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    await waitFor(() => expect(result.current.status).toBe("completed"));
    expect(result.current.transaction?.status).toBe("completed");
    expect(onUpdate).toHaveBeenCalledTimes(2);
  });

  it("transitions to failed when the anchor reports status=error", async () => {
    const { result, fetchImpl } = setup({ pollIntervalMs: 1000 });

    fetchImpl.mockResolvedValueOnce(response(TX_RESPONSE));
    fetchImpl.mockResolvedValueOnce(
      response({ transaction: { id: "sep31-tx-1", status: "error" } }),
    );

    await act(async () => {
      await result.current.send({
        assetCode: ASSET_CODE,
        assetIssuer: ASSET_ISSUER,
        amount: "100",
        authToken: AUTH_TOKEN,
        senderAccount: SENDER_ACCOUNT,
        secret: SECRET,
      });
    });

    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    await waitFor(() => expect(result.current.status).toBe("failed"));
  });

  it("transitions to failed when the anchor reports status=refunded", async () => {
    const { result, fetchImpl } = setup({ pollIntervalMs: 1000 });

    fetchImpl.mockResolvedValueOnce(response(TX_RESPONSE));
    fetchImpl.mockResolvedValueOnce(
      response({ transaction: { id: "sep31-tx-1", status: "refunded" } }),
    );

    await act(async () => {
      await result.current.send({
        assetCode: ASSET_CODE,
        assetIssuer: ASSET_ISSUER,
        amount: "100",
        authToken: AUTH_TOKEN,
        senderAccount: SENDER_ACCOUNT,
        secret: SECRET,
      });
    });

    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    await waitFor(() => expect(result.current.status).toBe("failed"));
  });

  it("pollTransaction fetches /transactions/:id independently", async () => {
    const { result, fetchImpl } = setup();

    fetchImpl.mockResolvedValueOnce(response(TX_STATUS_COMPLETED));

    await act(async () => {
      await result.current.pollTransaction("sep31-tx-1", AUTH_TOKEN);
    });

    const [url] = fetchImpl.mock.calls[0] as [string];
    expect(url).toBe(`${SERVER}/transactions/sep31-tx-1`);
    expect(result.current.transaction?.status).toBe("completed");
  });

  it("stopPolling stops the interval", async () => {
    const { result, fetchImpl } = setup({ pollIntervalMs: 1000 });

    fetchImpl.mockResolvedValueOnce(response(TX_RESPONSE));

    await act(async () => {
      await result.current.send({
        assetCode: ASSET_CODE,
        assetIssuer: ASSET_ISSUER,
        amount: "100",
        authToken: AUTH_TOKEN,
        senderAccount: SENDER_ACCOUNT,
        secret: SECRET,
      });
    });

    act(() => {
      result.current.stopPolling();
    });

    const callsBefore = fetchImpl.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(fetchImpl.mock.calls.length).toBe(callsBefore);
  });

  // ── loading flag ───────────────────────────────────────────────────────────

  it("sets loading true during send and false after", async () => {
    let resolvePost!: (r: Response) => void;
    const { result, fetchImpl } = setup({ pollIntervalMs: 0 });

    fetchImpl.mockImplementationOnce(
      () => new Promise<Response>((resolve) => (resolvePost = resolve)),
    );

    let pending!: Promise<unknown>;
    act(() => {
      pending = result.current.send({
        assetCode: ASSET_CODE,
        assetIssuer: ASSET_ISSUER,
        amount: "100",
        authToken: AUTH_TOKEN,
        senderAccount: SENDER_ACCOUNT,
        secret: SECRET,
      });
    });

    await waitFor(() => expect(result.current.loading).toBe(true));

    await act(async () => {
      resolvePost(response(TX_RESPONSE));
      await pending;
    });

    expect(result.current.loading).toBe(false);
  });

  // ── reset ──────────────────────────────────────────────────────────────────

  it("reset clears all state and stops polling", async () => {
    const { result, fetchImpl } = setup({ pollIntervalMs: 1000 });

    fetchImpl.mockResolvedValueOnce(response(TX_RESPONSE));

    await act(async () => {
      await result.current.send({
        assetCode: ASSET_CODE,
        assetIssuer: ASSET_ISSUER,
        amount: "100",
        authToken: AUTH_TOKEN,
        senderAccount: SENDER_ACCOUNT,
        secret: SECRET,
      });
    });

    act(() => {
      result.current.reset();
    });

    expect(result.current.status).toBe("idle");
    expect(result.current.pendingTx).toBeUndefined();
    expect(result.current.transaction).toBeUndefined();
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);

    const callsBefore = fetchImpl.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(fetchImpl.mock.calls.length).toBe(callsBefore);
  });
});
