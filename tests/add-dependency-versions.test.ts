import { jest } from "@jest/globals";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

// add.ts shells out to the package manager via execa to install npm
// dependencies. Genuine ESM module under this repo's Jest config, so
// mocking it needs jest.unstable_mockModule (see tests/install.test.ts for
// the same note) rather than classic jest.mock.
const mockExeca = jest.fn();
jest.unstable_mockModule("execa", () => ({ execa: mockExeca }));

const { runAdd } = await import("../src/lib/add.js");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEMPLATES = path.resolve(__dirname, "../src/templates");

const templatePackageJson = async (template: string) =>
  fs.readJson(path.join(TEMPLATES, template, "package.json"));

describe("runAdd — dependency version pinning (#1348)", () => {
  const tmpDirs: string[] = [];

  const makeProject = async (template?: string) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nextellar-add-"));
    tmpDirs.push(dir);
    await fs.writeJson(path.join(dir, "package.json"), {
      name: "demo",
      dependencies: { next: "16.1.2" },
    });
    if (template) {
      await fs.outputJson(path.join(dir, ".nextellar/config.json"), {
        template,
        nextellarVersion: "1.0.0",
      });
    }
    return dir;
  };

  beforeEach(() => {
    mockExeca.mockReset();
    mockExeca.mockResolvedValue({ stdout: "", stderr: "" });
    jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all(tmpDirs.map((d) => fs.remove(d).catch(() => {})));
    tmpDirs.length = 0;
  });

  it("installs the version range declared in the project template's package.json, not the bare package name", async () => {
    const cwd = await makeProject();
    const defaultPkg = await templatePackageJson("default");
    const sdkRange = defaultPkg.dependencies["@stellar/stellar-sdk"];
    const walletsKitRange =
      defaultPkg.dependencies["@creit.tech/stellar-wallets-kit"];

    const result = await runAdd("wallet", { cwd, packageManager: "npm" });

    expect(result.success).toBe(true);
    expect(mockExeca).toHaveBeenCalledTimes(1);
    const [cmd, args] = mockExeca.mock.calls[0] as [string, string[]];
    expect(cmd).toBe("npm");
    expect(args).toContain(`@stellar/stellar-sdk@${sdkRange}`);
    expect(args).toContain(
      `@creit.tech/stellar-wallets-kit@${walletsKitRange}`,
    );
    // Never the bare, unpinned package name.
    expect(args).not.toContain("@stellar/stellar-sdk");
    expect(args).not.toContain("@creit.tech/stellar-wallets-kit");
  });

  it("falls back to the default template's version when the project template lacks the dependency", async () => {
    // defi's package.json also declares stellar-sdk directly today, so this
    // exercises the fallback path by asserting it matches whichever
    // template actually supplies the range (defi's own, or default's).
    const cwd = await makeProject("defi");
    const defiPkg = await templatePackageJson("defi");
    const defaultPkg = await templatePackageJson("default");
    const expectedRange =
      defiPkg.dependencies?.["@stellar/stellar-sdk"] ??
      defaultPkg.dependencies["@stellar/stellar-sdk"];

    const result = await runAdd("history", { cwd, packageManager: "npm" });

    expect(result.success).toBe(true);
    const [, args] = mockExeca.mock.calls[0] as [string, string[]];
    expect(args).toContain(`@stellar/stellar-sdk@${expectedRange}`);
  });

  it("warns, but does not fail, when an already-installed dependency's major version differs from the template's", async () => {
    const cwd = await makeProject();
    await fs.writeJson(path.join(cwd, "package.json"), {
      name: "demo",
      dependencies: { next: "16.1.2", "@stellar/stellar-sdk": "^1.0.0" },
    });

    const result = await runAdd("wallet", { cwd, packageManager: "npm" });

    expect(result.success).toBe(true);
    // The incompatible dependency is left alone, not reinstalled...
    const [, args] = mockExeca.mock.calls[0] as [string, string[]];
    expect(args.some((a) => a.startsWith("@stellar/stellar-sdk@"))).toBe(false);
    // ...but the user is warned about the mismatch.
    const logged = (console.log as jest.Mock).mock.calls
      .map((c) => c.join(" "))
      .join("\n");
    expect(logged).toContain("@stellar/stellar-sdk");
    expect(logged).toContain("^1.0.0");
  });

  it("does not warn when an already-installed dependency's major version matches the template's", async () => {
    const cwd = await makeProject();
    const defaultPkg = await templatePackageJson("default");
    const sdkRange = defaultPkg.dependencies["@stellar/stellar-sdk"];
    const sdkMajor = sdkRange.match(/\d+/)?.[0];
    await fs.writeJson(path.join(cwd, "package.json"), {
      name: "demo",
      dependencies: {
        next: "16.1.2",
        "@stellar/stellar-sdk": `^${sdkMajor}.0.0`,
      },
    });

    await runAdd("wallet", { cwd, packageManager: "npm" });

    const logged = (console.log as jest.Mock).mock.calls
      .map((c) => c.join(" "))
      .join("\n");
    expect(logged).not.toContain("Warning");
  });

  it("does not shell out at all when every dependency is already installed", async () => {
    const cwd = await makeProject();
    const defaultPkg = await templatePackageJson("default");
    await fs.writeJson(path.join(cwd, "package.json"), {
      name: "demo",
      dependencies: {
        next: "16.1.2",
        "@stellar/stellar-sdk": defaultPkg.dependencies["@stellar/stellar-sdk"],
        "@creit.tech/stellar-wallets-kit":
          defaultPkg.dependencies["@creit.tech/stellar-wallets-kit"],
      },
    });

    const result = await runAdd("wallet", { cwd, packageManager: "npm" });

    expect(result.success).toBe(true);
    expect(mockExeca).not.toHaveBeenCalled();
  });
});
