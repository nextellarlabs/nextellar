/**
 * @jest-environment node
 */
import { jest } from "@jest/globals";
// Imported from the root package's @stellar/stellar-sdk: the template has no
// installed node_modules of its own in this repo (CI never installs one), so
// soroban-helpers.ts resolves this same copy and instanceof checks line up.
import {
  Account,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
  xdr,
  SorobanDataBuilder,
} from "@stellar/stellar-sdk";
import {
  buildFeeBumpTransaction,
  sendTransactionWithRetry,
  simulateAndRestoreIfNeeded,
  pollTransactionStatus,
} from "../../src/templates/default/src/lib/soroban-helpers";

const SOURCE_KEYPAIR = Keypair.random();
const FEE_SOURCE_KEYPAIR = Keypair.random();

function buildInnerTx(fee = "100") {
  const account = new Account(SOURCE_KEYPAIR.publicKey(), "0");
  return new TransactionBuilder(account, {
    fee,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({
        destination: FEE_SOURCE_KEYPAIR.publicKey(),
        asset: Asset.native(),
        amount: "1",
      }),
    )
    .setTimeout(30)
    .build();
}

describe("buildFeeBumpTransaction (#923)", () => {
  it("wraps the inner transaction in a fee-bump envelope with the correct total fee", () => {
    const inner = buildInnerTx("100");

    // 1 inner operation, no Soroban resource fee: total = baseFee * (1 + 1).
    const bumped = buildFeeBumpTransaction(
      inner,
      FEE_SOURCE_KEYPAIR.publicKey(),
      "1000",
      Networks.TESTNET,
    );

    expect(bumped.innerTransaction.hash().equals(inner.hash())).toBe(true);
    expect(bumped.feeSource).toBe(FEE_SOURCE_KEYPAIR.publicKey());
    expect(bumped.fee).toBe("2000");
  });

  it("propagates the SDK error when baseFee is below the inner transaction rate", () => {
    // buildInnerTx('1000') has 1 operation, so its own per-operation rate is
    // 1000. A fee-bump baseFee below that is invalid — the underlying SDK
    // call throws its own descriptive error, which this helper does not
    // wrap or swallow.
    const inner = buildInnerTx("1000");

    expect(() =>
      buildFeeBumpTransaction(
        inner,
        FEE_SOURCE_KEYPAIR.publicKey(),
        "500",
        Networks.TESTNET,
      ),
    ).toThrow(/Invalid baseFee/i);
  });

  it("produces a transaction signable by the fee source", () => {
    const inner = buildInnerTx("100");
    const bumped = buildFeeBumpTransaction(
      inner,
      FEE_SOURCE_KEYPAIR.publicKey(),
      "1000",
      Networks.TESTNET,
    );

    expect(() => bumped.sign(FEE_SOURCE_KEYPAIR)).not.toThrow();
    expect(bumped.signatures.length).toBe(1);
  });
});

describe("simulateAndRestoreIfNeeded (#923)", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("returns restored:false when simulation succeeds without needing a restore", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    jest.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      result: { retval: xdr.ScVal.scvVoid() },
    } as never);

    const tx = buildInnerTx();
    const result = await simulateAndRestoreIfNeeded(
      server,
      tx,
      FEE_SOURCE_KEYPAIR.publicKey(),
      FEE_SOURCE_KEYPAIR,
      Networks.TESTNET,
    );

    expect(result).toEqual({ restored: false });
  });

  it("throws when simulation fails for a reason other than needing a restore", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    jest.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      error: "host invocation failed",
    } as never);

    const tx = buildInnerTx();
    await expect(
      simulateAndRestoreIfNeeded(
        server,
        tx,
        FEE_SOURCE_KEYPAIR.publicKey(),
        FEE_SOURCE_KEYPAIR,
        Networks.TESTNET,
      ),
    ).rejects.toThrow(/simulation failed/i);
  });

  it("builds, signs, and submits a restore transaction when the simulation asks for one", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");

    const sorobanData = new SorobanDataBuilder();
    jest.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      // isSimulationRestore() requires a top-level transactionData (the
      // same field isSimulationSuccess checks for) in addition to
      // restorePreamble — this matches the real RPC response shape for a
      // "succeeded but has expired ledger entries" simulation.
      transactionData: sorobanData,
      restorePreamble: {
        minResourceFee: "5000",
        transactionData: sorobanData,
      },
    } as never);

    jest
      .spyOn(rpc.Server.prototype, "getAccount")
      .mockResolvedValue(
        new Account(FEE_SOURCE_KEYPAIR.publicKey(), "41") as never,
      );

    jest.spyOn(rpc.Server.prototype, "sendTransaction").mockResolvedValue({
      status: "PENDING",
      hash: "restore-tx-hash",
    } as never);

    jest.spyOn(rpc.Server.prototype, "getTransaction").mockResolvedValue({
      status: rpc.Api.GetTransactionStatus.SUCCESS,
    } as never);

    const tx = buildInnerTx();
    const result = await simulateAndRestoreIfNeeded(
      server,
      tx,
      FEE_SOURCE_KEYPAIR.publicKey(),
      FEE_SOURCE_KEYPAIR,
      Networks.TESTNET,
    );

    expect(result).toEqual({
      restored: true,
      restoreTransactionHash: "restore-tx-hash",
    });
  });

  it("throws when the restore transaction fails to submit", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    const sorobanData = new SorobanDataBuilder();

    jest.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      transactionData: sorobanData,
      restorePreamble: { minResourceFee: "5000", transactionData: sorobanData },
    } as never);
    jest
      .spyOn(rpc.Server.prototype, "getAccount")
      .mockResolvedValue(
        new Account(FEE_SOURCE_KEYPAIR.publicKey(), "41") as never,
      );
    jest.spyOn(rpc.Server.prototype, "sendTransaction").mockResolvedValue({
      status: "ERROR",
      errorResult: { code: "tx_bad_seq" },
    } as never);

    const tx = buildInnerTx();
    await expect(
      simulateAndRestoreIfNeeded(
        server,
        tx,
        FEE_SOURCE_KEYPAIR.publicKey(),
        FEE_SOURCE_KEYPAIR,
        Networks.TESTNET,
      ),
    ).rejects.toThrow(/failed to submit/i);
  });

  it("throws when the restore transaction does not succeed", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    const sorobanData = new SorobanDataBuilder();

    jest.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      transactionData: sorobanData,
      restorePreamble: { minResourceFee: "5000", transactionData: sorobanData },
    } as never);
    jest
      .spyOn(rpc.Server.prototype, "getAccount")
      .mockResolvedValue(
        new Account(FEE_SOURCE_KEYPAIR.publicKey(), "41") as never,
      );
    jest.spyOn(rpc.Server.prototype, "sendTransaction").mockResolvedValue({
      status: "PENDING",
      hash: "restore-tx-hash",
    } as never);
    jest.spyOn(rpc.Server.prototype, "getTransaction").mockResolvedValue({
      status: rpc.Api.GetTransactionStatus.FAILED,
    } as never);

    const tx = buildInnerTx();
    await expect(
      simulateAndRestoreIfNeeded(
        server,
        tx,
        FEE_SOURCE_KEYPAIR.publicKey(),
        FEE_SOURCE_KEYPAIR,
        Networks.TESTNET,
      ),
    ).rejects.toThrow(/did not succeed/i);
  });
});

describe("pollTransactionStatus (#923)", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("returns immediately once the status leaves NOT_FOUND", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    jest.spyOn(rpc.Server.prototype, "getTransaction").mockResolvedValue({
      status: rpc.Api.GetTransactionStatus.SUCCESS,
    } as never);

    const result = await pollTransactionStatus(server, "some-hash");
    expect(result.status).toBe(rpc.Api.GetTransactionStatus.SUCCESS);
  });

  it("polls until the status resolves, then returns it", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    const spy = jest.spyOn(rpc.Server.prototype, "getTransaction");
    spy
      .mockResolvedValueOnce({
        status: rpc.Api.GetTransactionStatus.NOT_FOUND,
      } as never)
      .mockResolvedValueOnce({
        status: rpc.Api.GetTransactionStatus.NOT_FOUND,
      } as never)
      .mockResolvedValueOnce({
        status: rpc.Api.GetTransactionStatus.SUCCESS,
      } as never);

    const result = await pollTransactionStatus(server, "some-hash", {
      intervalMs: 1,
    });
    expect(result.status).toBe(rpc.Api.GetTransactionStatus.SUCCESS);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it("throws once timeoutMs elapses while still NOT_FOUND", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    jest.spyOn(rpc.Server.prototype, "getTransaction").mockResolvedValue({
      status: rpc.Api.GetTransactionStatus.NOT_FOUND,
    } as never);

    await expect(
      pollTransactionStatus(server, "some-hash", {
        timeoutMs: 5,
        intervalMs: 2,
      }),
    ).rejects.toThrow(/timed out/i);
  });

  it("accepts the timeout option alias (#1393)", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    jest.spyOn(rpc.Server.prototype, "getTransaction").mockResolvedValue({
      status: rpc.Api.GetTransactionStatus.NOT_FOUND,
    } as never);

    await expect(
      pollTransactionStatus(server, "some-hash", {
        timeout: 5,
        intervalMs: 2,
      }),
    ).rejects.toThrow(/after 5ms/i);
  });

  it("tolerates transient network errors up to maxTransientErrors and recovers (#1393)", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    const spy = jest.spyOn(rpc.Server.prototype, "getTransaction");
    spy
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockRejectedValueOnce(new Error("502 Bad Gateway"))
      .mockResolvedValueOnce({
        status: rpc.Api.GetTransactionStatus.NOT_FOUND,
      } as never)
      .mockRejectedValueOnce(new Error("ETIMEDOUT"))
      .mockResolvedValueOnce({
        status: rpc.Api.GetTransactionStatus.SUCCESS,
      } as never);

    const result = await pollTransactionStatus(server, "some-hash", {
      intervalMs: 1,
      maxTransientErrors: 2,
    });

    expect(result.status).toBe(rpc.Api.GetTransactionStatus.SUCCESS);
    expect(spy).toHaveBeenCalledTimes(5);
  });

  it("throws once consecutive transient network errors exceed maxTransientErrors (#1393)", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    const spy = jest
      .spyOn(rpc.Server.prototype, "getTransaction")
      .mockRejectedValue(new Error("socket hang up"));

    await expect(
      pollTransactionStatus(server, "some-hash", {
        intervalMs: 1,
        maxTransientErrors: 2,
      }),
    ).rejects.toThrow(/3 consecutive errors.*socket hang up/i);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it("rejects immediately when AbortSignal is already aborted (#1393)", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    const spy = jest.spyOn(rpc.Server.prototype, "getTransaction");
    const controller = new AbortController();
    controller.abort();

    await expect(
      pollTransactionStatus(server, "some-hash", {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("aborts promptly when AbortSignal fires between poll attempts (#1393)", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    const controller = new AbortController();
    jest
      .spyOn(rpc.Server.prototype, "getTransaction")
      .mockImplementation(async () => {
        setTimeout(() => controller.abort(), 5);
        return {
          status: rpc.Api.GetTransactionStatus.NOT_FOUND,
        } as never;
      });

    await expect(
      pollTransactionStatus(server, "some-hash", {
        timeoutMs: 10_000,
        intervalMs: 5_000,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("sendTransactionWithRetry & restore send status paths (#1393)", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function mockRestoreSimulation() {
    const sorobanData = new SorobanDataBuilder();
    jest.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      transactionData: sorobanData,
      restorePreamble: { minResourceFee: "5000", transactionData: sorobanData },
    } as never);
    jest
      .spyOn(rpc.Server.prototype, "getAccount")
      .mockResolvedValue(
        new Account(FEE_SOURCE_KEYPAIR.publicKey(), "41") as never,
      );
  }

  it("retries TRY_AGAIN_LATER with backoff and succeeds when PENDING is returned", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    const tx = buildInnerTx();
    const sendSpy = jest.spyOn(rpc.Server.prototype, "sendTransaction");
    sendSpy
      .mockResolvedValueOnce({ status: "TRY_AGAIN_LATER" } as never)
      .mockResolvedValueOnce({ status: "TRY_AGAIN_LATER" } as never)
      .mockResolvedValueOnce({
        status: "PENDING",
        hash: "pending-hash",
      } as never);

    const res = await sendTransactionWithRetry(server, tx, {
      maxSendRetries: 3,
      sendRetryBaseDelayMs: 1,
      sendRetryMaxDelayMs: 5,
    });

    expect(res).toEqual({ status: "PENDING", hash: "pending-hash" });
    expect(sendSpy).toHaveBeenCalledTimes(3);
  });

  it("throws when TRY_AGAIN_LATER exhausts maxSendRetries", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    const tx = buildInnerTx();
    const sendSpy = jest
      .spyOn(rpc.Server.prototype, "sendTransaction")
      .mockResolvedValue({ status: "TRY_AGAIN_LATER" } as never);

    await expect(
      sendTransactionWithRetry(server, tx, {
        maxSendRetries: 2,
        sendRetryBaseDelayMs: 1,
      }),
    ).rejects.toThrow(/TRY_AGAIN_LATER/i);
    expect(sendSpy).toHaveBeenCalledTimes(3);
  });

  it("treats DUPLICATE as already submitted and proceeds to poll in simulateAndRestoreIfNeeded", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    mockRestoreSimulation();

    const sendSpy = jest
      .spyOn(rpc.Server.prototype, "sendTransaction")
      .mockResolvedValue({
        status: "DUPLICATE",
        hash: "duplicate-restore-hash",
      } as never);
    const pollSpy = jest
      .spyOn(rpc.Server.prototype, "getTransaction")
      .mockResolvedValue({
        status: rpc.Api.GetTransactionStatus.SUCCESS,
      } as never);

    const result = await simulateAndRestoreIfNeeded(
      server,
      buildInnerTx(),
      FEE_SOURCE_KEYPAIR.publicKey(),
      FEE_SOURCE_KEYPAIR,
      Networks.TESTNET,
      { intervalMs: 1 },
    );

    expect(result).toEqual({
      restored: true,
      restoreTransactionHash: "duplicate-restore-hash",
    });
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(pollSpy).toHaveBeenCalledWith("duplicate-restore-hash");
  });

  it("retries TRY_AGAIN_LATER inside simulateAndRestoreIfNeeded before polling", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    mockRestoreSimulation();

    const sendSpy = jest.spyOn(rpc.Server.prototype, "sendTransaction");
    sendSpy
      .mockResolvedValueOnce({ status: "TRY_AGAIN_LATER" } as never)
      .mockResolvedValueOnce({
        status: "PENDING",
        hash: "retried-restore-hash",
      } as never);
    jest.spyOn(rpc.Server.prototype, "getTransaction").mockResolvedValue({
      status: rpc.Api.GetTransactionStatus.SUCCESS,
    } as never);

    const result = await simulateAndRestoreIfNeeded(
      server,
      buildInnerTx(),
      FEE_SOURCE_KEYPAIR.publicKey(),
      FEE_SOURCE_KEYPAIR,
      Networks.TESTNET,
      { sendRetryBaseDelayMs: 1, intervalMs: 1 },
    );

    expect(result).toEqual({
      restored: true,
      restoreTransactionHash: "retried-restore-hash",
    });
    expect(sendSpy).toHaveBeenCalledTimes(2);
  });

  it("throws immediately on ERROR without retrying", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    const sendSpy = jest
      .spyOn(rpc.Server.prototype, "sendTransaction")
      .mockResolvedValue({
        status: "ERROR",
        errorResult: { code: "tx_bad_auth" },
      } as never);

    await expect(
      sendTransactionWithRetry(server, buildInnerTx(), {
        maxSendRetries: 3,
        sendRetryBaseDelayMs: 1,
      }),
    ).rejects.toThrow(/failed to submit/i);
    expect(sendSpy).toHaveBeenCalledTimes(1);
  });

  it("aborts TRY_AGAIN_LATER retries when AbortSignal fires", async () => {
    const server = new rpc.Server("https://soroban-testnet.stellar.org");
    const controller = new AbortController();
    jest
      .spyOn(rpc.Server.prototype, "sendTransaction")
      .mockImplementation(async () => {
        setTimeout(() => controller.abort(), 5);
        return { status: "TRY_AGAIN_LATER" } as never;
      });

    await expect(
      sendTransactionWithRetry(server, buildInnerTx(), {
        maxSendRetries: 3,
        sendRetryBaseDelayMs: 5_000,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
