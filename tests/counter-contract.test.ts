import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { CONTRACTS } from "../src/templates/contracts-template/src/lib/contracts/index";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(__dirname, "..");
const root = path.join(repoRoot, "src/templates/contracts-template");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

describe("contracts-template counter example (#1381)", () => {
  const lib = read("contracts/counter/src/lib.rs");

  it("is a member of the Rust workspace", () => {
    expect(read("contracts/Cargo.toml")).toMatch(/"counter"/);
    expect(read("contracts/counter/Cargo.toml")).toContain('name = "counter"');
    expect(read("contracts/counter/Cargo.toml")).toContain(
      'crate-type = ["cdylib", "rlib"]',
    );
  });

  it.each([
    "initialize",
    "get_count",
    "increment",
    "decrement",
    "add",
    "reset",
  ])("exposes %s and its spec entry", (fn) => {
    expect(lib).toContain(`pub fn ${fn}(`);
    const spec = JSON.parse(read("contracts/counter/spec.json"));
    expect(spec.functions.map((f: { name: string }) => f.name)).toContain(fn);
  });

  it("registers the contract with env.register and uses the generated client in tests", () => {
    expect(lib).toContain("env.register(CounterContract, ())");
    expect(lib).toContain("CounterContractClient");
    expect(lib).toContain("CounterClient::new(env, &contract_id)");
    expect(lib).toContain("env.mock_all_auths()");
    expect(lib).not.toContain("CounterContract::initialize(");
    expect(lib).not.toContain("CounterContract::increment(");
    expect(lib).not.toContain("CounterContract::decrement(");
    expect(lib).not.toContain("CounterContract::add(");
    expect(lib).not.toContain("CounterContract::reset(");
  });

  it("covers initialize, increment, decrement, add, reset, and overflow/underflow behavior", () => {
    for (const name of [
      "test_default_count_before_initialize",
      "test_initialize_and_get_count",
      "test_increment",
      "test_increment_overflow_panics",
      "test_decrement",
      "test_decrement_underflow_panics",
      "test_add",
      "test_add_overflow_panics",
      "test_add_underflow_panics",
      "test_reset",
    ]) {
      expect(lib).toContain(`fn ${name}`);
    }
  });

  it("registers a contract ID entry and client binding", () => {
    expect(CONTRACTS.COUNTER).toBe("C_REPLACE_WITH_YOUR_CONTRACT_ID");
    expect(read("src/lib/contracts/index.ts")).toContain("CounterClient");
    expect(read("src/lib/bindings/Counter.ts")).toContain(
      "class CounterClient",
    );
  });

  it("wires cargo test into the root contracts:test verification script", () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"),
    );
    expect(pkg.scripts["contracts:test"]).toBe(
      "cd src/templates/contracts-template/contracts && cargo test",
    );
  });
});
