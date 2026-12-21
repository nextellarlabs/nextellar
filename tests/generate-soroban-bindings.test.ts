import { jest } from "@jest/globals";
import { mkdirSync, rmSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import {
  generateBindings,
  inferContractName,
  parseArgs,
  resolveContractName,
  sanitizeDocString,
  sanitizeIdentifier,
  type ContractSpec,
} from "../bin/generate-soroban-bindings.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

describe("Soroban Binding Generator", () => {
  const tempDir = join(__dirname, "..", ".test-bindings");

  beforeAll(() => {
    // Create temp directory
    if (!existsSync(tempDir)) {
      mkdirSync(tempDir, { recursive: true });
    }
  });

  afterAll(() => {
    // Cleanup
    if (existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  describe("Type Conversion", () => {
    it("should convert Soroban u32 to TypeScript number", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getValue",
            inputs: [],
            outputs: [{ name: "value", type: "u32" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain("type GetValueResult = number;");
    });

    it("should convert Soroban u128 to TypeScript bigint", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getAmount",
            inputs: [],
            outputs: [{ name: "amount", type: "u128" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain("type GetAmountResult = bigint;");
    });

    it("should convert Soroban string to TypeScript string", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getName",
            inputs: [{ name: "id", type: "u32" }],
            outputs: [{ name: "name", type: "string" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain("type GetNameResult = string;");
    });

    it("should convert Soroban bool to TypeScript boolean", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "isActive",
            inputs: [],
            outputs: [{ name: "active", type: "bool" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain("type IsActiveResult = boolean;");
    });

    it("should convert Soroban address to TypeScript string", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getOwner",
            inputs: [],
            outputs: [{ name: "owner", type: "address" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain("type GetOwnerResult = string;");
    });

    it("should convert Soroban bytes to TypeScript Uint8Array", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getHash",
            inputs: [],
            outputs: [{ name: "hash", type: "bytes" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain("type GetHashResult = Uint8Array;");
    });

    it("should convert Soroban vec<T> to TypeScript T[]", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getIds",
            inputs: [],
            outputs: [{ name: "ids", type: "vec<u32>" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain("type GetIdsResult = number[];");
    });

    it("should convert Soroban vec<symbol> to TypeScript string[]", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getTags",
            inputs: [],
            outputs: [{ name: "tags", type: "vec<symbol>" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain("type GetTagsResult = string[];");
    });

    it("should convert Soroban option<T> to TypeScript T | undefined", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getOptional",
            inputs: [],
            outputs: [{ name: "value", type: "option<u32>" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain(
        "type GetOptionalResult = number | undefined;",
      );
    });

    it("should convert Soroban map<K, V> to TypeScript Map<K, V>", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getMapping",
            inputs: [],
            outputs: [{ name: "mapping", type: "map<u32, u128>" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain(
        "type GetMappingResult = Map<number, bigint>;",
      );
    });

    it("should convert Soroban result<T, E> to TypeScript union", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getResult",
            inputs: [],
            outputs: [{ name: "result", type: "result<u32, string>" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain(
        "type GetResultResult = { ok: number } | { err: string };",
      );
    });

    it("should handle nested generics: vec<map<u32, u128>>", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getVecOfMaps",
            inputs: [],
            outputs: [{ name: "data", type: "vec<map<u32, u128>>" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain(
        "type GetVecOfMapsResult = Map<number, bigint>[];",
      );
    });

    it("should handle nested generics: map<u32, vec<u64>>", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getMapOfVecs",
            inputs: [],
            outputs: [{ name: "data", type: "map<u32, vec<u64>>" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain(
        "type GetMapOfVecsResult = Map<number, bigint[]>;",
      );
    });

    it("should handle nested generics: result<map<u32, u128>, string>", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getComplexResult",
            inputs: [],
            outputs: [{ name: "data", type: "result<map<u32, u128>, string>" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain(
        "type GetComplexResultResult = { ok: Map<number, bigint> } | { err: string };",
      );
    });

    it("should handle deeply nested generics: vec<result<map<u32, u64>, string>>", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getDeepNested",
            inputs: [],
            outputs: [
              {
                name: "data",
                type: "vec<result<map<u32, u64>, string>>",
              },
            ],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain(
        "type GetDeepNestedResult = { ok: Map<number, bigint> } | { err: string }[];",
      );
    });

    it("should handle option<vec<u32>>", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getOptionalVec",
            inputs: [],
            outputs: [{ name: "data", type: "option<vec<u32>>" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain(
        "type GetOptionalVecResult = number[] | undefined;",
      );
    });

    it("should handle option<map<string, u64>>", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getOptionalMap",
            inputs: [],
            outputs: [{ name: "data", type: "option<map<string, u64>>" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain(
        "type GetOptionalMapResult = Map<string, bigint> | undefined;",
      );
    });

    it("should handle result with complex nested ok type", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "getComplexOk",
            inputs: [],
            outputs: [
              {
                name: "data",
                type: "result<vec<map<u32, u64>>, u32>",
              },
            ],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain(
        "type GetComplexOkResult = { ok: Map<number, bigint>[] } | { err: number };",
      );
    });
  });

  describe("Function Binding Generation", () => {
    it("should generate client class with typed methods", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "transfer",
            inputs: [
              { name: "to", type: "address" },
              { name: "amount", type: "u128" },
            ],
            outputs: [{ name: "success", type: "bool" }],
          },
        ],
      };

      const bindings = generateBindings(spec, "Token");
      expect(bindings).toContain("export class TokenClient {");
      expect(bindings).toContain(
        "async transfer(args: TransferArgs): Promise<TransferResult>",
      );
      expect(bindings).toContain(
        "await this.contract.callFunction('transfer', callArgs)",
      );
    });

    it("should generate arguments interface", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "approve",
            inputs: [
              { name: "spender", type: "address", doc: "Account to approve" },
              { name: "amount", type: "u128", doc: "Amount to approve" },
            ],
            outputs: [],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain("export interface ApproveArgs");
      expect(bindings).toContain("spender: string;");
      expect(bindings).toContain("amount: bigint;");
      expect(bindings).toContain("// Account to approve");
    });

    it("should handle functions with no inputs", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "totalSupply",
            inputs: [],
            outputs: [{ name: "total", type: "u128" }],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain("async totalSupply():");
      expect(bindings).not.toContain("args: ");
    });

    it("should handle functions with no outputs", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "initialize",
            inputs: [{ name: "admin", type: "address" }],
            outputs: [],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain("Promise<void>");
    });
  });

  describe("Error Code Generation", () => {
    it("should generate error enum from spec", () => {
      const spec: ContractSpec = {
        functions: [],
        errorCodes: [
          { code: 1, name: "InsufficientBalance", doc: "Not enough tokens" },
          { code: 2, name: "InvalidRecipient", doc: "Invalid account" },
        ],
      };

      const bindings = generateBindings(spec, "Token");
      expect(bindings).toContain("export enum TokenErrors");
      expect(bindings).toContain("InsufficientBalance = 1");
      expect(bindings).toContain("InvalidRecipient = 2");
      expect(bindings).toContain("/** Not enough tokens */");
    });

    it("should not generate error enum if not in spec", () => {
      const spec: ContractSpec = {
        functions: [],
      };

      const bindings = generateBindings(spec, "Token");
      expect(bindings).not.toContain("enum TokenErrors");
    });
  });

  describe("XDR Type Hints", () => {
    it("should generate correct type hints for parameters", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "transfer",
            inputs: [
              { name: "to", type: "address" },
              { name: "amount", type: "u128" },
            ],
            outputs: [],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain('type: "address"');
      expect(bindings).toContain('type: "u128"');
    });

    it("should generate symbol type hints for symbol parameters", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "greet",
            inputs: [{ name: "recipient", type: "symbol" }],
            outputs: [],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain('type: "symbol"');
    });

    it("should generate vec type hint for vector parameters", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "processBatch",
            inputs: [{ name: "items", type: "vec<u32>" }],
            outputs: [],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain('type: "vec"');
    });

    it("should generate map type hint for map parameters", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "setMapping",
            inputs: [{ name: "data", type: "map<u32, u128>" }],
            outputs: [],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain('type: "map"');
    });
  });

  describe("Documentation", () => {
    it("should include function documentation in generated code", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "transfer",
            doc: "Transfer tokens from caller to recipient",
            inputs: [],
            outputs: [],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain("Transfer tokens from caller to recipient");
    });

    it("should include parameter documentation", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "approve",
            inputs: [
              { name: "amount", type: "u128", doc: "Amount in smallest units" },
            ],
            outputs: [],
          },
        ],
      };

      const bindings = generateBindings(spec);
      expect(bindings).toContain("// Amount in smallest units");
    });

    it("should include generated timestamp in header", () => {
      const spec: ContractSpec = { functions: [] };
      const bindings = generateBindings(spec);
      expect(bindings).toContain("Generated:");
      expect(bindings).toMatch(/\d{4}-\d{2}-\d{2}/);
    });
  });

  describe("Contract Name Handling", () => {
    it("should use custom contract name in class", () => {
      const spec: ContractSpec = { functions: [] };
      const bindings = generateBindings(spec, "MyToken");
      expect(bindings).toContain("export class MyTokenClient");
    });

    it("should capitalize first letter of inferred name", () => {
      const spec: ContractSpec = { functions: [] };
      const bindings = generateBindings(spec, "testContract");
      expect(bindings).toContain("export class TestContractClient");
    });
  });

  describe("Doc Escaping & Identifier Validation (#1375)", () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it("escapes comment terminators and normalizes newlines in doc strings", () => {
      expect(
        sanitizeDocString("line1 */\r\nline2 **/\rline3\u2028line4\u2029end"),
      ).toBe("line1 *\\/\nline2 **\\/\nline3\nline4\nend");
    });

    it("renames reserved words with a suffix and preserves valid identifiers", () => {
      expect(sanitizeIdentifier("transfer", "function")).toBe("transfer");
      expect(sanitizeIdentifier("from", "field")).toBe("from");
      expect(sanitizeIdentifier("default", "function")).toBe("default_");
      expect(sanitizeIdentifier("class", "field")).toBe("class_");
      expect(sanitizeIdentifier("constructor", "function")).toBe(
        "constructor_",
      );
      expect(sanitizeIdentifier("return", "field")).toBe("return_");
    });

    it("avoids collisions when renaming reserved words alongside suffixed names", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "default",
            inputs: [
              { name: "class", type: "string" },
              { name: "class_", type: "string" },
            ],
            outputs: [],
          },
          {
            name: "default_",
            inputs: [],
            outputs: [],
          },
        ],
      };

      const bindings = generateBindings(spec, "Safe");
      expect(bindings).toContain("async default_2(args: Default_2Args)");
      expect(bindings).toContain("async default_(): Promise<void>");
      expect(bindings).toContain(
        "this.contract.callFunction('default', callArgs)",
      );
      expect(bindings).toContain(
        "this.contract.callFunction('default_', callArgs)",
      );
      expect(bindings).toContain("class_2: string;");
      expect(bindings).toContain("class_: string;");
      expect(bindings).toContain("value: args.class_2");
      expect(bindings).toContain("value: args.class_");
    });

    it.each([
      ["empty string", ""],
      ["whitespace only", "   "],
      ["leading digit", "123abc"],
      ["digits only", "42"],
      ["hyphenated", "foo-bar"],
      ["space separated", "foo bar"],
      ["code injection", "foo() { process.exit(1); }"],
      ["semicolon injection", "x; eval('bad')"],
      ["newline injection", "foo\nbar"],
    ])(
      "fails with a clear message on unsanitizable function name (%s)",
      (_label, badName) => {
        const spec: ContractSpec = {
          functions: [{ name: badName, inputs: [], outputs: [] }],
        };

        expect(() => generateBindings(spec, "Vault")).toThrow(
          /Invalid function name .* cannot be sanitized/,
        );
      },
    );

    it("fails with a clear message on unsanitizable field name", () => {
      const spec: ContractSpec = {
        functions: [
          {
            name: "transfer",
            inputs: [{ name: "to; evil()", type: "address" }],
            outputs: [],
          },
        ],
      };

      expect(() => generateBindings(spec, "Vault")).toThrow(
        /Invalid field name .* cannot be sanitized/,
      );
    });

    it("fails with a clear message on unsanitizable error code name or non-finite code", () => {
      expect(() =>
        generateBindings(
          {
            functions: [],
            errorCodes: [{ code: 1, name: "bad name!" }],
          },
          "Vault",
        ),
      ).toThrow(/Invalid error name .* cannot be sanitized/);

      expect(() =>
        generateBindings(
          {
            functions: [],
            errorCodes: [{ code: Number.NaN, name: "BadCode" }],
          },
          "Vault",
        ),
      ).toThrow(/Invalid error code/);
    });

    it("fails with a clear message on unsanitizable contract name", () => {
      expect(() =>
        generateBindings({ functions: [] }, "Vault; process.exit(1)"),
      ).toThrow(/Invalid contract name .* cannot be sanitized/);
    });

    it("matches snapshot for adversarial spec with comment terminators, newlines and reserved words", () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

      const adversarialSpec: ContractSpec = {
        errorCodes: [
          {
            code: 1,
            name: "import",
            doc: "Closes comment */\r\nexport const pwned = true;",
          },
          {
            code: 2,
            name: "ValidError",
            doc: "Contains */ inline terminator",
          },
        ],
        functions: [
          {
            name: "default",
            doc: "Inject attempt */\r\nconsole.log('pwned');\r/* still doc\u2028next line",
            inputs: [
              {
                name: "class",
                type: "address",
                doc: "Breaks // line\nmalicious: any; */",
              },
              {
                name: "return",
                type: "u128",
                doc: "Amount\r\nin stroops",
              },
            ],
            outputs: [{ name: "ok", type: "bool" }],
          },
          {
            name: "constructor",
            doc: "Reserved class method name **/",
            inputs: [{ name: "delete", type: "string" }],
            outputs: [],
          },
        ],
      };

      const bindings = generateBindings(adversarialSpec, "Adversarial");

      expect(bindings).not.toContain("*/\nconsole.log");
      expect(bindings).not.toContain("\r");
      expect(bindings).toContain("async default_(args: Default_Args)");
      expect(bindings).toContain(
        "this.contract.callFunction('default', callArgs)",
      );
      expect(bindings).toContain("async constructor_(args: Constructor_Args)");
      expect(bindings).toContain(
        "this.contract.callFunction('constructor', callArgs)",
      );
      expect(bindings).toMatchSnapshot();
    });

    it("matches snapshot for adversarial spec with multi-output and reserved word collisions", () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

      const adversarialSpec: ContractSpec = {
        functions: [
          {
            name: "switch",
            doc: "Multi-line doc\nwith */ terminator\n\nand blank line",
            inputs: [
              { name: "in", type: "u32" },
              { name: "in_", type: "u32" },
              { name: "new", type: "symbol" },
            ],
            outputs: [
              { name: "first", type: "u64" },
              { name: "second", type: "string" },
            ],
          },
        ],
      };

      const bindings = generateBindings(adversarialSpec, "CollisionCheck");
      expect(bindings).toMatchSnapshot();
    });
  });

  describe("inferContractName & Contract Name Resolution (#1376)", () => {
    it.each([
      ["contracts/hello_world/spec.json", "HelloWorld"],
      ["/home/user/project/contracts/hello_world/spec.json", "HelloWorld"],
      ["/abs/path/my_multi_word_contract/spec.json", "MyMultiWordContract"],
      ["contracts/counter/spec.json", "Counter"],
      ["contracts/hello_world/custom_abi.json", "HelloWorld"],
    ])("infers PascalCase name from POSIX path %s -> %s", (input, expected) => {
      expect(inferContractName(input)).toBe(expected);
    });

    it.each([
      ["C:\\Users\\dev\\contracts\\hello_world\\spec.json", "HelloWorld"],
      ["C:\\contracts\\token_v2\\spec.json", "TokenV2"],
      ["contracts\\counter_2\\spec.json", "Counter2"],
      ["\\\\server\\share\\escrow_vault\\spec.json", "EscrowVault"],
      ["C:\\workspace/contracts\\pool_v3/spec.json", "PoolV3"],
    ])(
      "infers PascalCase name from Windows and mixed paths %s -> %s",
      (input, expected) => {
        expect(inferContractName(input)).toBe(expected);
      },
    );

    it.each([
      ["contracts/erc20_token/spec.json", "Erc20Token"],
      ["contracts/v2_vault/spec.json", "V2Vault"],
      ["contracts/hello_2_world/spec.json", "Hello2World"],
      ["contracts/token2026/spec.json", "Token2026"],
      ["contracts/123_my_contract/spec.json", "MyContract"],
      ["contracts/42token/spec.json", "Token"],
      ["contracts/___hello_world/spec.json", "HelloWorld"],
      ["contracts/---dex-swap-2/spec.json", "DexSwap2"],
    ])(
      "preserves digits and strips invalid leading characters for %s -> %s",
      (input, expected) => {
        expect(inferContractName(input)).toBe(expected);
      },
    );

    it.each([
      "",
      "spec.json",
      "/spec.json",
      "C:\\spec.json",
      "contracts/12345/spec.json",
      "contracts/___/spec.json",
    ])(
      "falls back to Contract when parent directory cannot produce a name (%s)",
      (input) => {
        expect(inferContractName(input)).toBe("Contract");
      },
    );

    it("keeps explicit contract name taking precedence over inferred path", () => {
      expect(
        resolveContractName("contracts/hello_world/spec.json", "CustomName"),
      ).toBe("CustomName");
      expect(
        resolveContractName(
          "C:\\contracts\\token_v2\\spec.json",
          "ExplicitToken",
        ),
      ).toBe("ExplicitToken");
      expect(
        resolveContractName("contracts/hello_world/spec.json", "   "),
      ).toBe("HelloWorld");
      expect(resolveContractName("contracts/hello_world/spec.json")).toBe(
        "HelloWorld",
      );
    });

    it("parses --name and --output CLI arguments", () => {
      const parsed = parseArgs([
        "contracts/hello_world/spec.json",
        "--output",
        "src/lib/bindings/Custom.ts",
        "--name",
        "ExplicitContract",
      ]);

      expect(parsed.contractName).toBe("ExplicitContract");
      expect(parsed.outputPath).toMatch(
        /src[\\/]lib[\\/]bindings[\\/]Custom\.ts$/,
      );
    });
  });
});
