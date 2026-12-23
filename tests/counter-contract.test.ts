import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  CONTRACTS,
  CounterErrors,
} from "../src/templates/contracts-template/src/lib/contracts/index";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "../src/templates/contracts-template");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

describe("contracts-template counter contract (#1382)", () => {
  const lib = read("contracts/counter/src/lib.rs");
  const spec = JSON.parse(read("contracts/counter/spec.json"));
  const binding = read("src/lib/bindings/Counter.ts");

  it("is a member of the Rust workspace", () => {
    expect(read("contracts/Cargo.toml")).toMatch(/"counter"/);
    expect(read("contracts/counter/Cargo.toml")).toContain('name = "counter"');
  });

  it.each([
    "initialize",
    "admin",
    "get_count",
    "increment",
    "decrement",
    "add",
    "reset",
  ])("exposes %s in Rust and spec.json", (fn) => {
    expect(lib).toContain(`pub fn ${fn}(`);
    expect(spec.functions.map((f: { name: string }) => f.name)).toContain(fn);
  });

  it("stores admin on first initialize and rejects reinitialization", () => {
    expect(lib).toContain("DataKey::Admin");
    expect(lib).toContain("AlreadyInitialized = 1");
    expect(lib).toContain("NotInitialized = 2");
    expect(lib).toMatch(
      /if env\.storage\(\)\.instance\(\)\.has\(&DataKey::Admin\)/,
    );
    expect(lib).toContain("CounterError::AlreadyInitialized");
  });

  it("requires admin authorization for reset", () => {
    const resetFn = lib.slice(lib.indexOf("pub fn reset("));
    expect(resetFn).toContain("DataKey::Admin");
    expect(resetFn).toContain("admin.require_auth();");
  });

  it("defines documented TTL thresholds and extends instance TTL on writes", () => {
    expect(lib).toContain("pub const DAY_IN_LEDGERS: u32");
    expect(lib).toContain("pub const INSTANCE_LIFETIME_THRESHOLD: u32");
    expect(lib).toContain("pub const INSTANCE_BUMP_AMOUNT: u32");
    expect(lib).toContain(
      "extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT)",
    );

    // Every write method invokes extend_instance_ttl
    const writeCalls = lib.match(/Self::extend_instance_ttl\(&env\);/g) ?? [];
    expect(writeCalls.length).toBeGreaterThanOrEqual(5);
  });

  it("includes Rust unit tests for double initialize, unauthorized reset, and TTL extension", () => {
    for (const testName of [
      "test_initialize_sets_admin_and_count",
      "test_double_initialize_rejected",
      "test_reset_by_admin_succeeds",
      "test_reset_without_auth_fails",
      "test_reset_by_non_admin_fails",
      "test_reset_before_initialize_fails",
      "test_writes_extend_instance_ttl",
    ]) {
      expect(lib).toContain(`fn ${testName}(`);
    }
  });

  it("keeps TypeScript bindings and error codes aligned with the Rust contract", () => {
    expect(CONTRACTS.COUNTER).toBe("C_REPLACE_WITH_YOUR_CONTRACT_ID");
    expect(CounterErrors.AlreadyInitialized).toBe(1);
    expect(CounterErrors.NotInitialized).toBe(2);
    expect(binding).toContain("admin: string;");
    expect(binding).toContain("async admin(): Promise<AdminResult>");
    const initFn = spec.functions.find(
      (f: { name: string }) => f.name === "initialize",
    );
    expect(initFn.inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "admin", type: "address" }),
        expect.objectContaining({ name: "initial_count", type: "i32" }),
      ]),
    );
  });
});

describe("contracts-template counter arithmetic (#1381)", () => {
  const lib = read("contracts/counter/src/lib.rs");

  it("builds as both cdylib and rlib so the Rust tests can link it", () => {
    expect(read("contracts/counter/Cargo.toml")).toContain(
      'crate-type = ["cdylib", "rlib"]',
    );
  });

  it("uses checked arithmetic instead of wrapping on overflow", () => {
    expect(lib).toContain('current.checked_add(1).expect("counter overflow")');
    expect(lib).toContain('current.checked_sub(1).expect("counter underflow")');
    expect(lib).toContain(
      'current.checked_add(amount).expect("counter overflow")',
    );
  });

  it("has a Rust test for each overflow and underflow path", () => {
    for (const name of [
      "test_increment_overflow_panics",
      "test_decrement_underflow_panics",
      "test_add_overflow_panics",
      "test_add_underflow_panics",
    ]) {
      expect(lib).toContain(`fn ${name}`);
    }
  });
});
