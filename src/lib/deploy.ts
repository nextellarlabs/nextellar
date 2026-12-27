import path from "path";
import fs from "fs-extra";
import { create } from "tar";
import pc from "picocolors";
import { createHash } from "crypto";
import { StrKey } from "@stellar/stellar-base";

/** Progress update reported while the deployment bundle is being written. */
export interface BundleProgress {
  /** Number of files packed into the bundle so far. */
  filesPacked: number;
  /** Total number of files that will be packed, known up front from the pre-scan. */
  totalFiles: number;
  /** Cumulative uncompressed bytes packed so far. */
  bytesPacked: number;
  /** Total uncompressed bytes that will be packed, known up front from the pre-scan. */
  totalBytes: number;
  /** Path of the entry that was just packed (relative to the project root). */
  lastEntry: string;
}

export interface SecretFinding {
  /** POSIX-relative path from the project root. */
  file: string;
  /** 1-based line number where the Stellar secret seed was found. */
  line: number;
}

export interface DeployOptions {
  cwd?: string;
  dryRun?: boolean;
  token?: string;
  sizeThreshold?: number;
  failOnSize?: boolean;
  keepBundles?: number;
  /**
   * Opt-in override to include `.env` and `.env.*` files in the bundle.
   * Disabled by default to avoid leaking credentials; secret scanning still runs.
   */
  includeEnv?: boolean;
  /**
   * Called after each file is written into the bundle archive (e.g. a
   * `contracts/` directory's compiled `.wasm` output, or any other project
   * file). Large bundles otherwise give no feedback until the whole archive
   * is done — this lets callers (CLI progress bar, tests) observe progress
   * as it happens.
   */
  onProgress?: (progress: BundleProgress) => void;
}

interface DeployContext {
  projectRoot: string;
  packageJsonPath: string;
  packageJson: Record<string, any>;
  nextDir: string;
  contractsDir: string;
  hasContracts: boolean;
}

const DEPLOY_STATE_DIR = path.join(".nextellar", "deploy");
const DEPLOY_STATE_FILE = "latest-bundle.json";
const DEFAULT_KEEP_BUNDLES = 3;

const SIZE_SUFFIX: Record<string, number> = {
  b: 1,
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
};

/** Parse `--size-threshold` values such as `52428800` or `50MB`. */
export function parseSizeThreshold(raw: string): number {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d+)\s*(b|kb|mb|gb)?$/i);
  if (!match) {
    throw new Error(
      `Invalid --size-threshold "${raw}". Use a positive integer byte count or a suffix such as 50MB.`,
    );
  }
  const amount = Number(match[1]);
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error(
      `Invalid --size-threshold "${raw}". Threshold must be a positive integer.`,
    );
  }
  const suffix = (match[2] || "b").toLowerCase();
  return amount * SIZE_SUFFIX[suffix];
}

export async function runDeploy(options: DeployOptions = {}): Promise<void> {
  const projectRoot = options.cwd || process.cwd();
  const dryRun = !!options.dryRun;
  const includeEnv = !!options.includeEnv;

  const context = await validateProject(projectRoot);
  const bundlePath = getBundlePath(projectRoot);

  console.log(pc.green("✔ Project validation passed"));
  console.log(`  Root: ${pc.cyan(context.projectRoot)}`);
  console.log(
    `  Contracts: ${pc.cyan(context.hasContracts ? "detected (/contracts)" : "not detected")}`,
  );

  if (includeEnv) {
    console.log(
      `\n${pc.bold(pc.yellow("⚠ WARNING: --include-env is enabled."))} ` +
        pc.yellow(
          ".env files may contain sensitive credentials and will be included in the deployment bundle. Secret scanning is still enforced.",
        ),
    );
  }

  const secretFindings = await scanForStellarSecrets(projectRoot, includeEnv);
  if (secretFindings.length > 0) {
    const locations = secretFindings
      .map((f) => `  - ${f.file}:${f.line}`)
      .join("\n");
    throw new Error(
      `Bundle aborted: found ${secretFindings.length} Stellar secret seed(s) in included file(s):\n` +
        `${locations}\n` +
        `Remove the secret seed(s) or move them to excluded environment files before deploying.`,
    );
  }

  if (dryRun) {
    console.log(`\n${pc.yellow("Dry run mode: no bundle created")}`);
    console.log(`  Would create: ${pc.cyan(bundlePath)}`);
    const excludes = includeEnv
      ? BUNDLE_EXCLUDES.join(", ")
      : `${BUNDLE_EXCLUDES.join(", ")}, .env, .env.* (except .env.example)`;
    console.log(`  Excludes: ${excludes}`);
    printComingSoonMessage();
    return;
  }

  await fs.ensureDir(path.dirname(bundlePath));
  await createBundle(
    context.projectRoot,
    bundlePath,
    options.onProgress,
    includeEnv,
  );
  const bundleStats = await fs.stat(bundlePath);

  const fileCount = (await scanBundleContents(projectRoot)).totalFiles;
  const sha256 = await hashFile(bundlePath);

  await writeBundleState(
    projectRoot,
    bundlePath,
    bundleStats.size,
    context.hasContracts,
    sha256,
    fileCount,
  );
  await pruneOldBundles(projectRoot, options.keepBundles ?? DEFAULT_KEEP_BUNDLES);

  console.log(`\n${pc.green("✔ Deployment bundle created")}`);
  console.log(`  Path: ${pc.cyan(bundlePath)}`);
  console.log(`  Size: ${pc.cyan(formatBytes(bundleStats.size))}`);
  console.log(
    `  Saved: ${pc.cyan(path.join(projectRoot, DEPLOY_STATE_DIR, DEPLOY_STATE_FILE))}`,
  );

  // Bundle size report and threshold warning
  const sizeThreshold = options.sizeThreshold || 50 * 1024 * 1024; // Default 50MB

  console.log(`\n${pc.cyan("Bundle Size Report:")}`);
  console.log(`  Total: ${pc.bold(formatBytes(bundleStats.size))}`);
  console.log(`  Threshold: ${pc.dim(formatBytes(sizeThreshold))}`);

  if (bundleStats.size > sizeThreshold) {
    const message = `Bundle size (${formatBytes(bundleStats.size)}) exceeds threshold (${formatBytes(sizeThreshold)})`;
    if (options.failOnSize) {
      throw new Error(message);
    }
    console.log(`\n${pc.yellow("⚠ Warning:")} ${message}`);
    console.log(
      `  Consider optimizing your build or increasing the threshold with --size-threshold`,
    );
  } else {
    console.log(`\n${pc.green("✔")} Bundle size is within acceptable limits`);
  }

  // TODO(platform): accept --token <api-token> and authenticate upload requests.
  // TODO(platform): POST bundle to /v1/deployments and stream deployment logs.
  // TODO(platform): print deployment URL when build completes on Nextellar Cloud.
  if (options.token) {
    console.log(
      `\n${pc.dim(
        "API token received. Nextellar Cloud API upload is not available yet.",
      )}`,
    );
  }

  printComingSoonMessage();
}

async function validateProject(projectRoot: string): Promise<DeployContext> {
  const packageJsonPath = path.join(projectRoot, "package.json");
  if (!(await fs.pathExists(packageJsonPath))) {
    throw new Error(
      "No package.json found in this directory. Run this command from a Next.js project root.",
    );
  }

  const packageJson = (await fs.readJson(packageJsonPath)) as Record<
    string,
    any
  >;
  const dependencies = packageJson.dependencies || {};
  const devDependencies = packageJson.devDependencies || {};
  const hasNextDependency = Boolean(dependencies.next || devDependencies.next);

  if (!hasNextDependency) {
    throw new Error(
      'This is not a Next.js project (missing "next" dependency in package.json).',
    );
  }

  const nextDir = path.join(projectRoot, ".next");
  if (!(await fs.pathExists(nextDir))) {
    throw new Error(
      "Missing production build (.next). Run 'npm run build' first.",
    );
  }

  const contractsDir = path.join(projectRoot, "contracts");
  const hasContracts = await fs.pathExists(contractsDir);

  return {
    projectRoot,
    packageJsonPath,
    packageJson,
    nextDir,
    contractsDir,
    hasContracts,
  };
}

function getBundlePath(projectRoot: string): string {
  const appName = path.basename(projectRoot);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return path.join(projectRoot, DEPLOY_STATE_DIR, `${appName}-${stamp}.tar.gz`);
}

const BUNDLE_EXCLUDES = [
  "node_modules",
  ".git",
  ".next/cache",
  ".nextellar/deploy",
];

// Candidate 56-character Ed25519 Stellar secret seed (S + 55 Base32 chars).
// Each match is validated with StrKey.isValidEd25519SecretSeed (version byte + CRC16).
const STELLAR_SECRET_CANDIDATE = /\bS[A-Z2-7]{55}\b/g;

/**
 * True when the basename of `normalizedPath` is `.env` or `.env.*` other than
 * `.env.example`. Matching is case-insensitive for Windows/macOS filesystems.
 */
export function isEnvFile(normalizedPath: string): boolean {
  const lower = path.posix.basename(normalizedPath).toLowerCase();
  return (
    lower === ".env" || (lower.startsWith(".env.") && lower !== ".env.example")
  );
}

/**
 * True if `normalizedPath` (bare, forward-slash, no leading "./") falls under
 * one of the bundle's excluded directories or is an excluded env file.
 */
export function isExcludedFromBundle(
  normalizedPath: string,
  includeEnv = false,
): boolean {
  for (const pattern of BUNDLE_EXCLUDES) {
    if (
      normalizedPath === pattern ||
      normalizedPath.startsWith(`${pattern}/`)
    ) {
      return true;
    }
  }
  if (!includeEnv && isEnvFile(normalizedPath)) {
    return true;
  }
  return false;
}

/** Heuristic binary check: a NUL byte in the first 8 KB is treated as binary. */
function isProbablyBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, 8000);
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) return true;
  }
  return false;
}

/**
 * Scans every regular text file that would be packed into the bundle for valid
 * Stellar Ed25519 secret seeds (`S...`, verified via `StrKey`). Returns only
 * file paths and 1-based line numbers — never the secret values themselves.
 */
export async function scanForStellarSecrets(
  projectRoot: string,
  includeEnv = false,
  dir = ".",
): Promise<SecretFinding[]> {
  const findings: SecretFinding[] = [];
  const absDir = path.join(projectRoot, dir);
  const entries = await fs.readdir(absDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const relPath = path
      .join(dir, entry.name)
      .replace(/\\/g, "/")
      .replace(/^\.\//, "");
    if (isExcludedFromBundle(relPath, includeEnv)) continue;

    const absPath = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      findings.push(
        ...(await scanForStellarSecrets(projectRoot, includeEnv, relPath)),
      );
      continue;
    }
    if (!entry.isFile()) continue;

    const buffer = await fs.readFile(absPath);
    if (isProbablyBinary(buffer)) continue;

    const text = buffer.toString("utf8");
    STELLAR_SECRET_CANDIDATE.lastIndex = 0;
    if (!STELLAR_SECRET_CANDIDATE.test(text)) continue;

    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const matches = lines[i].match(STELLAR_SECRET_CANDIDATE);
      if (!matches) continue;
      if (
        matches.some((candidate) => StrKey.isValidEd25519SecretSeed(candidate))
      ) {
        findings.push({ file: relPath, line: i + 1 });
      }
    }
  }

  return findings;
}

/**
 * Recursively walks `dir` (relative to `projectRoot`) and returns the total
 * byte size and count of every regular file that will be packed — i.e. every
 * file not excluded by `isExcludedFromBundle`. Used to give `onProgress` a
 * known denominator (`totalBytes`/`totalFiles`) before packing starts.
 */
async function scanBundleContents(
  projectRoot: string,
  includeEnv = false,
  dir = ".",
): Promise<{ totalBytes: number; totalFiles: number }> {
  let totalBytes = 0;
  let totalFiles = 0;

  const absDir = path.join(projectRoot, dir);
  const entries = await fs.readdir(absDir, { withFileTypes: true });

  for (const entry of entries) {
    const relPath = path
      .join(dir, entry.name)
      .replace(/\\/g, "/")
      .replace(/^\.\//, "");
    if (isExcludedFromBundle(relPath, includeEnv)) continue;

    const absPath = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      const sub = await scanBundleContents(projectRoot, includeEnv, relPath);
      totalBytes += sub.totalBytes;
      totalFiles += sub.totalFiles;
    } else if (entry.isFile()) {
      const stats = await fs.stat(absPath);
      totalBytes += stats.size;
      totalFiles += 1;
    }
    // Symlinks and other special file types are skipped for the size/count
    // estimate; tar still packs them, but they don't move the byte total.
  }

  return { totalBytes, totalFiles };
}

async function createBundle(
  projectRoot: string,
  bundlePath: string,
  onProgress?: (progress: BundleProgress) => void,
  includeEnv = false,
): Promise<void> {
  const { totalBytes, totalFiles } = onProgress
    ? await scanBundleContents(projectRoot, includeEnv)
    : { totalBytes: 0, totalFiles: 0 };

  let bytesPacked = 0;
  let filesPacked = 0;

  await create(
    {
      gzip: true,
      file: bundlePath,
      cwd: projectRoot,
      filter: (filePath: string) => {
        // node-tar passes paths prefixed with "./" (the packed entry name);
        // strip it so the exclusion patterns match.
        const normalizedPath = filePath
          .replace(/\\/g, "/")
          .replace(/^\.\//, "");
        return !isExcludedFromBundle(normalizedPath, includeEnv);
      },
      onWriteEntry: onProgress
        ? (entry) => {
            // Directory entries have no byte size of their own; only report
            // progress for the files that actually contribute bytes.
            if (entry.type !== "File" && entry.type !== "ContiguousFile")
              return;

            entry.on("end", () => {
              const normalizedPath = entry.path
                .replace(/\\/g, "/")
                .replace(/^\.\//, "");
              bytesPacked += entry.stat?.size ?? 0;
              filesPacked += 1;
              onProgress({
                filesPacked,
                totalFiles,
                bytesPacked,
                totalBytes,
                lastEntry: normalizedPath,
              });
            });
          }
        : undefined,
    },
    ["."],
  );
}

async function hashFile(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  hash.update(await fs.readFile(filePath));
  return hash.digest("hex");
}

async function pruneOldBundles(
  projectRoot: string,
  keep: number,
): Promise<void> {
  const stateDir = path.join(projectRoot, DEPLOY_STATE_DIR);
  if (!(await fs.pathExists(stateDir))) return;
  const entries = await fs.readdir(stateDir);
  const tarballs = (
    await Promise.all(
      entries
        .filter((name) => name.endsWith(".tar.gz"))
        .map(async (name) => {
          const full = path.join(stateDir, name);
          const stats = await fs.stat(full);
          return { full, mtime: stats.mtimeMs };
        }),
    )
  ).sort((a, b) => b.mtime - a.mtime);

  for (const stale of tarballs.slice(Math.max(keep, 1))) {
    await fs.remove(stale.full);
  }
}

async function writeBundleState(
  projectRoot: string,
  bundlePath: string,
  bundleSizeBytes: number,
  hasContracts: boolean,
  sha256: string,
  fileCount: number,
): Promise<void> {
  const stateDir = path.join(projectRoot, DEPLOY_STATE_DIR);
  const statePath = path.join(stateDir, DEPLOY_STATE_FILE);
  await fs.ensureDir(stateDir);

  await fs.writeJson(
    statePath,
    {
      bundlePath,
      bundleSizeBytes,
      hasContracts,
      createdAt: new Date().toISOString(),
      sha256,
      fileCount,
    },
    { spaces: 2 },
  );
}

function printComingSoonMessage() {
  console.log(
    `\n${pc.yellow(
      "Nextellar Cloud is coming soon. For now, deploy with Vercel: npx vercel",
    )}`,
  );
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(value >= 10 || exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}
