import { jest } from "@jest/globals";
import fs from "fs-extra";
import os from "os";
import path from "path";

// Genuine ESM module under this repo's Jest config (extensionsToTreatAsEsm),
// so mocking execa needs jest.unstable_mockModule — classic jest.mock relies
// on babel's hoist-to-require transform, which doesn't apply once Jest is
// actually running the file as ESM (--experimental-vm-modules).
const mockExeca = jest.fn();
jest.unstable_mockModule("execa", () => ({ execa: mockExeca }));

const {
  SUPPORTED_PACKAGE_MANAGERS,
  detectPackageManager,
  getAddCommand,
  getInstallCommand,
  runInstall,
  formatInstallRemediation,
  networkErrorHint,
  validatePackageManager,
} = await import("../src/lib/install.js");
const { installPackages } = await import("../src/lib/add.js");

describe("install utilities", () => {
  beforeEach(() => {
    delete process.env.npm_config_user_agent;
  });

  describe("validatePackageManager", () => {
    it.each(SUPPORTED_PACKAGE_MANAGERS)(
      "accepts supported package manager %s",
      (pm) => {
        expect(validatePackageManager(pm)).toBe(pm);
      },
    );

    it.each([
      ["NPM", "npm"],
      ["  Yarn  ", "yarn"],
      ["\tPnPm\n", "pnpm"],
      [" BUN ", "bun"],
    ])(
      "normalizes case and surrounding whitespace (%j -> %s)",
      (raw, expected) => {
        expect(validatePackageManager(raw)).toBe(expected);
      },
    );

    it.each(["pnmp", "deno", "pip", "", "   "])(
      "throws a descriptive error for unsupported value %j",
      (invalid) => {
        expect(() => validatePackageManager(invalid)).toThrow(
          `Unsupported package manager "${invalid}". Supported package managers: npm, yarn, pnpm, bun.`,
        );
      },
    );
  });

  describe("detectPackageManager", () => {
    it("returns explicit package manager when provided", () => {
      expect(detectPackageManager("/test", "npm")).toBe("npm");
      expect(detectPackageManager("/test", "yarn")).toBe("yarn");
      expect(detectPackageManager("/test", "pnpm")).toBe("pnpm");
      expect(detectPackageManager("/test", "bun")).toBe("bun");
    });

    it("normalizes mixed-case and whitespace-padded explicit package managers", () => {
      expect(detectPackageManager("/test", "  PNPM  ")).toBe("pnpm");
      expect(detectPackageManager("/test", "Yarn")).toBe("yarn");
      expect(detectPackageManager("/test", "\tBUN\n")).toBe("bun");
      expect(detectPackageManager("/test", " NPM ")).toBe("npm");
    });

    it.each(["pnmp", "deno", "", "   "])(
      "rejects unsupported explicit package manager %j instead of casting it",
      (invalid) => {
        expect(() => detectPackageManager("/test", invalid)).toThrow(
          /Unsupported package manager .*Supported package managers: npm, yarn, pnpm, bun\./,
        );
      },
    );

    it("detects from npm_config_user_agent", () => {
      process.env.npm_config_user_agent = "yarn/1.22.0";
      expect(detectPackageManager("/test")).toBe("yarn");

      process.env.npm_config_user_agent = "pnpm/6.0.0";
      expect(detectPackageManager("/test")).toBe("pnpm");

      process.env.npm_config_user_agent = "bun/1.0.0";
      expect(detectPackageManager("/test")).toBe("bun");
    });

    it("detects from lockfiles when present", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nextellar-lock-"));
      try {
        await fs.writeFile(path.join(dir, "bun.lockb"), "");
        expect(detectPackageManager(dir)).toBe("bun");
        await fs.remove(path.join(dir, "bun.lockb"));

        await fs.writeFile(path.join(dir, "pnpm-lock.yaml"), "");
        expect(detectPackageManager(dir)).toBe("pnpm");
        await fs.remove(path.join(dir, "pnpm-lock.yaml"));

        await fs.writeFile(path.join(dir, "yarn.lock"), "");
        expect(detectPackageManager(dir)).toBe("yarn");
        await fs.remove(path.join(dir, "yarn.lock"));

        await fs.writeFile(path.join(dir, "package-lock.json"), "{}");
        expect(detectPackageManager(dir)).toBe("npm");
      } finally {
        await fs.remove(dir);
      }
    });

    it("defaults to npm when no lockfiles exist", () => {
      expect(detectPackageManager("/nonexistent-path")).toBe("npm");
    });
  });

  describe("formatInstallRemediation", () => {
    it("uses the full nested directory relative to the current working directory", () => {
      const target = path.resolve(process.cwd(), "packages/apps/my-app");
      expect(formatInstallRemediation(target, "npm")).toBe(
        "cd packages/apps/my-app\nnpm install",
      );
    });

    it("quotes directory paths containing spaces", () => {
      const target = path.resolve(process.cwd(), "workspace with spaces/apps/my app");
      expect(formatInstallRemediation(target, "pnpm")).toBe(
        'cd "workspace with spaces/apps/my app"\npnpm install',
      );
    });

    it("prints the workspace-root install command for the detected package manager", () => {
      const workspaceRoot = path.resolve(process.cwd(), "monorepo");
      expect(formatInstallRemediation(workspaceRoot, "yarn")).toBe(
        "cd monorepo\nyarn install",
      );
    });

    it("uses dot when the install directory is the current working directory", () => {
      expect(formatInstallRemediation(process.cwd(), "bun")).toBe(
        "cd .\nbun install",
      );
    });
  });

  describe("getInstallCommand", () => {
    it("returns correct commands for each package manager", () => {
      expect(getInstallCommand("npm")).toEqual([
        "npm",
        ["install", "--no-audit", "--no-fund"],
      ]);
      expect(getInstallCommand("yarn")).toEqual([
        "yarn",
        ["install", "--non-interactive"],
      ]);
      expect(getInstallCommand("pnpm")).toEqual([
        "pnpm",
        ["install", "--no-frozen-lockfile"],
      ]);
      expect(getInstallCommand("bun")).toEqual(["bun", ["install"]]);
    });
  });

  describe("runInstall", () => {
    let tmpDir: string | undefined;

    beforeEach(() => {
      mockExeca.mockReset();
    });

    afterEach(async () => {
      if (tmpDir) {
        await fs.remove(tmpDir);
        tmpDir = undefined;
      }
    });

    it("skips installation when skipInstall is true", async () => {
      const result = await runInstall({ cwd: "/test", skipInstall: true });
      expect(result).toEqual({ success: true, packageManager: "skipped" });
    });

    it("returns success: false with the raw error message when the install command fails", async () => {
      mockExeca.mockRejectedValueOnce(new Error("some install error"));
      tmpDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "nextellar-install-test-"),
      );

      const result = await runInstall({
        cwd: tmpDir,
        packageManager: "npm",
      });

      expect(result.success).toBe(false);
      expect(result.packageManager).toBe("npm");
      expect(result.error).toBe("some install error");
    });

    it("saves an error log with remediation details when install fails (#offline)", async () => {
      mockExeca.mockRejectedValueOnce(
        new Error("ENOTFOUND registry.npmjs.org"),
      );
      tmpDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "nextellar-install-test-"),
      );

      const result = await runInstall({ cwd: tmpDir, packageManager: "npm" });

      expect(result.success).toBe(false);
      expect(result.logPath).toBeDefined();
      const log = await fs.readFile(result.logPath as string, "utf8");
      expect(log).toContain("ENOTFOUND");
      // The saved log is the "next steps" artifact scaffold reports to the user.
      expect(log).toContain("Package Manager: npm");
    });
  });

  // #673 — targeted hints for common network/registry failure signatures,
  // so the user isn't left decoding a raw stack trace.
  describe("networkErrorHint", () => {
    it("returns undefined when there is no error message", () => {
      expect(networkErrorHint(undefined)).toBeUndefined();
    });

    it("returns undefined for an error unrelated to networking", () => {
      expect(
        networkErrorHint("EACCES: permission denied, open package.json"),
      ).toBeUndefined();
    });

    it.each([
      ["ENOTFOUND", "getaddrinfo ENOTFOUND registry.npmjs.org"],
      ["ETIMEDOUT", "connect ETIMEDOUT 104.16.0.35:443"],
      ["EAI_AGAIN", "getaddrinfo EAI_AGAIN registry.npmjs.org"],
      [
        "403 Forbidden",
        "npm ERR! 403 Forbidden - GET https://registry.npmjs.org/some-package",
      ],
      ["proxy", "Error: connect ECONNREFUSED behind corporate proxy"],
    ])("recognizes a %s error and returns a hint", (_label, message) => {
      expect(networkErrorHint(message)).toBeDefined();
      expect(typeof networkErrorHint(message)).toBe("string");
    });
  });

  // #1347 — shared add-command builder & bun support in installPackages
  describe("getAddCommand (#1347)", () => {
    const pkgs = ["@stellar/stellar-sdk", "lucide-react"];

    it("returns npm install with flags and packages", () => {
      expect(getAddCommand("npm", pkgs)).toEqual([
        "npm",
        ["install", "--no-audit", "--no-fund", ...pkgs],
      ]);
    });

    it("returns yarn add with --non-interactive and packages", () => {
      expect(getAddCommand("yarn", pkgs)).toEqual([
        "yarn",
        ["add", "--non-interactive", ...pkgs],
      ]);
    });

    it("returns pnpm add with packages", () => {
      expect(getAddCommand("pnpm", pkgs)).toEqual(["pnpm", ["add", ...pkgs]]);
    });

    it("returns bun add with packages", () => {
      expect(getAddCommand("bun", pkgs)).toEqual(["bun", ["add", ...pkgs]]);
    });
  });

  describe("installPackages (#1347)", () => {
    let tmpDir: string;

    beforeEach(async () => {
      mockExeca.mockReset();
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "nextellar-add-pm-"));
    });

    afterEach(async () => {
      await fs.remove(tmpDir);
    });

    it.each([
      ["npm", "npm", ["install", "--no-audit", "--no-fund", "pkg-a", "pkg-b"]],
      ["yarn", "yarn", ["add", "--non-interactive", "pkg-a", "pkg-b"]],
      ["pnpm", "pnpm", ["add", "pkg-a", "pkg-b"]],
      ["bun", "bun", ["add", "pkg-a", "pkg-b"]],
    ] as const)(
      "invokes the exact command and args for explicit %s",
      async (pm, expectedCmd, expectedArgs) => {
        mockExeca.mockResolvedValueOnce({ stdout: "", stderr: "" });

        const ok = await installPackages(
          tmpDir,
          ["pkg-a", "pkg-b", "pkg-a"],
          pm,
        );

        expect(ok).toBe(true);
        expect(mockExeca).toHaveBeenCalledTimes(1);
        expect(mockExeca).toHaveBeenCalledWith(expectedCmd, expectedArgs, {
          cwd: tmpDir,
          stdio: "pipe",
        });
      },
    );

    it("detects bun.lock projects and invokes bun add instead of pnpm add", async () => {
      await fs.writeFile(path.join(tmpDir, "bun.lock"), "");
      mockExeca.mockResolvedValueOnce({ stdout: "", stderr: "" });

      const ok = await installPackages(tmpDir, ["@stellar/stellar-sdk"]);

      expect(ok).toBe(true);
      expect(mockExeca).toHaveBeenCalledWith(
        "bun",
        ["add", "@stellar/stellar-sdk"],
        { cwd: tmpDir, stdio: "pipe" },
      );
    });

    it("surfaces a clear error when the package manager binary is not on PATH", async () => {
      const enoent = Object.assign(new Error("spawn bun ENOENT"), {
        code: "ENOENT",
      });
      mockExeca.mockRejectedValueOnce(enoent);
      const errSpy = jest.spyOn(console, "error").mockImplementation(() => {});

      try {
        const ok = await installPackages(tmpDir, ["pkg-a"], "bun");
        expect(ok).toBe(false);
        const logged = errSpy.mock.calls.map((c) => c.join(" ")).join("\n");
        expect(logged).toContain('Package manager "bun" was not found on PATH');
      } finally {
        errSpy.mockRestore();
      }
    });
  });
});
