import path from "path";
import fs from "fs-extra";
import { getTelemetryStatus } from "./telemetry.js";
import { NEXTELLAR_DIRNAME } from "./nextellar-home.js";

export type AuditAction =
  "add" | "add-contract" | "add-wallet-adapter" | "upgrade";

export interface AuditLogEntry {
  timestamp: string;
  action: AuditAction;
  [key: string]: unknown;
}

// Max size for audit.log in bytes (~10 MB)
const AUDIT_LOG_MAX_SIZE = 10 * 1024 * 1024;
// Number of rotated logs to keep
const AUDIT_LOG_MAX_ROTATIONS = 5;

export function auditLogPath(cwd: string): string {
  return path.join(cwd, NEXTELLAR_DIRNAME, "audit.log");
}

/**
 * Rotates the audit log if it exceeds the size threshold.
 * Renames audit.log to audit.log.1, audit.log.1 to audit.log.2, etc.,
 * and deletes audit.log.{AUDIT_LOG_MAX_ROTATIONS}.
 *
 * Tolerates concurrent access and never throws, matching existing silent-failure behavior.
 */
async function rotateAuditLogIfNeeded(logPath: string): Promise<void> {
  try {
    // Check if log exists and exceeds the size threshold
    const stats = await fs.stat(logPath).catch(() => null);
    if (!stats || stats.size < AUDIT_LOG_MAX_SIZE) {
      return;
    }

    // Rotate: delete the oldest backup, then shift all others forward
    const oldestBackup = `${logPath}.${AUDIT_LOG_MAX_ROTATIONS}`;
    await fs.remove(oldestBackup).catch(() => undefined);

    // Shift all backups forward (from highest to lowest to avoid conflicts)
    for (let i = AUDIT_LOG_MAX_ROTATIONS - 1; i >= 1; i--) {
      const current = `${logPath}.${i}`;
      const next = `${logPath}.${i + 1}`;
      await fs.move(current, next, { overwrite: true }).catch(() => undefined);
    }

    // Rotate the main log to audit.log.1
    await fs.move(logPath, `${logPath}.1`, { overwrite: true });
  } catch {
    // Rotation failures must never block add/upgrade commands.
  }
}

/**
 * Appends a local, JSON-Lines audit entry for an `add`/`upgrade` action.
 *
 * The log never leaves the machine, but it shares the same on/off switch as
 * remote telemetry (`nextellar telemetry enable|disable`, `--no-telemetry`,
 * `NEXTELLAR_TELEMETRY_DISABLED`) so users only have one preference to manage.
 * Like telemetry, failures here must never break the CLI command they log.
 */
export async function recordAuditEvent(
  cwd: string,
  action: AuditAction,
  details: Record<string, unknown> = {},
): Promise<void> {
  try {
    if ((await getTelemetryStatus()) !== "enabled") return;

    const entry: AuditLogEntry = {
      timestamp: new Date().toISOString(),
      action,
      ...details,
    };

    const logPath = auditLogPath(cwd);
    await fs.ensureDir(path.dirname(logPath));

    // Rotate if needed before appending
    await rotateAuditLogIfNeeded(logPath);

    await fs.appendFile(logPath, JSON.stringify(entry) + "\n", "utf8");
  } catch {
    // Audit logging must never block add/upgrade commands.
  }
}
