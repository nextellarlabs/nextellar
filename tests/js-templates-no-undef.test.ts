/**
 * Static `no-undef` guard across all shipped JavaScript templates (#1392).
 *
 * TypeScript templates are checked by `tsc`, whereas `js-*` templates are
 * plain JS/JSX files ignored by the root ESLint run. Running ESLint's
 * `no-undef` rule here ensures undefined identifiers (like the missing
 * `MAX_BACKOFF_MS` constant in `js-template/src/hooks/useSorobanEvents.js`)
 * fail CI before reaching scaffolded apps.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { Linter } from "eslint";
import globals from "globals";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_ROOT = path.resolve(__dirname, "../src/templates");
const JS_TEMPLATES = ["js-template", "js-defi", "js-minimal", "js-full"];

const linter = new Linter({ configType: "flat" });

const FLAT_CONFIG: Linter.Config[] = [
  {
    files: ["**/*.js", "**/*.jsx"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
      globals: {
        ...globals.browser,
        ...globals.node,
        ...globals.es2022,
      },
    },
    rules: {
      "no-undef": "error",
    },
  },
];

function collectJsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectJsFiles(fullPath));
    } else if (/\.(js|jsx)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files.sort();
}

function checkNoUndef(source: string, filename: string) {
  const messages = linter.verify(source, FLAT_CONFIG, { filename });
  return messages.filter((m) => m.ruleId === "no-undef" || m.fatal);
}

describe("JS templates no-undef check (#1392)", () => {
  it("flags an undefined identifier (sanity check for the guard)", () => {
    const errors = checkNoUndef(
      "export function retry() { return Math.min(1000, UNDEFINED_CONSTANT); }\n",
      "sanity.js",
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].ruleId).toBe("no-undef");
    expect(errors[0].message).toContain("UNDEFINED_CONSTANT");
  });

  it.each(JS_TEMPLATES)(
    "%s has no undefined identifiers or syntax errors in src/**/*.{js,jsx}",
    (template) => {
      const srcDir = path.join(TEMPLATES_ROOT, template, "src");
      const files = collectJsFiles(srcDir);
      expect(files.length).toBeGreaterThan(0);

      const violations: string[] = [];
      for (const file of files) {
        const rel = path.relative(TEMPLATES_ROOT, file);
        // Scaffold tokens are replaced at generation time; stand in a literal.
        const source = fs
          .readFileSync(file, "utf8")
          .replace(/(?<!['"`])\{\{[A-Z_]+\}\}/g, "[]");
        const errors = checkNoUndef(source, rel);
        for (const err of errors) {
          violations.push(
            `${rel}:${err.line}:${err.column} ${err.message} (${err.ruleId ?? "fatal"})`,
          );
        }
      }

      expect(violations).toEqual([]);
    },
  );

  it("defines MAX_BACKOFF_MS in every JS template copy of useSorobanEvents", () => {
    for (const template of JS_TEMPLATES) {
      const hookPath = path.join(
        TEMPLATES_ROOT,
        template,
        "src",
        "hooks",
        "useSorobanEvents.js",
      );
      if (!fs.existsSync(hookPath)) {
        // js-minimal omits Soroban hooks and js-full overlays js-template.
        continue;
      }
      const source = fs.readFileSync(hookPath, "utf8");
      expect(source).toMatch(/export const MAX_BACKOFF_MS\s*=\s*30_?000\b/);
    }
  });
});
