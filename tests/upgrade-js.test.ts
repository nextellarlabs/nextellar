/**
 * JavaScript starter resolution and wrong-language guard in `upgrade` (#1351).
 *
 * Uses tests/__fixtures__/upgrade-js-project, a `js-template` project with
 * `template: "default"` and known drift on `src/hooks/useStellarWallet.js`.
 */
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "fs-extra";
import { jest } from "@jest/globals";
import {
  detectProjectLanguage,
  isWrongLanguageFile,
  normalizeForLanguage,
  upgrade,
} from "../src/lib/upgrade";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TEMPLATES = path.resolve(__dirname, "../src/templates");
const JS_TEMPLATE_SRC = path.join(TEMPLATES, "js-template", "src");
const JS_FIXTURE = path.join(__dirname, "__fixtures__", "upgrade-js-project");

// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\x1b\[[0-9;]*m/g;
const stripAnsi = (value: string) => value.replace(ANSI_PATTERN, "");

/** Copies all direct files in `src/hooks` and `src/lib` from `js-template`. */
async function populateJsProject(projectDir: string): Promise<void> {
  const jsPkg = await fs.readJson(
    path.join(TEMPLATES, "js-template", "package.json"),
  );
  for (const sub of ["hooks", "lib"]) {
    const srcSub = path.join(JS_TEMPLATE_SRC, sub);
    for (const name of await fs.readdir(srcSub)) {
      const from = path.join(srcSub, name);
      if (!(await fs.stat(from)).isFile()) continue;
      const to = path.join(projectDir, "src", sub, name);
      await fs.ensureDir(path.dirname(to));
      await fs.copyFile(from, to);
    }
  }
  await fs.copy(JS_FIXTURE, projectDir);
  await fs.writeJson(path.join(projectDir, "package.json"), {
    name: "upgrade-js-fixture",
    private: true,
    dependencies: { ...jsPkg.dependencies },
    devDependencies: { ...jsPkg.devDependencies },
  });
}

describe("upgrade JavaScript starter resolution (#1351)", () => {
  const originalCwd = process.cwd();
  let root: string;
  let logSpy: jest.SpyInstance;

  const output = () =>
    stripAnsi(logSpy.mock.calls.map((c) => c.join(" ")).join("\n"));

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "nextellar-upgrade-js-"));
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    logSpy.mockRestore();
    await fs.remove(root);
  });

  test("resolves js-template and proposes zero .ts/.tsx files on a JS fixture", async () => {
    const projectDir = path.join(root, "project");
    await populateJsProject(projectDir);
    await fs.remove(path.join(projectDir, "src/hooks/useTrustlines.js"));
    process.chdir(projectDir);

    await upgrade({ dryRun: true });
    const out = output();

    expect(out).toContain("Project template: default (javascript)");
    expect(out).toContain("hooks/useStellarWallet.js");
    expect(out).toContain("hooks/useTrustlines.js");
    expect(out).not.toMatch(/\.(ts|tsx)\b/);
    // Dry run must leave the drifted JS file untouched.
    expect(
      await fs.readFile(
        path.join(projectDir, "src/hooks/useStellarWallet.js"),
        "utf8",
      ),
    ).toContain("local drift");
  });

  test("updates drifted .js files from js-template when upgrading with --yes", async () => {
    const projectDir = path.join(root, "project");
    await populateJsProject(projectDir);
    process.chdir(projectDir);

    await upgrade({ yes: true });

    expect(
      await fs.readFile(
        path.join(projectDir, "src/hooks/useStellarWallet.js"),
        "utf8",
      ),
    ).toBe(
      await fs.readFile(
        path.join(JS_TEMPLATE_SRC, "hooks/useStellarWallet.js"),
        "utf8",
      ),
    );
    expect(
      await fs.pathExists(
        path.join(projectDir, "src/hooks/useStellarWallet.ts"),
      ),
    ).toBe(false);
  });

  test("reports up-to-date when every js-template managed file matches", async () => {
    const projectDir = path.join(root, "project");
    await populateJsProject(projectDir);
    await fs.copyFile(
      path.join(JS_TEMPLATE_SRC, "hooks/useStellarWallet.js"),
      path.join(projectDir, "src/hooks/useStellarWallet.js"),
    );
    process.chdir(projectDir);

    await upgrade({ yes: true });

    expect(output()).toContain("No template updates to apply.");
  });

  test("detects JavaScript from jsconfig.json when language is absent in config", async () => {
    const projectDir = path.join(root, "project");
    await populateJsProject(projectDir);
    await fs.writeJson(path.join(projectDir, ".nextellar/config.json"), {
      schemaVersion: 1,
      template: "default",
      nextellarVersion: "1.0.0",
      createdAt: "2024-01-01T00:00:00.000Z",
    });
    process.chdir(projectDir);

    await upgrade({ dryRun: true });
    const out = output();

    expect(out).toContain("(javascript)");
    expect(out).toContain("hooks/useStellarWallet.js");
    expect(out).not.toMatch(/\.(ts|tsx)\b/);
  });

  test("detects JavaScript from src/hooks/*.js when config.language and jsconfig.json are absent", async () => {
    const projectDir = path.join(root, "project");
    await populateJsProject(projectDir);
    await fs.remove(path.join(projectDir, "jsconfig.json"));
    await fs.writeJson(path.join(projectDir, ".nextellar/config.json"), {
      schemaVersion: 1,
      template: "default",
      nextellarVersion: "1.0.0",
      createdAt: "2024-01-01T00:00:00.000Z",
    });
    process.chdir(projectDir);

    await upgrade({ dryRun: true });
    const out = output();

    expect(out).toContain("(javascript)");
    expect(out).toContain("hooks/useStellarWallet.js");
    expect(out).not.toMatch(/\.(ts|tsx)\b/);
  });

  test("works when config.template directly specifies js-template", async () => {
    const projectDir = path.join(root, "project");
    await populateJsProject(projectDir);
    await fs.writeJson(path.join(projectDir, ".nextellar/config.json"), {
      schemaVersion: 1,
      template: "js-template",
      nextellarVersion: "1.0.0",
      createdAt: "2024-01-01T00:00:00.000Z",
    });
    process.chdir(projectDir);

    await upgrade({ dryRun: true });
    const out = output();

    expect(out).toContain("Project template: js-template (javascript)");
    expect(out).toContain("hooks/useStellarWallet.js");
    expect(out).not.toMatch(/\.(ts|tsx)\b/);
  });

  test("refuses to add .ts files to a JavaScript project and prints a warning", async () => {
    const tplDir = path.join(root, "mixed-js-template");
    await fs.outputJson(path.join(tplDir, "package.json"), {
      name: "mixed",
      dependencies: { "@stellar/stellar-sdk": "^12.0.0" },
    });
    await fs.outputFile(
      path.join(tplDir, "src/hooks/good.js"),
      "export const good = 1;\n",
    );
    await fs.outputFile(
      path.join(tplDir, "src/hooks/wrong.ts"),
      "export const wrong: number = 2;\n",
    );

    const projectDir = path.join(root, "js-project");
    await fs.outputJson(path.join(projectDir, ".nextellar/config.json"), {
      schemaVersion: 1,
      template: tplDir,
      language: "javascript",
      nextellarVersion: "1.0.0",
      createdAt: "2024-01-01T00:00:00.000Z",
    });
    await fs.outputJson(path.join(projectDir, "package.json"), {
      name: "js-app",
      dependencies: { "@stellar/stellar-sdk": "^12.0.0" },
    });
    await fs.ensureDir(path.join(projectDir, "src/hooks"));
    process.chdir(projectDir);

    await upgrade({ yes: true });
    const out = output();

    expect(out).toContain("Skipping hooks/wrong.ts");
    expect(out).toContain("wrong language for javascript project");
    expect(
      await fs.pathExists(path.join(projectDir, "src/hooks/good.js")),
    ).toBe(true);
    expect(
      await fs.pathExists(path.join(projectDir, "src/hooks/wrong.ts")),
    ).toBe(false);
  });

  test("refuses to add .js files to a TypeScript project and prints a warning", async () => {
    const tplDir = path.join(root, "mixed-ts-template");
    await fs.outputJson(path.join(tplDir, "package.json"), {
      name: "mixed",
      dependencies: { "@stellar/stellar-sdk": "^12.0.0" },
    });
    await fs.outputFile(
      path.join(tplDir, "src/hooks/good.ts"),
      "export const good: number = 1;\n",
    );
    await fs.outputFile(
      path.join(tplDir, "src/hooks/wrong.js"),
      "export const wrong = 2;\n",
    );

    const projectDir = path.join(root, "ts-project");
    await fs.outputJson(path.join(projectDir, ".nextellar/config.json"), {
      schemaVersion: 1,
      template: tplDir,
      language: "typescript",
      nextellarVersion: "1.0.0",
      createdAt: "2024-01-01T00:00:00.000Z",
    });
    await fs.outputJson(path.join(projectDir, "package.json"), {
      name: "ts-app",
      dependencies: { "@stellar/stellar-sdk": "^12.0.0" },
    });
    await fs.ensureDir(path.join(projectDir, "src/hooks"));
    process.chdir(projectDir);

    await upgrade({ yes: true });
    const out = output();

    expect(out).toContain("Skipping hooks/wrong.js");
    expect(out).toContain("wrong language for typescript project");
    expect(
      await fs.pathExists(path.join(projectDir, "src/hooks/good.ts")),
    ).toBe(true);
    expect(
      await fs.pathExists(path.join(projectDir, "src/hooks/wrong.js")),
    ).toBe(false);
  });

  test("fails cleanly for an unknown template in a JavaScript project", async () => {
    const projectDir = path.join(root, "bad-template");
    await fs.outputJson(path.join(projectDir, ".nextellar/config.json"), {
      schemaVersion: 1,
      template: "does-not-exist",
      language: "javascript",
      nextellarVersion: "1.0.0",
      createdAt: "2024-01-01T00:00:00.000Z",
    });
    process.chdir(projectDir);

    await expect(upgrade({ dryRun: true })).rejects.toThrow(
      /Could not locate template/,
    );
  });

  test("never adds wrong-language files in --diff or --interactive modes", async () => {
    const tplDir = path.join(root, "mixed-mode-template");
    await fs.outputJson(path.join(tplDir, "package.json"), {
      name: "mixed",
      dependencies: { "@stellar/stellar-sdk": "^12.0.0" },
    });
    await fs.outputFile(
      path.join(tplDir, "src/hooks/valid.js"),
      "export const v = 1;\n",
    );
    await fs.outputFile(
      path.join(tplDir, "src/hooks/invalid.ts"),
      "export const v: number = 1;\n",
    );

    const projectDir = path.join(root, "js-modes");
    await fs.outputJson(path.join(projectDir, ".nextellar/config.json"), {
      schemaVersion: 1,
      template: tplDir,
      language: "javascript",
      nextellarVersion: "1.0.0",
      createdAt: "2024-01-01T00:00:00.000Z",
    });
    await fs.outputJson(path.join(projectDir, "package.json"), {
      name: "js-modes",
      dependencies: { "@stellar/stellar-sdk": "^12.0.0" },
    });
    await fs.ensureDir(path.join(projectDir, "src/hooks"));
    process.chdir(projectDir);

    await upgrade({ diff: true });
    expect(output()).toContain("Skipping hooks/invalid.ts");
    expect(output()).not.toContain("+++ b/src/hooks/invalid.ts");

    logSpy.mockClear();
    const prompted: string[] = [];
    await upgrade({
      interactive: true,
      prompt: (ctx) => {
        prompted.push(ctx.file);
        return "skip";
      },
    });
    expect(prompted).toEqual(["hooks/valid.js"]);
    expect(output()).toContain("Skipping hooks/invalid.ts");
  });
});

describe("language detection and path helpers (#1351)", () => {
  const tmpDirs: string[] = [];

  afterAll(async () => {
    await Promise.all(tmpDirs.map((d) => fs.remove(d).catch(() => {})));
  });

  const makeDir = async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nextellar-lang-"));
    tmpDirs.push(dir);
    return dir;
  };

  test("prefers recorded language over config files", async () => {
    const dir = await makeDir();
    await fs.outputJson(path.join(dir, "tsconfig.json"), {});
    expect(await detectProjectLanguage(dir, { language: "javascript" })).toBe(
      "javascript",
    );
    expect(await detectProjectLanguage(dir, { language: "js" })).toBe(
      "javascript",
    );

    await fs.remove(path.join(dir, "tsconfig.json"));
    await fs.outputJson(path.join(dir, "jsconfig.json"), {});
    expect(await detectProjectLanguage(dir, { language: "typescript" })).toBe(
      "typescript",
    );
    expect(await detectProjectLanguage(dir, { language: "ts" })).toBe(
      "typescript",
    );
  });

  test("falls back to tsconfig.json, then jsconfig.json, then typescript", async () => {
    const dir = await makeDir();
    expect(await detectProjectLanguage(dir, {})).toBe("typescript");

    await fs.outputJson(path.join(dir, "jsconfig.json"), {});
    expect(await detectProjectLanguage(dir, {})).toBe("javascript");

    await fs.outputJson(path.join(dir, "tsconfig.json"), {});
    expect(await detectProjectLanguage(dir, {})).toBe("typescript");
  });

  test("isWrongLanguageFile detects opposite-language extensions accurately", () => {
    expect(isWrongLanguageFile("hooks/useWallet.ts", "javascript")).toBe(true);
    expect(isWrongLanguageFile("components/Btn.tsx", "javascript")).toBe(true);
    expect(isWrongLanguageFile("types/global.d.ts", "javascript")).toBe(false);
    expect(isWrongLanguageFile("hooks/useWallet.js", "javascript")).toBe(false);
    expect(isWrongLanguageFile("lib/blob.bin", "javascript")).toBe(false);

    expect(isWrongLanguageFile("hooks/useWallet.js", "typescript")).toBe(true);
    expect(isWrongLanguageFile("components/Btn.jsx", "typescript")).toBe(true);
    expect(isWrongLanguageFile("hooks/useWallet.ts", "typescript")).toBe(false);
    expect(isWrongLanguageFile("lib/blob.bin", "typescript")).toBe(false);
  });

  test("normalizeForLanguage swaps extensions while preserving basename", () => {
    expect(normalizeForLanguage("hooks/useWallet.ts", "javascript")).toBe(
      "hooks/useWallet.js",
    );
    expect(normalizeForLanguage("components/Btn.tsx", "javascript")).toBe(
      "components/Btn.jsx",
    );
    expect(normalizeForLanguage("hooks/useWallet.js", "typescript")).toBe(
      "hooks/useWallet.ts",
    );
    expect(normalizeForLanguage("components/Btn.jsx", "typescript")).toBe(
      "components/Btn.tsx",
    );
    expect(normalizeForLanguage("lib/config.json", "javascript")).toBe(
      "lib/config.json",
    );
  });
});
