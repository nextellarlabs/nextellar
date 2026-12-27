import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs-extra";
import { jest } from "@jest/globals";
import {
  normalizeWalletAdapterName,
  registerWalletAdapterInKit,
  runAddWalletAdapter,
  validateWalletAdapterName,
} from "../src/lib/add-wallet-adapter.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KIT_TEMPLATE = path.resolve(
  __dirname,
  "../src/templates/default/src/lib/stellar-wallet-kit.ts",
);

describe("add wallet-adapter", () => {
  let tmpDir: string;
  let kitPath: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "nextellar-add-wallet-"));
    kitPath = path.join(tmpDir, "src/lib/stellar-wallet-kit.ts");
    jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.remove(tmpDir);
  });

  async function initProject() {
    await fs.writeJson(path.join(tmpDir, "package.json"), { name: "app" });
    const kit = (await fs.readFile(KIT_TEMPLATE, "utf8"))
      .replace("{{WALLETS}}", JSON.stringify(["freighter", "ledger"]))
      .replace("{{NETWORK}}", "TESTNET");
    await fs.ensureDir(path.dirname(kitPath));
    await fs.writeFile(kitPath, kit, "utf8");
  }

  const moduleFile = () =>
    path.join(tmpDir, "src/lib/wallets/my-wallet-module.ts");
  const testFile = () =>
    path.join(tmpDir, "src/__tests__/my-wallet-module.test.ts");
  const count = (haystack: string, needle: string) =>
    haystack.split(needle).length - 1;

  describe("name validation", () => {
    it("normalizes to kebab-case", () => {
      expect(normalizeWalletAdapterName("MyWallet")).toBe("my-wallet");
      expect(normalizeWalletAdapterName("my_wallet")).toBe("my-wallet");
      expect(normalizeWalletAdapterName("  My Wallet ")).toBe("my-wallet");
    });

    it("accepts valid names", () => {
      expect(validateWalletAdapterName("my-wallet")).toBeNull();
      expect(validateWalletAdapterName("MyWallet")).toBeNull();
      expect(validateWalletAdapterName("wallet2")).toBeNull();
    });

    it.each([
      ["", /required/i],
      ["   ", /required/i],
      ["1wallet", /letters, digits and hyphens/],
      ["my/wallet", /letters, digits and hyphens/],
      ["../evil", /letters, digits and hyphens/],
      ["my--wallet", /letters, digits and hyphens/],
      ["my-wallet-", /letters, digits and hyphens/],
      ["wal$let", /letters, digits and hyphens/],
      ["a".repeat(41), /at most 40/],
      ["freighter", /reserved/],
      ["Ledger", /reserved/],
      ["WalletConnect", /reserved/],
      ["index", /reserved/],
    ])("rejects %j", (input, message) => {
      expect(validateWalletAdapterName(input)).toMatch(message);
    });

    it("fails before touching disk on a bad name", async () => {
      await initProject();
      const before = await fs.readFile(kitPath, "utf8");
      const result = await runAddWalletAdapter("freighter", { cwd: tmpDir });
      expect(result.success).toBe(false);
      expect(result.message).toMatch(/reserved/);
      expect(await fs.readFile(kitPath, "utf8")).toBe(before);
      expect(await fs.pathExists(path.join(tmpDir, "src/lib/wallets"))).toBe(
        false,
      );
    });
  });

  describe("generation and registration", () => {
    it("creates the module and test stub and registers it in the kit", async () => {
      await initProject();
      const result = await runAddWalletAdapter("MyWallet", { cwd: tmpDir });

      expect(result).toMatchObject({
        success: true,
        name: "my-wallet",
        walletId: "my_wallet",
        filesCreated: [
          "src/lib/wallets/my-wallet-module.ts",
          "src/__tests__/my-wallet-module.test.ts",
        ],
        filesUpdated: ["src/lib/stellar-wallet-kit.ts"],
      });

      const mod = await fs.readFile(moduleFile(), "utf8");
      expect(mod).toContain(
        "export class MyWalletModule implements ModuleInterface",
      );
      expect(mod).toContain("export const MY_WALLET_ID = 'my_wallet';");
      const stub = await fs.readFile(testFile(), "utf8");
      expect(stub).toContain("from '../lib/wallets/my-wallet-module'");

      const kit = await fs.readFile(kitPath, "utf8");
      expect(kit).toContain(
        'import { MyWalletModule } from "./wallets/my-wallet-module";',
      );
      expect(kit).toContain('["freighter", "ledger", "my_wallet"]');
      expect(kit).toContain(
        'if (walletList.includes("my_wallet")) modules.push(new MyWalletModule());',
      );
      // existing registrations are untouched
      expect(kit).toContain("new LedgerWalletModule(");
      expect(kit).toContain("createWalletConnectModule(");
      // module is registered before the kit is built
      expect(kit.indexOf("new MyWalletModule()")).toBeLessThan(
        kit.indexOf("kitInstance = new StellarWalletsKit("),
      );
    });

    it("does not duplicate registration when forced a second time", async () => {
      await initProject();
      await runAddWalletAdapter("my-wallet", { cwd: tmpDir });
      const afterFirst = await fs.readFile(kitPath, "utf8");

      const second = await runAddWalletAdapter("my-wallet", {
        cwd: tmpDir,
        force: true,
      });
      expect(second.success).toBe(true);
      expect(second.filesUpdated).toEqual([]);
      const kit = await fs.readFile(kitPath, "utf8");
      expect(kit).toBe(afterFirst);
      expect(count(kit, "./wallets/my-wallet-module")).toBe(1);
      expect(count(kit, "new MyWalletModule(")).toBe(1);
      expect(count(kit, '"my_wallet"')).toBe(2); // list entry + includes()
    });

    it("registers a second adapter alongside the first", async () => {
      await initProject();
      await runAddWalletAdapter("my-wallet", { cwd: tmpDir });
      await runAddWalletAdapter("other", { cwd: tmpDir });
      const kit = await fs.readFile(kitPath, "utf8");
      expect(kit).toContain('["freighter", "ledger", "my_wallet", "other"]');
      expect(count(kit, "new MyWalletModule(")).toBe(1);
      expect(count(kit, "new OtherWalletModule(")).toBe(1);
    });

    it("--dry-run writes nothing", async () => {
      await initProject();
      const before = await fs.readFile(kitPath, "utf8");
      const result = await runAddWalletAdapter("my-wallet", {
        cwd: tmpDir,
        dryRun: true,
      });
      expect(result.success).toBe(true);
      expect(await fs.pathExists(moduleFile())).toBe(false);
      expect(await fs.pathExists(testFile())).toBe(false);
      expect(await fs.readFile(kitPath, "utf8")).toBe(before);
    });

    it("fails without writing anything when the kit cannot be patched", async () => {
      await initProject();
      await fs.writeFile(
        kitPath,
        'import x from "y";\nexport const a = 1;\n',
        "utf8",
      );
      const result = await runAddWalletAdapter("my-wallet", { cwd: tmpDir });
      expect(result.success).toBe(false);
      expect(result.message).toMatch(/INJECTED_WALLETS/);
      expect(await fs.pathExists(moduleFile())).toBe(false);
    });

    it("requires a project with the wallet kit", async () => {
      expect(
        (await runAddWalletAdapter("my-wallet", { cwd: tmpDir })).message,
      ).toMatch(/package\.json/);
      await fs.writeJson(path.join(tmpDir, "package.json"), { name: "app" });
      expect(
        (await runAddWalletAdapter("my-wallet", { cwd: tmpDir })).message,
      ).toMatch(/stellar-wallet-kit\.ts/);
      await fs.ensureDir(path.join(tmpDir, "src/lib"));
      await fs.writeFile(
        path.join(tmpDir, "src/lib/stellar-wallet-kit.js"),
        "",
        "utf8",
      );
      expect(
        (await runAddWalletAdapter("my-wallet", { cwd: tmpDir })).message,
      ).toMatch(/TypeScript projects only/);
    });
  });

  describe("overwrite behaviour", () => {
    it("refuses to overwrite existing files without --force", async () => {
      await initProject();
      await fs.ensureDir(path.dirname(moduleFile()));
      await fs.writeFile(moduleFile(), "// mine", "utf8");
      const kitBefore = await fs.readFile(kitPath, "utf8");

      const result = await runAddWalletAdapter("my-wallet", { cwd: tmpDir });
      expect(result.success).toBe(false);
      expect(result.message).toMatch(/my-wallet-module\.ts already exists/);
      expect(result.message).toMatch(/--force/);
      expect(await fs.readFile(moduleFile(), "utf8")).toBe("// mine");
      expect(await fs.pathExists(testFile())).toBe(false);
      expect(await fs.readFile(kitPath, "utf8")).toBe(kitBefore);
    });

    it("overwrites both files with --force and still registers once", async () => {
      await initProject();
      await fs.ensureDir(path.dirname(moduleFile()));
      await fs.ensureDir(path.dirname(testFile()));
      await fs.writeFile(moduleFile(), "// mine", "utf8");
      await fs.writeFile(testFile(), "// mine", "utf8");

      const result = await runAddWalletAdapter("my-wallet", {
        cwd: tmpDir,
        force: true,
      });
      expect(result.success).toBe(true);
      expect(await fs.readFile(moduleFile(), "utf8")).toContain(
        "MyWalletModule",
      );
      expect(await fs.readFile(testFile(), "utf8")).toContain("describe(");
      const kit = await fs.readFile(kitPath, "utf8");
      expect(count(kit, "new MyWalletModule(")).toBe(1);
    });
  });

  describe("registerWalletAdapterInKit", () => {
    it("returns null content when already fully registered", async () => {
      await initProject();
      const first = registerWalletAdapterInKit(
        await fs.readFile(kitPath, "utf8"),
        "x-wallet",
      );
      expect(first.content).not.toBeNull();
      expect(
        registerWalletAdapterInKit(first.content!, "x-wallet").content,
      ).toBeNull();
    });
  });
});
