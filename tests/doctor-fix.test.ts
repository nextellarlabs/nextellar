import { jest } from "@jest/globals";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { confirm, isCancel } from "@clack/prompts";

// execa is ESM-only, so it needs jest.unstable_mockModule (see
// tests/contracts-cli.test.ts) and a dynamic import of the module under test.
const mockExeca = jest.fn();
jest.unstable_mockModule("execa", () => ({ execa: mockExeca }));

const {
  runDoctor,
  setCommandRunnerForTest,
  setFreeMemoryProviderForTest,
  setPackageResolverForTest,
} = await import("../src/lib/doctor.js");

type Runner = NonNullable<Parameters<typeof setCommandRunnerForTest>[0]>;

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

const NOT_FOUND = { ok: false, out: "not found" };

function withRunner(
  overrides: Record<string, { ok: boolean; out: string }> = {},
): Runner {
  const table = { ...HEALTHY, ...overrides };
  return async (cmd: string) =>
    table[cmd] ?? { ok: false, out: "command not found" };
}

describe("doctor --fix command execution (#1372)", () => {
  const originalFetch = global.fetch;
  const originalLog = console.log;
  const originalError = console.error;
  const origCwd = process.cwd();
  let logged: string[];
  let tmpDir: string;

  beforeEach(async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 200 }) as unknown as typeof fetch;
    setFreeMemoryProviderForTest(() => 4_000_000_000);
    // Run from an empty dir so no project config affects the wallet check.
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "nextellar-doctor-fix-"));
    process.chdir(tmpDir);

    logged = [];
    console.log = jest.fn((...a: unknown[]) => {
      logged.push(a.join(" "));
    });
    console.error = jest.fn();

    mockExeca.mockReset();
    mockExeca.mockResolvedValue({ stdout: "", stderr: "" });
    (confirm as jest.Mock).mockReset();
    (confirm as jest.Mock).mockResolvedValue(true);
    (isCancel as unknown as jest.Mock).mockReset();
    (isCancel as unknown as jest.Mock).mockReturnValue(false);
  });

  afterEach(async () => {
    process.chdir(origCwd);
    await fs.remove(tmpDir).catch(() => {});
    global.fetch = originalFetch;
    console.log = originalLog;
    console.error = originalError;
    setCommandRunnerForTest(undefined);
    setFreeMemoryProviderForTest(undefined);
    setPackageResolverForTest(undefined);
  });

  describe("exact argv for each fix", () => {
    it("yarn: npm install -g yarn", async () => {
      setCommandRunnerForTest(withRunner({ "yarn --version": NOT_FOUND }));
      await runDoctor({ fix: true });
      expect(mockExeca).toHaveBeenCalledTimes(1);
      expect(mockExeca.mock.calls[0][0]).toBe("npm");
      expect(mockExeca.mock.calls[0][1]).toEqual(["install", "-g", "yarn"]);
    });

    it("pnpm: npm install -g pnpm", async () => {
      setCommandRunnerForTest(withRunner({ "pnpm --version": NOT_FOUND }));
      await runDoctor({ fix: true });
      expect(mockExeca).toHaveBeenCalledTimes(1);
      expect(mockExeca.mock.calls[0][0]).toBe("npm");
      expect(mockExeca.mock.calls[0][1]).toEqual(["install", "-g", "pnpm"]);
    });

    it("stellar-cli: cargo install --locked stellar-cli", async () => {
      setCommandRunnerForTest(withRunner({ "stellar --version": NOT_FOUND }));
      await runDoctor({ fix: true });
      expect(mockExeca).toHaveBeenCalledTimes(1);
      expect(mockExeca.mock.calls[0][0]).toBe("cargo");
      expect(mockExeca.mock.calls[0][1]).toEqual([
        "install",
        "--locked",
        "stellar-cli",
      ]);
    });

    it("wasm32 target: rustup target add wasm32-unknown-unknown", async () => {
      setCommandRunnerForTest(
        withRunner({ "rustup target list --installed": NOT_FOUND }),
      );
      await runDoctor({ fix: true });
      expect(mockExeca).toHaveBeenCalledTimes(1);
      expect(mockExeca.mock.calls[0][0]).toBe("rustup");
      expect(mockExeca.mock.calls[0][1]).toEqual([
        "target",
        "add",
        "wasm32-unknown-unknown",
      ]);
    });

    it("wallet adapter SDKs: npm install <missing packages>, one argv entry each", async () => {
      await fs.outputJson(path.join(tmpDir, ".nextellar/config.json"), {
        schemaVersion: 1,
        nextellarVersion: "1.1.0",
        template: "default",
        createdAt: new Date().toISOString(),
        wallets: ["ledger"],
      });
      setPackageResolverForTest(() => false);
      setCommandRunnerForTest(withRunner());
      await runDoctor({ fix: true });
      expect(mockExeca).toHaveBeenCalledTimes(1);
      expect(mockExeca.mock.calls[0][0]).toBe("npm");
      const args = mockExeca.mock.calls[0][1] as string[];
      expect(args[0]).toBe("install");
      expect(args).toEqual(
        expect.arrayContaining([
          "@ledgerhq/hw-transport-webusb",
          "@ledgerhq/hw-app-str",
        ]),
      );
      // Packages are separate argv entries, never one space-joined string.
      expect(args.every((a) => !a.includes(" "))).toBe(true);
    });
  });

  describe("no shell", () => {
    it("never enables a shell and never passes a single command string", async () => {
      setCommandRunnerForTest(
        withRunner({
          "yarn --version": NOT_FOUND,
          "stellar --version": NOT_FOUND,
        }),
      );
      await runDoctor({ fix: true });
      expect(mockExeca).toHaveBeenCalledTimes(2);
      for (const call of mockExeca.mock.calls) {
        const [command, args, options] = call as [
          string,
          string[],
          Record<string, unknown> | undefined,
        ];
        expect(command).not.toMatch(/\s/);
        expect(Array.isArray(args)).toBe(true);
        expect(options?.shell).toBeUndefined();
      }
    });
  });

  describe("confirmation", () => {
    it("prints the exact command before running it", async () => {
      setCommandRunnerForTest(withRunner({ "stellar --version": NOT_FOUND }));
      await runDoctor({ fix: true });
      expect(logged.join("\n")).toContain("cargo install --locked stellar-cli");
    });

    it("asks again before a global install even though the fix is safe", async () => {
      setCommandRunnerForTest(withRunner({ "stellar --version": NOT_FOUND }));
      await runDoctor({ fix: true });
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(confirm).toHaveBeenNthCalledWith(1, {
        message: "Apply 1 safe fix?",
        initialValue: true,
      });
      expect(confirm).toHaveBeenNthCalledWith(2, {
        message:
          'Run "cargo install --locked stellar-cli"? This installs globally.',
        initialValue: false,
      });
    });

    it("confirms each global install separately", async () => {
      setCommandRunnerForTest(
        withRunner({
          "yarn --version": NOT_FOUND,
          "pnpm --version": NOT_FOUND,
        }),
      );
      await runDoctor({ fix: true });
      // 1 batch prompt + 1 per global install
      expect(confirm).toHaveBeenCalledTimes(3);
      expect(mockExeca).toHaveBeenCalledTimes(2);
    });

    it("does not run a global install the user declines, but still runs the others", async () => {
      setCommandRunnerForTest(
        withRunner({
          "yarn --version": NOT_FOUND,
          "pnpm --version": NOT_FOUND,
        }),
      );
      (confirm as jest.Mock)
        .mockResolvedValueOnce(true) // batch prompt
        .mockResolvedValueOnce(false) // yarn declined
        .mockResolvedValueOnce(true); // pnpm accepted
      await runDoctor({ fix: true });
      expect(mockExeca).toHaveBeenCalledTimes(1);
      expect(mockExeca.mock.calls[0][1]).toEqual(["install", "-g", "pnpm"]);
    });

    it("treats cancelling the per-command prompt as a decline", async () => {
      setCommandRunnerForTest(withRunner({ "stellar --version": NOT_FOUND }));
      const cancelled = Symbol("cancel");
      (confirm as jest.Mock)
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(cancelled);
      (isCancel as unknown as jest.Mock).mockImplementation(
        (v: unknown) => v === cancelled,
      );
      await runDoctor({ fix: true });
      expect(mockExeca).not.toHaveBeenCalled();
    });

    it("runs nothing when the batch prompt is declined", async () => {
      setCommandRunnerForTest(withRunner({ "stellar --version": NOT_FOUND }));
      (confirm as jest.Mock).mockResolvedValueOnce(false);
      await runDoctor({ fix: true });
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(mockExeca).not.toHaveBeenCalled();
    });

    it("does not prompt for the project-local wallet install beyond the batch prompt", async () => {
      await fs.outputJson(path.join(tmpDir, ".nextellar/config.json"), {
        schemaVersion: 1,
        nextellarVersion: "1.1.0",
        template: "default",
        createdAt: new Date().toISOString(),
        wallets: ["ledger"],
      });
      setPackageResolverForTest(() => false);
      setCommandRunnerForTest(withRunner());
      await runDoctor({ fix: true });
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(mockExeca).toHaveBeenCalledTimes(1);
    });
  });

  describe("failure modes", () => {
    it("reports a non-zero exit without throwing and without claiming success", async () => {
      setCommandRunnerForTest(withRunner({ "stellar --version": NOT_FOUND }));
      mockExeca.mockRejectedValueOnce(new Error("exit code 101"));
      const code = await runDoctor({ fix: true });
      expect(code).toBe(0);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("Fix failed: exit code 101"),
      );
      expect(logged.join("\n")).not.toMatch(/1 fix applied/);
    });

    it("reports a missing binary (ENOENT) the same way", async () => {
      setCommandRunnerForTest(withRunner({ "stellar --version": NOT_FOUND }));
      mockExeca.mockRejectedValueOnce(
        Object.assign(new Error("spawn cargo ENOENT"), { code: "ENOENT" }),
      );
      await expect(runDoctor({ fix: true })).resolves.toBe(0);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("spawn cargo ENOENT"),
      );
    });

    it("keeps going after one fix fails", async () => {
      setCommandRunnerForTest(
        withRunner({
          "yarn --version": NOT_FOUND,
          "pnpm --version": NOT_FOUND,
        }),
      );
      mockExeca.mockRejectedValueOnce(new Error("boom"));
      await runDoctor({ fix: true });
      expect(mockExeca).toHaveBeenCalledTimes(2);
    });

    it("does not execute anything in --json mode", async () => {
      setCommandRunnerForTest(withRunner({ "yarn --version": NOT_FOUND }));
      await runDoctor({ fix: true, json: true });
      expect(mockExeca).not.toHaveBeenCalled();
    });
  });
});
