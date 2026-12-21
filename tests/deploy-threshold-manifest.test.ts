import { jest } from "@jest/globals";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { parseSizeThreshold, runDeploy } from "../src/lib/deploy";
import { runClean } from "../src/lib/clean";

jest.setTimeout(30000);

describe("deploy size threshold and manifest", () => {
  const tmpDirs: string[] = [];
  let logSpy: ReturnType<typeof jest.spyOn> | undefined;

  const makeValidProject = async (): Promise<string> => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nextellar-deploy-"));
    tmpDirs.push(dir);
    await fs.writeJson(path.join(dir, "package.json"), {
      name: "deploy-fixture",
      dependencies: { next: "^14.0.0" },
    });
    await fs.ensureDir(path.join(dir, ".next"));
    await fs.writeFile(path.join(dir, ".next", "BUILD_ID"), "id");
    await fs.writeFile(path.join(dir, "index.js"), "console.log('ok')");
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

  it("parses integer bytes and human suffixes", () => {
    expect(parseSizeThreshold("52428800")).toBe(52428800);
    expect(parseSizeThreshold("50MB")).toBe(50 * 1024 * 1024);
    expect(parseSizeThreshold("1gb")).toBe(1024 ** 3);
  });

  it("rejects non-integer, zero, and negative thresholds", () => {
    expect(() => parseSizeThreshold("abc")).toThrow(/Invalid --size-threshold/);
    expect(() => parseSizeThreshold("0")).toThrow(/positive integer/);
    expect(() => parseSizeThreshold("-5")).toThrow(/Invalid --size-threshold/);
    expect(() => parseSizeThreshold("1.5MB")).toThrow(/Invalid --size-threshold/);
  });

  it("writes sha256 and fileCount to latest-bundle.json", async () => {
    const dir = await makeValidProject();
    await runDeploy({ cwd: dir });
    const state = await fs.readJson(
      path.join(dir, ".nextellar", "deploy", "latest-bundle.json"),
    );
    expect(state.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(state.fileCount).toBeGreaterThan(0);
  });

  it("prunes older tarballs and keeps the latest N", async () => {
    const dir = await makeValidProject();
    await runDeploy({ cwd: dir, keepBundles: 2 });
    await new Promise((r) => setTimeout(r, 20));
    await runDeploy({ cwd: dir, keepBundles: 2 });
    await new Promise((r) => setTimeout(r, 20));
    await runDeploy({ cwd: dir, keepBundles: 2 });
    const files = (await fs.readdir(path.join(dir, ".nextellar", "deploy"))).filter(
      (name) => name.endsWith(".tar.gz"),
    );
    expect(files.length).toBe(2);
  });

  it("fails when failOnSize is set and the bundle exceeds the threshold", async () => {
    const dir = await makeValidProject();
    await expect(
      runDeploy({ cwd: dir, sizeThreshold: 1, failOnSize: true }),
    ).rejects.toThrow(/exceeds threshold/);
  });

  it("removes .nextellar/deploy when clean is run with deploy: true", async () => {
    const dir = await makeValidProject();
    await runDeploy({ cwd: dir });
    await fs.ensureDir(path.join(dir, ".nextellar", "build"));
    await runClean({ cwd: dir, deploy: true });
    expect(await fs.pathExists(path.join(dir, ".nextellar", "deploy"))).toBe(
      false,
    );
  });
});
