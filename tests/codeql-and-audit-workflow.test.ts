import { describe, it, expect } from "@jest/globals";
import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  aggregateAuditResults,
  discoverAuditTargets,
  evaluateSeverityGate,
  formatAuditMarkdownSummary,
  parseNpmAuditOutput,
  runDependencyAudit,
  sanitizeTemplatePackageJson,
} from "../scripts/lib/dependency-audit.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

function extractWorkflowSteps(source: string): Map<string, string> {
  const map = new Map<string, string>();
  const parts = source.split(/\r?\n(?=\s{6}- name: )/);
  for (const part of parts.slice(1)) {
    const name = part.match(/- name: (.+)/)?.[1].trim();
    if (name) map.set(name, part);
  }
  return map;
}

describe("CodeQL and Dependency Audit workflows (#1432)", () => {
  const codeqlWorkflowPath = path.join(
    ROOT,
    ".github",
    "workflows",
    "codeql.yml",
  );
  const auditWorkflowPath = path.join(
    ROOT,
    ".github",
    "workflows",
    "audit.yml",
  );
  const securityAuditDocPath = path.join(ROOT, "docs", "security-audit.md");

  it("moves CodeQL into a dedicated workflow with source path filters and strict build", () => {
    expect(fs.existsSync(codeqlWorkflowPath)).toBe(true);
    const codeqlYaml = fs.readFileSync(codeqlWorkflowPath, "utf8");

    expect(codeqlYaml).toMatch(
      /push:\s*\r?\n\s*branches:\s*\[main,\s*develop\]/,
    );
    expect(codeqlYaml).toMatch(
      /pull_request:\s*\r?\n\s*branches:\s*\[main,\s*develop\]/,
    );
    for (const expectedFilter of [
      '"bin/**"',
      '"src/**"',
      '"scripts/**"',
      '"package.json"',
      '"package-lock.json"',
      '"tsconfig*.json"',
      '".github/workflows/codeql.yml"',
    ]) {
      expect(codeqlYaml).toContain(expectedFilter);
    }

    const steps = extractWorkflowSteps(codeqlYaml);
    const buildStep = steps.get("Build");
    expect(buildStep).toBeDefined();
    expect(buildStep).toContain("npm run build");
    expect(buildStep).not.toContain("continue-on-error");

    expect(steps.get("Initialize CodeQL")).toContain(
      "github/codeql-action/init@v3",
    );
    expect(steps.get("Perform CodeQL Analysis")).toContain(
      "github/codeql-action/analyze@v3",
    );
  });

  it("removes CodeQL from audit.yml and adds src/templates package.json triggers and audit step", () => {
    const auditYaml = fs.readFileSync(auditWorkflowPath, "utf8");

    expect(auditYaml).not.toMatch(/^\s{2}codeql:\s*$/m);
    expect(auditYaml).not.toContain("github/codeql-action");

    const templatePkgMatches = auditYaml.match(
      /"src\/templates\/\*\*\/package\.json"/g,
    );
    const templateLockMatches = auditYaml.match(
      /"src\/templates\/\*\*\/package-lock\.json"/g,
    );
    expect(templatePkgMatches?.length).toBeGreaterThanOrEqual(2);
    expect(templateLockMatches?.length).toBeGreaterThanOrEqual(2);

    expect(auditYaml).toContain(
      "node scripts/audit-all-packages.mjs --output audit-report.json",
    );
  });

  it("updates docs/security-audit.md to document both codeql.yml and template dependency triggers", () => {
    const doc = fs.readFileSync(securityAuditDocPath, "utf8");

    expect(doc).toContain(".github/workflows/codeql.yml");
    expect(doc).toContain("src/templates/**/package.json");
    expect(doc).toContain("bin/**");
    expect(doc).toContain("src/**");
    expect(doc).toContain("without `continue-on-error`");
  });
});

describe("dependency-audit helpers (#1432)", () => {
  it("discovers root package.json and all template package.json manifests in this repository", () => {
    const targets = discoverAuditTargets(ROOT);
    const labels = targets.map((t) => t.label);

    expect(labels[0]).toBe("root");
    expect(labels).toEqual(
      expect.arrayContaining([
        "root",
        "src/templates/default",
        "src/templates/defi",
        "src/templates/js-defi",
        "src/templates/js-minimal",
        "src/templates/js-template",
        "src/templates/minimal",
      ]),
    );

    const jsDefi = targets.find((t) => t.label === "src/templates/js-defi");
    expect(jsDefi?.hasLockfile).toBe(false);
    const defaultTpl = targets.find((t) => t.label === "src/templates/default");
    expect(defaultTpl?.hasLockfile).toBe(true);
  });

  it("sanitizes placeholder template names like {{APP_NAME}} while preserving valid npm names", () => {
    expect(
      sanitizeTemplatePackageJson(
        { name: "{{APP_NAME}}", version: "0.1.0" },
        "js-defi",
      ).name,
    ).toBe("nextellar-js-defi");

    expect(
      sanitizeTemplatePackageJson(
        { name: "@nextellar/custom-starter", version: "1.0.0" },
        "custom",
      ).name,
    ).toBe("@nextellar/custom-starter");

    expect(() =>
      sanitizeTemplatePackageJson(
        null as unknown as Record<string, unknown>,
        "x",
      ),
    ).toThrow(/JSON object/);
  });

  it("parses valid npm audit JSON and fails closed on empty, malformed, or error payloads", () => {
    const valid = parseNpmAuditOutput(
      JSON.stringify({
        metadata: {
          vulnerabilities: {
            critical: 1,
            high: 2,
            moderate: 3,
            low: 4,
            info: 0,
          },
        },
      }),
      "src/templates/default",
    );
    expect(valid.ok).toBe(true);
    expect(valid.vulnerabilities).toEqual({
      critical: 1,
      high: 2,
      moderate: 3,
      low: 4,
      info: 0,
      total: 10,
    });

    expect(parseNpmAuditOutput("", "root").ok).toBe(false);
    expect(parseNpmAuditOutput("{not-json", "root").ok).toBe(false);
    expect(parseNpmAuditOutput(JSON.stringify({}), "root").ok).toBe(false);

    const enolock = parseNpmAuditOutput(
      JSON.stringify({
        error: {
          code: "ENOLOCK",
          summary: "This command requires an existing lockfile.",
        },
      }),
      "src/templates/js-defi",
    );
    expect(enolock.ok).toBe(false);
    expect(enolock.error).toContain("ENOLOCK");
  });

  it("aggregates multi-target counts and enforces Nextellar severity gates", () => {
    const cleanReport = aggregateAuditResults([
      {
        label: "root",
        relativeDir: ".",
        ok: true,
        vulnerabilities: {
          critical: 0,
          high: 0,
          moderate: 0,
          low: 2,
          info: 0,
          total: 2,
        },
      },
      {
        label: "src/templates/default",
        relativeDir: "src/templates/default",
        ok: true,
        vulnerabilities: {
          critical: 0,
          high: 0,
          moderate: 1,
          low: 0,
          info: 0,
          total: 1,
        },
      },
    ]);

    expect(cleanReport.ok).toBe(true);
    expect(cleanReport.metadata.vulnerabilities).toEqual({
      critical: 0,
      high: 0,
      moderate: 1,
      low: 2,
      info: 0,
      total: 3,
    });
    expect(evaluateSeverityGate(cleanReport).status).toBe("warn");
    expect(formatAuditMarkdownSummary(cleanReport)).toContain(
      "`src/templates/default`",
    );

    const highReport = aggregateAuditResults([
      {
        label: "src/templates/defi",
        relativeDir: "src/templates/defi",
        ok: true,
        vulnerabilities: {
          critical: 0,
          high: 1,
          moderate: 0,
          low: 0,
          info: 0,
          total: 1,
        },
      },
    ]);
    expect(evaluateSeverityGate(highReport).status).toBe("fail");

    const erroredReport = aggregateAuditResults([
      {
        label: "src/templates/js-defi",
        relativeDir: "src/templates/js-defi",
        ok: false,
        vulnerabilities: {
          critical: 0,
          high: 0,
          moderate: 0,
          low: 0,
          info: 0,
          total: 0,
        },
        error: "src/templates/js-defi: ENOLOCK",
      },
    ]);
    expect(erroredReport.ok).toBe(false);
    expect(evaluateSeverityGate(erroredReport).status).toBe("fail");
  });

  it("audits both lockfile-backed and lockfile-less templates via temporary lock generation", () => {
    const tmpWorkspace = fs.mkdtempSync(
      path.join(os.tmpdir(), "nextellar-audit-unit-"),
    );
    try {
      fs.writeJsonSync(path.join(tmpWorkspace, "package.json"), {
        name: "demo-root",
        version: "1.0.0",
      });
      fs.writeJsonSync(path.join(tmpWorkspace, "package-lock.json"), {
        name: "demo-root",
        lockfileVersion: 3,
        packages: { "": { name: "demo-root" } },
      });

      const tplDir = path.join(tmpWorkspace, "src", "templates", "js-defi");
      fs.ensureDirSync(tplDir);
      fs.writeJsonSync(path.join(tplDir, "package.json"), {
        name: "{{APP_NAME}}",
        version: "0.1.0",
        dependencies: { next: "16.1.2" },
        devDependencies: { tailwindcss: "^4" },
      });

      const calls: Array<{ args: string[]; cwd: string; pkgName?: string }> =
        [];
      const report = runDependencyAudit(tmpWorkspace, {
        runner: (args, cwd) => {
          let pkgName: string | undefined;
          const pkgFile = path.join(cwd, "package.json");
          if (fs.existsSync(pkgFile)) {
            pkgName = fs.readJsonSync(pkgFile).name;
          }
          calls.push({ args, cwd, pkgName });

          if (args[0] === "install") {
            return { status: 0, stdout: "", stderr: "" };
          }
          return {
            status: 0,
            stdout: JSON.stringify({
              metadata: {
                vulnerabilities: {
                  critical: 0,
                  high: 0,
                  moderate: 0,
                  low: 0,
                  info: 0,
                },
              },
            }),
            stderr: "",
          };
        },
      });

      expect(report.ok).toBe(true);
      expect(report.targets.map((t) => t.label)).toEqual([
        "root",
        "src/templates/js-defi",
      ]);
      const installCall = calls.find((c) => c.args[0] === "install");
      expect(installCall?.pkgName).toBe("nextellar-js-defi");
      expect(fs.readJsonSync(path.join(tplDir, "package.json")).name).toBe(
        "{{APP_NAME}}",
      );
      expect(fs.existsSync(path.join(tplDir, "package-lock.json"))).toBe(false);
    } finally {
      fs.rmSync(tmpWorkspace, { recursive: true, force: true });
    }
  });

  it("records a failure when temporary lockfile generation fails on a lockfile-less template", () => {
    const tmpWorkspace = fs.mkdtempSync(
      path.join(os.tmpdir(), "nextellar-audit-fail-"),
    );
    try {
      const tplDir = path.join(tmpWorkspace, "src", "templates", "broken");
      fs.ensureDirSync(tplDir);
      fs.writeJsonSync(path.join(tplDir, "package.json"), {
        name: "{{APP_NAME}}",
        version: "0.1.0",
      });

      const report = runDependencyAudit(tmpWorkspace, {
        runner: (args) => {
          if (args[0] === "install") {
            return {
              status: 1,
              stdout: "",
              stderr: "ETARGET No matching version",
            };
          }
          return { status: 0, stdout: "{}", stderr: "" };
        },
      });

      expect(report.ok).toBe(false);
      expect(report.errors[0]).toContain("ETARGET");
      expect(evaluateSeverityGate(report).status).toBe("fail");
    } finally {
      fs.rmSync(tmpWorkspace, { recursive: true, force: true });
    }
  });
});
