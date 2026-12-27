import { xdr } from "@stellar/stellar-sdk";
import {
  decodeSorobanEvent,
  decodeSorobanValue,
} from "../../src/templates/default/src/lib/soroban-event-decoder";

describe("Soroban event decoding helpers", () => {
  it("decodes typed topics and event data from sample XDR", () => {
    const event = {
      topic: [
        xdr.ScVal.scvSymbol("transfer").toXDR("base64"),
        xdr.ScVal.scvU32(7).toXDR("base64"),
      ],
      value: xdr.ScVal.scvString("hello").toXDR("base64"),
    };
    expect(decodeSorobanEvent(event)).toEqual({
      topics: ["transfer", 7],
      value: "hello",
    });
  });

  it("supports booleans and big integer values", () => {
    expect(decodeSorobanValue(xdr.ScVal.scvBool(true).toXDR("base64"))).toBe(
      true,
    );
    expect(
      decodeSorobanValue(
        xdr.ScVal.scvU64(xdr.Uint64.fromString("9007199254740993")).toXDR(
          "base64",
        ),
      ),
    ).toBe(9007199254740993n);
  });

  describe("i64 decoding", () => {
    it("decodes positive i64 values", () => {
      const val = xdr.ScVal.scvI64(xdr.Int64.fromString("12345")).toXDR(
        "base64",
      );
      expect(decodeSorobanValue(val)).toBe(12345n);
    });

    it("decodes negative i64 values", () => {
      const val = xdr.ScVal.scvI64(xdr.Int64.fromString("-12345")).toXDR(
        "base64",
      );
      expect(decodeSorobanValue(val)).toBe(-12345n);
    });

    it("decodes i64 max value", () => {
      const val = xdr.ScVal.scvI64(
        xdr.Int64.fromString("9223372036854775807"),
      ).toXDR("base64");
      expect(decodeSorobanValue(val)).toBe(9223372036854775807n);
    });

    it("decodes i64 min value", () => {
      const val = xdr.ScVal.scvI64(
        xdr.Int64.fromString("-9223372036854775808"),
      ).toXDR("base64");
      expect(decodeSorobanValue(val)).toBe(-9223372036854775808n);
    });
  });

  describe("u128 decoding", () => {
    it("decodes u128 zero", () => {
      const parts = new xdr.UInt128Parts({
        hi: xdr.Uint64.fromString("0"),
        lo: xdr.Uint64.fromString("0"),
      });
      const val = xdr.ScVal.scvU128(parts).toXDR("base64");
      expect(decodeSorobanValue(val)).toBe(0n);
    });

    it("decodes u128 small value in lo part", () => {
      const parts = new xdr.UInt128Parts({
        hi: xdr.Uint64.fromString("0"),
        lo: xdr.Uint64.fromString("12345"),
      });
      const val = xdr.ScVal.scvU128(parts).toXDR("base64");
      expect(decodeSorobanValue(val)).toBe(12345n);
    });

    it("decodes u128 with high bits set", () => {
      const parts = new xdr.UInt128Parts({
        hi: xdr.Uint64.fromString("1"),
        lo: xdr.Uint64.fromString("0"),
      });
      const val = xdr.ScVal.scvU128(parts).toXDR("base64");
      expect(decodeSorobanValue(val)).toBe(1n << 64n);
    });

    it("decodes u128 max value", () => {
      const parts = new xdr.UInt128Parts({
        hi: xdr.Uint64.fromString("18446744073709551615"),
        lo: xdr.Uint64.fromString("18446744073709551615"),
      });
      const val = xdr.ScVal.scvU128(parts).toXDR("base64");
      expect(decodeSorobanValue(val)).toBe((1n << 128n) - 1n);
    });
  });

  describe("i128 decoding", () => {
    it("decodes i128 positive value", () => {
      const parts = new xdr.Int128Parts({
        hi: xdr.Int64.fromString("0"),
        lo: xdr.Uint64.fromString("12345"),
      });
      const val = xdr.ScVal.scvI128(parts).toXDR("base64");
      expect(decodeSorobanValue(val)).toBe(12345n);
    });

    it("decodes i128 negative value (-1)", () => {
      const parts = new xdr.Int128Parts({
        hi: xdr.Int64.fromString("-1"),
        lo: xdr.Uint64.fromString("18446744073709551615"),
      });
      const val = xdr.ScVal.scvI128(parts).toXDR("base64");
      expect(decodeSorobanValue(val)).toBe(-1n);
    });

    it("decodes i128 max value", () => {
      const parts = new xdr.Int128Parts({
        hi: xdr.Int64.fromString("9223372036854775807"),
        lo: xdr.Uint64.fromString("18446744073709551615"),
      });
      const val = xdr.ScVal.scvI128(parts).toXDR("base64");
      expect(decodeSorobanValue(val)).toBe((1n << 127n) - 1n);
    });

    it("decodes i128 min value", () => {
      const parts = new xdr.Int128Parts({
        hi: xdr.Int64.fromString("-9223372036854775808"),
        lo: xdr.Uint64.fromString("0"),
      });
      const val = xdr.ScVal.scvI128(parts).toXDR("base64");
      expect(decodeSorobanValue(val)).toBe(-(1n << 127n));
    });
  });

  describe("map key decoding", () => {
    it("handles numeric map keys without String coercion collision", () => {
      const mapEntry1 = new xdr.ScMapEntry({
        key: xdr.ScVal.scvU128(
          new xdr.UInt128Parts({
            hi: xdr.Uint64.fromString("0"),
            lo: xdr.Uint64.fromString("1"),
          }),
        ),
        val: xdr.ScVal.scvString("value1"),
      });
      const mapEntry2 = new xdr.ScMapEntry({
        key: xdr.ScVal.scvString("1"),
        val: xdr.ScVal.scvString("value2"),
      });
      const val = xdr.ScVal.scvMap([mapEntry1, mapEntry2]).toXDR("base64");
      const decoded = decodeSorobanValue(val) as Record<string, unknown>;
      expect(Object.keys(decoded).length).toBe(2);
      expect(decoded["1_bigint"]).toBe("value1");
      expect(decoded["1"]).toBe("value2");
    });
  });
});
