import os from "os";
import path from "path";

/**
 * Directory name used for all Nextellar CLI state: both home-level state
 * (telemetry config, the update-check cache) and project-level state
 * (`.nextellar/config.json`, `audit.log`, etc). Centralized so every call
 * site agrees on the name.
 */
export const NEXTELLAR_DIRNAME = ".nextellar";

/**
 * Resolves the directory Nextellar treats as "home" for CLI state that is
 * not tied to a specific project (telemetry config, the update-check cache).
 *
 * Honors `NEXTELLAR_HOME_OVERRIDE` so tests and sandboxed CI never read or
 * write the real home directory. A function, not a module-load-time
 * constant, so a test can set the override *after* this module (or anything
 * that imports it) has already been loaded.
 */
export function getNextellarHomeDir(): string {
  return process.env.NEXTELLAR_HOME_OVERRIDE || os.homedir();
}

/**
 * The `.nextellar` state directory under the resolved home directory, e.g.
 * `~/.nextellar` or `$NEXTELLAR_HOME_OVERRIDE/.nextellar`.
 */
export function getNextellarHomeStateDir(): string {
  return path.join(getNextellarHomeDir(), NEXTELLAR_DIRNAME);
}
