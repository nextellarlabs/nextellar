import { jest } from "@jest/globals";
import fs from "fs-extra";
import os from "os";
import { createHash } from "node:crypto";
import path from "path";
import { fileURLToPath } from "url";
import { upgrade } from "../src/lib/upgrade.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TEMPLATES = path.resolve(__dirname, "../src/templates");
const templateFile = (template: string, rel: string) =>
  path.join(TEMPLATES, template, "src", rel);

jest.setTimeout(30000);

/**
 * Files the minimal template ships under src/hooks and src/lib. Read from the
 * template itself so new template files don't silently break the fixture.
 */
const MINIMAL_MANAGED = ["hooks", "lib"].flatMap((sub) =>
  fs
    .readdirSync(path.join(TEMPLATES, "minimal", "src", sub))
    .map((name) => `${sub}/${name}`),
);

/** Files a user owns that upgrade must never touch. */
const UNMANAGED = {
  "src/app/page.tsx": "// my page\n",
  "src/components/WalletConnectButton.tsx": "// my button\n",
  "src/contexts/WalletProvider.tsx": "// my provider\n",
};

describe("upgrade", () => {
  const tmpDirs: string[] = [];
  let origCwd: string;
  let logSpy: jest.SpyInstance;

  const read = (file: string) => fs.readFile(file, "utf8");
  const output = () => logSpy.mock.calls.map((c) => c.join(" ")).join("\n");

  /**
   * Project fixture: .nextellar marker, a package.json whose Stellar deps match
   * the template (so only file changes show up), the template's managed files,
   * and a few user-owned files outside src/hooks|src/lib.
   */
  const makeProject = async (
    opts: {
      template?: string;
      managed?: string[];
      overrides?: Record<string, string>;
    } = {},
  ) => {
    const {
      template = "minimal",
      managed = MINIMAL_MANAGED,
      overrides = {},
    } = opts;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nextellar-upgrade-"));
    tmpDirs.push(dir);
    const templateHashes: Record<string, string> = {};
    const fileHashes: Record<string, string> = {};
    const tplPkg = await fs.readJson(
      path.join(TEMPLATES, template, "package.json"),
    );
    await fs.writeJson(path.join(dir, "package.json"), {
      name: "demo",
      dependencies: { ...tplPkg.dependencies },
      devDependencies: { ...tplPkg.devDependencies },
    });

    for (const rel of managed) {
      const dest = path.join(dir, "src", rel);
      const source = templateFile(template, rel);
      const contents = await fs.readFile(source);

      templateHashes[rel] = createHash("sha256")
        .update("previous template version")
        .digest("hex");
      fileHashes[rel] = createHash("sha256").update(contents).digest("hex");

      await fs.ensureDir(path.dirname(dest));
      await fs.copyFile(source, dest);
    }
    await fs.outputJson(path.join(dir, ".nextellar/config.json"), {
      template,
      nextellarVersion: "1.0.0",
      templateHashes,
      fileHashes,
    });
    for (const [rel, content] of Object.entries(overrides)) {
      await fs.outputFile(path.join(dir, rel), content);
    }
    for (const [rel, content] of Object.entries(UNMANAGED)) {
      await fs.outputFile(path.join(dir, rel), content);
    }

    return dir;
  };

  beforeEach(() => {
    origCwd = process.cwd();
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    process.chdir(origCwd);
    logSpy.mockRestore();
    await Promise.all(tmpDirs.map((d) => fs.remove(d).catch(() => {})));
    tmpDirs.length = 0;
  });

  it("errors when .nextellar/config.json is missing", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nextellar-upgrade-"));
    tmpDirs.push(dir);
    await fs.writeJson(path.join(dir, "package.json"), { name: "demo" });
    process.chdir(dir);

    await expect(upgrade({ yes: true })).rejects.toThrow(
      /Not a Nextellar project/,
    );
  });
  it("resolves the template named in .nextellar/config.json", async () => {
    const minimal = await makeProject({ template: "minimal", managed: [] });
    process.chdir(minimal);
    await upgrade({ dryRun: true });
    const minimalOut = output();

    expect(minimalOut).toMatch(/Project template:\s*\S*minimal/);
    expect(minimalOut).toContain("hooks/useStellarWallet.ts");
    expect(minimalOut).toContain("lib/storage.ts");
    // Not part of the minimal template.
    expect(minimalOut).not.toContain("hooks/useTrustlines.ts");

    logSpy.mockClear();
    process.chdir(origCwd);

    const defi = await makeProject({ template: "defi", managed: [] });
    process.chdir(defi);
    await upgrade({ dryRun: true });
    const defiOut = output();

    expect(defiOut).toMatch(/Project template:\s*\S*defi/);
    // Only the defi template ships these two.
    expect(defiOut).toContain("hooks/useTrustlines.ts");
    expect(defiOut).toContain("hooks/useOfferBook.ts");
  });

  it("reports an up-to-date project when every managed file is identical", async () => {
    const dir = await makeProject();
    process.chdir(dir);

    await upgrade({ yes: true });

    expect(output()).toContain("No template updates to apply.");
    expect(await fs.pathExists(path.join(dir, ".nextellar/backups"))).toBe(
      false,
    );
  });

  it("updates only the files that differ from the template", async () => {
    const dir = await makeProject({
      overrides: { "src/hooks/useStellarBalances.ts": "// stale copy\n" },
    });
    process.chdir(dir);

    // Record the stale file as its original scaffolded version.
    const configPath = path.join(dir, ".nextellar/config.json");
    const config = await fs.readJson(configPath);
    config.fileHashes["hooks/useStellarBalances.ts"] = createHash("sha256")
      .update("// stale copy\n")
      .digest("hex");
    await fs.writeJson(configPath, config);

    await upgrade({ yes: true });

    const logged = output();
    expect(logged).toContain("hooks/useStellarBalances.ts");
    expect(logged).not.toContain("hooks/useStellarWallet.ts");

    expect(await read(path.join(dir, "src/hooks/useStellarBalances.ts"))).toBe(
      await read(templateFile("minimal", "hooks/useStellarBalances.ts")),
    );

    // The stale copy is backed up before being overwritten.
    const backups = await fs.readdir(path.join(dir, ".nextellar/backups"));
    expect(backups).toHaveLength(1);
    expect(
      await read(
        path.join(
          dir,
          ".nextellar/backups",
          backups[0],
          "src/hooks/useStellarBalances.ts",
        ),
      ),
    ).toBe("// stale copy\n");
  });
  it("skips locally modified files by default", async () => {
    const dir = await makeProject({
      overrides: { "src/hooks/useStellarBalances.ts": "// my local changes\n" },
    });
    process.chdir(dir);

    await upgrade({ yes: true });

    expect(await read(path.join(dir, "src/hooks/useStellarBalances.ts"))).toBe(
      "// my local changes\n",
    );

    expect(output()).toContain("local modifications detected");
  });

  it("overwrites locally modified files with --force-overwrite", async () => {
    const dir = await makeProject({
      overrides: { "src/hooks/useStellarBalances.ts": "// my local changes\n" },
    });
    process.chdir(dir);

    await upgrade({ yes: true, forceOverwrite: true });

    expect(await read(path.join(dir, "src/hooks/useStellarBalances.ts"))).toBe(
      await read(templateFile("minimal", "hooks/useStellarBalances.ts")),
    );
  });
  it("only considers files under src/hooks and src/lib", async () => {
    const dir = await makeProject({
      overrides: { "src/hooks/useStellarBalances.ts": "// stale copy\n" },
    });
    process.chdir(dir);

    await upgrade({ yes: true });

    const logged = output();
    for (const rel of Object.keys(UNMANAGED)) {
      // Neither listed as a change...
      expect(logged).not.toContain(rel.replace("src/", ""));
      // ...nor rewritten on disk.
      expect(await read(path.join(dir, rel))).toBe(
        UNMANAGED[rel as keyof typeof UNMANAGED],
      );
    }
  });

  it("writes nothing when --dry-run is passed", async () => {
    const dir = await makeProject({
      overrides: { "src/hooks/useStellarBalances.ts": "// stale copy\n" },
    });
    process.chdir(dir);

    await upgrade({ dryRun: true });

    expect(output()).toContain("no files were modified");
    expect(await read(path.join(dir, "src/hooks/useStellarBalances.ts"))).toBe(
      "// stale copy\n",
    );
    expect(await fs.pathExists(path.join(dir, ".nextellar/backups"))).toBe(
      false,
    );
  });

  it("records the CLI version in .nextellar/config.json after upgrading", async () => {
    const dir = await makeProject({
      overrides: { "src/hooks/useStellarBalances.ts": "// stale copy\n" },
    });
    process.chdir(dir);

    await upgrade({ yes: true, forceOverwrite: true });

    const config = await fs.readJson(path.join(dir, ".nextellar/config.json"));
    expect(config.template).toBe("minimal");
    expect(config.updatedAt).toEqual(expect.any(String));
  });

  it("prints the from -> to version line", async () => {
    const dir = await makeProject();
    process.chdir(dir);

    await upgrade({ dryRun: true });

    expect(output()).toContain("1.0.0 -> ");
  });

  it("groups the summary into added/updated/unchanged", async () => {
    const dir = await makeProject({
      managed: ["hooks/useStellarWallet.ts", "lib/stellar-wallet-kit.ts"],
      overrides: { "src/hooks/useStellarWallet.ts": "// stale copy\n" },
    });
    process.chdir(dir);

    await upgrade({ dryRun: true });
    const logged = output();

    expect(logged).toContain("Added:");
    expect(logged).toContain("hooks/useStellarBalances.ts");
    expect(logged).toContain("Updated:");
    expect(logged).toContain("hooks/useStellarWallet.ts");
    expect(logged).toMatch(/Unchanged: \d+ file\(s\)/);
  });

  it("warns and does not proceed on a downgrade without --yes", async () => {
    const dir = await makeProject({ overrides: {} });
    await fs.outputJson(path.join(dir, ".nextellar/config.json"), {
      template: "minimal",
      nextellarVersion: "99.0.0",
    });
    process.chdir(dir);

    await upgrade({});

    const logged = output();
    expect(logged).toContain("older than this project");
    expect(logged).toContain("Re-run with --yes");
    expect(await fs.pathExists(path.join(dir, ".nextellar/backups"))).toBe(
      false,
    );

    const config = await fs.readJson(path.join(dir, ".nextellar/config.json"));
    expect(config.nextellarVersion).toBe("99.0.0");
  });

  it("proceeds on a downgrade when --yes is passed explicitly", async () => {
    const dir = await makeProject({
      overrides: { "src/hooks/useStellarBalances.ts": "// stale copy\n" },
    });
    await fs.outputJson(path.join(dir, ".nextellar/config.json"), {
      template: "minimal",
      nextellarVersion: "99.0.0",
    });
    process.chdir(dir);

    await upgrade({ yes: true });

    const logged = output();
    expect(logged).toContain("proceeding despite the downgrade");
    expect(await fs.pathExists(path.join(dir, ".nextellar/backups"))).toBe(
      true,
    );
  });

  it("does not treat an unknown project version as a downgrade", async () => {
    const dir = await makeProject({ overrides: {} });
    await fs.outputJson(path.join(dir, ".nextellar/config.json"), {
      template: "minimal",
      nextellarVersion: "99.invalid",
    });
    process.chdir(dir);

    await upgrade({ check: true });

    expect(output()).not.toContain("older than this project");
  });

  describe("legacy .nextellar/config.json migration (#907)", () => {
    const configFile = (dir: string) =>
      path.join(dir, ".nextellar/config.json");
    const cliVersion = () =>
      fs
        .readJson(path.resolve(__dirname, "../package.json"))
        .then((p) => p.version as string);

    it("migrates a legacy config and persists it when the upgrade applies changes", async () => {
      const dir = await makeProject({
        overrides: { "src/hooks/useStellarBalances.ts": "// stale copy\n" },
      });
      await fs.outputJson(configFile(dir), {
        templateName: "minimal",
        version: "1.0.0",
        created: 1700000000,
        wallets: "freighter, albedo",
        custom: { keep: true },
      });
      process.chdir(dir);

      await upgrade({ yes: true, forceOverwrite: true });

      const config = await fs.readJson(configFile(dir));
      expect(config).toMatchObject({
        schemaVersion: 1,
        template: "minimal",
        nextellarVersion: await cliVersion(),
        createdAt: "2023-11-14T22:13:20.000Z",
        wallets: ["freighter", "albedo"],
        custom: { keep: true },
        // Legacy keys are kept, so the migration is lossless.
        templateName: "minimal",
        version: "1.0.0",
      });
      const logged = output();
      expect(logged).toMatch(/Project template:\s*\S*minimal/);
      expect(logged).toContain("will be migrated to v1");
      expect(logged).toContain('template: copied from legacy "templateName"');
      expect(logged).toContain("Migrated .nextellar/config.json to schema v1");
    });

    it("persists the migration even when no template files changed", async () => {
      const dir = await makeProject();
      process.chdir(dir);

      await upgrade({ yes: true });

      const config = await fs.readJson(configFile(dir));
      expect(config).toMatchObject({
        schemaVersion: 1,
        template: "minimal",
        nextellarVersion: "1.0.0",
      });
      expect(Number.isNaN(Date.parse(config.createdAt))).toBe(false);
      expect(output()).toContain("No template updates to apply.");
    });

    it("does not write the migrated config on --dry-run", async () => {
      const dir = await makeProject();
      const before = await fs.readFile(configFile(dir), "utf8");
      process.chdir(dir);

      await upgrade({ dryRun: true });

      expect(await fs.readFile(configFile(dir), "utf8")).toBe(before);
      expect(output()).toContain("will be migrated to v1");
    });

    it("round-trips: a second upgrade finds nothing left to migrate", async () => {
      const dir = await makeProject();
      process.chdir(dir);

      await upgrade({ yes: true });
      const first = await fs.readJson(configFile(dir));
      logSpy.mockClear();
      await upgrade({ yes: true });

      expect(output()).not.toContain("will be migrated");
      expect(await fs.readJson(configFile(dir))).toEqual(first);
    });

    it("refuses a config written by a newer CLI and leaves it untouched", async () => {
      const dir = await makeProject();
      const newer = {
        schemaVersion: 99,
        template: "minimal",
        nextellarVersion: "9.0.0",
        createdAt: "2030-01-01T00:00:00.000Z",
      };
      await fs.outputJson(configFile(dir), newer);
      process.chdir(dir);

      await expect(upgrade({ yes: true })).rejects.toThrow(
        /only understands up to 1/,
      );
      expect(await fs.readJson(configFile(dir))).toEqual(newer);
    });

    it("reports an unreadable config instead of silently treating it as empty", async () => {
      const dir = await makeProject();
      await fs.outputFile(configFile(dir), "{ not json");
      process.chdir(dir);

      await expect(upgrade({ yes: true })).rejects.toThrow(/not valid JSON/);
    });
  });
});
