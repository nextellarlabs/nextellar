/**
 * Multi-package dependency audit helpers (#1432).
 *
 * Audits both the root CLI package.json and every scaffolded starter template
 * under src/templates/<name>/package.json. Templates whose package.json uses
 * scaffold placeholders (e.g. `"name": "{{APP_NAME}}"`) or omits a committed
 * package-lock.json (e.g. `src/templates/js-defi/package.json`) are prepared
 * in an ephemeral temporary directory so `npm audit --omit=dev` can evaluate
 * their production dependency tree without mutating the repository checkout.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const VALID_NPM_NAME =
  /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

/**
 * Discovers the root package.json plus all template package.json manifests
 * under `src/templates`.
 *
 * @param {string} rootDir absolute path to repository root
 * @returns {Array<{ label: string, dir: string, relativeDir: string, packageJsonPath: string, hasLockfile: boolean }>}
 */
export function discoverAuditTargets(rootDir) {
  const targets = [];
  const rootPkg = path.join(rootDir, "package.json");
  if (fs.existsSync(rootPkg)) {
    targets.push({
      label: "root",
      dir: rootDir,
      relativeDir: ".",
      packageJsonPath: rootPkg,
      hasLockfile: fs.existsSync(path.join(rootDir, "package-lock.json")),
    });
  }

  const templatesRoot = path.join(rootDir, "src", "templates");
  if (!fs.existsSync(templatesRoot)) {
    return targets;
  }

  const walk = (currentDir) => {
    const entries = fs
      .readdirSync(currentDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        const pkgPath = path.join(fullPath, "package.json");
        if (fs.existsSync(pkgPath)) {
          const relDir = path
            .relative(rootDir, fullPath)
            .split(path.sep)
            .join("/");
          targets.push({
            label: relDir,
            dir: fullPath,
            relativeDir: relDir,
            packageJsonPath: pkgPath,
            hasLockfile: fs.existsSync(
              path.join(fullPath, "package-lock.json"),
            ),
          });
        }
        walk(fullPath);
      }
    }
  };

  walk(templatesRoot);
  return targets;
}

/**
 * Replaces template placeholders such as `{{APP_NAME}}` with a deterministic,
 * npm-valid package name so `npm install --package-lock-only` never rejects
 * the manifest during ephemeral lockfile generation.
 *
 * @param {Record<string, any>} pkg parsed package.json object
 * @param {string} fallbackSlug slug derived from the template directory
 * @returns {Record<string, any>}
 */
export function sanitizeTemplatePackageJson(pkg, fallbackSlug) {
  if (!pkg || typeof pkg !== "object") {
    throw new Error("Package manifest must be a JSON object.");
  }
  const safeSlug =
    String(fallbackSlug || "template")
      .toLowerCase()
      .replace(/[^a-z0-9-._~]+/g, "-")
      .replace(/^-+|-+$/g, "") || "template";

  const currentName = typeof pkg.name === "string" ? pkg.name.trim() : "";
  const resolvedName = VALID_NPM_NAME.test(currentName)
    ? currentName
    : `nextellar-${safeSlug}`;

  return {
    ...pkg,
    name: resolvedName,
  };
}

/**
 * Parses `npm audit --json` stdout into normalized vulnerability counts.
 * Fails closed when npm returns an error payload (such as ENOLOCK or EJSONPARSE)
 * or malformed output so CI never treats a broken audit run as 0 vulnerabilities.
 *
 * @param {string} rawOutput stdout captured from `npm audit --json`
 * @param {string} label target identifier for error reporting
 */
export function parseNpmAuditOutput(rawOutput, label = "target") {
  const empty = {
    critical: 0,
    high: 0,
    moderate: 0,
    low: 0,
    info: 0,
    total: 0,
  };

  const trimmed = String(rawOutput ?? "").trim();
  if (!trimmed) {
    return {
      ok: false,
      vulnerabilities: empty,
      error: `${label}: npm audit produced empty output.`,
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return {
      ok: false,
      vulnerabilities: empty,
      error: `${label}: failed to parse npm audit JSON (${err.message}).`,
    };
  }

  if (parsed && typeof parsed === "object" && parsed.error) {
    const code = parsed.error.code || "NPM_AUDIT_ERROR";
    const summary = parsed.error.summary || "Unknown npm audit error";
    return {
      ok: false,
      vulnerabilities: empty,
      error: `${label}: ${code} - ${summary}`,
    };
  }

  const vulnMeta = parsed?.metadata?.vulnerabilities;
  if (!vulnMeta || typeof vulnMeta !== "object") {
    return {
      ok: false,
      vulnerabilities: empty,
      error: `${label}: npm audit JSON is missing metadata.vulnerabilities.`,
    };
  }

  const critical = Number(vulnMeta.critical || 0);
  const high = Number(vulnMeta.high || 0);
  const moderate = Number(vulnMeta.moderate || 0);
  const low = Number(vulnMeta.low || 0);
  const info = Number(vulnMeta.info || 0);
  const total = critical + high + moderate + low + info;

  return {
    ok: true,
    vulnerabilities: { critical, high, moderate, low, info, total },
    raw: parsed,
  };
}

/**
 * Aggregates per-target audit results into a single report compatible with
 * audit.yml's severity gate (`metadata.vulnerabilities.*`) while preserving
 * per-package details under `targets`.
 */
export function aggregateAuditResults(results) {
  const totals = {
    critical: 0,
    high: 0,
    moderate: 0,
    low: 0,
    info: 0,
    total: 0,
  };
  const errors = [];

  for (const item of results) {
    totals.critical += item.vulnerabilities.critical;
    totals.high += item.vulnerabilities.high;
    totals.moderate += item.vulnerabilities.moderate;
    totals.low += item.vulnerabilities.low;
    totals.info += item.vulnerabilities.info;
    totals.total += item.vulnerabilities.total;
    if (!item.ok && item.error) {
      errors.push(item.error);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    metadata: {
      vulnerabilities: totals,
    },
    targets: results.map((item) => ({
      label: item.label,
      path: item.relativeDir,
      ok: item.ok,
      vulnerabilities: item.vulnerabilities,
      ...(item.error ? { error: item.error } : {}),
    })),
  };
}

/**
 * Evaluates Nextellar's security policy gate on an aggregated audit report.
 */
export function evaluateSeverityGate(report) {
  if (!report || !report.ok || (report.errors && report.errors.length > 0)) {
    return {
      status: "fail",
      reason:
        report?.errors?.join("; ") ||
        "One or more dependency audits failed to execute cleanly.",
    };
  }

  const v = report.metadata?.vulnerabilities || {};
  const critical = Number(v.critical || 0);
  const high = Number(v.high || 0);
  const moderate = Number(v.moderate || 0);

  if (critical > 0 || high > 0) {
    return {
      status: "fail",
      reason: `Security policy violation: Found ${critical} critical and ${high} high severity vulnerabilities`,
    };
  }

  if (moderate > 0) {
    return {
      status: "warn",
      reason: `Warning: Found ${moderate} moderate severity vulnerabilities - remediate within 30 days`,
    };
  }

  return {
    status: "pass",
    reason: "0 critical, high, or moderate production vulnerabilities found.",
  };
}

/**
 * Formats a concise Markdown summary covering total counts and per-target breakdown.
 */
export function formatAuditMarkdownSummary(report) {
  const v = report.metadata.vulnerabilities;
  const lines = [
    "### 📊 Dependency Audit Results",
    "",
    "| Severity | Count |",
    "|----------|-------|",
    `| 🔴 Critical | ${v.critical} |`,
    `| 🟠 High | ${v.high} |`,
    `| 🟡 Moderate | ${v.moderate} |`,
    `| 🔵 Low | ${v.low} |`,
    "",
    `**Total vulnerabilities**: ${v.critical + v.high + v.moderate + v.low}`,
    "",
    "#### Audited Packages",
    "",
    "| Package | Critical | High | Moderate | Low | Status |",
    "|---------|----------|------|----------|-----|--------|",
  ];

  for (const t of report.targets) {
    const tv = t.vulnerabilities;
    const status = !t.ok
      ? "❌ Error"
      : tv.critical > 0 || tv.high > 0
        ? "❌ Policy violation"
        : tv.moderate > 0
          ? "⚠️ Moderate"
          : "✅ Clean";
    lines.push(
      `| \`${t.label}\` | ${tv.critical} | ${tv.high} | ${tv.moderate} | ${tv.low} | ${status} |`,
    );
  }

  if (report.errors.length > 0) {
    lines.push("", "#### Audit Execution Errors", "");
    for (const err of report.errors) {
      lines.push(`- ${err}`);
    }
  }

  return lines.join("\n");
}

function defaultNpmRunner(args, cwd) {
  const isWin = process.platform === "win32";
  const cmd = isWin ? process.env.ComSpec || "cmd.exe" : "npm";
  const finalArgs = isWin ? ["/d", "/s", "/c", `npm ${args.join(" ")}`] : args;

  try {
    const stdout = execFileSync(cmd, finalArgs, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (err) {
    return {
      status: typeof err.status === "number" ? err.status : 1,
      stdout:
        typeof err.stdout === "string" ? err.stdout : String(err.stdout || ""),
      stderr:
        typeof err.stderr === "string"
          ? err.stderr
          : String(err.stderr || err.message || ""),
    };
  }
}

/**
 * Runs `npm audit --omit=dev --audit-level=moderate --json` across all
 * discovered targets (root + templates under `src/templates`).
 */
export function runDependencyAudit(rootDir, options = {}) {
  const runner = options.runner || defaultNpmRunner;
  const targets = discoverAuditTargets(rootDir);
  const results = [];

  for (const target of targets) {
    if (target.hasLockfile) {
      const res = runner(
        ["audit", "--omit=dev", "--audit-level=moderate", "--json"],
        target.dir,
      );
      const parsed = parseNpmAuditOutput(
        res.stdout || res.stderr,
        target.label,
      );
      results.push({
        label: target.label,
        relativeDir: target.relativeDir,
        ...parsed,
      });
      continue;
    }

    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "nextellar-template-audit-"),
    );
    try {
      const rawPkg = JSON.parse(
        fs.readFileSync(target.packageJsonPath, "utf8"),
      );
      const sanitized = sanitizeTemplatePackageJson(
        rawPkg,
        path.basename(target.dir),
      );
      delete sanitized.devDependencies;
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify(sanitized, null, 2),
        "utf8",
      );

      const lockRes = runner(
        ["install", "--package-lock-only", "--ignore-scripts"],
        tmpDir,
      );
      if (lockRes.status !== 0) {
        results.push({
          label: target.label,
          relativeDir: target.relativeDir,
          ok: false,
          vulnerabilities: {
            critical: 0,
            high: 0,
            moderate: 0,
            low: 0,
            info: 0,
            total: 0,
          },
          error: `${target.label}: failed to generate temporary lockfile (${(lockRes.stderr || lockRes.stdout).trim().slice(0, 200)})`,
        });
        continue;
      }

      const auditRes = runner(
        ["audit", "--omit=dev", "--audit-level=moderate", "--json"],
        tmpDir,
      );
      const parsed = parseNpmAuditOutput(
        auditRes.stdout || auditRes.stderr,
        target.label,
      );
      results.push({
        label: target.label,
        relativeDir: target.relativeDir,
        ...parsed,
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  return aggregateAuditResults(results);
}
