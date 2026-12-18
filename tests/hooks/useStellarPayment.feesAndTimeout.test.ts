/**
 * @jest-environment jsdom
 *
 * Integration tests for surge-aware Horizon fee_stats (#1400) and
 * Horizon 504 submission timeout recovery (#1401) in `useStellarPayment`.
 */
import { jest } from "@jest/globals";
import { renderHook, act } from "@testing-library/react";

const mockLoadAccount = jest.fn();
const mockFeeStats = jest.fn();
const mockSubmitTransaction = jest.fn();
const mockTransactionLookupCall = jest.fn();
const mockTransactionLookup = jest.fn(() => ({
  call: mockTransactionLookupCall,
}));

await jest.unstable_mockModule("@stellar/stellar-sdk", async () => {
  const actual = await jest.requireActual<Record<string, unknown>>(
    "@stellar/stellar-sdk",
  );
  const actualHorizon = actual.Horizon as Record<string, unknown>;

  class MockHorizonServer {
    serverURL: string;
    constructor(url: string) {
      this.serverURL = url;
    }
    loadAccount = mockLoadAccount;
    feeStats = mockFeeStats;
    submitTransaction = mockSubmitTransaction;
    transactions = () => ({
      transaction: mockTransactionLookup,
    });
  }

  return {
    ...actual,
    Horizon: {
      ...actualHorizon,
      Server: MockHorizonServer,
    },
  };
});

const { Keypair, Account, Transaction, Networks } =
  (await import("@stellar/stellar-sdk")) as unknown as typeof import("@stellar/stellar-sdk");

const { clearFeeStatsCache } =
  await import("../../src/templates/default/src/lib/horizon-fees.js");
const { useStellarPayment } =
  await import("../../src/templates/default/src/hooks/useStellarPayment.js");

const SENDER_KP = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 31));
const FROM = SENDER_KP.publicKey();
const TO = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 32)).publicKey();

describe("useStellarPayment surge fees (#1400) & 504 recovery (#1401)", () => {
  let consoleErrorSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    jest.clearAllMocks();
    clearFeeStatsCache();
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    mockLoadAccount.mockResolvedValue(new Account(FROM, "10"));
    mockFeeStats.mockResolvedValue({
      last_ledger_base_fee: "100",
      fee_charged: { p50: "400", p70: "2500", p95: "9000" },
    });
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it("uses Horizon fee_stats percentile with cap and allows explicit fee override", async () => {
    const { result } = renderHook(() =>
      useStellarPayment({
        horizonUrl: "https://surge-test.stellar.org",
        feePercentile: "p95",
        maxFeeStroops: 5000,
      }),
    );

    let xdr!: string;
    await act(async () => {
      xdr = await result.current.buildPaymentXDR({
        from: FROM,
        to: TO,
        amount: "12.5",
      });
    });

    const parsed = new Transaction(xdr, Networks.TESTNET);
    expect(parsed.fee).toBe("5000");
    expect(mockFeeStats).toHaveBeenCalledTimes(1);

    // Explicit fee override bypasses fee_stats completely.
    let overrideXdr!: string;
    await act(async () => {
      overrideXdr = await result.current.buildPaymentXDR({
        from: FROM,
        to: TO,
        amount: "12.5",
        fee: 1750,
      });
    });
    expect(new Transaction(overrideXdr, Networks.TESTNET).fee).toBe("1750");
    expect(mockFeeStats).toHaveBeenCalledTimes(1);
  });

  it("recovers from Horizon 504 when hash lands on-chain and surfaces pending status", async () => {
    let now = 0;
    const observedStatuses: string[] = [];

    const { result } = renderHook(() =>
      useStellarPayment({
        horizonUrl: "https://timeout-test.stellar.org",
        timeoutRecovery: {
          pollTimeoutMs: 6_000,
          pollIntervalMs: 2_000,
          now: () => now,
          sleep: async (ms) => {
            now += ms;
          },
          onStatusChange: (status) => observedStatuses.push(status),
        },
      }),
    );

    let unsignedXdr!: string;
    await act(async () => {
      unsignedXdr = await result.current.buildPaymentXDR({
        from: FROM,
        to: TO,
        amount: "10",
      });
    });
    const signedTx = new Transaction(unsignedXdr, Networks.TESTNET);
    signedTx.sign(SENDER_KP);
    const expectedHash = signedTx.hash().toString("hex");

    mockSubmitTransaction.mockRejectedValueOnce(
      Object.assign(new Error("Gateway Timeout"), { response: { status: 504 } }),
    );
    mockTransactionLookupCall
      .mockRejectedValueOnce(
        Object.assign(new Error("Not Found"), { response: { status: 404 } }),
      )
      .mockResolvedValueOnce({ hash: expectedHash, successful: true });

    let res!: Awaited<ReturnType<typeof result.current.submitSignedXDR>>;
    await act(async () => {
      res = await result.current.submitSignedXDR(signedTx.toXDR());
    });

    expect(res.success).toBe(true);
    expect(res.txHash).toBe(expectedHash);
    expect(mockSubmitTransaction).toHaveBeenCalledTimes(1);
    expect(mockTransactionLookup).toHaveBeenCalledWith(expectedHash);
    expect(observedStatuses).toEqual([
      "submitting",
      "pending_timeout_check",
      "confirmed",
    ]);
    expect(result.current.submissionStatus).toBe("confirmed");
    expect(result.current.isPendingTimeoutCheck).toBe(false);
  });

  it("resubmits the identical signed envelope after 504 when hash is not found", async () => {
    let now = 0;
    const { result } = renderHook(() =>
      useStellarPayment({
        horizonUrl: "https://resubmit-test.stellar.org",
        timeoutRecovery: {
          pollTimeoutMs: 4_000,
          pollIntervalMs: 2_000,
          maxResubmits: 1,
          now: () => now,
          sleep: async (ms) => {
            now += ms;
          },
        },
      }),
    );

    let unsignedXdr!: string;
    await act(async () => {
      unsignedXdr = await result.current.buildPaymentXDR({
        from: FROM,
        to: TO,
        amount: "5",
      });
    });
    const signedTx = new Transaction(unsignedXdr, Networks.TESTNET);
    signedTx.sign(SENDER_KP);
    const expectedHash = signedTx.hash().toString("hex");

    mockSubmitTransaction
      .mockRejectedValueOnce(
        Object.assign(new Error("Gateway Timeout"), { response: { status: 504 } }),
      )
      .mockResolvedValueOnce({ hash: expectedHash, successful: true });
    mockTransactionLookupCall.mockRejectedValue(
      Object.assign(new Error("Not Found"), { response: { status: 404 } }),
    );

    let res!: Awaited<ReturnType<typeof result.current.submitSignedXDR>>;
    await act(async () => {
      res = await result.current.submitSignedXDR(signedTx.toXDR());
    });

    expect(res.success).toBe(true);
    expect(res.txHash).toBe(expectedHash);
    expect(mockSubmitTransaction).toHaveBeenCalledTimes(2);
    expect(mockSubmitTransaction.mock.calls[0][0]).toBe(
      mockSubmitTransaction.mock.calls[1][0],
    );
  });
});
