#!/usr/bin/env node
/**
 * Audits production dependencies for the root CLI package and every template
 * manifest under `src/templates/<name>/package.json`, writing an aggregated
 * JSON report for `.github/workflows/audit.yml` (#1432).
 *
 * Usage:
 *   node scripts/audit-all-packages.mjs [--output audit-report.json] [--enforce-gate]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  evaluateSeverityGate,
  formatAuditMarkdownSummary,
  runDependencyAudit,
} from "./lib/dependency-audit.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

let outputPath = path.join(ROOT, "audit-report.json");
let enforceGate = false;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--output" && args[i + 1]) {
    outputPath = path.resolve(process.cwd(), args[i + 1]);
    i++;
  } else if (args[i] === "--enforce-gate") {
    enforceGate = true;
  }
}

const report = runDependencyAudit(ROOT);
fs.writeFileSync(outputPath, JSON.stringify(report, null, 2), "utf8");
console.log(formatAuditMarkdownSummary(report));

if (enforceGate) {
  const gate = evaluateSeverityGate(report);
  if (gate.status === "fail") {
    console.error(gate.reason);
    process.exit(1);
  }
}
