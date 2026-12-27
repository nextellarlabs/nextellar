import { jest } from "@jest/globals";
import fs from "fs-extra";
import os from "os";
import path from "path";
import {
  checkOutdatedDependencies,
  detectProjectLanguage,
  runStatus,
} from "../src/lib/status.js";
import { scaffold } from "../src/lib/scaffold.js";

describe("nextellar status", () => {
  const tmpDirs: string[] = [];
  let logSpy: jest.SpyInstance;
  let origEnv: NodeJS.ProcessEnv;

  const output = () => logSpy.mock.calls.map((c) => c.join(" ")).join("\n");

  const makeProject = async (
    opts: {
      template?: string;
      envExample?: string;
      envLocal?: string;
      git?: boolean;
      nextellarVersion?: string;
    } = {},
  ) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nextellar-status-"));
    tmpDirs.push(dir);

    await fs.outputJson(path.join(dir, ".nextellar/config.json"), {
      template: opts.template ?? "default",
      nextellarVersion: opts.nextellarVersion ?? "1.0.0",
    });
    await fs.outputJson(path.join(dir, "package.json"), { name: "demo" });

    if (opts.envExample !== undefined) {
      await fs.outputFile(path.join(dir, ".env.example"), opts.envExample);
    }
    if (opts.envLocal !== undefined) {
      await fs.outputFile(path.join(dir, ".env.local"), opts.envLocal);
    }
    if (opts.git) {
      await fs.ensureDir(path.join(dir, ".git"));
    }

    return dir;
  };

  const scaffoldProject = async (useTs: boolean) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nextellar-status-"));
    tmpDirs.push(dir);
    const { targetDir } = await scaffold({
      appName: path.join(dir, "demo"),
      template: useTs ? "defi" : "full",
      useTs,
      skipInstall: true,
      git: false,
      wallets: ["freighter"],
      horizonUrl: "https://horizon-public.example.org",
      sorobanUrl: "https://soroban.example.org",
      telemetryEnabled: false,
    });
    logSpy.mockClear();
    return targetDir;
  };

  beforeEach(() => {
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    origEnv = { ...process.env };
  });

  afterEach(async () => {
    logSpy.mockRestore();
    process.env = origEnv;
    await Promise.all(tmpDirs.map((d) => fs.remove(d).catch(() => {})));
    tmpDirs.length = 0;
  });

  it("errors when .nextellar/config.json is missing", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nextellar-status-"));
    tmpDirs.push(dir);
    await expect(runStatus({ cwd: dir })).rejects.toThrow(
      /Not a Nextellar project/,
    );
  });

  it("reports full health when env vars are set, git is initialized, and telemetry is off", async () => {
    const dir = await makeProject({
      envExample: "NEXT_PUBLIC_HORIZON_URL=x\nNEXT_PUBLIC_NETWORK=y\n",
      envLocal: "NEXT_PUBLIC_HORIZON_URL=real\nNEXT_PUBLIC_NETWORK=testnet\n",
      git: true,
    });

    const code = await runStatus({ cwd: dir });

    expect(code).toBe(0);
    const out = output();
    expect(out).toContain("Health score: 5/5");
    expect(out).toMatch(/✔.*Git repository/);
  });

  it("flags missing env vars declared in .env.example", async () => {
    const dir = await makeProject({
      envExample: "NEXT_PUBLIC_HORIZON_URL=x\nNEXT_PUBLIC_NETWORK=y\n",
      envLocal: "NEXT_PUBLIC_HORIZON_URL=real\n", // NEXT_PUBLIC_NETWORK missing
    });

    const code = await runStatus({ cwd: dir });

    expect(code).toBe(1);
    expect(output()).toContain("Missing from .env.local: NEXT_PUBLIC_NETWORK");
  });

  it("treats env vars satisfied via process.env as present", async () => {
    process.env.NEXT_PUBLIC_NETWORK = "testnet";
    const dir = await makeProject({
      envExample: "NEXT_PUBLIC_NETWORK=y\n",
      git: true,
    });

    const code = await runStatus({ cwd: dir });

    expect(code).toBe(0);
    expect(output()).not.toContain("Missing from .env.local");
  });

  it("ignores commented-out and blank lines in .env.example", async () => {
    const dir = await makeProject({
      envExample: "# NEXT_PUBLIC_OPTIONAL=z\n\nNEXT_PUBLIC_REQUIRED=x\n",
      envLocal: "NEXT_PUBLIC_REQUIRED=set\n",
      git: true,
    });

    const code = await runStatus({ cwd: dir });

    expect(code).toBe(0);
    expect(output()).not.toContain("NEXT_PUBLIC_OPTIONAL");
  });

  it("reports no env check needed when there is no .env.example", async () => {
    const dir = await makeProject({});

    const code = await runStatus({ cwd: dir });

    expect(output()).toContain("nothing to check");
    expect(code).toBe(1); // git not initialized in this fixture, so overall still degraded
  });

  it("flags an uninitialized git repository", async () => {
    const dir = await makeProject({ git: false });

    await runStatus({ cwd: dir });

    expect(output()).toMatch(/⚠.*Git repository.*Not a git repository/);
  });

  it("flags outdated Stellar dependencies against the resolved template", async () => {
    const dir = await makeProject({ template: "default" });
    await fs.outputJson(path.join(dir, "package.json"), {
      name: "demo",
      dependencies: { "@stellar/stellar-sdk": "0.0.1" },
    });

    await runStatus({ cwd: dir });

    expect(output()).toMatch(/Outdated: @stellar\/stellar-sdk/);
    expect(output()).toContain("nextellar upgrade");
  });

  it("reports telemetry status as healthy in either enabled or disabled state", async () => {
    process.env.NEXTELLAR_TELEMETRY_DISABLED = "1";
    const dir = await makeProject({});

    await runStatus({ cwd: dir });

    expect(output()).toMatch(
      /✔.*Telemetry.*Disabled via NEXTELLAR_TELEMETRY_DISABLED/,
    );
  });

  it("emits a JSON report with the documented schema when --json is passed", async () => {
    const dir = await makeProject({ git: true });

    const code = await runStatus({ cwd: dir, json: true });
    const parsed = JSON.parse(output());

    expect(code).toBe(0);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.maxScore).toBe(5);
    expect(Array.isArray(parsed.checks)).toBe(true);
    expect(parsed.checks.map((c: { id: string }) => c.id)).toEqual([
      "project",
      "dependencies",
      "env",
      "telemetry",
      "git",
    ]);
  });

  it("includes the scaffolded CLI version in the project check detail", async () => {
    const dir = await makeProject({ nextellarVersion: "1.2.3" });

    await runStatus({ cwd: dir });

    expect(output()).toContain("scaffolded with v1.2.3");
  });

  it("reports a fresh TypeScript scaffold as clean in JSON", async () => {
    const dir = await scaffoldProject(true);

    await runStatus({ cwd: dir, json: true });

    const { usage } = JSON.parse(output());
    expect(usage).toMatchObject({
      template: "defi",
      language: "typescript",
      drift: { modified: [], missing: [] },
    });
    expect(usage.features).toContain("wallet");
  });

  it("reports edited and missing files from the composed JavaScript starter", async () => {
    const dir = await scaffoldProject(false);
    const edited = "src/app/page.jsx";
    const removed = "src/components/CounterDemo.jsx";
    await fs.appendFile(path.join(dir, edited), "\n// local customization\n");
    await fs.remove(path.join(dir, removed));
    await fs.outputFile(path.join(dir, "src/local-only.js"), "// local file\n");

    await runStatus({ cwd: dir, json: true });

    const { usage } = JSON.parse(output());
    expect(usage).toMatchObject({
      template: "full",
      language: "javascript",
      drift: { modified: [edited], missing: [removed] },
    });
    expect(usage.features).toContain("wallet");

    logSpy.mockClear();
    await runStatus({ cwd: dir });
    expect(output()).toContain("Language: JavaScript");
    expect(output()).toContain("Template drift: 1 modified, 1 missing.");
    expect(output()).toContain(`Modified: ${edited}`);
    expect(output()).toContain(`Missing: ${removed}`);
  });

  it("reports an unavailable comparison for an unknown template", async () => {
    const dir = await makeProject({ template: "custom" });
    await fs.outputJson(path.join(dir, "tsconfig.json"), {});

    await runStatus({ cwd: dir, json: true });

    expect(JSON.parse(output()).usage).toEqual({
      template: "custom",
      language: "typescript",
      features: [],
      drift: null,
    });
  });

  describe("JavaScript and overlay dependency drift (#1374)", () => {
    it("compares JavaScript projects detected via jsconfig.json against js-template and shows the template directory", async () => {
      const dir = await makeProject({ template: "default", git: true });
      await fs.outputJson(path.join(dir, "jsconfig.json"), {});
      await fs.outputJson(path.join(dir, "package.json"), {
        name: "js-demo",
        dependencies: { "@stellar/stellar-sdk": "0.0.1" },
      });

      const code = await runStatus({ cwd: dir, json: true });
      const report = JSON.parse(output());
      const depCheck = report.checks.find(
        (c: { id: string }) => c.id === "dependencies",
      );

      expect(code).toBe(1);
      expect(depCheck.ok).toBe(false);
      expect(depCheck.detail).toContain("Outdated: @stellar/stellar-sdk");
      expect(depCheck.detail).toContain("(template: js-template)");
    });

    it("uses config language settings over filesystem detection to pick jsDir", async () => {
      const dir = await makeProject({ template: "default", git: true });
      await fs.outputJson(path.join(dir, ".nextellar/config.json"), {
        template: "default",
        nextellarVersion: "1.0.0",
        language: "javascript",
      });
      await fs.outputJson(path.join(dir, "tsconfig.json"), {});

      const check = await checkOutdatedDependencies(dir, "default", {
        language: "javascript",
      });
      expect(check.ok).toBe(true);
      expect(check.detail).toContain("(js-template)");

      expect(await detectProjectLanguage(dir, { useTs: false })).toBe(
        "javascript",
      );
      expect(await detectProjectLanguage(dir, { javascript: true })).toBe(
        "javascript",
      );
      expect(await detectProjectLanguage(dir, { typescript: true })).toBe(
        "typescript",
      );
    });

    it("compares against jsDir rather than tsDir when JS and TS template versions diverge", async () => {
      const templatesRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "nextellar-tpl-root-"),
      );
      tmpDirs.push(templatesRoot);

      await fs.outputJson(path.join(templatesRoot, "default/package.json"), {
        dependencies: { "@stellar/stellar-sdk": "^14.0.0" },
      });
      await fs.outputJson(
        path.join(templatesRoot, "js-template/package.json"),
        {
          dependencies: { "@stellar/stellar-sdk": "^13.5.0" },
        },
      );

      const jsDir = await makeProject({ template: "default", git: true });
      await fs.outputJson(path.join(jsDir, "jsconfig.json"), {});
      await fs.outputJson(path.join(jsDir, "package.json"), {
        name: "js-app",
        dependencies: { "@stellar/stellar-sdk": "^13.5.0" },
      });

      const matchCheck = await checkOutdatedDependencies(
        jsDir,
        "default",
        {},
        templatesRoot,
      );
      expect(matchCheck.ok).toBe(true);
      expect(matchCheck.detail).toBe(
        "Stellar dependencies match template (js-template).",
      );

      await fs.outputJson(path.join(jsDir, "package.json"), {
        name: "js-app",
        dependencies: { "@stellar/stellar-sdk": "^14.0.0" },
      });
      const driftCheck = await checkOutdatedDependencies(
        jsDir,
        "default",
        {},
        templatesRoot,
      );
      expect(driftCheck.ok).toBe(false);
      expect(driftCheck.detail).toContain(
        "@stellar/stellar-sdk (^14.0.0 -> ^13.5.0)",
      );
      expect(driftCheck.detail).toContain("(template: js-template)");
    });

    it("includes overlay template dependencies and shows base + overlay directories for full projects", async () => {
      const templatesRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "nextellar-tpl-full-"),
      );
      tmpDirs.push(templatesRoot);

      await fs.outputJson(path.join(templatesRoot, "default/package.json"), {
        dependencies: { "@stellar/stellar-sdk": "^14.0.0" },
      });
      await fs.outputJson(path.join(templatesRoot, "full/package.json"), {
        dependencies: {
          "@stellar/stellar-sdk": "^14.5.0",
          "@stellar/js-xdr": "^3.2.0",
        },
      });
      await fs.outputJson(
        path.join(templatesRoot, "js-template/package.json"),
        {
          dependencies: { "@stellar/stellar-sdk": "^14.0.0" },
        },
      );
      await fs.outputJson(path.join(templatesRoot, "js-full/package.json"), {
        dependencies: {
          "@stellar/stellar-sdk": "^14.2.0",
          "@stellar/js-xdr": "^3.1.0",
        },
      });

      // TypeScript full project
      const tsFull = await makeProject({ template: "full", git: true });
      await fs.outputJson(path.join(tsFull, "tsconfig.json"), {});
      await fs.outputJson(path.join(tsFull, "package.json"), {
        name: "ts-full",
        dependencies: {
          "@stellar/stellar-sdk": "^14.0.0",
          "@stellar/js-xdr": "^3.0.0",
        },
      });

      const tsCheck = await checkOutdatedDependencies(
        tsFull,
        "full",
        {},
        templatesRoot,
      );
      expect(tsCheck.ok).toBe(false);
      expect(tsCheck.detail).toContain(
        "@stellar/stellar-sdk (^14.0.0 -> ^14.5.0)",
      );
      expect(tsCheck.detail).toContain("@stellar/js-xdr (^3.0.0 -> ^3.2.0)");
      expect(tsCheck.detail).toContain("(template: default + full)");

      // JavaScript full project
      const jsFull = await makeProject({ template: "full", git: true });
      await fs.outputJson(path.join(jsFull, "jsconfig.json"), {});
      await fs.outputJson(path.join(jsFull, "package.json"), {
        name: "js-full",
        dependencies: {
          "@stellar/stellar-sdk": "^14.2.0",
          "@stellar/js-xdr": "^3.1.0",
        },
      });

      const jsCheck = await checkOutdatedDependencies(
        jsFull,
        "full",
        {},
        templatesRoot,
      );
      expect(jsCheck.ok).toBe(true);
      expect(jsCheck.detail).toBe(
        "Stellar dependencies match template (js-template + js-full).",
      );
    });

    it("reports the composed template directory for scaffolded JavaScript full projects", async () => {
      const dir = await scaffoldProject(false);

      await runStatus({ cwd: dir, json: true });
      const report = JSON.parse(output());
      const depCheck = report.checks.find(
        (c: { id: string }) => c.id === "dependencies",
      );

      expect(depCheck.ok).toBe(true);
      expect(depCheck.detail).toBe(
        "Stellar dependencies match template (js-template + js-full).",
      );
    });

    it("handles missing package.json and missing template package.json gracefully", async () => {
      const noPkgDir = await makeProject({ template: "default" });
      await fs.remove(path.join(noPkgDir, "package.json"));

      const missingPkgCheck = await checkOutdatedDependencies(
        noPkgDir,
        "default",
      );
      expect(missingPkgCheck.ok).toBe(false);
      expect(missingPkgCheck.detail).toBe("No package.json found.");

      const emptyRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "nextellar-empty-tpl-"),
      );
      tmpDirs.push(emptyRoot);
      const validDir = await makeProject({ template: "default" });
      const missingTplCheck = await checkOutdatedDependencies(
        validDir,
        "default",
        { language: "javascript" },
        emptyRoot,
      );
      expect(missingTplCheck.ok).toBe(true);
      expect(missingTplCheck.detail).toContain(
        "template unavailable for comparison",
      );
    });
  });
});
