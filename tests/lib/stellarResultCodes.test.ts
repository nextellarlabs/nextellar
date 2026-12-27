import { decodeResultCodes } from "../../src/templates/default/src/lib/stellarResultCodes";

describe("decodeResultCodes", () => {
  it("prefers the first failing operation code over the transaction code", () => {
    const result = decodeResultCodes({
      transaction: "tx_failed",
      operations: ["op_success", "op_no_destination"],
    });
    expect(result.reason).toMatch(/destination account does not exist/i);
    expect(result.transactionCode).toBe("tx_failed");
    expect(result.operationCodes).toEqual(["op_success", "op_no_destination"]);
  });

  it("falls back to the transaction code description when no operation failed", () => {
    const result = decodeResultCodes({
      transaction: "tx_bad_seq",
      operations: ["op_success"],
    });
    expect(result.reason).toMatch(/sequence number does not match/i);
  });

  it("falls back to the raw code string for an unrecognized operation code", () => {
    const result = decodeResultCodes({ operations: ["op_some_future_code"] });
    expect(result.reason).toBe("Operation failed: op_some_future_code");
  });

  it("falls back to the raw code string for an unrecognized transaction code", () => {
    const result = decodeResultCodes({ transaction: "tx_some_future_code" });
    expect(result.reason).toBe("Transaction failed: tx_some_future_code");
  });

  it("returns a generic fallback when no codes object is provided at all", () => {
    expect(decodeResultCodes(undefined).reason).toBe(
      "Transaction failed for an unknown reason.",
    );
  });

  it("returns a generic fallback for an empty codes object", () => {
    expect(decodeResultCodes({}).reason).toBe(
      "Transaction failed for an unknown reason.",
    );
  });

  it("decodes op_underfunded, op_no_trust, and op_line_full distinctly", () => {
    expect(
      decodeResultCodes({ operations: ["op_underfunded"] }).reason,
    ).toMatch(/not have enough balance/i);
    expect(decodeResultCodes({ operations: ["op_no_trust"] }).reason).toMatch(
      /does not have a trustline/i,
    );
    expect(decodeResultCodes({ operations: ["op_line_full"] }).reason).toMatch(
      /limit for this asset would be exceeded/i,
    );
  });

  it("decodes newly added transaction result codes", () => {
    expect(
      decodeResultCodes({ transaction: "tx_fee_bump_inner_failed" }).reason,
    ).toMatch(/inner transaction.*fee-bump/i);
    expect(
      decodeResultCodes({ transaction: "tx_bad_sponsorship" }).reason,
    ).toMatch(/sponsorship is not confirmed/i);
    expect(
      decodeResultCodes({ transaction: "tx_bad_min_seq_age_or_gap" }).reason,
    ).toMatch(/minimum sequence age or sequence gap/i);
    expect(decodeResultCodes({ transaction: "tx_malformed" }).reason).toMatch(
      /malformed/i,
    );
    expect(
      decodeResultCodes({ transaction: "tx_soroban_invalid" }).reason,
    ).toMatch(/soroban/i);
  });

  it("decodes newly added operation result codes", () => {
    expect(
      decodeResultCodes({ operations: ["op_src_no_trust"] }).reason,
    ).toMatch(/source account does not have a trustline/i);
    expect(
      decodeResultCodes({ operations: ["op_src_not_authorized"] }).reason,
    ).toMatch(/source account is not authorized/i);
    expect(
      decodeResultCodes({ operations: ["op_under_dest_min"] }).reason,
    ).toMatch(/minimum.*amount/i);
    expect(
      decodeResultCodes({ operations: ["op_over_source_max"] }).reason,
    ).toMatch(/maximum.*amount/i);
    expect(
      decodeResultCodes({ operations: ["op_not_supported"] }).reason,
    ).toMatch(/not supported/i);
  });

  it("decodes fee-bump inner_transaction operation failures ahead of tx_fee_bump_inner_failed", () => {
    const result = decodeResultCodes({
      transaction: "tx_fee_bump_inner_failed",
      inner_transaction: {
        transaction: "tx_failed",
        operations: ["op_success", "op_under_dest_min"],
      },
    });
    expect(result.transactionCode).toBe("tx_fee_bump_inner_failed");
    expect(result.innerTransactionCode).toBe("tx_failed");
    expect(result.innerOperationCodes).toEqual([
      "op_success",
      "op_under_dest_min",
    ]);
    expect(result.reason).toMatch(/minimum.*amount/i);
  });

  it("decodes fee-bump inner_transaction transaction-level failures", () => {
    const result = decodeResultCodes({
      transaction: "tx_fee_bump_inner_failed",
      inner_transaction: {
        transaction: "tx_bad_min_seq_age_or_gap",
      },
    });
    expect(result.transactionCode).toBe("tx_fee_bump_inner_failed");
    expect(result.innerTransactionCode).toBe("tx_bad_min_seq_age_or_gap");
    expect(result.reason).toMatch(/minimum sequence age or sequence gap/i);
  });

  it("falls back cleanly for unrecognized fee-bump inner_transaction codes", () => {
    const result = decodeResultCodes({
      transaction: "tx_fee_bump_inner_failed",
      inner_transaction: {
        transaction: "tx_future_inner_code",
      },
    });
    expect(result.reason).toBe("Transaction failed: tx_future_inner_code");
  });
});
