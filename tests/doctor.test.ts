import { jest } from "@jest/globals";
import fs from "fs-extra";
import os from "os";
import path from "path";
import {
  runDoctor,
  setCommandRunnerForTest,
  setFreeMemoryProviderForTest,
  setPackageResolverForTest,
  setFixExecutorForTest,
  type CommandRunner,
} from "../src/lib/doctor.js";
import { confirm } from "@clack/prompts";

// Every check runDoctor() runs concurrently, keyed by the exact command
// string each check invokes (see src/lib/doctor.ts). Defaults simulate a
// fully healthy toolchain; individual tests override just the command(s)
// they care about via `withRunner`.
const HEALTHY: Record<string, { ok: boolean; out: string }> = {
  "node --version": { ok: true, out: "v20.10.0" },
  "npm --version": { ok: true, out: "10.2.3" },
  "yarn --version": { ok: true, out: "1.22.19" },
  "pnpm --version": { ok: true, out: "8.10.0" },
  "git --version": { ok: true, out: "git version 2.42.0" },
  "rustc --version": { ok: true, out: "rustc 1.73.0" },
  "stellar --version": { ok: true, out: "stellar-cli 20.0.0" },
  "rustup target list --installed": {
    ok: true,
    out: "wasm32-unknown-unknown\nx86_64-apple-darwin",
  },
};

const YARN_FIX = { command: "npm", args: ["install", "-g", "yarn"] };

function withRunner(
  overrides: Record<string, { ok: boolean; out: string }> = {},
): CommandRunner {
  const table = { ...HEALTHY, ...overrides };
  return async (cmd: string) =>
    table[cmd] ?? { ok: false, out: "command not found" };
}

describe("doctor", () => {
  const originalFetch = global.fetch;
  const originalLog = console.log;

  beforeEach(() => {
    // checkHorizon/checkSoroban use fetch directly; mocking their specific
    // behavior is out of scope here (split into a separate testing issue —
    // see doctor.ts's checkHorizon/checkSoroban), but a real network call
    // must never happen during this test run regardless, so this stub
    // always resolves ok.
    global.fetch = jest.fn().mockImplementation(async (_url, init) => {
      if (init?.method === "POST") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            jsonrpc: "2.0",
            id: 1,
            result: { status: "healthy" },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    // checkDisk reads real free memory otherwise, which makes it depend on
    // whatever else is running on the test machine — default to a healthy
    // 4GB so exit-code tests aren't at the mercy of real memory pressure.
    setFreeMemoryProviderForTest(() => 4_000_000_000);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    console.log = originalLog;
    setCommandRunnerForTest(undefined);
    setFreeMemoryProviderForTest(undefined);
    setFixExecutorForTest(undefined);
    jest.clearAllMocks();
  });

  describe("exit-code semantics", () => {
    it("returns 0 when every required check passes, even if an optional check fails", async () => {
      setCommandRunnerForTest(
        withRunner({ "yarn --version": { ok: false, out: "not found" } }),
      );
      console.log = jest.fn();

      const code = await runDoctor();

      expect(code).toBe(0);
    });

    it("returns 1 when a required check fails", async () => {
      setCommandRunnerForTest(
        withRunner({ "git --version": { ok: false, out: "not found" } }),
      );
      console.log = jest.fn();

      const code = await runDoctor();

      expect(code).toBe(1);
    });

    it("returns 1 when multiple required checks fail", async () => {
      setCommandRunnerForTest(
        withRunner({
          "git --version": { ok: false, out: "not found" },
          "npm --version": { ok: false, out: "not found" },
        }),
      );
      console.log = jest.fn();

      const code = await runDoctor();

      expect(code).toBe(1);
    });

    it("returns 0 when only optional checks fail (rust toolchain entirely absent)", async () => {
      setCommandRunnerForTest(
        withRunner({
          "rustc --version": { ok: false, out: "not found" },
          "stellar --version": { ok: false, out: "not found" },
          "rustup target list --installed": { ok: false, out: "not found" },
          "yarn --version": { ok: false, out: "not found" },
          "pnpm --version": { ok: false, out: "not found" },
        }),
      );
      console.log = jest.fn();

      const code = await runDoctor();

      expect(code).toBe(0);
    });
  });

  describe("Node.js version gating", () => {
    it("passes when node --version reports >= 20", async () => {
      setCommandRunnerForTest(
        withRunner({ "node --version": { ok: true, out: "v20.0.0" } }),
      );
      let captured = "";
      console.log = jest.fn((line: string) => {
        captured += line;
      });

      await runDoctor({ json: true });

      const parsed = JSON.parse(captured);
      const nodeCheck = parsed.checks.find(
        (c: { id: string }) => c.id === "node",
      );
      expect(nodeCheck.ok).toBe(true);
    });

    it("passes for a node major version well above 20", async () => {
      setCommandRunnerForTest(
        withRunner({ "node --version": { ok: true, out: "v22.4.1" } }),
      );
      let captured = "";
      console.log = jest.fn((line: string) => {
        captured += line;
      });

      await runDoctor({ json: true });

      const parsed = JSON.parse(captured);
      expect(
        parsed.checks.find((c: { id: string }) => c.id === "node").ok,
      ).toBe(true);
    });

    it("fails when node --version reports < 20", async () => {
      setCommandRunnerForTest(
        withRunner({ "node --version": { ok: true, out: "v18.19.0" } }),
      );
      let captured = "";
      console.log = jest.fn((line: string) => {
        captured += line;
      });

      const code = await runDoctor({ json: true });

      const parsed = JSON.parse(captured);
      const nodeCheck = parsed.checks.find(
        (c: { id: string }) => c.id === "node",
      );
      expect(nodeCheck.ok).toBe(false);
      // node is a required check, so an overall failing exit code follows.
      expect(code).toBe(1);
    });
  });

  describe("--json output shape", () => {
    it("produces valid JSON containing every check id, ok, and required flag", async () => {
      setCommandRunnerForTest(withRunner());
      let captured = "";
      console.log = jest.fn((line: string) => {
        captured += line;
      });

      await runDoctor({ json: true });

      const parsed = JSON.parse(captured);
      expect(Array.isArray(parsed.checks)).toBe(true);
      expect(parsed.checks.length).toBeGreaterThan(0);
      for (const check of parsed.checks) {
        expect(typeof check.id).toBe("string");
        expect(typeof check.ok).toBe("boolean");
        expect(typeof check.required).toBe("boolean");
      }
      // Every check id doctor.ts defines should be present.
      const ids = parsed.checks.map((c: { id: string }) => c.id).sort();
      expect(ids).toEqual(
        [
          "disk",
          "git",
          "horizon",
          "node",
          "npm",
          "pnpm",
          "rustc",
          "soroban",
          "soroban-compat",
          "stellar-cli",
          "stellar-toml",
          "wallet-adapter-sdks",
          "wasm32",
          "yarn",
        ].sort(),
      );
    });

    it("includes passed/failed/requiredFailures summary counts", async () => {
      setCommandRunnerForTest(
        withRunner({ "git --version": { ok: false, out: "not found" } }),
      );
      let captured = "";
      console.log = jest.fn((line: string) => {
        captured += line;
      });

      await runDoctor({ json: true });

      const parsed = JSON.parse(captured);
      expect(parsed.requiredFailures).toBeGreaterThanOrEqual(1);
      expect(parsed.passed + parsed.failed).toBe(parsed.checks.length);
    });
  });

  describe("endpoint URL validation", () => {
    it("rejects malformed Horizon and Soroban URLs before running checks", async () => {
      console.log = jest.fn();

      await expect(runDoctor({ horizonUrl: "not-a-url" })).rejects.toThrow(
        'Invalid --horizon-url: "not-a-url" is not a valid URL.',
      );
      await expect(
        runDoctor({ sorobanUrl: "file:///tmp/soroban" }),
      ).rejects.toThrow(
        'Invalid --soroban-url: "file:///tmp/soroban" must use http or https.',
      );

      expect(global.fetch).not.toHaveBeenCalled();
    });
  });

  describe("no real subprocesses or network calls", () => {
    it("never invokes the real command runner once overridden", async () => {
      const spy = jest.fn(withRunner());
      setCommandRunnerForTest(spy);
      console.log = jest.fn();

      await runDoctor();

      expect(spy).toHaveBeenCalled();
      // Every call went through the mock; if the real subprocess runner had
      // been used instead, `node --version` etc. would still happen to
      // succeed locally, so the meaningful assertion is that our injected
      // spy is what actually got called for each known command.
      const calledCommands = spy.mock.calls.map((args) => args[0]);
      expect(calledCommands).toEqual(
        expect.arrayContaining(["node --version", "git --version"]),
      );
    });

    it("never calls the real fetch implementation", async () => {
      setCommandRunnerForTest(withRunner());
      console.log = jest.fn();

      await runDoctor();

      expect(global.fetch).toHaveBeenCalled();
      expect(jest.isMockFunction(global.fetch)).toBe(true);
    });
  });

  describe("--fix auto-remediation", () => {
    it("does not prompt for fixes when --fix is not specified", async () => {
      setCommandRunnerForTest(
        withRunner({ "yarn --version": { ok: false, out: "not found" } }),
      );
      console.log = jest.fn();

      await runDoctor();

      expect(confirm).not.toHaveBeenCalled();
    });

    it("prompts for safe fixes when --fix is enabled and safe failures exist", async () => {
      setCommandRunnerForTest(
        withRunner({
          "yarn --version": { ok: false, out: "not found" },
          "pnpm --version": { ok: false, out: "not found" },
        }),
      );
      console.log = jest.fn();
      (confirm as jest.Mock).mockResolvedValue(false); // Decline to avoid actual execution

      await runDoctor({ fix: true });

      expect(confirm).toHaveBeenCalledWith({
        message: "Apply 2 safe fixes?",
        initialValue: true,
      });
    });

    it("does not prompt for fixes when --fix is enabled but no safe failures exist", async () => {
      setCommandRunnerForTest(withRunner());
      console.log = jest.fn();

      await runDoctor({ fix: true });

      expect(confirm).not.toHaveBeenCalled();
    });

    it("prompts for a stellar-cli fix (issue #1074): it is an optional check with a fixCommand", async () => {
      setCommandRunnerForTest(
        withRunner({ "stellar --version": { ok: false, out: "not found" } }),
      );
      console.log = jest.fn();
      (confirm as jest.Mock).mockResolvedValue(false); // Decline to avoid actual execution

      await runDoctor({ fix: true });

      expect(confirm).toHaveBeenCalledWith({
        message: "Apply 1 safe fix?",
        initialValue: true,
      });
    });

    it("does not offer fixes for required check failures", async () => {
      setCommandRunnerForTest(
        withRunner({
          "git --version": { ok: false, out: "not found" },
          "yarn --version": { ok: false, out: "not found" },
        }),
      );
      console.log = jest.fn();
      (confirm as jest.Mock).mockResolvedValue(false); // Decline to avoid actual execution

      await runDoctor({ fix: true });

      // Should only offer fix for yarn (optional), not git (required)
      expect(confirm).toHaveBeenCalledWith({
        message: "Apply 1 safe fix?",
        initialValue: true,
      });
    });

    it("does not prompt for fixes in JSON mode", async () => {
      setCommandRunnerForTest(
        withRunner({
          "yarn --version": { ok: false, out: "not found" },
        }),
      );
      setFixExecutorForTest(
        jest.fn(async () => ({ stdout: "", stderr: "" })) as never,
      );
      let captured = "";
      console.log = jest.fn((line: string) => {
        captured += line;
      });

      await runDoctor({ fix: true, json: true });

      expect(confirm).not.toHaveBeenCalled();

      const parsed = JSON.parse(captured);
      expect(
        parsed.checks.find((c: { id: string }) => c.id === "yarn").ok,
      ).toBe(false);
    });

    it("still prompts, applies and prints human output in non-JSON mode (unchanged)", async () => {
      setCommandRunnerForTest(
        withRunner({ "yarn --version": { ok: false, out: "not found" } }),
      );
      const executor = jest.fn(async () => ({ stdout: "", stderr: "" }));
      setFixExecutorForTest(executor as never);
      const lines: string[] = [];
      console.log = jest.fn((line: string) => {
        lines.push(String(line));
      });
      (confirm as jest.Mock).mockResolvedValue(true);

      await runDoctor({ fix: true });

      expect(confirm).toHaveBeenCalledTimes(2);
      expect(executor).toHaveBeenCalledWith(YARN_FIX, {
        timeout: 120000,
      });
      const text = lines.join("\n");
      expect(text).toContain("Safe auto-fixes available");
      expect(text).toContain("Nextellar Doctor");
      expect(text).not.toContain('"fixes"');
    });
  });

  describe("--fix --json reports fix results (#1373)", () => {
    type Json = {
      fixes: {
        id: string;
        command: string;
        success: boolean;
        stderr: string;
      }[];
      checks: Record<string, unknown>[];
      passed: number;
      failed: number;
    };

    const origCwd = process.cwd();
    let projectDir: string;

    // The wallet adapter SDK fix is a project-local `npm install`, the one
    // kind of fix --json mode runs.
    beforeEach(async () => {
      projectDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "nextellar-doctor-fix-"),
      );
      await fs.outputJson(path.join(projectDir, ".nextellar/config.json"), {
        schemaVersion: 1,
        nextellarVersion: "1.1.0",
        template: "default",
        createdAt: new Date().toISOString(),
        wallets: ["ledger"],
      });
      process.chdir(projectDir);
      setPackageResolverForTest(() => true);
    });

    afterEach(async () => {
      process.chdir(origCwd);
      setPackageResolverForTest(undefined);
      await fs.remove(projectDir).catch(() => {});
    });

    const missingSdks = () => setPackageResolverForTest(() => false);
    const SDK_COMMAND =
      "npm install @ledgerhq/hw-transport-webusb @ledgerhq/hw-app-str";
    const SDK_FIX = {
      command: "npm",
      args: [
        "install",
        "@ledgerhq/hw-transport-webusb",
        "@ledgerhq/hw-app-str",
      ],
    };
    const sdkCheck = (checks: Record<string, unknown>[]) =>
      checks.find((c) => c.id === "wallet-adapter-sdks") as { ok: boolean };

    async function runJson(opts: { fix?: boolean } = {}) {
      const logs: string[] = [];
      console.log = jest.fn((line: string) => {
        logs.push(String(line));
      });
      const code = await runDoctor({ json: true, ...opts });
      return { code, logs, parsed: JSON.parse(logs.join("")) as Json };
    }

    const missing = { ok: false, out: "not found" };
    const okExecutor = () =>
      jest.fn(async () => ({ stdout: "ok", stderr: "" }));

    it("reports an empty fixes array when --fix is not set and runs nothing", async () => {
      setCommandRunnerForTest(withRunner());
      missingSdks();
      const executor = okExecutor();
      setFixExecutorForTest(executor as never);

      const { parsed } = await runJson();

      expect(parsed.fixes).toEqual([]);
      expect(executor).not.toHaveBeenCalled();
    });

    it("reports an empty fixes array when --fix is set but nothing needs fixing", async () => {
      setCommandRunnerForTest(withRunner());
      const executor = okExecutor();
      setFixExecutorForTest(executor as never);

      const { parsed } = await runJson({ fix: true });

      expect(parsed.fixes).toEqual([]);
      expect(executor).not.toHaveBeenCalled();
    });

    it("applies a safe fix, reports it, and re-runs checks (happy path)", async () => {
      setCommandRunnerForTest(withRunner());
      let installed = false;
      setPackageResolverForTest(() => installed);
      const executor = jest.fn(async () => {
        installed = true;
        return { stdout: "added 2 packages", stderr: "" };
      });
      setFixExecutorForTest(executor as never);

      const { code, logs, parsed } = await runJson({ fix: true });

      expect(executor).toHaveBeenCalledWith(SDK_FIX, {
        timeout: 120000,
      });
      expect(parsed.fixes).toEqual([
        {
          id: "wallet-adapter-sdks",
          command: SDK_COMMAND,
          success: true,
          stderr: "",
        },
      ]);
      // Checks reflect the post-fix state, and stdout is one JSON document.
      expect(sdkCheck(parsed.checks).ok).toBe(true);
      expect(parsed.failed).toBe(0);
      expect(logs).toHaveLength(1);
      expect(confirm).not.toHaveBeenCalled();
      expect(code).toBe(0);
    });

    it("reports a failed fix with its stderr and leaves the check failing", async () => {
      setCommandRunnerForTest(withRunner());
      missingSdks();
      setFixExecutorForTest(
        jest.fn(async () => {
          throw Object.assign(new Error("Command failed: npm install"), {
            stderr: "npm ERR! EACCES: permission denied\n",
          });
        }) as never,
      );

      const { code, parsed } = await runJson({ fix: true });

      expect(parsed.fixes).toEqual([
        {
          id: "wallet-adapter-sdks",
          command: SDK_COMMAND,
          success: false,
          stderr: "npm ERR! EACCES: permission denied",
        },
      ]);
      expect(sdkCheck(parsed.checks).ok).toBe(false);
      // A failed optional fix must not change the exit code.
      expect(code).toBe(0);
    });

    it("falls back to the error message when the failure has no stderr", async () => {
      setCommandRunnerForTest(withRunner());
      missingSdks();
      setFixExecutorForTest(
        jest.fn(async () => {
          throw new Error("spawn ETIMEDOUT");
        }) as never,
      );

      const { parsed } = await runJson({ fix: true });

      expect(parsed.fixes[0].success).toBe(false);
      expect(parsed.fixes[0].stderr).toBe("spawn ETIMEDOUT");
    });

    it("truncates a long stderr to a bounded summary", async () => {
      setCommandRunnerForTest(withRunner());
      missingSdks();
      setFixExecutorForTest(
        jest.fn(async () => {
          throw Object.assign(new Error("failed"), {
            stderr: "x".repeat(5000),
          });
        }) as never,
      );

      const { parsed } = await runJson({ fix: true });

      expect(parsed.fixes[0].stderr).toHaveLength(500);
      expect(parsed.fixes[0].stderr.endsWith("…")).toBe(true);
    });

    it("skips global installs, which would need a confirmation", async () => {
      setCommandRunnerForTest(withRunner({ "yarn --version": missing }));
      const executor = okExecutor();
      setFixExecutorForTest(executor as never);

      const { parsed } = await runJson({ fix: true });

      expect(executor).not.toHaveBeenCalled();
      expect(parsed.fixes).toEqual([
        {
          id: "yarn",
          command: "npm install -g yarn",
          success: false,
          stderr: expect.stringContaining("Skipped"),
        },
      ]);
    });

    it("reports skipped and applied fixes together, in order", async () => {
      setCommandRunnerForTest(withRunner({ "yarn --version": missing }));
      missingSdks();
      setFixExecutorForTest(
        jest.fn(async () => ({
          stdout: "",
          stderr: "warn: deprecated",
        })) as never,
      );

      const { parsed } = await runJson({ fix: true });

      expect(parsed.fixes.map((x) => [x.id, x.success])).toEqual([
        ["yarn", false],
        ["wallet-adapter-sdks", true],
      ]);
      expect(parsed.fixes[1].stderr).toBe("warn: deprecated");
    });

    it("never attempts fixes for required failures", async () => {
      setCommandRunnerForTest(withRunner({ "git --version": missing }));
      const executor = okExecutor();
      setFixExecutorForTest(executor as never);

      const { code, parsed } = await runJson({ fix: true });

      expect(parsed.fixes).toEqual([]);
      expect(executor).not.toHaveBeenCalled();
      expect(code).toBe(1);
    });

    it("does not leak the internal fixCommand into checks", async () => {
      setCommandRunnerForTest(withRunner({ "yarn --version": missing }));
      setFixExecutorForTest(okExecutor() as never);

      const { parsed } = await runJson({ fix: true });

      for (const check of parsed.checks) {
        expect(check).not.toHaveProperty("fixCommand");
      }
    });
  });

  describe("soroban SDK/CLI compatibility check (#1504)", () => {
    const origCwd = process.cwd();
    const tmpDirs: string[] = [];

    // Creates a project dir; `manifest`/`lock` are written under contracts/.
    const project = async (files: Record<string, string> | null) => {
      const dir = await fs.mkdtemp(
        path.join(os.tmpdir(), "nextellar-doctor-compat-"),
      );
      tmpDirs.push(dir);
      if (files) {
        await fs.ensureDir(path.join(dir, "contracts"));
        for (const [rel, content] of Object.entries(files)) {
          await fs.outputFile(path.join(dir, "contracts", rel), content);
        }
      }
      process.chdir(dir);
    };

    const run = async (cliOut: string | null) => {
      setCommandRunnerForTest(
        withRunner({
          "stellar --version":
            cliOut === null
              ? { ok: false, out: "not found" }
              : { ok: true, out: cliOut },
        }),
      );
      let captured = "";
      console.log = jest.fn((line: string) => {
        captured += line;
      });
      await runDoctor({ json: true });
      const parsed = JSON.parse(captured);
      return parsed.checks.find(
        (c: { id: string }) => c.id === "soroban-compat",
      );
    };

    afterEach(async () => {
      process.chdir(origCwd);
      await Promise.all(tmpDirs.map((d) => fs.remove(d).catch(() => {})));
      tmpDirs.length = 0;
    });

    const manifest = (dep: string) =>
      `[package]\nname = "c"\n\n[dependencies]\n${dep}\n`;

    it("passes for a compatible pair (same major)", async () => {
      await project({
        "hello/Cargo.toml": manifest('soroban-sdk = "22.0.0"'),
      });
      const check = await run("stellar 22.8.1 (abc)");
      expect(check.ok).toBe(true);
      expect(check.detail).toMatch(/22\.8\.1.*22\.0\.0/);
      expect(check.fix).toBeUndefined();
    });

    it("flags CLI too old for the SDK, with remediation in --json", async () => {
      await project({
        "hello/Cargo.toml": manifest('soroban-sdk = "22.0.0"'),
      });
      const check = await run("stellar 21.5.0 (abc)");
      expect(check.ok).toBe(false);
      expect(check.required).toBe(false);
      expect(check.detail).toMatch(/Incompatible/);
      expect(check.fix).toMatch(/cargo install --locked stellar-cli/);
      expect(check.fix).toMatch(/\^22/);
      expect(check).not.toHaveProperty("fixCommand");
    });

    it("flags SDK too new for the CLI", async () => {
      await project({
        "hello/Cargo.toml": manifest('soroban-sdk = { version = "23.1.0" }'),
      });
      const check = await run("stellar 22.0.0");
      expect(check.ok).toBe(false);
      expect(check.detail).toMatch(/22\.0\.0.*23\.1\.0/);
    });

    it("prefers the resolved version in Cargo.lock over Cargo.toml", async () => {
      await project({
        "hello/Cargo.toml": manifest('soroban-sdk = "21"'),
        "Cargo.lock": `[[package]]\nname = "soroban-sdk"\nversion = "22.0.8"\n`,
      });
      const check = await run("stellar 22.0.0");
      expect(check.ok).toBe(true);
      expect(check.detail).toMatch(/22\.0\.8/);
    });

    it("parses pinned and short-form requirements", async () => {
      await project({
        "hello/Cargo.toml": manifest(
          'soroban-sdk = { version = "=22", features = ["testutils"] }',
        ),
      });
      const check = await run("stellar 22.1.0");
      expect(check.ok).toBe(true);
      expect(check.detail).toMatch(/22\.0\.0/);
    });

    it("skips (ok) when there is no contracts/ directory", async () => {
      await project(null);
      const check = await run("stellar 22.0.0");
      expect(check.ok).toBe(true);
      expect(check.detail).toMatch(/not applicable/i);
    });

    it("skips (ok) when the Stellar CLI is not installed", async () => {
      await project({
        "hello/Cargo.toml": manifest('soroban-sdk = "22.0.0"'),
      });
      const check = await run(null);
      expect(check.ok).toBe(true);
      expect(check.detail).toMatch(/not installed/i);
    });

    it("skips (ok) when the CLI version is unparseable", async () => {
      await project({
        "hello/Cargo.toml": manifest('soroban-sdk = "22.0.0"'),
      });
      const check = await run("garbage output");
      expect(check.ok).toBe(true);
      expect(check.detail).toMatch(/could not parse/i);
    });

    it("skips (ok) when no soroban-sdk dependency is found", async () => {
      await project({ "hello/Cargo.toml": manifest('serde = "1"') });
      const check = await run("stellar 22.0.0");
      expect(check.ok).toBe(true);
      expect(check.detail).toMatch(/no soroban-sdk/i);
    });
  });

  describe("wallet adapter SDK check (#1279)", () => {
    const origCwd = process.cwd();
    const tmpDirs: string[] = [];

    const projectWithWallets = async (wallets: string[]) => {
      const dir = await fs.mkdtemp(
        path.join(os.tmpdir(), "nextellar-doctor-wallets-"),
      );
      tmpDirs.push(dir);
      await fs.outputJson(path.join(dir, ".nextellar/config.json"), {
        schemaVersion: 1,
        nextellarVersion: "1.1.0",
        template: "default",
        createdAt: new Date().toISOString(),
        wallets,
      });
      process.chdir(dir);
    };

    afterEach(async () => {
      process.chdir(origCwd);
      setPackageResolverForTest(undefined);
      await Promise.all(tmpDirs.map((d) => fs.remove(d).catch(() => {})));
      tmpDirs.length = 0;
    });

    it("passes as not-applicable when no project config exists", async () => {
      const dir = await fs.mkdtemp(
        path.join(os.tmpdir(), "nextellar-doctor-noconfig-"),
      );
      tmpDirs.push(dir);
      process.chdir(dir);
      let captured = "";
      console.log = jest.fn((line: string) => {
        captured += line;
      });

      await runDoctor({ json: true });

      const parsed = JSON.parse(captured);
      const check = parsed.checks.find(
        (c: { id: string }) => c.id === "wallet-adapter-sdks",
      );
      expect(check.ok).toBe(true);
      expect(check.detail).toMatch(/not configured/i);
    });

    it("passes as not-applicable when configured wallets don't include ledger or walletconnect", async () => {
      await projectWithWallets(["freighter", "albedo"]);
      let captured = "";
      console.log = jest.fn((line: string) => {
        captured += line;
      });

      await runDoctor({ json: true });

      const parsed = JSON.parse(captured);
      const check = parsed.checks.find(
        (c: { id: string }) => c.id === "wallet-adapter-sdks",
      );
      expect(check.ok).toBe(true);
      expect(check.detail).toMatch(/not configured/i);
    });

    it("passes when ledger is configured and its peer packages resolve", async () => {
      await projectWithWallets(["ledger"]);
      setPackageResolverForTest(() => true);
      let captured = "";
      console.log = jest.fn((line: string) => {
        captured += line;
      });

      await runDoctor({ json: true });

      const parsed = JSON.parse(captured);
      const check = parsed.checks.find(
        (c: { id: string }) => c.id === "wallet-adapter-sdks",
      );
      expect(check.ok).toBe(true);
      expect(check.detail).toMatch(/ledger/i);
    });

    it("fails (but is optional, not required) when ledger is configured and its peer packages are missing", async () => {
      await projectWithWallets(["ledger"]);
      setPackageResolverForTest(() => false);
      let captured = "";
      console.log = jest.fn((line: string) => {
        captured += line;
      });

      const code = await runDoctor({ json: true });

      const parsed = JSON.parse(captured);
      const check = parsed.checks.find(
        (c: { id: string }) => c.id === "wallet-adapter-sdks",
      );
      expect(check.required).toBe(false);
      expect(check.ok).toBe(false);
      expect(check.detail).toMatch(/@ledgerhq\/hw-transport-webusb/);
      expect(check.detail).toMatch(/@ledgerhq\/hw-app-str/);
      expect(check.fix).toMatch(/npm install/);
      // An optional check failing must never fail the overall doctor run.
      expect(code).toBe(0);
    });

    it("fails when walletconnect is configured and the kit's walletconnect module doesn't resolve", async () => {
      await projectWithWallets(["walletconnect"]);
      setPackageResolverForTest(
        (specifier) => !specifier.includes("walletconnect"),
      );
      let captured = "";
      console.log = jest.fn((line: string) => {
        captured += line;
      });

      await runDoctor({ json: true });

      const parsed = JSON.parse(captured);
      const check = parsed.checks.find(
        (c: { id: string }) => c.id === "wallet-adapter-sdks",
      );
      expect(check.ok).toBe(false);
      expect(check.detail).toMatch(/stellar-wallets-kit/i);
    });

    it("reports both ledger and walletconnect when both are configured and both are missing", async () => {
      await projectWithWallets(["ledger", "walletconnect"]);
      setPackageResolverForTest(() => false);
      let captured = "";
      console.log = jest.fn((line: string) => {
        captured += line;
      });

      await runDoctor({ json: true });

      const parsed = JSON.parse(captured);
      const check = parsed.checks.find(
        (c: { id: string }) => c.id === "wallet-adapter-sdks",
      );
      expect(check.ok).toBe(false);
      expect(check.detail).toMatch(/ledger, walletconnect/i);
    });
  });
});
