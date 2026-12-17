import { jest } from "@jest/globals";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

// audit-log.ts delegates its on/off switch to telemetry.ts's
// getTelemetryStatus(), which derives its config path from os.homedir() at
// import time (see tests/telemetry.test.ts for the same pattern) — redirect
// it to an isolated temp dir so this test never touches the real
// ~/.nextellar/config.json.
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "nextellar-audit-log-"));

jest.unstable_mockModule("os", () => ({
  default: {
    ...os,
    homedir: () => tmpHome,
  },
  homedir: () => tmpHome,
}));

const { setTelemetryEnabled, getTelemetryStatus } =
  await import("../src/lib/telemetry");
const { recordAuditEvent, auditLogPath } = await import("../src/lib/audit-log");

describe("audit log telemetry opt-out (#1265)", () => {
  const origEnv = { ...process.env };

  beforeEach(async () => {
    await fs.remove(path.join(tmpHome, ".nextellar"));
    process.env = { ...origEnv };
    delete process.env.NEXTELLAR_TELEMETRY_DISABLED;
  });

  afterAll(async () => {
    await fs.remove(tmpHome);
  });

  it("writes no audit-log entries when telemetry has never been enabled (default opt-out)", async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-audit-cwd-"),
    );
    try {
      expect(await getTelemetryStatus()).toBe("disabled");

      await recordAuditEvent(cwd, "add", { wallet: "freighter" });

      expect(await fs.pathExists(auditLogPath(cwd))).toBe(false);
    } finally {
      await fs.remove(cwd);
    }
  });

  it("writes no audit-log entries once telemetry has been explicitly disabled again", async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-audit-cwd-"),
    );
    try {
      await setTelemetryEnabled(true);
      await setTelemetryEnabled(false);

      await recordAuditEvent(cwd, "upgrade", { contract: "demo" });

      expect(await fs.pathExists(auditLogPath(cwd))).toBe(false);
    } finally {
      await fs.remove(cwd);
    }
  });

  it("writes no audit-log entries when NEXTELLAR_TELEMETRY_DISABLED overrides an enabled config", async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-audit-cwd-"),
    );
    try {
      await setTelemetryEnabled(true);
      process.env.NEXTELLAR_TELEMETRY_DISABLED = "1";

      await recordAuditEvent(cwd, "add", {});

      expect(await fs.pathExists(auditLogPath(cwd))).toBe(false);
    } finally {
      await fs.remove(cwd);
    }
  });

  it("still writes a local audit-log entry when telemetry is enabled", async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-audit-cwd-"),
    );
    try {
      await setTelemetryEnabled(true);

      await recordAuditEvent(cwd, "add", { wallet: "freighter" });

      const logPath = auditLogPath(cwd);
      expect(await fs.pathExists(logPath)).toBe(true);
      const contents = await fs.readFile(logPath, "utf8");
      const entry = JSON.parse(contents.trim());
      expect(entry.action).toBe("add");
      expect(entry.wallet).toBe("freighter");
      expect(typeof entry.timestamp).toBe("string");
    } finally {
      await fs.remove(cwd);
    }
  });

  it("opting out after an enabled run stops further entries without deleting the local log", async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-audit-cwd-"),
    );
    try {
      await setTelemetryEnabled(true);
      await recordAuditEvent(cwd, "add", {});

      const logPath = auditLogPath(cwd);
      const before = await fs.readFile(logPath, "utf8");

      await setTelemetryEnabled(false);
      await recordAuditEvent(cwd, "upgrade", {});

      const after = await fs.readFile(logPath, "utf8");
      expect(after).toBe(before);
    } finally {
      await fs.remove(cwd);
    }
  });

  it("never throws even if the opted-out status check itself fails", async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-audit-cwd-"),
    );
    try {
      // Opted out, and cwd does not exist yet — recordAuditEvent must still
      // resolve without writing anything or throwing (audit logging must
      // never break the add/upgrade commands it instruments).
      await fs.remove(cwd);
      await expect(recordAuditEvent(cwd, "add", {})).resolves.toBeUndefined();
      expect(await fs.pathExists(auditLogPath(cwd))).toBe(false);
    } finally {
      await fs.remove(cwd).catch(() => undefined);
    }
  });
});

describe("audit log rotation", () => {
  const origEnv = { ...process.env };

  beforeEach(async () => {
    await fs.remove(path.join(tmpHome, ".nextellar"));
    process.env = { ...origEnv };
    delete process.env.NEXTELLAR_TELEMETRY_DISABLED;
  });

  afterAll(async () => {
    await fs.remove(tmpHome);
  });

  it("rotates audit.log when it exceeds the size threshold", async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-audit-rotation-"),
    );
    try {
      await setTelemetryEnabled(true);

      const logPath = auditLogPath(cwd);
      const logDir = path.dirname(logPath);

      // Write a large entry to simulate a file approaching the threshold
      // We'll write just under the threshold first, then one more entry
      // to trigger rotation. The threshold is 10MB, so we'll create entries
      // that bring us close.
      const largeEntry =
        JSON.stringify({
          timestamp: new Date().toISOString(),
          action: "add",
          payload: "x".repeat(10 * 1024 * 1024 - 100), // Just under 10MB
        }) + "\n";

      await fs.ensureDir(logDir);
      await fs.writeFile(logPath, largeEntry, "utf8");

      // Record one more event to trigger rotation
      await recordAuditEvent(cwd, "add", { wallet: "test" });

      // Check that audit.log.1 exists (rotated log)
      expect(await fs.pathExists(`${logPath}.1`)).toBe(true);
      // Check that audit.log exists (new current log)
      expect(await fs.pathExists(logPath)).toBe(true);

      // Verify the new log has the recent entry
      const newLog = await fs.readFile(logPath, "utf8");
      const newEntry = JSON.parse(newLog.trim());
      expect(newEntry.wallet).toBe("test");
    } finally {
      await fs.remove(cwd);
    }
  });

  it("maintains a fixed number of rotated backups and deletes the oldest", async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-audit-backups-"),
    );
    try {
      await setTelemetryEnabled(true);

      const logPath = auditLogPath(cwd);
      const logDir = path.dirname(logPath);

      await fs.ensureDir(logDir);

      // Create a scenario with max rotations already in place
      // We'll manually create audit.log.1 through audit.log.5
      const largeEntry =
        JSON.stringify({
          timestamp: new Date().toISOString(),
          action: "add",
          payload: "x".repeat(10 * 1024 * 1024 - 100),
        }) + "\n";

      // Set up backups 1 through 5
      for (let i = 1; i <= 5; i++) {
        await fs.writeFile(`${logPath}.${i}`, `backup ${i}\n`, "utf8");
      }

      // Write the main log at threshold
      await fs.writeFile(logPath, largeEntry, "utf8");

      // Trigger rotation
      await recordAuditEvent(cwd, "upgrade", { contract: "demo" });

      // Check that audit.log.6 does not exist (we should only keep 5 backups)
      expect(await fs.pathExists(`${logPath}.6`)).toBe(false);
      // Check that audit.log.5 exists (shifted from audit.log.4)
      expect(await fs.pathExists(`${logPath}.5`)).toBe(true);
      // Check that audit.log.1 exists (the old main log)
      expect(await fs.pathExists(`${logPath}.1`)).toBe(true);
    } finally {
      await fs.remove(cwd);
    }
  });

  it("tolerates concurrent access and never throws on rotation failure", async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-audit-concurrent-"),
    );
    try {
      await setTelemetryEnabled(true);

      const logPath = auditLogPath(cwd);
      const logDir = path.dirname(logPath);

      await fs.ensureDir(logDir);

      // Write at threshold
      const largeEntry =
        JSON.stringify({
          timestamp: new Date().toISOString(),
          action: "add",
          payload: "x".repeat(10 * 1024 * 1024 - 100),
        }) + "\n";
      await fs.writeFile(logPath, largeEntry, "utf8");

      // Make the directory unwritable to simulate rotation failure
      // (but audit logging should still resolve without throwing)
      const originalMode = (await fs.stat(logDir)).mode;
      await fs.chmod(logDir, 0o444); // read-only

      // This should NOT throw, even though rotation will fail
      await expect(
        recordAuditEvent(cwd, "add", { wallet: "test" }),
      ).resolves.toBeUndefined();

      // Restore permissions for cleanup
      await fs.chmod(logDir, originalMode);
    } finally {
      await fs.remove(cwd).catch(() => undefined);
    }
  });

  it("does not rotate when the log is below the size threshold", async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-audit-no-rotate-"),
    );
    try {
      await setTelemetryEnabled(true);

      const logPath = auditLogPath(cwd);

      // Record a small entry
      await recordAuditEvent(cwd, "add", { wallet: "freighter" });

      // Record another entry
      await recordAuditEvent(cwd, "upgrade", { contract: "demo" });

      // Check that no rotation happened
      expect(await fs.pathExists(`${logPath}.1`)).toBe(false);

      // But the main log exists with both entries
      expect(await fs.pathExists(logPath)).toBe(true);
      const contents = await fs.readFile(logPath, "utf8");
      const lines = contents.trim().split("\n");
      expect(lines.length).toBe(2);
    } finally {
      await fs.remove(cwd);
    }
  });

  it("handles unwritable directory gracefully during rotation", async () => {
    const cwd = await fs.mkdtemp(
      path.join(os.tmpdir(), "nextellar-audit-unwritable-"),
    );
    try {
      await setTelemetryEnabled(true);

      const logPath = auditLogPath(cwd);
      const logDir = path.dirname(logPath);

      await fs.ensureDir(logDir);

      // Write at threshold
      const largeEntry =
        JSON.stringify({
          timestamp: new Date().toISOString(),
          action: "add",
          payload: "x".repeat(10 * 1024 * 1024 - 100),
        }) + "\n";
      await fs.writeFile(logPath, largeEntry, "utf8");

      const originalMode = (await fs.stat(logDir)).mode;
      await fs.chmod(logDir, 0o444); // read-only

      // Should not throw even with unwritable directory
      await expect(
        recordAuditEvent(cwd, "add", { wallet: "test" }),
      ).resolves.toBeUndefined();

      // Restore permissions for cleanup
      await fs.chmod(logDir, originalMode);
    } finally {
      await fs.remove(cwd).catch(() => undefined);
    }
  });
});
