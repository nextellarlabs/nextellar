import { jest } from "@jest/globals";
import {
  submitTransactionWithTimeoutRecovery,
  type HorizonSubmitServerLike,
  type SubmissionStatus,
} from "../../src/templates/default/src/lib/horizon-submit";

function makeTx(hashByte = 0xab) {
  const bytes = new Uint8Array(32).fill(hashByte);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return {
    tx: { hash: () => bytes },
    hex,
  };
}

function httpError(status: number, message = `HTTP ${status}`) {
  return Object.assign(new Error(message), { response: { status } });
}

describe("horizon-submit 504 timeout recovery (#1401)", () => {
  it("resolves immediately on normal submission without polling", async () => {
    const { tx, hex } = makeTx(1);
    const statuses: SubmissionStatus[] = [];
    const txLookup = jest.fn();
    const server: HorizonSubmitServerLike = {
      submitTransaction: jest.fn(async () => ({ hash: hex, successful: true })),
      transactions: () => ({
        transaction: () => ({ call: txLookup }),
      }),
    };

    const res = await submitTransactionWithTimeoutRecovery(server, tx, {
      onStatusChange: (s) => statuses.push(s),
    });

    expect(res.hash).toBe(hex);
    expect(statuses).toEqual(["submitting", "confirmed"]);
    expect(txLookup).not.toHaveBeenCalled();
  });

  it("504 then success: polls by hash, surfaces pending state, and never resubmits", async () => {
    const { tx, hex } = makeTx(2);
    const statuses: SubmissionStatus[] = [];
    let now = 0;

    const submitTransaction = jest
      .fn<HorizonSubmitServerLike["submitTransaction"]>()
      .mockRejectedValueOnce(httpError(504, "Gateway Timeout"));

    const call = jest
      .fn<() => Promise<{ hash: string; successful: boolean }>>()
      .mockRejectedValueOnce(httpError(404, "Not Found"))
      .mockResolvedValueOnce({ hash: hex, successful: true });

    const transactionSpy = jest.fn(() => ({ call }));
    const server: HorizonSubmitServerLike = {
      submitTransaction,
      transactions: () => ({ transaction: transactionSpy }),
    };

    const res = await submitTransactionWithTimeoutRecovery(server, tx, {
      pollTimeoutMs: 10_000,
      pollIntervalMs: 2_000,
      onStatusChange: (s) => statuses.push(s),
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
    });

    expect(res).toEqual({ hash: hex, successful: true });
    expect(submitTransaction).toHaveBeenCalledTimes(1);
    expect(transactionSpy).toHaveBeenCalledWith(hex);
    expect(call).toHaveBeenCalledTimes(2);
    expect(statuses).toEqual(["submitting", "pending_timeout_check", "confirmed"]);
  });

  it("504 then not found: resubmits the exact identical envelope after bounded 404 window", async () => {
    const { tx, hex } = makeTx(3);
    const statuses: SubmissionStatus[] = [];
    let now = 0;

    const submitTransaction = jest
      .fn<HorizonSubmitServerLike["submitTransaction"]>()
      .mockRejectedValueOnce(httpError(504, "Transaction Timeout"))
      .mockResolvedValueOnce({ hash: hex, successful: true });

    const call = jest
      .fn<() => Promise<{ hash: string }>>()
      .mockRejectedValue(httpError(404, "Not Found"));

    const server: HorizonSubmitServerLike = {
      submitTransaction,
      transactions: () => ({
        transaction: () => ({ call }),
      }),
    };

    const res = await submitTransactionWithTimeoutRecovery(server, tx, {
      pollTimeoutMs: 6_000,
      pollIntervalMs: 3_000,
      maxResubmits: 1,
      onStatusChange: (s) => statuses.push(s),
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
    });

    expect(res).toEqual({ hash: hex, successful: true });
    expect(submitTransaction).toHaveBeenCalledTimes(2);
    // Exact same envelope object resubmitted — never rebuilt with a new sequence.
    expect(submitTransaction.mock.calls[0][0]).toBe(tx);
    expect(submitTransaction.mock.calls[1][0]).toBe(tx);
    expect(statuses).toEqual([
      "submitting",
      "pending_timeout_check",
      "submitting",
      "confirmed",
    ]);
  });

  it("504 then on-chain failure: throws without resubmitting", async () => {
    const { tx, hex } = makeTx(4);
    const statuses: SubmissionStatus[] = [];

    const submitTransaction = jest
      .fn<HorizonSubmitServerLike["submitTransaction"]>()
      .mockRejectedValueOnce(httpError(504));

    const server: HorizonSubmitServerLike = {
      submitTransaction,
      transactions: () => ({
        transaction: () => ({
          call: async () => ({ hash: hex, successful: false }),
        }),
      }),
    };

    await expect(
      submitTransactionWithTimeoutRecovery(server, tx, {
        onStatusChange: (s) => statuses.push(s),
      }),
    ).rejects.toThrow(/failed on-chain/i);

    expect(submitTransaction).toHaveBeenCalledTimes(1);
    expect(statuses).toEqual(["submitting", "pending_timeout_check", "failed"]);
  });

  it("does not resubmit when hash lookup fails with non-404 errors", async () => {
    const { tx } = makeTx(5);
    let now = 0;

    const submitTransaction = jest
      .fn<HorizonSubmitServerLike["submitTransaction"]>()
      .mockRejectedValueOnce(httpError(504));

    const server: HorizonSubmitServerLike = {
      submitTransaction,
      transactions: () => ({
        transaction: () => ({
          call: async () => {
            throw httpError(503, "Service Unavailable");
          },
        }),
      }),
    };

    await expect(
      submitTransactionWithTimeoutRecovery(server, tx, {
        pollTimeoutMs: 4_000,
        pollIntervalMs: 2_000,
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      }),
    ).rejects.toThrow(/504/);

    expect(submitTransaction).toHaveBeenCalledTimes(1);
  });

  it("propagates non-504 submission errors immediately without polling", async () => {
    const { tx } = makeTx(6);
    const statuses: SubmissionStatus[] = [];
    const lookup = jest.fn();

    const server: HorizonSubmitServerLike = {
      submitTransaction: jest.fn(async () => {
        throw httpError(400, "tx_bad_seq");
      }),
      transactions: () => ({
        transaction: () => ({ call: lookup }),
      }),
    };

    await expect(
      submitTransactionWithTimeoutRecovery(server, tx, {
        onStatusChange: (s) => statuses.push(s),
      }),
    ).rejects.toThrow(/tx_bad_seq/);

    expect(lookup).not.toHaveBeenCalled();
    expect(statuses).toEqual(["submitting", "failed"]);
  });
});
