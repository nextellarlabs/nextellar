import fs from "fs-extra";
import path from "path";
import { fileURLToPath } from "url";

// Keeps docs/environment-variables.md honest: every documented variable must
// be referenced by code that ships in src/ or bin/, and the deployment guides
// must use the same names as the scaffolded .env.example files.

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, "..");

const ENVIRONMENT_VARIABLES_DOC = path.join(
  ROOT,
  "docs/environment-variables.md",
);
const DOCS_DIR = path.join(ROOT, "docs");
const DEPLOYMENT_DOCS = [
  path.join(ROOT, "docs/deploy-netlify-guide.md"),
  path.join(ROOT, "docs/deploy-vercel-guide.md"),
];

const DOCUMENTED_VARIABLE_PATTERN =
  /`((?:NEXT_PUBLIC|NEXTELLAR|SEP10|HORIZON_PROXY)_[A-Z0-9_]+)`/g;
const CODE_FILE_PATTERN = /\.(?:[cm]?[jt]sx?)$/;
const TEST_FILE_PATTERN = /\.(?:test|spec|stories)\.[jt]sx?$/;
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "__tests__",
  ".next",
  "dist",
  "coverage",
]);

interface CodeFile {
  path: string;
  content: string;
}

function collectCodeFiles(directory: string): CodeFile[] {
  if (!fs.existsSync(directory)) return [];

  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return SKIPPED_DIRECTORIES.has(entry.name)
        ? []
        : collectCodeFiles(fullPath);
    }
    if (
      !CODE_FILE_PATTERN.test(entry.name) ||
      TEST_FILE_PATTERN.test(entry.name)
    ) {
      return [];
    }
    return [{ path: fullPath, content: fs.readFileSync(fullPath, "utf8") }];
  });
}

const codeFiles = ["src", "bin"]
  .map((directory) => path.join(ROOT, directory))
  .flatMap(collectCodeFiles);

function collectMarkdownFiles(directory: string): string[] {
  if (!fs.existsSync(directory)) return [];

  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return collectMarkdownFiles(fullPath);
    return entry.name.endsWith(".md") ? [fullPath] : [];
  });
}

const documentationFiles = collectMarkdownFiles(DOCS_DIR);

function extractDocumentedVariables(filePath: string): string[] {
  const content = fs.readFileSync(filePath, "utf8");
  return [
    ...new Set(
      [...content.matchAll(DOCUMENTED_VARIABLE_PATTERN)].map(
        (match) => match[1],
      ),
    ),
  ];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isReferencedInCode(variable: string): boolean {
  const escaped = escapeRegExp(variable);
  const patterns = [
    new RegExp(`process\\.env\\.${escaped}\\b`),
    new RegExp(`process\\.env\\[["'\`]${escaped}["'\`]\\]`),
    new RegExp(`\\benv\\.${escaped}\\b`),
    new RegExp(`["'\`]${escaped}["'\`]`),
  ];

  return codeFiles.some(({ content }) =>
    patterns.some((pattern) => pattern.test(content)),
  );
}

const environmentVariablesDoc = fs.readFileSync(
  ENVIRONMENT_VARIABLES_DOC,
  "utf8",
);
const deploymentDocs = DEPLOYMENT_DOCS.map((filePath) => ({
  filePath,
  content: fs.readFileSync(filePath, "utf8"),
}));

describe("environment variable documentation", () => {
  it("documents only variables referenced by shipped code", () => {
    const documented = new Set(
      documentationFiles.flatMap(extractDocumentedVariables),
    );

    const unreferenced = [...documented]
      .filter((variable) => !isReferencedInCode(variable))
      .sort();

    expect(unreferenced).toEqual([]);
  });

  it("keeps deployment guides on the scaffolded variable names", () => {
    for (const { content } of deploymentDocs) {
      expect(content).toContain("NEXT_PUBLIC_NETWORK");
      expect(content).toContain("NEXT_PUBLIC_HORIZON_URL");
      expect(content).toContain("NEXT_PUBLIC_SOROBAN_URL");
      expect(content).not.toMatch(
        /NEXT_PUBLIC_STELLAR_NETWORK|NEXT_PUBLIC_SOROBAN_RPC_URL|NEXT_PUBLIC_FRIENDBOT_URL/,
      );
    }
  });

  it("documents the current Stellar testnet passphrase", () => {
    expect(environmentVariablesDoc).toContain(
      "Test SDF Network ; September 2015",
    );
    expect(environmentVariablesDoc).not.toContain(
      "Test SDF Network ; July 2015",
    );
    expect(environmentVariablesDoc).not.toContain(
      "NEXT_PUBLIC_WALLET_NETWORK_PASSPHRASE",
    );
  });

  it("documents the CLI variables the CLI actually reads", () => {
    for (const variable of [
      "NEXTELLAR_TELEMETRY_DISABLED",
      "NEXTELLAR_TELEMETRY_ENDPOINT",
      "NEXTELLAR_NO_UPDATE_NOTIFIER",
      "NEXTELLAR_HOME_OVERRIDE",
    ]) {
      expect(environmentVariablesDoc).toContain(`\`${variable}\``);
    }

    expect(environmentVariablesDoc).not.toContain("NEXTELLAR_VERBOSE_LOGS");
    expect(environmentVariablesDoc).not.toContain(
      "NEXTELLAR_TEMPLATE_CACHE_DIR",
    );
  });
});
