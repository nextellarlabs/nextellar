/**
 * Composed `full` template and `withContracts` overlay handling in `upgrade`.
 *
 * Uses tests/__fixtures__/upgrade-full-project, a minimal project configured
 * with `template: "full"` and known drift on `src/app/page.tsx` and
 * `src/components/CounterDemo.tsx`.
 */
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "fs-extra";
import { jest } from "@jest/globals";
import {
  upgrade,
  renderFullFileDiff,
  renderInteractivePreview,
} from "../src/lib/upgrade";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TEMPLATES = path.resolve(__dirname, "../src/templates");
const FULL_FIXTURE = path.join(
  __dirname,
  "__fixtures__",
  "upgrade-full-project",
);

// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\x1b\[[0-9;]*m/g;
const stripAnsi = (value: string) => value.replace(ANSI_PATTERN, "");

async function copyDirFiles(
  srcDir: string,
  destDir: string,
  recursive: boolean,
): Promise<void> {
  if (!(await fs.pathExists(srcDir))) return;
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const from = path.join(srcDir, entry.name);
    const to = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      if (recursive) await copyDirFiles(from, to, true);
    } else if (entry.isFile()) {
      await fs.ensureDir(path.dirname(to));
      await fs.copyFile(from, to);
    }
  }
}

/**
 * Mirrors the exact composed `full` starter layout (base default hooks/lib,
 * full overlay src/, and contracts-template src/) into `projectDir`, then
 * overlays the fixture's config/package/drifted files on top.
 */
async function populateFullProject(projectDir: string): Promise<void> {
  const defaultPkg = await fs.readJson(
    path.join(TEMPLATES, "default", "package.json"),
  );
  for (const sub of ["hooks", "lib"]) {
    await copyDirFiles(
      path.join(TEMPLATES, "default", "src", sub),
      path.join(projectDir, "src", sub),
      false,
    );
  }
  await copyDirFiles(
    path.join(TEMPLATES, "full", "src"),
    path.join(projectDir, "src"),
    true,
  );
  await copyDirFiles(
    path.join(TEMPLATES, "contracts-template", "src"),
    path.join(projectDir, "src"),
    true,
  );
  await fs.copy(FULL_FIXTURE, projectDir);
  await fs.writeJson(path.join(projectDir, "package.json"), {
    name: "upgrade-full-fixture",
    private: true,
    dependencies: { ...defaultPkg.dependencies },
    devDependencies: { ...defaultPkg.devDependencies },
  });
}

describe("upgrade composed full template and overlays", () => {
  const originalCwd = process.cwd();
  let projectDir: string;
  let logSpy: jest.SpyInstance;

  const output = () =>
    stripAnsi(logSpy.mock.calls.map((c) => c.join(" ")).join("\n"));

  beforeEach(async () => {
    projectDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-upgrade-full-"),
    );
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    logSpy.mockRestore();
    jest.restoreAllMocks();
    await fs.remove(projectDir);
  });

  test("detects drifted CounterDemo.tsx and overlay page.tsx and tags them as overlay sources", async () => {
    await populateFullProject(projectDir);
    process.chdir(projectDir);

    await upgrade({ dryRun: true });
    const out = output();

    expect(out).toContain("Updated:");
    expect(out).toContain("app/page.tsx [overlay: full]");
    expect(out).toContain("components/CounterDemo.tsx [overlay: full]");
    expect(out).toContain("~ app/page.tsx [overlay: full] (modified)");
    expect(out).toContain(
      "~ components/CounterDemo.tsx [overlay: full] (modified)",
    );
    // Dry run must leave drifted files untouched.
    expect(
      await fs.readFile(path.join(projectDir, "src/app/page.tsx"), "utf8"),
    ).toContain("local page drift");
    expect(
      await fs.readFile(
        path.join(projectDir, "src/components/CounterDemo.tsx"),
        "utf8",
      ),
    ).toContain("local CounterDemo drift");
  });

  test("gives overlay files precedence over base files with the same path", async () => {
    await populateFullProject(projectDir);
    // Use a hook present in both `default` and `full` so this test stays valid
    // even if mirrored files are synced byte-for-byte.
    const rel = "hooks/useSorobanContract.ts";
    await fs.outputFile(path.join(projectDir, "src", rel), "// stale copy\n");
    process.chdir(projectDir);

    const readPaths: string[] = [];
    const realReadFile = fs.readFile.bind(fs);
    jest.spyOn(fs, "readFile").mockImplementation(((
      p: fs.PathOrFileDescriptor,
      ...args: unknown[]
    ) => {
      if (typeof p === "string") readPaths.push(path.normalize(p));
      return (realReadFile as (...a: unknown[]) => unknown)(p, ...args);
    }) as typeof fs.readFile);

    await upgrade({ yes: true });

    const out = output();
    expect(out).toContain(`${rel} [overlay: full]`);
    const fullPath = path.normalize(path.join(TEMPLATES, "full", "src", rel));
    const defaultPath = path.normalize(
      path.join(TEMPLATES, "default", "src", rel),
    );
    expect(readPaths).toContain(fullPath);
    expect(readPaths).not.toContain(defaultPath);
    expect(await realReadFile(path.join(projectDir, "src", rel))).toEqual(
      await realReadFile(fullPath),
    );
  });

  test("keeps base-only files untagged in changelog output", async () => {
    await populateFullProject(projectDir);
    await fs.outputFile(
      path.join(projectDir, "src/lib/storage.ts"),
      "// stale base file\n",
    );
    process.chdir(projectDir);

    await upgrade({ dryRun: true });
    const out = output();

    expect(out).toContain("~ lib/storage.ts (modified)");
    expect(out).not.toContain("lib/storage.ts [overlay:");
  });

  test("applies upgrades to CounterDemo.tsx, overlay page.tsx, and missing contracts src files", async () => {
    await populateFullProject(projectDir);
    await fs.remove(path.join(projectDir, "src/lib/bindings"));
    await fs.remove(path.join(projectDir, "src/lib/contracts"));
    process.chdir(projectDir);

    await upgrade({ yes: true });

    const out = output();
    expect(out).toContain(
      "+ lib/bindings/Counter.ts [overlay: contracts-template] (new file)",
    );
    expect(out).toContain(
      "+ lib/contracts/index.ts [overlay: contracts-template] (new file)",
    );

    expect(
      await fs.readFile(path.join(projectDir, "src/app/page.tsx"), "utf8"),
    ).toBe(
      await fs.readFile(
        path.join(TEMPLATES, "full", "src", "app", "page.tsx"),
        "utf8",
      ),
    );
    expect(
      await fs.readFile(
        path.join(projectDir, "src/components/CounterDemo.tsx"),
        "utf8",
      ),
    ).toBe(
      await fs.readFile(
        path.join(TEMPLATES, "full", "src", "components", "CounterDemo.tsx"),
        "utf8",
      ),
    );
    expect(
      await fs.readFile(
        path.join(projectDir, "src/lib/contracts/index.ts"),
        "utf8",
      ),
    ).toBe(
      await fs.readFile(
        path.join(
          TEMPLATES,
          "contracts-template",
          "src",
          "lib",
          "contracts",
          "index.ts",
        ),
        "utf8",
      ),
    );
    expect(
      await fs.readFile(
        path.join(projectDir, "src/lib/bindings/Counter.ts"),
        "utf8",
      ),
    ).toBe(
      await fs.readFile(
        path.join(
          TEMPLATES,
          "contracts-template",
          "src",
          "lib",
          "bindings",
          "Counter.ts",
        ),
        "utf8",
      ),
    );
  });

  test("reports up-to-date when base, overlay, and contracts files all match", async () => {
    await populateFullProject(projectDir);
    await fs.copyFile(
      path.join(TEMPLATES, "full", "src", "app", "page.tsx"),
      path.join(projectDir, "src/app/page.tsx"),
    );
    await fs.copyFile(
      path.join(TEMPLATES, "full", "src", "components", "CounterDemo.tsx"),
      path.join(projectDir, "src/components/CounterDemo.tsx"),
    );
    process.chdir(projectDir);

    await upgrade({ yes: true });

    expect(output()).toContain("No template updates to apply.");
    expect(
      await fs.pathExists(path.join(projectDir, ".nextellar", "backups")),
    ).toBe(false);
  });

  test("labels overlay sources distinctly in --diff and --interactive output", async () => {
    await populateFullProject(projectDir);
    process.chdir(projectDir);

    await upgrade({ diff: true });
    expect(output()).toContain("+++ b/src/app/page.tsx (overlay: full)");
    expect(output()).toContain(
      "+++ b/src/components/CounterDemo.tsx (overlay: full)",
    );

    logSpy.mockClear();
    await upgrade({ interactive: true, prompt: () => "skip" });
    expect(output()).toContain("app/page.tsx [overlay: full] [MODIFIED]");
    expect(output()).toContain(
      "components/CounterDemo.tsx [overlay: full] [MODIFIED]",
    );
  });

  test("includes contracts-template src files on default only when withContracts is true", async () => {
    const defaultPkg = await fs.readJson(
      path.join(TEMPLATES, "default", "package.json"),
    );
    await fs.writeJson(path.join(projectDir, "package.json"), {
      name: "default-contracts",
      dependencies: { ...defaultPkg.dependencies },
      devDependencies: { ...defaultPkg.devDependencies },
    });
    for (const sub of ["hooks", "lib"]) {
      await copyDirFiles(
        path.join(TEMPLATES, "default", "src", sub),
        path.join(projectDir, "src", sub),
        false,
      );
    }

    // Without withContracts: contracts-template files are absent.
    await fs.outputJson(path.join(projectDir, ".nextellar/config.json"), {
      schemaVersion: 1,
      template: "default",
      nextellarVersion: "1.0.0",
      createdAt: "2024-01-01T00:00:00.000Z",
    });
    process.chdir(projectDir);
    await upgrade({ dryRun: true });
    expect(output()).toContain("No template updates to apply.");
    expect(output()).not.toContain("contracts-template");

    // Non-boolean truthy value must not turn contracts on.
    logSpy.mockClear();
    await fs.outputJson(path.join(projectDir, ".nextellar/config.json"), {
      schemaVersion: 1,
      template: "default",
      nextellarVersion: "1.0.0",
      createdAt: "2024-01-01T00:00:00.000Z",
      withContracts: "true",
    });
    await upgrade({ dryRun: true });
    expect(output()).toContain("No template updates to apply.");

    // With withContracts: true recorded: contracts-template src files appear.
    logSpy.mockClear();
    await fs.outputJson(path.join(projectDir, ".nextellar/config.json"), {
      schemaVersion: 1,
      template: "default",
      nextellarVersion: "1.0.0",
      createdAt: "2024-01-01T00:00:00.000Z",
      withContracts: true,
    });
    await upgrade({ dryRun: true });
    expect(output()).toContain(
      "lib/contracts/index.ts [overlay: contracts-template]",
    );
    expect(output()).toContain(
      "lib/bindings/Counter.ts [overlay: contracts-template]",
    );
  });

  test("keeps contracts-template enabled for full even when config sets withContracts: false", async () => {
    await populateFullProject(projectDir);
    await fs.remove(path.join(projectDir, "src/lib/contracts"));
    await fs.outputJson(path.join(projectDir, ".nextellar/config.json"), {
      schemaVersion: 1,
      template: "full",
      nextellarVersion: "1.0.0",
      createdAt: "2024-01-01T00:00:00.000Z",
      withContracts: false,
    });
    process.chdir(projectDir);

    await upgrade({ dryRun: true });
    expect(output()).toContain(
      "lib/contracts/index.ts [overlay: contracts-template]",
    );
  });

  test("fails when a declared overlay directory is missing", async () => {
    await populateFullProject(projectDir);
    process.chdir(projectDir);

    const realPathExists = fs.pathExists.bind(fs);
    jest
      .spyOn(fs, "pathExists")
      .mockImplementation((async (p: string) =>
        path.basename(p) === "full" &&
        path.basename(path.dirname(p)) === "templates"
          ? false
          : realPathExists(p)) as never);

    await expect(upgrade({ dryRun: true })).rejects.toThrow(
      /Template overlay "full" for "full" is missing/,
    );
  });

  test("warns and skips contracts src files when contracts-template is missing", async () => {
    await populateFullProject(projectDir);
    await fs.remove(path.join(projectDir, "src/lib/contracts"));
    process.chdir(projectDir);

    const realPathExists = fs.pathExists.bind(fs);
    jest
      .spyOn(fs, "pathExists")
      .mockImplementation((async (p: string) =>
        path.basename(p) === "contracts-template" &&
        path.basename(path.dirname(p)) === "templates"
          ? false
          : realPathExists(p)) as never);

    await upgrade({ dryRun: true });
    const out = output();
    expect(out).toContain("contracts-template is missing");
    expect(out).not.toContain("[overlay: contracts-template]");
    expect(out).toContain("components/CounterDemo.tsx [overlay: full]");
  });
});

describe("render helpers overlay source labels", () => {
  test("renderFullFileDiff labels overlay sources when supplied", () => {
    const lines = renderFullFileDiff(
      "components/CounterDemo.tsx",
      "old",
      "new",
      "full",
    ).map(stripAnsi);
    expect(lines[1]).toBe(
      "+++ b/src/components/CounterDemo.tsx (overlay: full)",
    );
  });

  test("renderInteractivePreview labels overlay sources when supplied", () => {
    const lines = renderInteractivePreview(
      "lib/contracts/index.ts",
      "added",
      null,
      Buffer.from("export {}\n"),
      "contracts-template",
    ).map(stripAnsi);
    expect(lines[0]).toBe(
      "lib/contracts/index.ts [overlay: contracts-template] [NEW FILE]",
    );
  });
});
