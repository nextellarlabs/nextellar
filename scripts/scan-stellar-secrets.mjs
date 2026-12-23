#!/usr/bin/env node
/**
 * Scans git commit ranges, tracked repository files, or explicit file paths for
 * 56-character Stellar `S...` secret seeds validated via SEP-0023 StrKey CRC16
 * checksums (#1433).
 *
 * Usage:
 *   node scripts/scan-stellar-secrets.mjs [--base <sha>] [--head <sha>]
 *   node scripts/scan-stellar-secrets.mjs --files <file...> [--no-path-ignore] [--expect-findings]
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  isPathIgnored,
  loadStellarSecretAllowlist,
  normalizeRepoPath,
  scanDiffForStellarSecrets,
  scanTextForStellarSecrets,
} from "./lib/stellar-secret-scanner.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ZERO_SHA = "0000000000000000000000000000000000000000";

function parseCliArgs(argv) {
  const opts = {
    base: "",
    head: "HEAD",
    files: [],
    allowlistPath: path.join(ROOT, "scripts", "stellar-secret-allowlist.json"),
    respectIgnoredPaths: true,
    expectFindings: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--base") {
      opts.base = argv[++i] || "";
    } else if (arg === "--head") {
      opts.head = argv[++i] || "HEAD";
    } else if (arg === "--allowlist" && argv[i + 1]) {
      opts.allowlistPath = path.resolve(process.cwd(), argv[++i]);
    } else if (arg === "--no-path-ignore") {
      opts.respectIgnoredPaths = false;
    } else if (arg === "--expect-findings") {
      opts.expectFindings = true;
    } else if (arg === "--files") {
      while (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        opts.files.push(argv[++i]);
      }
    }
  }

  return opts;
}

function commitExists(sha) {
  if (!sha || sha === ZERO_SHA) return false;
  try {
    execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], {
      cwd: ROOT,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function isProbablyBinary(buffer) {
  const sampleLen = Math.min(buffer.length, 8000);
  for (let i = 0; i < sampleLen; i++) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

function scanExplicitFiles(fileList, scanOpts) {
  const findings = [];
  for (const rawFile of fileList) {
    const abs = path.resolve(ROOT, rawFile);
    const rel = normalizeRepoPath(path.relative(ROOT, abs));
    if (
      scanOpts.respectIgnoredPaths &&
      isPathIgnored(rel, scanOpts.ignoredPaths)
    ) {
      continue;
    }
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      continue;
    }
    const buf = fs.readFileSync(abs);
    if (isProbablyBinary(buf)) continue;
    findings.push(
      ...scanTextForStellarSecrets(buf.toString("utf8"), rel, scanOpts),
    );
  }
  return findings;
}

const cli = parseCliArgs(process.argv.slice(2));
const allowlist = loadStellarSecretAllowlist(cli.allowlistPath);
const scanOpts = {
  allowedSeeds: allowlist.allowedSeeds,
  ignoredPaths: allowlist.ignoredPaths,
  respectIgnoredPaths: cli.respectIgnoredPaths,
};

let findings = [];

if (cli.files.length > 0) {
  findings = scanExplicitFiles(cli.files, scanOpts);
} else if (commitExists(cli.base) && commitExists(cli.head)) {
  // Scan every commit in base..head so secrets added and removed within the
  // same PR or push range are still detected, matching TruffleHog's range scan.
  const logPatch = execFileSync(
    "git",
    ["log", "-p", "-U0", "--no-color", `${cli.base}..${cli.head}`],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  findings = scanDiffForStellarSecrets(logPatch, scanOpts);
} else {
  const tracked = execFileSync("git", ["ls-files"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split(/\r?\n/)
    .map((f) => f.trim())
    .filter(Boolean);
  findings = scanExplicitFiles(tracked, scanOpts);
}

if (cli.expectFindings) {
  if (findings.length === 0) {
    console.error(
      "Expected Stellar secret seed detector to report findings on test fixture, but 0 findings were returned.",
    );
    process.exit(1);
  }
  console.log(
    `Verified Stellar secret seed detector fixture (${findings.length} expected finding(s) caught).`,
  );
  process.exit(0);
}

if (findings.length > 0) {
  console.error(
    `Detected ${findings.length} Stellar secret seed(s) with valid StrKey checksums:`,
  );
  for (const f of findings) {
    console.error(`  - ${f.file}:${f.line}:${f.column} (${f.redacted})`);
  }
  console.error(
    "Rotate any exposed key immediately and remove it from git history. Documented public example vectors must be registered in scripts/stellar-secret-allowlist.json.",
  );
  process.exit(1);
}

console.log("No un-allowlisted Stellar secret seeds detected.");
