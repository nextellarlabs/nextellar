/**
 * Endpoint validation through the real `nextellar doctor` command (#1371):
 * invalid flag and config URLs must both exit 1, name their source on stderr
 * and print no JSON. Requires a build, like the other dist-based CLI tests.
 */
import { execa } from "execa";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const cli = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../dist/bin/nextellar.js",
);

// Nothing listens here, so the override test never leaves the machine.
const LOCAL_HORIZON = "http://127.0.0.1:1/horizon";
const LOCAL_SOROBAN = "http://127.0.0.1:1/soroban";

describe("nextellar doctor endpoint validation (CLI)", () => {
  let project: string;

  beforeEach(async () => {
    project = await fs.mkdtemp(path.join(os.tmpdir(), "nextellar-doctor-cli-"));
  });

  afterEach(async () => {
    await fs.remove(project);
  });

  const writeConfig = (config: Record<string, unknown>) =>
    fs.outputJson(path.join(project, ".nextellar", "config.json"), config);

  const doctor = (...flags: string[]) =>
    execa("node", [cli, "doctor", "--json", ...flags], {
      cwd: project,
      reject: false,
      env: {
        NEXTELLAR_TELEMETRY_DISABLED: "1",
        NEXTELLAR_NO_UPDATE_NOTIFIER: "1",
      },
    });

  it.each([
    ["horizonUrl", "--horizon-url"],
    ["sorobanUrl", "--soroban-url"],
  ])(
    "exits 1 for an invalid %s from config.json, same as from %s",
    async (key, flag) => {
      await writeConfig({ [key]: "not-a-url" });
      const fromConfig = await doctor();

      await writeConfig({});
      const fromFlag = await doctor(flag, "not-a-url");

      expect(fromConfig.exitCode).toBe(1);
      expect(fromConfig.stdout).toBe("");
      expect(fromConfig.stderr).toContain(
        `Invalid ${key} in .nextellar/config.json: "not-a-url" is not a valid URL.`,
      );

      expect(fromFlag.exitCode).toBe(fromConfig.exitCode);
      expect(fromFlag.stdout).toBe("");
      expect(fromFlag.stderr).toContain(
        `Invalid ${flag}: "not-a-url" is not a valid URL.`,
      );
    },
    30000,
  );

  it("uses valid flags over invalid config values", async () => {
    await writeConfig({ horizonUrl: "not-a-url", sorobanUrl: "not-a-url" });

    const { stdout } = await doctor(
      "--horizon-url",
      LOCAL_HORIZON,
      "--soroban-url",
      LOCAL_SOROBAN,
    );

    const output = JSON.parse(stdout);
    expect(output.horizonUrl).toBe(LOCAL_HORIZON);
    expect(output.sorobanUrl).toBe(LOCAL_SOROBAN);
  }, 30000);
});
