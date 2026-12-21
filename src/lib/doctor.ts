import { exec as execCb } from "child_process";
import { createRequire } from "module";
import util from "util";
import os from "os";
import path from "path";
import fs from "fs-extra";
import pc from "picocolors";
import { confirm, isCancel } from "@clack/prompts";
import { execa } from "execa";

const exec = util.promisify(execCb) as (
  cmd: string,
  opts?: { timeout?: number },
) => Promise<{ stdout: string; stderr: string }>;

// A fix is an argv, never a shell string: it is executed without a shell so
// nothing in it can be re-interpreted as shell syntax.
export type FixCommand = {
  command: string;
  args: string[];
};

export type CheckResult = {
  id: string;
  name: string;
  required: boolean;
  ok: boolean;
  detail?: string;
  fix?: string;
  fixCommand?: FixCommand;
  link?: string;
};

export type FixResult = {
  id: string;
  command: string;
  success: boolean;
  stderr: string;
};

export type DoctorOutput = {
  schemaVersion: number;
  horizonUrl: string;
  sorobanUrl: string;
  checks: CheckResult[];
  fixes: FixResult[];
  passed: number;
  failed: number;
  requiredFailures: number;
};

const DEFAULT_HORIZON = "https://horizon-testnet.stellar.org";
const DEFAULT_SOROBAN = "https://soroban-testnet.stellar.org";

// Accept only well-formed http(s) URLs from flags/config so a malformed value
// fails fast with a clear message instead of crashing a check's error path.
function assertValidUrl(url: string, source: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid ${source}: "${url}" is not a valid URL.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Invalid ${source}: "${url}" must use http or https.`);
  }
}

// Safely extract a host for messaging; never throws on already-validated input,
// and degrades gracefully if somehow given a non-URL.
function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function resolveUrls(
  horizonUrl?: string,
  sorobanUrl?: string,
): { horizonUrl: string; sorobanUrl: string } {
  if (horizonUrl) assertValidUrl(horizonUrl, "--horizon-url");
  if (sorobanUrl) assertValidUrl(sorobanUrl, "--soroban-url");

  if (horizonUrl && sorobanUrl) {
    return { horizonUrl, sorobanUrl };
  }

  const configPath = path.join(process.cwd(), ".nextellar", "config.json");
  let configHorizon: string | undefined;
  let configSoroban: string | undefined;
  if (fs.existsSync(configPath)) {
    try {
      const config = fs.readJsonSync(configPath);
      if (typeof config.horizonUrl === "string" && config.horizonUrl.trim()) {
        configHorizon = config.horizonUrl.trim();
      }
      if (typeof config.sorobanUrl === "string" && config.sorobanUrl.trim()) {
        configSoroban = config.sorobanUrl.trim();
      }
    } catch {
      // ignore corrupt config
    }
  }

  // Validated outside the try above so a bad URL isn't swallowed with corrupt
  // JSON, and only when used, so a flag can still override a bad config value.
  if (!horizonUrl && configHorizon) {
    assertValidUrl(configHorizon, "horizonUrl in .nextellar/config.json");
  }
  if (!sorobanUrl && configSoroban) {
    assertValidUrl(configSoroban, "sorobanUrl in .nextellar/config.json");
  }

  return {
    horizonUrl: horizonUrl || configHorizon || DEFAULT_HORIZON,
    sorobanUrl: sorobanUrl || configSoroban || DEFAULT_SOROBAN,
  };
}

function parseVersion(raw: string) {
  return raw.trim().replace(/^v/, "");
}

function satisfiesMinVersion(v: string, minMajor: number) {
  const major = parseInt(v.split(".")[0], 10) || 0;
  return major >= minMajor;
}

export type CommandRunner = (
  cmd: string,
  timeout?: number,
) => Promise<{ ok: boolean; out: string }>;

async function defaultCommandRunner(cmd: string, timeout = 5000) {
  try {
    const { stdout } = await exec(cmd, { timeout });
    return { ok: true, out: stdout.trim() };
  } catch (err: any) {
    return { ok: false, out: String(err?.message || err) };
  }
}

let commandRunner: CommandRunner = defaultCommandRunner;

/**
 * Test-only seam (#639): substitutes the runner every tool check (node,
 * npm, yarn, pnpm, git, rustc, stellar CLI, wasm32 target) goes through,
 * so tests can force each check to pass/fail deterministically without
 * spawning a real subprocess. Pass `undefined` to restore the real,
 * subprocess-spawning runner.
 */
export function setCommandRunnerForTest(
  runner: CommandRunner | undefined,
): void {
  commandRunner = runner ?? defaultCommandRunner;
}

async function runCommand(cmd: string, timeout = 5000) {
  return commandRunner(cmd, timeout);
}

async function checkNode(): Promise<CheckResult> {
  // Use process.version as authoritative, but also try `node --version`
  const procVer = parseVersion(process.version || "");
  const cmd = await runCommand("node --version", 3000);
  const used = cmd.ok ? parseVersion(cmd.out) : procVer;
  const ok = satisfiesMinVersion(used, 20);
  return {
    id: "node",
    name: "Node.js",
    required: true,
    ok,
    detail: ok ? `v${used} (>= 20.0.0 required)` : `v${used || "unknown"}`,
    fix: "Install Node.js >= 20: https://nodejs.org/",
    link: "https://nodejs.org/",
  };
}

async function checkNpm(): Promise<CheckResult> {
  const res = await runCommand("npm --version", 3000);
  const ok = res.ok && res.out.length > 0;
  return {
    id: "npm",
    name: "npm",
    required: true,
    ok,
    detail: ok ? `v${res.out}` : "Not installed",
    fix: "npm comes with Node.js. Install Node: https://nodejs.org/",
  };
}

async function checkYarn(): Promise<CheckResult> {
  const res = await runCommand("yarn --version", 2000);
  const ok = res.ok && res.out.length > 0;
  return {
    id: "yarn",
    name: "yarn",
    required: false,
    ok,
    detail: ok ? `v${res.out}` : "Not installed",
    fix: "Install: npm install -g yarn",
    fixCommand: { command: "npm", args: ["install", "-g", "yarn"] },
  };
}

async function checkPnpm(): Promise<CheckResult> {
  const res = await runCommand("pnpm --version", 2000);
  const ok = res.ok && res.out.length > 0;
  return {
    id: "pnpm",
    name: "pnpm",
    required: false,
    ok,
    detail: ok ? `v${res.out}` : "Not installed",
    fix: "Install: npm install -g pnpm",
    fixCommand: { command: "npm", args: ["install", "-g", "pnpm"] },
  };
}

async function checkGit(): Promise<CheckResult> {
  const res = await runCommand("git --version", 3000);
  const ok = res.ok && res.out.length > 0;
  return {
    id: "git",
    name: "Git",
    required: true,
    ok,
    detail: ok ? res.out.replace(/^git version /, "v") : "Not installed",
    fix: "Install: https://git-scm.com/downloads",
    link: "https://git-scm.com/downloads",
  };
}

async function checkRustc(): Promise<CheckResult> {
  const res = await runCommand("rustc --version", 3000);
  const ok = res.ok && res.out.length > 0;
  return {
    id: "rustc",
    name: "Rust",
    required: false,
    ok,
    detail: ok ? res.out : "Not installed (needed for contract development)",
    fix: "Install: https://rustup.rs",
    link: "https://rustup.rs",
  };
}

export async function checkStellarCli(): Promise<CheckResult> {
  const res = await runCommand("stellar --version", 3000);
  const ok = res.ok && res.out.length > 0;
  return {
    id: "stellar-cli",
    name: "Stellar CLI",
    required: false,
    ok,
    detail: ok ? res.out : "Not installed (needed for contract development)",
    fix: "Install: cargo install --locked stellar-cli",
    fixCommand: {
      command: "cargo",
      args: ["install", "--locked", "stellar-cli"],
    },
  };
}

async function checkWasmTarget(): Promise<CheckResult> {
  const res = await runCommand("rustup target list --installed", 3000);
  const ok = res.ok && res.out.includes("wasm32-unknown-unknown");
  return {
    id: "wasm32",
    name: "wasm32 target",
    required: false,
    ok,
    detail: ok ? "wasm32-unknown-unknown installed" : "Not installed",
    fix: "Install: rustup target add wasm32-unknown-unknown",
    fixCommand: {
      command: "rustup",
      args: ["target", "add", "wasm32-unknown-unknown"],
    },
  };
}

export type PackageResolver = (specifier: string) => boolean;

function defaultPackageResolver(specifier: string): boolean {
  try {
    const require = createRequire(path.join(process.cwd(), "package.json"));
    require.resolve(specifier);
    return true;
  } catch {
    return false;
  }
}

let packageResolver: PackageResolver = defaultPackageResolver;

/**
 * Test-only seam (#1279): substitutes how checkWalletAdapterSdks()
 * resolves peer packages, so tests can simulate an installed/missing SDK
 * without a real node_modules tree. Pass `undefined` to restore the real,
 * require.resolve-based resolver.
 */
export function setPackageResolverForTest(
  resolver: PackageResolver | undefined,
): void {
  packageResolver = resolver ?? defaultPackageResolver;
}

function configuredWallets(): string[] {
  const configPath = path.join(process.cwd(), ".nextellar", "config.json");
  if (!fs.existsSync(configPath)) return [];
  try {
    const config = fs.readJsonSync(configPath);
    return Array.isArray(config.wallets) ? config.wallets : [];
  } catch {
    return [];
  }
}

/**
 * Verifies the Ledger/WalletConnect wallet-adapter peer dependencies are
 * installed when the project's `.nextellar/config.json` lists those wallets
 * (issue #1279). `nextellar doctor` otherwise has no visibility into
 * these: both are lazy-loaded only when the user actually picks that wallet
 * (see stellar-wallet-kit.ts), so a missing/incompatible SDK would
 * otherwise surface as a runtime import error deep in the wallet flow
 * instead of a clear, upfront diagnostic.
 */
async function checkWalletAdapterSdks(): Promise<CheckResult> {
  const wallets = configuredWallets();
  const wantsLedger = wallets.includes("ledger");
  const wantsWalletConnect = wallets.includes("walletconnect");

  if (!wantsLedger && !wantsWalletConnect) {
    return {
      id: "wallet-adapter-sdks",
      name: "Wallet adapter SDKs",
      required: false,
      ok: true,
      detail:
        "Not configured (no ledger/walletconnect in .nextellar/config.json)",
    };
  }

  // npm-installable specifiers (feed `npm install` for the fix command)
  // vs. a human-readable label for a dep that can't be fixed by installing
  // a single package (the walletconnect module ships inside the kit itself,
  // so a missing resolve there means an incompatible/corrupt kit install,
  // not a separate package to add).
  const missingInstallable: string[] = [];
  const missingLabels: string[] = [];

  if (wantsLedger) {
    for (const pkg of [
      "@ledgerhq/hw-transport-webusb",
      "@ledgerhq/hw-app-str",
    ]) {
      if (!packageResolver(pkg)) {
        missingInstallable.push(pkg);
        missingLabels.push(pkg);
      }
    }
  }
  if (wantsWalletConnect) {
    if (
      !packageResolver(
        "@creit.tech/stellar-wallets-kit/modules/walletconnect.module",
      )
    ) {
      missingLabels.push(
        "@creit.tech/stellar-wallets-kit (walletconnect module)",
      );
    }
  }

  const ok = missingLabels.length === 0;
  const configured = [
    wantsLedger ? "ledger" : null,
    wantsWalletConnect ? "walletconnect" : null,
  ]
    .filter(Boolean)
    .join(", ");

  return {
    id: "wallet-adapter-sdks",
    name: "Wallet adapter SDKs",
    required: false,
    ok,
    detail: ok
      ? `${configured} dependencies installed`
      : `Missing for ${configured}: ${missingLabels.join(", ")}`,
    fix: ok
      ? undefined
      : missingInstallable.length > 0
        ? `Install: npm install ${missingInstallable.join(" ")}`
        : "Reinstall @creit.tech/stellar-wallets-kit",
    fixCommand:
      !ok && missingInstallable.length === missingLabels.length
        ? { command: "npm", args: ["install", ...missingInstallable] }
        : undefined,
    link: "https://github.com/Creit-Tech/Stellar-Wallets-Kit",
  };
}

// ---------------------------------------------------------------------------
// Soroban CLI / SDK compatibility (#1504)
// ---------------------------------------------------------------------------

/**
 * Compatibility rule: the `stellar` CLI and the `soroban-sdk` crate must share
 * a major version (e.g. CLI 22.x with soroban-sdk 22.x). Kept as one small
 * function so the rule is easy to update if Stellar's policy changes.
 */
export function areSorobanVersionsCompatible(
  cliVersion: string,
  sdkVersion: string,
): boolean {
  return majorOf(cliVersion) === majorOf(sdkVersion);
}

function majorOf(v: string): number {
  return parseInt(v.split(".")[0], 10);
}

function extractSemver(raw: string): string | undefined {
  return raw.match(/(\d+\.\d+\.\d+)/)?.[1];
}

// Resolved version from Cargo.lock (preferred), e.g.
//   [[package]]
//   name = "soroban-sdk"
//   version = "22.0.8"
function sdkVersionFromLock(lock: string): string | undefined {
  const m = lock.match(
    /name\s*=\s*"soroban-sdk"\s*\r?\n\s*version\s*=\s*"(\d+\.\d+\.\d+)[^"]*"/,
  );
  return m?.[1];
}

// Declared requirement from a Cargo.toml: `"22.0.0"`, `"=22.0.0"` or
// `{ version = "22.0.0", ... }`. Missing minor/patch are padded ("22" -> 22.0.0).
function sdkVersionFromManifest(toml: string): string | undefined {
  const line = toml.match(/^\s*soroban-sdk\s*=\s*(.+)$/m)?.[1];
  if (!line) return undefined;
  const m =
    line.match(/version\s*=\s*"[^\d"]*(\d+(?:\.\d+){0,2})/) ??
    line.match(/^"[^\d"]*(\d+(?:\.\d+){0,2})/);
  if (!m) return undefined;
  const parts = m[1].split(".");
  while (parts.length < 3) parts.push("0");
  return parts.join(".");
}

function readSdkVersion(contractsDir: string): string | undefined {
  const read = (p: string) => {
    try {
      return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : undefined;
    } catch {
      return undefined;
    }
  };

  const lock = read(path.join(contractsDir, "Cargo.lock"));
  const fromLock = lock ? sdkVersionFromLock(lock) : undefined;
  if (fromLock) return fromLock;

  let members: string[] = [];
  try {
    members = fs
      .readdirSync(contractsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(contractsDir, d.name, "Cargo.toml"));
  } catch {
    // unreadable directory -> treated as "no version found"
  }
  for (const manifest of [path.join(contractsDir, "Cargo.toml"), ...members]) {
    const toml = read(manifest);
    const v = toml ? sdkVersionFromManifest(toml) : undefined;
    if (v) return v;
  }
  return undefined;
}

/**
 * Flags a `stellar` CLI / `soroban-sdk` crate pair whose major versions
 * differ, which otherwise fails at build time with confusing errors.
 * Skips (ok, with an explanatory detail) when there is nothing to compare:
 * no `contracts/` directory, no soroban-sdk dependency found, CLI missing
 * (the Stellar CLI check already reports that), or an unparseable version.
 */
async function checkSorobanCompat(): Promise<CheckResult> {
  const base = {
    id: "soroban-compat",
    name: "Soroban SDK/CLI",
    required: false,
  };
  const skip = (detail: string): CheckResult => ({ ...base, ok: true, detail });

  const contractsDir = path.join(process.cwd(), "contracts");
  if (!fs.existsSync(contractsDir)) {
    return skip("Not applicable (no contracts/ directory)");
  }

  const sdk = readSdkVersion(contractsDir);
  if (!sdk) return skip("Skipped (no soroban-sdk version found in contracts/)");

  const res = await runCommand("stellar --version", 3000);
  if (!res.ok || !res.out) return skip("Skipped (Stellar CLI not installed)");
  const cli = extractSemver(res.out);
  if (!cli) {
    return skip(`Skipped (could not parse Stellar CLI version: ${res.out})`);
  }

  if (areSorobanVersionsCompatible(cli, sdk)) {
    return {
      ...base,
      ok: true,
      detail: `stellar-cli ${cli} / soroban-sdk ${sdk}`,
    };
  }

  const sdkMajor = majorOf(sdk);
  const cliMajor = majorOf(cli);
  return {
    ...base,
    ok: false,
    detail: `Incompatible: stellar-cli ${cli} / soroban-sdk ${sdk} (major versions must match)`,
    fix:
      `Install a matching CLI: cargo install --locked stellar-cli --version '^${sdkMajor}'` +
      ` — or set soroban-sdk to ${cliMajor}.x in contracts/Cargo.toml`,
    link: "https://github.com/stellar/rs-soroban-sdk/releases",
  };
}

async function checkHorizon(horizonUrl: string): Promise<CheckResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  const probe = async (method: "HEAD" | "GET") =>
    fetch(horizonUrl, {
      method,
      signal: controller.signal,
    });

  try {
    let method: "HEAD" | "GET" = "HEAD";
    let res = await probe("HEAD");
    if (res.status === 405 || res.status === 501) {
      method = "GET";
      res = await probe("GET");
    }
    return {
      id: "horizon",
      name: "Horizon API",
      required: true,
      ok: res.ok,
      detail: `${horizonUrl} (${res.status}, ${method})`,
      fix: "Check network or use --horizon-url to override",
      link: horizonUrl,
    };
  } catch (err: any) {
    return {
      id: "horizon",
      name: "Horizon API",
      required: true,
      ok: false,
      detail: `Unreachable: ${String(err.message || err)}`,
      fix: `Ensure network access to ${safeHost(horizonUrl)}`,
      link: horizonUrl,
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function checkSoroban(sorobanUrl: string): Promise<CheckResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(sorobanUrl, {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getHealth",
        params: [],
      }),
      headers: { "content-type": "application/json" },
      signal: controller.signal,
    });

    let payload: {
      error?: { message?: string };
      result?: { status?: string };
    } = {};
    try {
      payload = (await res.json()) as typeof payload;
    } catch {
      payload = {};
    }

    if (payload.error?.message) {
      return {
        id: "soroban",
        name: "Soroban RPC",
        required: false,
        ok: false,
        detail: payload.error.message,
        fix: "Check network or use --soroban-url to override",
        link: sorobanUrl,
      };
    }

    const healthy = res.ok && payload.result?.status === "healthy";
    return {
      id: "soroban",
      name: "Soroban RPC",
      required: false,
      ok: healthy,
      detail: healthy
        ? `${sorobanUrl} (${res.status})`
        : `${sorobanUrl} (${res.status}${payload.result?.status ? `, ${payload.result.status}` : ""})`,
      fix: "Check network or use --soroban-url to override",
      link: sorobanUrl,
    };
  } catch (err: any) {
    return {
      id: "soroban",
      name: "Soroban RPC",
      required: false,
      ok: false,
      detail: `Unreachable: ${String(err.message || err)}`,
      fix: `Ensure network access to ${safeHost(sorobanUrl)}`,
      link: sorobanUrl,
    };
  } finally {
    clearTimeout(timeout);
  }
}

let freeMemoryProvider: () => number = () => os.freemem();

/**
 * Test-only seam (#639): the disk/RAM check reads real free memory, which
 * makes its result depend on whatever else is running on the machine at
 * test time — flaky in exactly the same way an unmocked subprocess call
 * would be. Pass `undefined` to restore the real os.freemem()-based check.
 */
export function setFreeMemoryProviderForTest(
  provider: (() => number) | undefined,
): void {
  freeMemoryProvider = provider ?? (() => os.freemem());
}

async function checkDisk(): Promise<CheckResult> {
  const free = freeMemoryProvider();
  const ok = free > 1_000_000_000; // > 1GB
  return {
    id: "disk",
    name: "Free Memory (RAM)",
    required: true,
    ok,
    detail: ok
      ? `${Math.round(free / (1024 * 1024))} MB RAM free`
      : `${Math.round(free / (1024 * 1024))} MB RAM free`,
    fix: "Free up at least 1GB of RAM",
  };
}

/**
 * Validates the SEP-1 stellar.toml for apps that issue assets (#1462).
 * Every scaffolded app ships public/.well-known/stellar.toml as a
 * template with REPLACE_WITH_... placeholders for the issuer to fill in.
 * A missing file is fine — most apps never issue assets — so the check
 * passes as not-applicable. A present file with placeholders still in
 * place is an optional failure (a warning, never a failing exit code):
 * the issuer needs to fill it in before the asset is discoverable.
 */
async function checkStellarToml(): Promise<CheckResult> {
  const tomlPath = path.join(
    process.cwd(),
    "public",
    ".well-known",
    "stellar.toml",
  );
  if (!fs.existsSync(tomlPath)) {
    return {
      id: "stellar-toml",
      name: "stellar.toml",
      required: false,
      ok: true,
      detail: "Not present (only needed for apps that issue assets)",
    };
  }

  let content: string;
  try {
    content = await fs.readFile(tomlPath, "utf8");
  } catch {
    return {
      id: "stellar-toml",
      name: "stellar.toml",
      required: false,
      ok: false,
      detail: "Could not read public/.well-known/stellar.toml",
      fix: "Check the file exists and is readable",
    };
  }

  // Sentinel placeholders in the scaffolded template, e.g.
  // G_REPLACE_WITH_YOUR_ISSUER_ACCOUNT and REPLACE_WITH_ASSET_CODE.
  const unresolved = [
    ...new Set(content.match(/[A-Z_]*REPLACE_WITH[A-Z_]*/g) ?? []),
  ];
  if (unresolved.length > 0) {
    return {
      id: "stellar-toml",
      name: "stellar.toml",
      required: false,
      ok: false,
      detail:
        `Unresolved placeholders in public/.well-known/stellar.toml: ` +
        unresolved.join(", "),
      fix: "Fill in the placeholders in public/.well-known/stellar.toml (see docs/stellar-toml.md)",
      link: "https://github.com/nextellarlabs/nextellar/blob/main/docs/stellar-toml.md",
    };
  }

  return {
    id: "stellar-toml",
    name: "stellar.toml",
    required: false,
    ok: true,
    detail: "No unresolved placeholders in public/.well-known/stellar.toml",
  };
}

// v2 adds the resolved `horizonUrl` and `sorobanUrl` top-level fields (#668).
// v3 adds the `fixes` array reporting what `--fix` attempted (#1373).
export const DOCTOR_JSON_SCHEMA_VERSION = 3;

export type DoctorOptions = {
  json?: boolean;
  fix?: boolean;
  horizonUrl?: string;
  sorobanUrl?: string;
};

type FixExecutor = (
  command: FixCommand,
  options: { timeout: number },
) => Promise<{ stdout?: unknown; stderr?: unknown }>;

// execa with argv: fix commands never go through a shell (#1372).
const execFix: FixExecutor = (fix, options) =>
  execa(fix.command, fix.args, options);

let fixExecutor: FixExecutor = execFix;

/**
 * Test-only seam (#1373): substitutes how fix commands are executed, so
 * tests can simulate a fix succeeding/failing without running a real
 * `npm install -g ...`. Pass `undefined` to restore the real executor.
 */
export function setFixExecutorForTest(executor: FixExecutor | undefined): void {
  fixExecutor = executor ?? execFix;
}

const MAX_STDERR_SUMMARY = 500;

function summarizeStderr(raw: unknown): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  return text.length > MAX_STDERR_SUMMARY
    ? `${text.slice(0, MAX_STDERR_SUMMARY - 1)}…`
    : text;
}

/**
 * Run a fix command for --json mode: no console output (stdout must stay
 * a single JSON document) and never throws; the outcome is returned.
 * Global installs need a confirmation that JSON mode cannot ask for, so they
 * are reported as skipped.
 */
async function runFixForJson(check: CheckResult): Promise<FixResult> {
  const fix = check.fixCommand as FixCommand;
  const command = formatFixCommand(fix);
  if (isGlobalInstall(fix)) {
    return {
      id: check.id,
      command,
      success: false,
      stderr:
        "Skipped: global installs need confirmation. Run the command yourself, or use --fix without --json.",
    };
  }
  try {
    const { stderr } = await fixExecutor(fix, { timeout: 120000 });
    return {
      id: check.id,
      command,
      success: true,
      stderr: summarizeStderr(stderr),
    };
  } catch (err: any) {
    return {
      id: check.id,
      command,
      success: false,
      stderr:
        summarizeStderr(err?.stderr) || summarizeStderr(err?.message || err),
    };
  }
}

function formatFixCommand(fix: FixCommand): string {
  return [fix.command, ...fix.args].join(" ");
}

/**
 * Global installs change the machine outside the project, so they always get
 * their own confirmation, even for fixes that isSafeFix() allows.
 */
function isGlobalInstall({ command, args }: FixCommand): boolean {
  if (command === "npm")
    return args.includes("-g") || args.includes("--global");
  if (command === "cargo") return args[0] === "install";
  if (command === "rustup") return args[0] === "target" && args[1] === "add";
  return false;
}

/**
 * Apply a fix command for a failed check.
 * Returns true if the fix was applied successfully, false otherwise.
 */
async function applyFix(check: CheckResult): Promise<boolean> {
  const fix = check.fixCommand;
  if (!fix) {
    return false;
  }

  const display = formatFixCommand(fix);
  console.log(
    `\n${pc.dim(`Running fix for ${check.name}:`)} ${pc.cyan(display)}`,
  );

  if (isGlobalInstall(fix)) {
    const proceed = await confirm({
      message: `Run "${display}"? This installs globally.`,
      initialValue: false,
    });
    if (isCancel(proceed) || !proceed) {
      console.log(pc.dim(`Skipped fix for ${check.name}.`));
      return false;
    }
  }

  try {
    const { stdout, stderr } = await fixExecutor(fix, {
      timeout: 120000,
    });
    if (stdout) console.log(stdout);
    if (stderr) console.error(stderr);
    return true;
  } catch (err: any) {
    console.error(pc.red(`Fix failed: ${err?.message || err}`));
    return false;
  }
}

/**
 * Check if a fix is safe to auto-apply.
 * Safe fixes are optional checks with a known fix command.
 */
function isSafeFix(check: CheckResult): boolean {
  return !check.required && !!check.fixCommand;
}

export async function runDoctor(opts?: DoctorOptions) {
  const json = !!opts?.json;
  const fix = !!opts?.fix;
  const { horizonUrl, sorobanUrl } = resolveUrls(
    opts?.horizonUrl,
    opts?.sorobanUrl,
  );

  const runChecks = () =>
    Promise.all([
      checkNode(),
      checkNpm(),
      checkYarn(),
      checkPnpm(),
      checkGit(),
      checkRustc(),
      checkStellarCli(),
      checkWasmTarget(),
      checkWalletAdapterSdks(),
      checkSorobanCompat(),
      checkHorizon(horizonUrl),
      checkSoroban(sorobanUrl),
      checkDisk(),
      checkStellarToml(),
    ]);

  let checks = await runChecks();
  const fixes: FixResult[] = [];

  // If --fix is enabled and not in JSON mode, offer to fix safe failures
  if (fix && !json) {
    const safeFixes = checks.filter((c) => !c.ok && isSafeFix(c));

    if (safeFixes.length > 0) {
      console.log(pc.bold("\nSafe auto-fixes available:"));
      for (const check of safeFixes) {
        console.log(
          `  ${pc.yellow("⚠")} ${pc.bold(check.name)}: ${pc.dim(check.fix || "")}`,
        );
      }

      const shouldFix = await confirm({
        message: `Apply ${safeFixes.length} safe fix${safeFixes.length > 1 ? "es" : ""}?`,
        initialValue: true,
      });

      if (isCancel(shouldFix)) {
        console.log(pc.dim("\nFix cancelled."));
      } else if (shouldFix) {
        let fixedCount = 0;
        for (const check of safeFixes) {
          const success = await applyFix(check);
          if (success) {
            fixedCount++;
          }
        }

        if (fixedCount > 0) {
          console.log(
            pc.green(
              `\n${fixedCount} fix${fixedCount > 1 ? "es" : ""} applied. Re-running checks...\n`,
            ),
          );
          // Re-run all checks to verify fixes
          checks = await runChecks();
        }
      }
    }
  }

  // --fix with --json: there is no TTY to prompt on (and a prompt would
  // corrupt the JSON on stdout), so the explicit flag is treated as consent
  // to apply the same safe fixes, except global installs, and each one is
  // reported in `fixes`.
  if (fix && json) {
    for (const check of checks.filter((c) => !c.ok && isSafeFix(c))) {
      fixes.push(await runFixForJson(check));
    }
    if (fixes.some((f) => f.success)) {
      checks = await runChecks();
    }
  }

  const requiredFailures = checks.filter((c) => c.required && !c.ok).length;
  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.length - passed;

  if (json) {
    const out: DoctorOutput = {
      schemaVersion: DOCTOR_JSON_SCHEMA_VERSION,
      horizonUrl,
      sorobanUrl,
      // fixCommand is an internal detail used to drive `--fix`'s prompt/exec
      // flow; it's not part of the public --json schema, so strip it here
      // (the attempted command is reported in `fixes` instead).
      checks: checks.map(
        ({ fixCommand: _fixCommand, ...publicCheck }) => publicCheck,
      ),
      fixes,
      passed,
      failed,
      requiredFailures,
    };
    console.log(JSON.stringify(out, null, 2));
    return requiredFailures > 0 ? 1 : 0;
  }

  console.log(pc.bold("\nNextellar Doctor\n"));
  console.log(`  ${pc.dim("Horizon:" + " ".repeat(8))}${horizonUrl}`);
  console.log(`  ${pc.dim("Soroban:" + " ".repeat(8))}${sorobanUrl}`);
  console.log("");
  for (const c of checks) {
    const mark = c.ok
      ? pc.green("✔")
      : c.required
        ? pc.red("✖")
        : pc.yellow("⚠");
    const name = pc.bold(c.name.padEnd(16));
    const detail = c.detail ? ` ${pc.dim(c.detail)}` : "";
    console.log(`${mark} ${name}${detail}`);
    if (!c.ok && c.fix) {
      console.log(`   ${pc.dim(c.fix)}`);
    }
  }

  console.log("");
  console.log(
    `${passed} checks passed, ${failed} checks failed` +
      (requiredFailures > 0 ? ` (${requiredFailures} required failed)` : ""),
  );
  console.log("");

  return requiredFailures > 0 ? 1 : 0;
}

export default runDoctor;
