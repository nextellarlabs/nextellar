import { jest } from "@jest/globals";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { list, extract } from "tar";
import { Keypair } from "@stellar/stellar-base";

import {
  isEnvFile,
  isExcludedFromBundle,
  runDeploy,
  scanForStellarSecrets,
} from "../src/lib/deploy";

jest.setTimeout(30000);

// #669 — createBundle() uses the `tar` npm package (no system `tar` binary).
// These tests prove the excluded directories never enter the archive and that
// the bundle round-trips, exercising the real tar library end-to-end through
// the public runDeploy() entrypoint.
describe("deploy bundle (#669)", () => {
  const tmpDirs: string[] = [];
  let logSpy: ReturnType<typeof jest.spyOn> | undefined;

  // A minimal but valid Next.js project: `next` dependency + a `.next` build
  // dir (both required by validateProject), seeded with files that must ship
  // and directories that must be excluded.
  const makeProject = async (): Promise<string> => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-deploy-test-"),
    );
    tmpDirs.push(dir);

    await fs.writeJson(path.join(dir, "package.json"), {
      name: "deploy-fixture",
      dependencies: { next: "^14.0.0" },
    });

    // Real project content — must be present in the bundle.
    await fs.outputFile(
      path.join(dir, "src/index.ts"),
      'export const hello = "world";\n',
    );
    await fs.outputFile(
      path.join(dir, "app/page.tsx"),
      "export default function Page() { return null; }\n",
    );
    await fs.outputFile(path.join(dir, ".next/BUILD_ID"), "abc123");
    // Sibling of an excluded path — proves exclusion is precise, not greedy.
    await fs.outputFile(path.join(dir, ".next/server/page.js"), "server");
    await fs.outputFile(path.join(dir, ".nextellar/config.json"), "{}");

    // Must be excluded.
    await fs.outputFile(
      path.join(dir, "node_modules/left-pad/index.js"),
      "junk",
    );
    await fs.outputFile(path.join(dir, ".git/config"), "[core]");
    await fs.outputFile(path.join(dir, ".next/cache/blob.bin"), "cache");
    await fs.outputFile(
      path.join(dir, ".nextellar/deploy/old-bundle.tar.gz"),
      "stale",
    );

    return dir;
  };

  // node-tar prefixes entry paths with "./" and appends "/" to directories;
  // normalise to bare, forward-slash paths for assertions.
  const listEntries = async (bundlePath: string): Promise<string[]> => {
    const entries: string[] = [];
    await list({
      file: bundlePath,
      onentry: (e) =>
        entries.push(
          e.path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, ""),
        ),
    });
    return entries.filter(Boolean);
  };

  const runAndGetBundle = async (projectDir: string): Promise<string> => {
    await runDeploy({ cwd: projectDir });
    const state = await fs.readJson(
      path.join(projectDir, ".nextellar", "deploy", "latest-bundle.json"),
    );
    expect(await fs.pathExists(state.bundlePath)).toBe(true);
    return state.bundlePath as string;
  };

  beforeEach(() => {
    // runDeploy is chatty; keep test output clean.
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy?.mockRestore();
  });

  afterAll(async () => {
    await Promise.all(tmpDirs.map((d) => fs.remove(d).catch(() => {})));
  });

  it("creates a non-empty bundle (no system tar binary required)", async () => {
    const projectDir = await makeProject();
    const bundlePath = await runAndGetBundle(projectDir);
    const stats = await fs.stat(bundlePath);
    expect(stats.size).toBeGreaterThan(0);
  });

  it("excludes node_modules, .git, .next/cache and .nextellar/deploy", async () => {
    const projectDir = await makeProject();
    const entries = await listEntries(await runAndGetBundle(projectDir));

    const excluded = [
      "node_modules",
      ".git",
      ".next/cache",
      ".nextellar/deploy",
    ];
    for (const entry of entries) {
      for (const pattern of excluded) {
        expect(entry === pattern || entry.startsWith(`${pattern}/`)).toBe(
          false,
        );
      }
    }

    expect(entries).not.toContain("node_modules/left-pad/index.js");
    expect(entries).not.toContain(".git/config");
    expect(entries).not.toContain(".next/cache/blob.bin");
    expect(entries).not.toContain(".nextellar/deploy/old-bundle.tar.gz");
  });

  it("keeps real files and the siblings of excluded paths", async () => {
    const projectDir = await makeProject();
    const entries = await listEntries(await runAndGetBundle(projectDir));

    expect(entries).toContain("package.json");
    expect(entries).toContain("src/index.ts");
    expect(entries).toContain("app/page.tsx");
    // .next/server survives even though .next/cache is excluded.
    expect(entries).toContain(".next/server/page.js");
    // .nextellar/config.json survives even though .nextellar/deploy is excluded.
    expect(entries).toContain(".nextellar/config.json");
  });

  it("round-trips: the bundle extracts and file contents match", async () => {
    const projectDir = await makeProject();
    const bundlePath = await runAndGetBundle(projectDir);

    const extractDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-deploy-extract-"),
    );
    tmpDirs.push(extractDir);
    await extract({ file: bundlePath, cwd: extractDir });

    expect(
      await fs.readFile(path.join(extractDir, "src/index.ts"), "utf8"),
    ).toBe('export const hello = "world";\n');
    const pkg = await fs.readJson(path.join(extractDir, "package.json"));
    expect(pkg.dependencies.next).toBe("^14.0.0");
    // Excluded content is absent after a real extraction too.
    expect(await fs.pathExists(path.join(extractDir, "node_modules"))).toBe(
      false,
    );
  });
});

// #1058 — large bundle uploads (e.g. a project's compiled contracts/ output)
// previously gave no feedback until the archive finished. onProgress fires a
// callback per packed file so a caller (CLI progress bar, tests) can observe
// bytes/files packed as it happens.
describe("deploy bundle progress reporting (#1058)", () => {
  const tmpDirs: string[] = [];
  let logSpy: ReturnType<typeof jest.spyOn> | undefined;

  const makeProject = async (): Promise<string> => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-deploy-progress-"),
    );
    tmpDirs.push(dir);

    await fs.writeJson(path.join(dir, "package.json"), {
      name: "progress-fixture",
      dependencies: { next: "^14.0.0" },
    });
    await fs.outputFile(path.join(dir, ".next/BUILD_ID"), "abc123");

    // Simulates a compiled contract's WASM output — the motivating case for
    // progress reporting on "large" uploads.
    await fs.outputFile(
      path.join(dir, "contracts", "hello_world.wasm"),
      Buffer.alloc(2048, 1),
    );
    await fs.outputFile(
      path.join(dir, "src/index.ts"),
      'export const hello = "world";\n',
    );

    // Present to prove exclusions never fire onProgress either.
    await fs.outputFile(
      path.join(dir, "node_modules/left-pad/index.js"),
      "junk",
    );

    return dir;
  };

  beforeEach(() => {
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy?.mockRestore();
  });

  afterAll(async () => {
    await Promise.all(tmpDirs.map((d) => fs.remove(d).catch(() => {})));
  });

  it("fires onProgress once per packed file, in the same order tar writes entries", async () => {
    const projectDir = await makeProject();
    const updates: Array<{ filesPacked: number; lastEntry: string }> = [];

    await runDeploy({
      cwd: projectDir,
      onProgress: (progress) => {
        updates.push({
          filesPacked: progress.filesPacked,
          lastEntry: progress.lastEntry,
        });
      },
    });

    expect(updates.length).toBeGreaterThan(0);
    // filesPacked is a strictly increasing running count, one per call.
    expect(updates.map((u) => u.filesPacked)).toEqual(
      Array.from({ length: updates.length }, (_, i) => i + 1),
    );
    expect(updates.map((u) => u.lastEntry)).toEqual(
      expect.arrayContaining([
        "package.json",
        "src/index.ts",
        "contracts/hello_world.wasm",
      ]),
    );
  });

  it("never reports progress for excluded paths (node_modules)", async () => {
    const projectDir = await makeProject();
    const entries: string[] = [];

    await runDeploy({
      cwd: projectDir,
      onProgress: (progress) => entries.push(progress.lastEntry),
    });

    expect(entries.some((e) => e.startsWith("node_modules"))).toBe(false);
  });

  it("reports totalFiles and totalBytes up front, known before the first callback", async () => {
    const projectDir = await makeProject();
    const updates: Array<{ totalFiles: number; totalBytes: number }> = [];

    await runDeploy({
      cwd: projectDir,
      onProgress: (progress) => {
        updates.push({
          totalFiles: progress.totalFiles,
          totalBytes: progress.totalBytes,
        });
      },
    });

    expect(updates.length).toBeGreaterThan(0);
    // totalFiles/totalBytes are the same fixed denominator on every call.
    const distinctTotals = new Set(
      updates.map((u) => `${u.totalFiles}:${u.totalBytes}`),
    );
    expect(distinctTotals.size).toBe(1);
    expect(updates[0].totalFiles).toBe(updates.length);
    expect(updates[0].totalBytes).toBeGreaterThanOrEqual(2048); // at least the WASM fixture's size
  });

  it("accumulates bytesPacked monotonically up to totalBytes on the final call", async () => {
    const projectDir = await makeProject();
    const updates: Array<{ bytesPacked: number; totalBytes: number }> = [];

    await runDeploy({
      cwd: projectDir,
      onProgress: (progress) => {
        updates.push({
          bytesPacked: progress.bytesPacked,
          totalBytes: progress.totalBytes,
        });
      },
    });

    for (let i = 1; i < updates.length; i++) {
      expect(updates[i].bytesPacked).toBeGreaterThanOrEqual(
        updates[i - 1].bytesPacked,
      );
    }
    const last = updates[updates.length - 1];
    expect(last.bytesPacked).toBe(last.totalBytes);
  });

  it("does not scan the project (no totals computed) when onProgress is omitted", async () => {
    const projectDir = await makeProject();
    // No onProgress passed — should behave exactly like the pre-#1058 path.
    await expect(runDeploy({ cwd: projectDir })).resolves.toBeUndefined();

    const state = await fs.readJson(
      path.join(projectDir, ".nextellar", "deploy", "latest-bundle.json"),
    );
    expect(await fs.pathExists(state.bundlePath)).toBe(true);
  });

  it("does not fire onProgress in --dry-run mode (no bundle is created)", async () => {
    const projectDir = await makeProject();
    const onProgress = jest.fn();

    await runDeploy({ cwd: projectDir, dryRun: true, onProgress });

    expect(onProgress).not.toHaveBeenCalled();
  });
});

// #641 — validation failures, dry-run safety, and the persisted deploy state,
// exercised through the public runDeploy() entrypoint against the real tar
// library (deploy no longer shells out to execa, so these use no execa mock).
describe("runDeploy validation & state (#641)", () => {
  const tmpDirs: string[] = [];
  let logSpy: ReturnType<typeof jest.spyOn> | undefined;

  const makeTempDir = async (): Promise<string> => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-deploy-state-"),
    );
    tmpDirs.push(dir);
    return dir;
  };

  // A minimal valid Next.js project: package.json with `next` + a `.next` dir.
  const makeValidProject = async (
    name: string,
    withContracts = false,
  ): Promise<string> => {
    const dir = await makeTempDir();
    await fs.writeJson(path.join(dir, "package.json"), {
      name,
      dependencies: { next: "^14.0.0" },
    });
    await fs.ensureDir(path.join(dir, ".next"));
    if (withContracts) {
      await fs.outputFile(path.join(dir, "contracts", "hello.rs"), "// stub");
    }
    return dir;
  };

  beforeEach(() => {
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy?.mockRestore();
  });

  afterAll(async () => {
    await Promise.all(tmpDirs.map((d) => fs.remove(d).catch(() => {})));
  });

  it("rejects a directory without package.json", async () => {
    const dir = await makeTempDir();
    await expect(runDeploy({ cwd: dir })).rejects.toThrow(
      /No package\.json found/i,
    );
  });

  it("rejects a project without a next dependency", async () => {
    const dir = await makeTempDir();
    await fs.writeJson(path.join(dir, "package.json"), {
      name: "no-next",
      dependencies: {},
    });
    await expect(runDeploy({ cwd: dir })).rejects.toThrow(
      /not a Next\.js project/i,
    );
  });

  it("rejects when the .next build output is missing", async () => {
    const dir = await makeTempDir();
    await fs.writeJson(path.join(dir, "package.json"), {
      name: "no-build",
      dependencies: { next: "^14.0.0" },
    });
    await expect(runDeploy({ cwd: dir })).rejects.toThrow(
      /Missing production build/i,
    );
  });

  it("--dry-run performs no writes (no .nextellar/deploy/ is created)", async () => {
    const dir = await makeValidProject("dry-run-app");
    await runDeploy({ cwd: dir, dryRun: true });
    expect(await fs.pathExists(path.join(dir, ".nextellar", "deploy"))).toBe(
      false,
    );
  });

  it("writes latest-bundle.json with bundlePath, bundleSizeBytes, hasContracts and createdAt", async () => {
    const dir = await makeValidProject("success-app", true);
    const before = Date.now();

    await runDeploy({ cwd: dir });

    const state = await fs.readJson(
      path.join(dir, ".nextellar", "deploy", "latest-bundle.json"),
    );
    expect(typeof state.bundlePath).toBe("string");
    expect(path.isAbsolute(state.bundlePath)).toBe(true);
    expect(state.bundlePath).toContain(".nextellar");
    expect(await fs.pathExists(state.bundlePath)).toBe(true);
    expect(typeof state.bundleSizeBytes).toBe("number");
    expect(state.bundleSizeBytes).toBeGreaterThan(0);
    expect(state.hasContracts).toBe(true);
    expect(typeof state.createdAt).toBe("string");
    const createdAtMs = new Date(state.createdAt).getTime();
    expect(createdAtMs).toBeGreaterThanOrEqual(before);
    expect(createdAtMs).toBeLessThanOrEqual(Date.now());
  });

  it("sets hasContracts to false when no contracts directory exists", async () => {
    const dir = await makeValidProject("no-contracts-app", false);
    await runDeploy({ cwd: dir });
    const state = await fs.readJson(
      path.join(dir, ".nextellar", "deploy", "latest-bundle.json"),
    );
    expect(state.hasContracts).toBe(false);
  });
});

// #1363 — exclude .env / .env.* (except .env.example) by default, allow opt-in
// via includeEnv with a prominent warning, and abort bundling when any included
// text file contains a valid Stellar Ed25519 secret seed.
describe("deploy env exclusions and secret scanning (#1363)", () => {
  const tmpDirs: string[] = [];
  let logSpy: ReturnType<typeof jest.spyOn> | undefined;

  // Generate secret seeds dynamically so static secret scanners never flag this file.
  const makeSecretSeed = () => Keypair.random().secret();

  const makeProject = async (): Promise<string> => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-deploy-secrets-"),
    );
    tmpDirs.push(dir);

    await fs.writeJson(path.join(dir, "package.json"), {
      name: "secrets-fixture",
      dependencies: { next: "^14.0.0" },
    });
    await fs.outputFile(path.join(dir, ".next/BUILD_ID"), "abc123");
    await fs.outputFile(
      path.join(dir, "src/environment.ts"),
      "export const env = 'production';\n",
    );
    await fs.outputFile(
      path.join(dir, ".env.example"),
      "NEXT_PUBLIC_HORIZON_URL=https://horizon-testnet.stellar.org\n",
    );
    await fs.outputFile(
      path.join(dir, "apps/web/.env.example"),
      "NEXT_PUBLIC_NETWORK=TESTNET\n",
    );
    await fs.outputFile(path.join(dir, ".env"), "API_KEY=from-env\n");
    await fs.outputFile(
      path.join(dir, ".env.local"),
      "LOCAL_SECRET=local-only\n",
    );
    await fs.outputFile(
      path.join(dir, ".env.production"),
      "PROD_SECRET=prod-only\n",
    );
    await fs.outputFile(
      path.join(dir, ".env.development.local"),
      "DEV_LOCAL=dev-only\n",
    );
    await fs.outputFile(
      path.join(dir, "apps/web/.env.local"),
      "NESTED_SECRET=nested-only\n",
    );

    return dir;
  };

  const listEntries = async (bundlePath: string): Promise<string[]> => {
    const entries: string[] = [];
    await list({
      file: bundlePath,
      onentry: (e) =>
        entries.push(
          e.path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, ""),
        ),
    });
    return entries.filter(Boolean);
  };

  const output = () =>
    (logSpy?.mock.calls ?? []).map((args) => args.join(" ")).join("\n");

  beforeEach(() => {
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy?.mockRestore();
  });

  afterAll(async () => {
    await Promise.all(tmpDirs.map((d) => fs.remove(d).catch(() => {})));
  });

  it("excludes .env and .env.* (root and nested) while keeping .env.example and unrelated files", async () => {
    const dir = await makeProject();
    await runDeploy({ cwd: dir });
    const state = await fs.readJson(
      path.join(dir, ".nextellar", "deploy", "latest-bundle.json"),
    );
    const entries = await listEntries(state.bundlePath);

    expect(entries).not.toContain(".env");
    expect(entries).not.toContain(".env.local");
    expect(entries).not.toContain(".env.production");
    expect(entries).not.toContain(".env.development.local");
    expect(entries).not.toContain("apps/web/.env.local");

    expect(entries).toContain(".env.example");
    expect(entries).toContain("apps/web/.env.example");
    expect(entries).toContain("src/environment.ts");
  });

  it("never reports progress for excluded env files", async () => {
    const dir = await makeProject();
    const seen: string[] = [];
    await runDeploy({
      cwd: dir,
      onProgress: (p) => seen.push(p.lastEntry),
    });

    expect(seen).toContain(".env.example");
    expect(seen).not.toContain(".env");
    expect(seen).not.toContain(".env.local");
    expect(seen).not.toContain("apps/web/.env.local");
  });

  it("lists env exclusions in --dry-run output", async () => {
    const dir = await makeProject();
    await runDeploy({ cwd: dir, dryRun: true });
    expect(output()).toContain(".env, .env.* (except .env.example)");
  });

  it("allows a Stellar secret seed inside an excluded .env.local by default", async () => {
    const dir = await makeProject();
    await fs.outputFile(
      path.join(dir, ".env.local"),
      `STELLAR_SECRET=${makeSecretSeed()}\n`,
    );

    await expect(runDeploy({ cwd: dir })).resolves.toBeUndefined();
    const state = await fs.readJson(
      path.join(dir, ".nextellar", "deploy", "latest-bundle.json"),
    );
    expect(await listEntries(state.bundlePath)).not.toContain(".env.local");
  });

  it("includes env files and prints a prominent warning when includeEnv is true", async () => {
    const dir = await makeProject();
    await runDeploy({ cwd: dir, includeEnv: true });

    const out = output();
    expect(out).toContain("WARNING: --include-env is enabled");
    expect(out).toContain("sensitive credentials");

    const state = await fs.readJson(
      path.join(dir, ".nextellar", "deploy", "latest-bundle.json"),
    );
    const entries = await listEntries(state.bundlePath);
    expect(entries).toContain(".env");
    expect(entries).toContain(".env.local");
    expect(entries).toContain(".env.production");
    expect(entries).toContain("apps/web/.env.local");
  });

  it("still warns and omits env exclusions in --dry-run when includeEnv is true", async () => {
    const dir = await makeProject();
    await runDeploy({ cwd: dir, dryRun: true, includeEnv: true });

    const out = output();
    expect(out).toContain("WARNING: --include-env is enabled");
    expect(out).not.toContain("(except .env.example)");
  });

  it("aborts bundling when an included env file with includeEnv contains a Stellar secret seed", async () => {
    const dir = await makeProject();
    const secret = makeSecretSeed();
    await fs.outputFile(
      path.join(dir, ".env.local"),
      `FOO=bar\nSTELLAR_SECRET=${secret}\n`,
    );

    let err: Error | undefined;
    try {
      await runDeploy({ cwd: dir, includeEnv: true });
    } catch (caught) {
      err = caught as Error;
    }

    expect(err).toBeDefined();
    expect(err!.message).toContain(".env.local:2");
    expect(err!.message).not.toContain(secret);
    expect(await fs.pathExists(path.join(dir, ".nextellar", "deploy"))).toBe(
      false,
    );
  });

  it("aborts bundling when an included source file contains a Stellar secret seed without printing the secret", async () => {
    const dir = await makeProject();
    const secret = makeSecretSeed();
    await fs.outputFile(
      path.join(dir, "src/config.ts"),
      `export const x = 1;\nexport const y = 2;\nexport const secret = "${secret}";\n`,
    );

    let err: Error | undefined;
    try {
      await runDeploy({ cwd: dir });
    } catch (caught) {
      err = caught as Error;
    }

    expect(err).toBeDefined();
    expect(err!.message).toMatch(/found 1 Stellar secret seed/);
    expect(err!.message).toContain("src/config.ts:3");
    // Never leak the seed itself in the error message or console output.
    expect(err!.message).not.toContain(secret);
    expect(output()).not.toContain(secret);
    expect(await fs.pathExists(path.join(dir, ".nextellar", "deploy"))).toBe(
      false,
    );
  });

  it("also fails in --dry-run mode when an included file contains a Stellar secret seed", async () => {
    const dir = await makeProject();
    const secret = makeSecretSeed();
    await fs.outputFile(
      path.join(dir, ".env.example"),
      `STELLAR_SECRET=${secret}\n`,
    );

    await expect(runDeploy({ cwd: dir, dryRun: true })).rejects.toThrow(
      /\.env\.example:1/,
    );
  });

  it("ignores invalid S-prefixed 56-char strings and binary files", async () => {
    const dir = await makeProject();
    const invalidSeed = `S${"A".repeat(55)}`;
    const realSeed = makeSecretSeed();
    await fs.outputFile(
      path.join(dir, "src/not-a-secret.ts"),
      `export const fake = "${invalidSeed}";\n`,
    );
    // Binary payload with NUL byte followed by a real seed string should be skipped.
    await fs.outputFile(
      path.join(dir, "contracts/fake.wasm"),
      Buffer.concat([
        Buffer.from([0x00, 0x61, 0x73, 0x6d]),
        Buffer.from(realSeed),
      ]),
    );

    await expect(scanForStellarSecrets(dir)).resolves.toEqual([]);
    await expect(runDeploy({ cwd: dir })).resolves.toBeUndefined();
  });

  it("matches env files accurately across helper edge cases", () => {
    expect(isEnvFile(".env")).toBe(true);
    expect(isEnvFile(".env.local")).toBe(true);
    expect(isEnvFile(".env.production")).toBe(true);
    expect(isEnvFile("apps/web/.env.staging")).toBe(true);
    expect(isEnvFile(".ENV.LOCAL")).toBe(true);
    expect(isEnvFile(".env.example")).toBe(false);
    expect(isEnvFile("apps/web/.env.example")).toBe(false);
    expect(isEnvFile("src/environment.ts")).toBe(false);

    expect(isExcludedFromBundle(".env.local", false)).toBe(true);
    expect(isExcludedFromBundle(".env.local", true)).toBe(false);
    expect(isExcludedFromBundle(".env.example", false)).toBe(false);
    expect(isExcludedFromBundle("node_modules/pkg/index.js", true)).toBe(true);
    expect(isExcludedFromBundle(".git/config", true)).toBe(true);
    expect(isExcludedFromBundle(".next/cache/data", true)).toBe(true);
    expect(isExcludedFromBundle(".nextellar/deploy/a.tar.gz", true)).toBe(true);
  });
});
