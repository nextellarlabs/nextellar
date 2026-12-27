import { jest } from "@jest/globals";
import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
} from "@stellar/stellar-sdk";
import {
  clearFeeStatsCache,
  DEFAULT_MAX_FEE_STROOPS,
  resolveBaseFee,
  type FeeStatsServerLike,
} from "../../src/templates/default/src/lib/horizon-fees";
import { buildMultisigTransactionWithFeeStats } from "../../src/templates/default/src/lib/multisig";

describe("horizon-fees (#1400)", () => {
  beforeEach(() => {
    clearFeeStatsCache();
  });

  it("reads fee_stats and selects the configured percentile", async () => {
    const feeStats = jest.fn(async () => ({
      last_ledger_base_fee: "100",
      fee_charged: {
        mode: "200",
        p50: "400",
        p70: "1200",
        p90: "3500",
        max: "10000",
      },
    }));
    const server: FeeStatsServerLike = {
      serverURL: "https://horizon-testnet.stellar.org",
      feeStats,
    };

    const defaultFee = await resolveBaseFee(server);
    expect(defaultFee).toBe("1200");

    const p90Fee = await resolveBaseFee(server, { percentile: "p90" });
    expect(p90Fee).toBe("3500");

    // Second call used cache instead of querying Horizon again.
    expect(feeStats).toHaveBeenCalledTimes(1);
  });

  it("caps surge fees at maxFeeStroops", async () => {
    const server: FeeStatsServerLike = {
      serverURL: "https://surge.stellar.org",
      feeStats: async () => ({
        fee_charged: { p70: "999999" },
      }),
    };

    expect(await resolveBaseFee(server)).toBe(String(DEFAULT_MAX_FEE_STROOPS));
    expect(await resolveBaseFee(server, { maxFeeStroops: 5000 })).toBe("5000");
  });

  it("floors fees below BASE_FEE at BASE_FEE", async () => {
    const server: FeeStatsServerLike = {
      serverURL: "https://low-fee.stellar.org",
      feeStats: async () => ({
        fee_charged: { p70: "10" },
      }),
    };

    expect(await resolveBaseFee(server)).toBe(BASE_FEE);
  });

  it("honors explicit fee override without calling fee_stats and rejects invalid fees", async () => {
    const feeStats = jest.fn(async () => ({ fee_charged: { p70: "2500" } }));
    const server: FeeStatsServerLike = {
      serverURL: "https://override.stellar.org",
      feeStats,
    };

    expect(await resolveBaseFee(server, { fee: 750 })).toBe("750");
    expect(await resolveBaseFee(server, { fee: "1500" })).toBe("1500");
    expect(feeStats).not.toHaveBeenCalled();

    await expect(resolveBaseFee(server, { fee: 0 })).rejects.toThrow(/Invalid fee/i);
    await expect(resolveBaseFee(server, { fee: -10 })).rejects.toThrow(/Invalid fee/i);
    await expect(resolveBaseFee(server, { fee: "abc" })).rejects.toThrow(/Invalid fee/i);
  });

  it("refreshes cache after cacheTtlMs expires or when forceRefresh is true", async () => {
    let now = 1_000;
    const feeStats = jest
      .fn<() => Promise<{ fee_charged: { p70: string } }>>()
      .mockResolvedValueOnce({ fee_charged: { p70: "500" } })
      .mockResolvedValueOnce({ fee_charged: { p70: "1800" } })
      .mockResolvedValueOnce({ fee_charged: { p70: "2400" } });

    const server: FeeStatsServerLike = {
      serverURL: "https://ttl.stellar.org",
      feeStats,
    };

    expect(await resolveBaseFee(server, { cacheTtlMs: 5_000, now: () => now })).toBe("500");
    now += 4_999;
    expect(await resolveBaseFee(server, { cacheTtlMs: 5_000, now: () => now })).toBe("500");
    expect(feeStats).toHaveBeenCalledTimes(1);

    now += 1;
    expect(await resolveBaseFee(server, { cacheTtlMs: 5_000, now: () => now })).toBe("1800");
    expect(feeStats).toHaveBeenCalledTimes(2);

    expect(
      await resolveBaseFee(server, { cacheTtlMs: 5_000, forceRefresh: true, now: () => now }),
    ).toBe("2400");
    expect(feeStats).toHaveBeenCalledTimes(3);
  });

  it("falls back to BASE_FEE when fee_stats fails, is missing, or returns malformed data", async () => {
    const failingServer: FeeStatsServerLike = {
      serverURL: "https://failing.stellar.org",
      feeStats: async () => {
        throw new Error("503 Service Unavailable");
      },
    };
    expect(await resolveBaseFee(failingServer)).toBe(BASE_FEE);

    const malformedServer: FeeStatsServerLike = {
      serverURL: "https://malformed.stellar.org",
      feeStats: async () => ({ fee_charged: { p70: "not-a-number" } }),
    };
    expect(await resolveBaseFee(malformedServer)).toBe(BASE_FEE);

    expect(await resolveBaseFee({})).toBe(BASE_FEE);
    expect(await resolveBaseFee(null, { fallbackFee: "300" })).toBe("300");
  });

  it("wires surge-aware fee_stats into buildMultisigTransactionWithFeeStats", async () => {
    const sourceKp = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3));
    const destKp = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 4));
    const source = new Account(sourceKp.publicKey(), "10");
    const server: FeeStatsServerLike = {
      serverURL: "https://multisig.stellar.org",
      feeStats: async () => ({
        fee_charged: { p70: "1400", p95: "6000" },
      }),
    };

    const tx = await buildMultisigTransactionWithFeeStats({
      source,
      operations: [
        Operation.payment({
          destination: destKp.publicKey(),
          asset: Asset.native(),
          amount: "5",
        }),
      ],
      networkPassphrase: Networks.TESTNET,
      server,
      feePercentile: "p95",
      maxFeeStroops: 4000,
    });
    expect(tx.fee).toBe("4000");

    const overrideTx = await buildMultisigTransactionWithFeeStats({
      source: new Account(sourceKp.publicKey(), "11"),
      operations: [
        Operation.payment({
          destination: destKp.publicKey(),
          asset: Asset.native(),
          amount: "5",
        }),
      ],
      networkPassphrase: Networks.TESTNET,
      server,
      fee: 900,
    });
    expect(overrideTx.fee).toBe("900");
  });
});
