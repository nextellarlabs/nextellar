import {
  CONTRACTS,
  CONTRACT_ENV_VARS,
  PLACEHOLDER_CONTRACT_ID,
  getContractConfig,
  inspectContractId,
  isPlaceholderContractId,
  isValidContractId,
  validateContractId,
  validateContracts,
} from "../src/templates/contracts-template/src/lib/contracts/index";

const VALID_CONTRACT_ID =
  "CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526";
const PLACEHOLDER = "C_REPLACE_WITH_YOUR_CONTRACT_ID";
const ACCOUNT_ADDRESS =
  "GAKAESXZZO3PJPEI5FNXGFOIANZJU7NAMNU753SGVSY7GF2KK55DALUQ";

describe("contracts-template contract config", () => {
  describe("isValidContractId", () => {
    it("returns true for a well-formed contract ID", () => {
      expect(isValidContractId(VALID_CONTRACT_ID)).toBe(true);
    });

    it("returns false for the unset scaffold placeholder", () => {
      expect(isValidContractId(PLACEHOLDER)).toBe(false);
    });

    it("returns false for an empty string", () => {
      expect(isValidContractId("")).toBe(false);
    });
  });

  describe("validateContractId", () => {
    it("does not throw for a valid contract ID", () => {
      expect(() => validateContractId(VALID_CONTRACT_ID)).not.toThrow();
    });

    it("throws for the placeholder ID", () => {
      expect(() => validateContractId(PLACEHOLDER_CONTRACT_ID)).toThrow(
        /Invalid Soroban contract ID/,
      );
    });

    it("throws for an account address instead of a contract ID", () => {
      expect(() => validateContractId(ACCOUNT_ADDRESS)).toThrow(
        /Invalid Soroban contract ID/,
      );
    });
  });

  describe("isPlaceholderContractId", () => {
    it("identifies the placeholder, blank, and missing values", () => {
      expect(isPlaceholderContractId(PLACEHOLDER)).toBe(true);
      expect(isPlaceholderContractId(`  ${PLACEHOLDER}  `)).toBe(true);
      expect(isPlaceholderContractId("")).toBe(true);
      expect(isPlaceholderContractId("   ")).toBe(true);
      expect(isPlaceholderContractId(null)).toBe(true);
      expect(isPlaceholderContractId(undefined)).toBe(true);
    });

    it("returns false for real or malformed non-placeholder values", () => {
      expect(isPlaceholderContractId(VALID_CONTRACT_ID)).toBe(false);
      expect(isPlaceholderContractId("not-a-valid-id")).toBe(false);
    });
  });

  describe("inspectContractId and getContractConfig (#1384)", () => {
    it("returns configured state for a valid contract ID", () => {
      const state = inspectContractId(
        `  ${VALID_CONTRACT_ID}  `,
        CONTRACT_ENV_VARS.COUNTER,
      );
      expect(state).toEqual({
        configured: true,
        contractId: VALID_CONTRACT_ID,
        envVar: "NEXT_PUBLIC_COUNTER_CONTRACT_ID",
        isPlaceholder: false,
        reason: null,
      });
    });

    it("returns unconfigured state for the default placeholder without throwing", () => {
      const state = getContractConfig("COUNTER");
      expect(state.configured).toBe(false);
      if (!state.configured) {
        expect(state.contractId).toBeNull();
        expect(state.rawContractId).toBe(PLACEHOLDER);
        expect(state.envVar).toBe("NEXT_PUBLIC_COUNTER_CONTRACT_ID");
        expect(state.isPlaceholder).toBe(true);
        expect(state.reason).toMatch(/NEXT_PUBLIC_COUNTER_CONTRACT_ID/);
      }
    });

    it("returns unconfigured state for an invalid non-placeholder ID without throwing", () => {
      const state = getContractConfig("COUNTER", "C_INVALID_VALUE");
      expect(state.configured).toBe(false);
      if (!state.configured) {
        expect(state.contractId).toBeNull();
        expect(state.rawContractId).toBe("C_INVALID_VALUE");
        expect(state.isPlaceholder).toBe(false);
        expect(state.reason).toMatch(/Invalid Soroban contract ID/);
      }
    });

    it("returns configured state when a valid override ID is supplied", () => {
      const state = getContractConfig("COUNTER", VALID_CONTRACT_ID);
      expect(state).toEqual({
        configured: true,
        contractId: VALID_CONTRACT_ID,
        envVar: "NEXT_PUBLIC_COUNTER_CONTRACT_ID",
        isPlaceholder: false,
        reason: null,
      });
    });
  });

  describe("CONTRACTS", () => {
    it("falls back to the placeholder when the env vars are unset", () => {
      expect(CONTRACTS.HELLO_WORLD).toBe(PLACEHOLDER);
      expect(CONTRACTS.COUNTER).toBe(PLACEHOLDER);
    });
  });

  describe("validateContracts", () => {
    it("throws a descriptive error naming the offending env var when contracts are unset", () => {
      expect(() => validateContracts()).toThrow(
        "NEXT_PUBLIC_HELLO_WORLD_CONTRACT_ID",
      );
    });

    it("throws for the unset placeholder, not a generic message", () => {
      expect(() => validateContracts()).toThrow(
        /is not set — using the unset placeholder/,
      );
    });
  });
});
