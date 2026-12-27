#!/usr/bin/env node
/**
 * Soroban Contract Binding Generator
 *
 * Generates typed TypeScript client bindings from Soroban contract specs.
 *
 * Usage:
 *   npx ts-node bin/generate-soroban-bindings.ts <spec-file> [--output <path>]
 *
 * Example:
 *   npx ts-node bin/generate-soroban-bindings.ts contracts/hello_world/spec.json --output src/lib/bindings/hello_world.ts
 */

import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { dirname, posix, resolve } from "path";
import { fileURLToPath } from "url";

export interface ContractSpec {
  type?: string;
  functions: ContractFunction[];
  errorCodes?: ErrorCode[];
}

export interface ContractFunction {
  name: string;
  inputs: Parameter[];
  outputs: Parameter[];
  doc?: string;
}

export interface Parameter {
  name: string;
  type: string;
  doc?: string;
}

export interface ErrorCode {
  code: number;
  name: string;
  doc?: string;
}

export interface BindingGeneratorOptions {
  specPath: string;
  outputPath: string;
  contractName?: string;
}

const TS_IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * TypeScript/JavaScript reserved words and strict-mode / class-method
 * identifiers that cannot be emitted unescaped in generated bindings.
 */
const TS_RESERVED_WORDS = new Set([
  // ECMAScript reserved words
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
  // Strict-mode & future reserved words
  "await",
  "implements",
  "interface",
  "let",
  "package",
  "private",
  "protected",
  "public",
  "static",
  // Restricted in strict mode / invalid as async class method
  "arguments",
  "constructor",
  "eval",
]);

/**
 * Normalize line endings and escape JSDoc comment terminators so arbitrary
 * spec doc strings cannot break out of generated comments or inject code.
 */
export function sanitizeDocString(doc: string): string {
  return doc.replace(/\r\n?|\u2028|\u2029/g, "\n").replace(/\*\//g, "*\\/");
}

/**
 * Sanitize a doc string for inclusion in a single-line `// ...` comment.
 */
function sanitizeInlineDoc(doc: string): string {
  return sanitizeDocString(doc).replace(/\n+/g, " ").trim();
}

/**
 * Render one or more doc lines inside a properly escaped JSDoc block.
 */
function formatJsDocBlock(lines: string[], indent = ""): string {
  const expanded = lines.flatMap((line) =>
    sanitizeDocString(line).split("\n"),
  );
  const body = expanded
    .map((line) => (line.length > 0 ? `${indent} * ${line}` : `${indent} *`))
    .join("\n");
  return `${indent}/**\n${body}\n${indent} */\n`;
}

/**
 * Validate a single identifier against the TypeScript identifier pattern and
 * reserved words, renaming reserved words with a `_` suffix.
 */
export function sanitizeIdentifier(
  rawName: string,
  kind: "function" | "field" | "error" | "contract",
  usedNames?: Set<string>,
): string {
  if (typeof rawName !== "string" || !TS_IDENTIFIER_RE.test(rawName)) {
    throw new Error(
      `Invalid ${kind} name ${JSON.stringify(rawName)}: must be a valid TypeScript identifier and cannot be sanitized`,
    );
  }

  let candidate = TS_RESERVED_WORDS.has(rawName) ? `${rawName}_` : rawName;

  if (usedNames) {
    if (usedNames.has(candidate)) {
      const base = candidate.endsWith("_") ? candidate : `${candidate}_`;
      let suffix = 2;
      while (usedNames.has(`${base}${suffix}`)) {
        suffix++;
      }
      candidate = `${base}${suffix}`;
    }
    usedNames.add(candidate);
  }

  return candidate;
}

/**
 * Validate and sanitize a list of identifiers within the same scope so
 * reserved-word renames never collide with existing non-reserved names.
 */
function sanitizeScopedIdentifiers(
  rawNames: string[],
  kind: "function" | "field" | "error",
): string[] {
  const used = new Set<string>();
  const nonReserved = new Set<string>();

  for (const rawName of rawNames) {
    if (typeof rawName !== "string" || !TS_IDENTIFIER_RE.test(rawName)) {
      throw new Error(
        `Invalid ${kind} name ${JSON.stringify(rawName)}: must be a valid TypeScript identifier and cannot be sanitized`,
      );
    }
    if (!TS_RESERVED_WORDS.has(rawName)) {
      nonReserved.add(rawName);
    }
  }

  return rawNames.map((rawName) => {
    const isReserved = TS_RESERVED_WORDS.has(rawName);
    let candidate = isReserved ? `${rawName}_` : rawName;

    if (used.has(candidate) || (isReserved && nonReserved.has(candidate))) {
      const base = candidate.endsWith("_") ? candidate : `${candidate}_`;
      let suffix = 2;
      while (
        used.has(`${base}${suffix}`) ||
        nonReserved.has(`${base}${suffix}`)
      ) {
        suffix++;
      }
      candidate = `${base}${suffix}`;
    }

    used.add(candidate);
    return candidate;
  });
}

/**
 * Split generic type arguments respecting bracket nesting
 * e.g., "map<u32, vec<u64>>, string" -> ["map<u32, vec<u64>>", "string"]
 */
function splitGenericArgs(content: string): string[] {
  const args: string[] = [];
  let current = "";
  let depth = 0;

  for (let i = 0; i < content.length; i++) {
    const char = content[i];
    if (char === "<") {
      depth++;
      current += char;
    } else if (char === ">") {
      depth--;
      current += char;
    } else if (char === "," && depth === 0) {
      args.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }

  if (current.trim()) {
    args.push(current.trim());
  }

  return args;
}

/**
 * Convert Soroban type to TypeScript type
 */
export function sorobanTypeToTs(sorobanType: string): string {
  const typeMap: Record<string, string> = {
    u32: "number",
    i32: "number",
    u64: "bigint",
    i64: "bigint",
    u128: "bigint",
    i128: "bigint",
    bool: "boolean",
    string: "string",
    symbol: "string",
    address: "string",
    bytes: "Uint8Array",
    timepoint: "number",
    duration: "number",
  };

  // Handle generic types
  if (sorobanType.startsWith("vec<")) {
    const inner = sorobanType.slice(4, -1);
    return `${sorobanTypeToTs(inner)}[]`;
  }
  if (sorobanType.startsWith("map<")) {
    const inner = sorobanType.slice(4, -1);
    const parts = splitGenericArgs(inner);
    if (parts.length === 2) {
      const keyType = sorobanTypeToTs(parts[0]);
      const valueType = sorobanTypeToTs(parts[1]);
      return `Map<${keyType}, ${valueType}>`;
    }
    console.warn(`Unsupported map type: ${sorobanType}`);
    return "unknown";
  }
  if (sorobanType.startsWith("option<")) {
    const inner = sorobanType.slice(7, -1);
    return `${sorobanTypeToTs(inner)} | undefined`;
  }
  if (sorobanType.startsWith("result<")) {
    // result<T, E> -> { ok: T } | { err: E }
    const inner = sorobanType.slice(7, -1);
    const parts = splitGenericArgs(inner);
    const okType = sorobanTypeToTs(parts[0]);
    const errType = parts[1] ? sorobanTypeToTs(parts[1]) : "string";
    return `{ ok: ${okType} } | { err: ${errType} }`;
  }

  if (typeMap[sorobanType]) {
    return typeMap[sorobanType];
  }

  console.warn(`Unsupported Soroban type: ${sorobanType}`);
  return "unknown";
}

/**
 * Convert Soroban type to TypeScript type hint for useSorobanContract
 */
export function sorobanTypeToHint(sorobanType: string): string {
  const hintMap: Record<string, string> = {
    u32: '"u32"',
    i32: '"i32"',
    u64: '"u64"',
    i64: '"i64"',
    u128: '"u128"',
    i128: '"i128"',
    bool: '"bool"',
    string: '"string"',
    symbol: '"symbol"',
    address: '"address"',
    bytes: '"bytes"',
    timepoint: '"timepoint"',
    duration: '"duration"',
  };

  if (sorobanType.startsWith("vec<")) {
    return '"vec"';
  }
  if (sorobanType.startsWith("map<")) {
    return '"map"';
  }

  return hintMap[sorobanType] || '"unknown"';
}

/**
 * Generate function argument interface
 */
function generateFunctionArgs(
  fn: ContractFunction,
  safeParamNames: string[],
): string {
  if (fn.inputs.length === 0) {
    return "Record<string, never>";
  }

  const fields = fn.inputs
    .map((param, idx) => {
      const comment = param.doc ? ` // ${sanitizeInlineDoc(param.doc)}` : "";
      return `  ${safeParamNames[idx]}: ${sorobanTypeToTs(param.type)};${comment}`;
    })
    .join("\n");

  return `{\n${fields}\n}`;
}

/**
 * Generate TypeScript binding code
 */
export function generateBindings(
  spec: ContractSpec,
  contractName: string = "Contract",
): string {
  const safeContractName = capitalizeFirst(
    sanitizeIdentifier(contractName, "contract"),
  );
  const timestamp = new Date().toISOString();

  const safeFunctionNames = sanitizeScopedIdentifiers(
    spec.functions.map((fn) => fn.name),
    "function",
  );
  const safeParamNamesByFn = spec.functions.map((fn) =>
    sanitizeScopedIdentifiers(
      fn.inputs.map((param) => param.name),
      "field",
    ),
  );

  let code = `/**
 * Auto-generated Soroban contract bindings for ${safeContractName}
 * Generated: ${timestamp}
 *
 * This file provides typed client methods for interacting with the ${safeContractName} contract.
 * Use the generated functions with useSorobanContract hook for proper XDR encoding/decoding.
 *
 * @example
 * \`\`\`tsx
 * import { useSorobanContract } from '@/hooks/useSorobanContract';
 * import { ${safeContractName}Client } from '@/lib/bindings/${safeContractName.toLowerCase()}';
 *
 * function MyComponent() {
 *   const contract = useSorobanContract({
 *     contractId: 'CXXXX...',
 *     network: 'TESTNET',
 *   });
 *
 *   const client = new ${safeContractName}Client(contract);
 *   const result = await client.someFunction({ arg1: 'value' });
 * }
 * \`\`\`
 */

import type { SorobanContractReturn, TypedArg } from '@/hooks/useSorobanContract';

`;

  // Generate error codes enum if present
  if (spec.errorCodes && spec.errorCodes.length > 0) {
    const safeErrorNames = sanitizeScopedIdentifiers(
      spec.errorCodes.map((err) => err.name),
      "error",
    );

    code += `/**
 * Error codes for this contract
 */
export enum ${safeContractName}Errors {\n`;
    for (let i = 0; i < spec.errorCodes.length; i++) {
      const err = spec.errorCodes[i];
      if (typeof err.code !== "number" || !Number.isFinite(err.code)) {
        throw new Error(
          `Invalid error code for ${JSON.stringify(err.name)}: expected a finite number`,
        );
      }
      const docText = sanitizeDocString(err.doc || "Error");
      if (docText.includes("\n")) {
        code += formatJsDocBlock([docText], "  ");
      } else {
        code += `  /** ${docText} */\n`;
      }
      code += `  ${safeErrorNames[i]} = ${err.code},\n`;
    }
    code += `}\n\n`;
  }

  // Generate function argument interfaces (only for functions that take args)
  for (let i = 0; i < spec.functions.length; i++) {
    const fn = spec.functions[i];
    if (fn.inputs.length === 0) {
      continue;
    }

    const safeFnName = safeFunctionNames[i];
    const interfaceName = `${capitalizeFirst(safeFnName)}Args`;
    const docLines = [`Arguments for ${capitalizeFirst(safeFnName)} function`];
    if (fn.doc) {
      docLines.push(fn.doc);
    }
    code += formatJsDocBlock(docLines);
    code += `export interface ${interfaceName} ${generateFunctionArgs(fn, safeParamNamesByFn[i])}\n\n`;
  }

  // Generate return type interfaces
  for (let i = 0; i < spec.functions.length; i++) {
    const fn = spec.functions[i];
    if (fn.outputs.length > 0) {
      const safeFnName = safeFunctionNames[i];
      const returnInterfaceName = `${capitalizeFirst(safeFnName)}Result`;
      code += formatJsDocBlock([
        `Return value for ${capitalizeFirst(safeFnName)} function`,
      ]);
      if (fn.outputs.length === 1) {
        code += `export type ${returnInterfaceName} = ${sorobanTypeToTs(fn.outputs[0].type)};\n\n`;
      } else {
        const fields = fn.outputs
          .map(
            (output, idx) => `  field${idx}: ${sorobanTypeToTs(output.type)};`,
          )
          .join("\n");
        code += `export interface ${returnInterfaceName} {\n${fields}\n}\n\n`;
      }
    }
  }

  // Generate client class
  code += `/**
 * Typed client for ${safeContractName} contract interactions
 */
export class ${safeContractName}Client {\n`;
  code += `  constructor(private contract: SorobanContractReturn) {}\n\n`;

  // Generate typed methods
  for (let i = 0; i < spec.functions.length; i++) {
    const fn = spec.functions[i];
    const safeFnName = safeFunctionNames[i];
    const safeParamNames = safeParamNamesByFn[i];
    const argsInterface = `${capitalizeFirst(safeFnName)}Args`;
    const returnInterface =
      fn.outputs.length > 0 ? `${capitalizeFirst(safeFnName)}Result` : "void";
    const hasArgs = fn.inputs.length > 0;

    code += formatJsDocBlock(
      [
        fn.doc || `Call ${safeFnName} function`,
        "@param args - Function arguments",
        `@returns ${returnInterface}`,
      ],
      "  ",
    );

    code += `  async ${safeFnName}(${hasArgs ? `args: ${argsInterface}` : ""}): Promise<${returnInterface}> {\n`;
    code += `    const callArgs: TypedArg[] = [\n`;

    for (let j = 0; j < fn.inputs.length; j++) {
      const input = fn.inputs[j];
      const hint = sorobanTypeToHint(input.type);
      code += `      { value: args.${safeParamNames[j]}, type: ${hint} },\n`;
    }

    code += `    ];\n`;
    code += `    const result = await this.contract.callFunction('${fn.name}', callArgs);\n`;
    code += `    return result as ${returnInterface};\n`;
    code += `  }\n\n`;
  }

  code += `}\n`;

  return code;
}

/**
 * Capitalize first letter of string
 */
function capitalizeFirst(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/**
 * Infer contract name from spec file path by taking the parent directory's
 * basename and converting snake_case / separator-delimited segments to
 * PascalCase. Handles both POSIX and Windows paths, preserves digits, and
 * strips invalid leading identifier characters.
 */
export function inferContractName(specPath: string): string {
  if (!specPath || typeof specPath !== "string") {
    return "Contract";
  }

  // Normalize Windows backslashes to forward slashes so Windows paths resolve
  // identically on POSIX hosts as well as Windows.
  const normalized = specPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const parentDir = posix.dirname(normalized);
  if (!parentDir || parentDir === "." || parentDir === "/") {
    return "Contract";
  }

  const dirName = posix.basename(parentDir);
  if (!dirName || /^[A-Za-z]:$/.test(dirName)) {
    return "Contract";
  }

  const segments = dirName
    .split(/[^A-Za-z0-9]+/)
    .filter((segment) => segment.length > 0);

  const pascal = segments.map((segment) => capitalizeFirst(segment)).join("");

  const cleaned = pascal.replace(/^[^A-Za-z_$]+/, "");
  if (!cleaned) {
    return "Contract";
  }

  return capitalizeFirst(cleaned);
}

/**
 * Resolve the contract name, keeping an explicit `--name` argument taking
 * precedence over path inference.
 */
export function resolveContractName(
  specPath: string,
  explicitName?: string,
): string {
  if (explicitName !== undefined && explicitName.trim().length > 0) {
    return explicitName.trim();
  }
  return inferContractName(specPath);
}

/**
 * Parse command line arguments
 */
export function parseArgs(args: string[]): BindingGeneratorOptions {
  if (args.length < 1) {
    console.error(
      "Usage: generate-soroban-bindings <spec-file> [--output <path>] [--name <contractName>]",
    );
    process.exit(1);
  }

  const specPath = resolve(args[0]);
  let outputPath = specPath
    .replace(".json", ".ts")
    .replace("/spec", "/bindings");
  let contractName: string | undefined;

  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--output" && args[i + 1]) {
      outputPath = resolve(args[++i]);
    } else if (args[i] === "--name" && args[i + 1]) {
      contractName = args[++i];
    }
  }

  return { specPath, outputPath, contractName };
}

/**
 * Main entry point
 */
export async function main() {
  try {
    const {
      specPath,
      outputPath,
      contractName: customName,
    } = parseArgs(process.argv.slice(2));

    // Read spec file
    const specContent = readFileSync(specPath, "utf-8");
    const spec: ContractSpec = JSON.parse(specContent);

    // Validate spec
    if (!spec.functions || !Array.isArray(spec.functions)) {
      throw new Error("Invalid spec: missing functions array");
    }

    // Explicit contract name takes precedence over path inference
    const contractName = resolveContractName(specPath, customName);

    // Generate bindings
    const bindings = generateBindings(spec, contractName);

    // Ensure output directory exists
    const outputDir = dirname(outputPath);
    mkdirSync(outputDir, { recursive: true });

    // Write bindings file
    writeFileSync(outputPath, bindings, "utf-8");

    console.log(`✓ Generated bindings for ${contractName}`);
    console.log(`  Output: ${outputPath}`);
    console.log(`  Functions: ${spec.functions.length}`);
    if (spec.errorCodes) {
      console.log(`  Error codes: ${spec.errorCodes.length}`);
    }
  } catch (error) {
    console.error(
      "Error generating bindings:",
      error instanceof Error ? error.message : error,
    );
    process.exit(1);
  }
}

const isMainModule =
  typeof process !== "undefined" &&
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  void main();
}
