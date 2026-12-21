import path from "path";
import fs from "fs-extra";
import crypto from "crypto";
import pc from "picocolors";
import { getNextellarHomeStateDir } from "./nextellar-home.js";
import { isVerbose } from "./verbose.js";

// Computed lazily (a function, not a module-load-time constant) so a test
// can set NEXTELLAR_HOME_OVERRIDE after this module has already been
// imported, matching updateNotifier.ts's pattern.
function getConfigPath(): string {
  return path.join(getNextellarHomeStateDir(), "config.json");
}

const DEFAULT_ENDPOINT = "https://nextellar.dev/api/telemetry";

interface TelemetryConfig {
  telemetry?: {
    enabled?: boolean;
    anonymousId?: string;
    noticeShown?: boolean;
  };
}

export interface ScaffoldTelemetryProperties {
  template: string;
  language: "typescript" | "javascript";
  network: "testnet" | "public";
  wallets: string[];
  packageManager: "npm" | "yarn" | "pnpm" | "bun";
  withContracts: boolean;
  skipInstall: boolean;
  success: boolean;
  cliVersion: string;
  nodeVersion: string;
  os: string;
}

interface TelemetryEvent {
  event: "scaffold";
  anonymousId: string;
  properties: ScaffoldTelemetryProperties;
}

/**
 * Allowlist of fields that may ever appear in a scaffold telemetry event.
 *
 * This is the runtime guarantee behind "telemetry never sends PII": the event
 * built below is filtered down to exactly these keys, so even if a future
 * change accidentally passes an identifying value (project name, path, env
 * var, etc.) into `trackScaffoldEvent`, it is dropped before anything leaves
 * the process. Adding a new field here requires a deliberate, reviewed change.
 */
export const ALLOWED_PROPERTY_KEYS: ReadonlyArray<
  keyof ScaffoldTelemetryProperties
> = [
  "template",
  "language",
  "network",
  "wallets",
  "packageManager",
  "withContracts",
  "skipInstall",
  "success",
  "cliVersion",
  "nodeVersion",
  "os",
];

/**
 * Returns a copy of `properties` containing only the allowlisted keys. Any
 * extra field — which is where accidental PII would otherwise leak — is
 * stripped. Order follows ALLOWED_PROPERTY_KEYS so payloads are stable.
 */
function sanitizeProperties(
  properties: ScaffoldTelemetryProperties,
): ScaffoldTelemetryProperties {
  const clean: Record<string, unknown> = {};
  for (const key of ALLOWED_PROPERTY_KEYS) {
    clean[key] = (properties as unknown as Record<string, unknown>)[key];
  }
  return clean as unknown as ScaffoldTelemetryProperties;
}

const TELEMETRY_TIMEOUT_MS = 3000;
const pendingTelemetryRequests = new Set<Promise<void>>();

/**
 * Parses an environment variable's string value as a boolean flag, treating
 * "1", "true", "yes", or "on" (case-insensitive) as truthy and everything
 * else — including "0", "false", "no", "off", and unset/empty — as falsy.
 *
 * Shared so every env-var "disable this feature" flag in the CLI agrees on
 * the same spellings; see isTelemetryDisabledByEnv below and
 * NEXTELLAR_NO_UPDATE_NOTIFIER in updateNotifier.ts.
 */
export function isTruthyEnvFlag(value: string | undefined): boolean {
  if (!value) {
    return false;
  }

  return /^(1|true|yes|on)$/i.test(value.trim());
}

export function isTelemetryDisabledByEnv(): boolean {
  return isTruthyEnvFlag(process.env.NEXTELLAR_TELEMETRY_DISABLED);
}

export async function readTelemetryConfig(): Promise<TelemetryConfig> {
  try {
    const configPath = getConfigPath();
    if (!(await fs.pathExists(configPath))) {
      return {};
    }
    const raw = await fs.readJson(configPath);
    if (!raw || typeof raw !== "object") {
      return {};
    }
    return raw as TelemetryConfig;
  } catch {
    // Never let config failures break CLI behavior.
    return {};
  }
}

async function writeTelemetryConfig(config: TelemetryConfig): Promise<void> {
  try {
    const configPath = getConfigPath();
    await fs.ensureDir(path.dirname(configPath));
    await fs.writeJson(configPath, config, { spaces: 2 });
  } catch {
    // Silent failure by design.
  }
}

export async function setTelemetryEnabled(enabled: boolean): Promise<void> {
  const current = await readTelemetryConfig();
  const anonymousId =
    current.telemetry?.anonymousId ||
    (typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : crypto.randomBytes(16).toString("hex"));

  await writeTelemetryConfig({
    ...current,
    telemetry: {
      ...current.telemetry,
      enabled,
      anonymousId,
      noticeShown: true,
    },
  });
}

export async function getTelemetryStatus(): Promise<"enabled" | "disabled"> {
  if (isTelemetryDisabledByEnv()) {
    return "disabled";
  }
  const config = await readTelemetryConfig();
  return config.telemetry?.enabled === true ? "enabled" : "disabled";
}

export async function maybeShowTelemetryNotice(options?: {
  noTelemetryFlag?: boolean;
}): Promise<void> {
  if (isTelemetryDisabledByEnv() || options?.noTelemetryFlag === true) {
    return;
  }

  const config = await readTelemetryConfig();
  if (config.telemetry?.noticeShown) {
    return;
  }

  console.log(
    "\nNextellar collects anonymous usage data (CLI version, OS, template selection, package manager) to improve the tool.",
  );
  console.log(
    "You can disable telemetry at any time using `nextellar telemetry disable`, --no-telemetry, or NEXTELLAR_TELEMETRY_DISABLED=1",
  );
  console.log(
    "Learn more: docs/telemetry.md or https://nextellar.dev/telemetry\n",
  );

  await writeTelemetryConfig({
    ...config,
    telemetry: {
      ...config.telemetry,
      noticeShown: true,
      // Opt-in by default is disabled until explicitly enabled.
      enabled: config.telemetry?.enabled ?? false,
      anonymousId:
        config.telemetry?.anonymousId ||
        (typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : crypto.randomBytes(16).toString("hex")),
    },
  });
}

async function getOrCreateAnonymousId(): Promise<string | null> {
  const config = await readTelemetryConfig();
  if (config.telemetry?.enabled !== true) {
    return null;
  }

  if (config.telemetry.anonymousId) {
    return config.telemetry.anonymousId;
  }

  const anonymousId =
    typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : crypto.randomBytes(16).toString("hex");

  await writeTelemetryConfig({
    ...config,
    telemetry: {
      ...config.telemetry,
      anonymousId,
    },
  });

  return anonymousId;
}

function shouldSkipTelemetry(noTelemetryFlag?: boolean): boolean {
  return isTelemetryDisabledByEnv() || noTelemetryFlag === true;
}

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1"]);

let endpointRejectionWarned = false;

/**
 * Test-only: clears the "already warned" state so each test can observe the
 * once-per-process rejected-endpoint warning independently.
 */
export function resetTelemetryEndpointWarning(): void {
  endpointRejectionWarned = false;
}

/**
 * Validates a NEXTELLAR_TELEMETRY_ENDPOINT override. Only https URLs, or http
 * URLs whose parsed hostname is exactly `localhost` or `127.0.0.1`, are
 * accepted; anything else (including malformed values) returns null.
 * Comparing the parsed hostname, rather than the raw string, keeps values
 * like `http://localhost.evil.com` and `http://localhost@evil.com` rejected.
 */
function resolveTelemetryEndpoint(override: string): string | null {
  let url: URL;
  try {
    url = new URL(override);
  } catch {
    return null;
  }

  if (url.protocol === "https:") {
    return override;
  }
  if (url.protocol === "http:" && LOOPBACK_HOSTNAMES.has(url.hostname)) {
    return override;
  }
  return null;
}

function warnRejectedEndpointOnce(): void {
  if (endpointRejectionWarned || !isVerbose()) {
    return;
  }
  endpointRejectionWarned = true;
  // The rejected value is intentionally not echoed: it may embed credentials.
  console.error(
    pc.dim(
      "[verbose] NEXTELLAR_TELEMETRY_ENDPOINT ignored: it must be an https URL, or http on localhost or 127.0.0.1. Telemetry was not sent.",
    ),
  );
}

async function postTelemetryEvent(event: TelemetryEvent): Promise<void> {
  const override = process.env.NEXTELLAR_TELEMETRY_ENDPOINT;
  let endpoint = DEFAULT_ENDPOINT;
  if (override) {
    const validated = resolveTelemetryEndpoint(override);
    if (!validated) {
      warnRejectedEndpointOnce();
      return;
    }
    endpoint = validated;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TELEMETRY_TIMEOUT_MS);

  try {
    await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify(event),
      signal: controller.signal,
    });
  } catch {
    // Silent failure: telemetry should never block scaffolding.
  } finally {
    clearTimeout(timeout);
  }
}

export async function flushTelemetry(): Promise<void> {
  if (isTelemetryDisabledByEnv() || pendingTelemetryRequests.size === 0) {
    return;
  }

  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<void>((resolve) => {
    timeout = setTimeout(resolve, TELEMETRY_TIMEOUT_MS);
  });

  try {
    await Promise.race([
      Promise.allSettled(Array.from(pendingTelemetryRequests)).then(
        () => undefined,
      ),
      timeoutPromise,
    ]);
  } catch {
    // Never allow telemetry flush to break CLI commands.
  } finally {
    // Clear the race timer so a successful flush does not keep the process
    // alive until TELEMETRY_TIMEOUT_MS elapses.
    clearTimeout(timeout);
  }
}

export async function trackScaffoldEvent(
  properties: ScaffoldTelemetryProperties,
  options?: { noTelemetryFlag?: boolean },
): Promise<void> {
  if (shouldSkipTelemetry(options?.noTelemetryFlag)) {
    return;
  }

  const config = await readTelemetryConfig();
  if (config.telemetry?.enabled !== true) {
    return;
  }

  const anonymousId = await getOrCreateAnonymousId();
  if (!anonymousId) {
    return;
  }

  const request = postTelemetryEvent({
    event: "scaffold",
    anonymousId,
    properties: sanitizeProperties(properties),
  });

  pendingTelemetryRequests.add(request);
  void request.finally(() => {
    pendingTelemetryRequests.delete(request);
  });
}

/**
 * The telemetry config file path, resolved against the current
 * NEXTELLAR_HOME_OVERRIDE (or the real home directory) at call time. A
 * function rather than a static export so `nextellar telemetry status`
 * always reports where the CLI will actually read/write, even if the
 * override changes after this module is imported.
 */
export function getTelemetryConfigPath(): string {
  return getConfigPath();
}
