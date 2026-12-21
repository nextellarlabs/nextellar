/**
 * TypeScript stellar-wallet-kit network construction, passphrase forwarding,
 * and safe SSR stub (#1411).
 */
import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  afterAll,
} from "@jest/globals";
import fs from "fs-extra";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEMPLATES = path.resolve(__dirname, "../src/templates");
const GENERATED = path.join(__dirname, "__generated_ts_kit__");

type KitConfig = { network: string; modules: unknown[] };
const constructed: KitConfig[] = [];
const signTxCalls: Array<{ network: string; xdr: string; opts: unknown }> = [];
const signAuthCalls: Array<{
  network: string;
  authEntry: string;
  opts: unknown;
}> = [];

await jest.unstable_mockModule("@creit.tech/stellar-wallets-kit", () => {
  class StellarWalletsKit {
    config: KitConfig;
    constructor(config: KitConfig) {
      this.config = config;
      constructed.push(config);
    }
    async signTransaction(xdr: string, opts: unknown) {
      signTxCalls.push({ network: this.config.network, xdr, opts });
      return { signedTxXdr: `signed-tx-${this.config.network}` };
    }
    async signAuthEntry(authEntry: string, opts: unknown) {
      signAuthCalls.push({ network: this.config.network, authEntry, opts });
      return { signedAuthEntry: `signed-auth-${this.config.network}` };
    }
  }
  class Module {}
  return {
    StellarWalletsKit,
    FREIGHTER_ID: "freighter",
    FreighterModule: Module,
    AlbedoModule: Module,
    LobstrModule: Module,
    xBullModule: Module,
    HanaModule: Module,
    WalletNetwork: {
      PUBLIC: "Public Global Stellar Network ; September 2015",
      TESTNET: "Test SDF Network ; September 2015",
    },
  };
});

const PUBLIC = "Public Global Stellar Network ; September 2015";
const TESTNET = "Test SDF Network ; September 2015";

type TsKitModule = {
  kit: (network?: string) => Record<string, (...args: unknown[]) => unknown>;
  getKit: (network?: string) => Record<string, (...args: unknown[]) => unknown>;
  getKitNetwork: () => string | null;
  signTransaction: (args: {
    unsignedTransaction: string;
    address: string;
    network?: string;
    networkPassphrase?: string;
  }) => Promise<string>;
  signAuthEntry: (args: {
    authEntry: string;
    address: string;
    network?: string;
    networkPassphrase?: string;
  }) => Promise<string>;
};

let counter = 0;
async function loadDefaultKit(
  scaffoldNetwork: "TESTNET" | "PUBLIC" = "TESTNET",
): Promise<TsKitModule> {
  const source = await fs.readFile(
    path.join(TEMPLATES, "default/src/lib/stellar-wallet-kit.ts"),
    "utf8",
  );
  // Rewrite relative imports so the rendered copy inside tests/__generated_ts_kit__
  // resolves the real template wallet modules.
  const walletsDir = path
    .join(TEMPLATES, "default/src/lib/wallets")
    .replace(/\\/g, "/");
  const rendered = source
    .replace("{{WALLETS}}", JSON.stringify(["freighter", "albedo"]))
    .split("{{NETWORK}}")
    .join(scaffoldNetwork)
    .replace("./wallets/ledger-module", `${walletsDir}/ledger-module`)
    .replace(
      "./wallets/walletconnect-module",
      `${walletsDir}/walletconnect-module`,
    );
  const file = path.join(
    GENERATED,
    `default-stellar-wallet-kit-${counter++}.ts`,
  );
  await fs.outputFile(file, rendered);
  constructed.length = 0;
  signTxCalls.length = 0;
  signAuthCalls.length = 0;
  return (await import(file)) as TsKitModule;
}

afterAll(async () => {
  await fs.remove(GENERATED);
});

describe("default stellar-wallet-kit network, passphrase & SSR handling (#1411)", () => {
  beforeEach(() => {
    (globalThis as Record<string, unknown>).window = {};
  });

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).window;
  });

  it("constructs the kit with the requested network and rebuilds when network changes", async () => {
    const mod = await loadDefaultKit("TESTNET");

    const testnetKit = mod.kit(TESTNET);
    expect(constructed).toHaveLength(1);
    expect(constructed[0].network).toBe(TESTNET);
    expect(mod.getKitNetwork()).toBe(TESTNET);

    // Same network or omitted reuses the active instance.
    expect(mod.kit(TESTNET)).toBe(testnetKit);
    expect(mod.kit()).toBe(testnetKit);
    expect(constructed).toHaveLength(1);

    // Switching network rebuilds the kit for the new target network.
    const mainnetKit = mod.kit(PUBLIC);
    expect(mainnetKit).not.toBe(testnetKit);
    expect(constructed.map((c) => c.network)).toEqual([TESTNET, PUBLIC]);
    expect(mod.getKitNetwork()).toBe(PUBLIC);
  });

  it("defaults to the scaffold network placeholder when no network is passed", async () => {
    const pubMod = await loadDefaultKit("PUBLIC");
    pubMod.kit();
    expect(constructed[0].network).toBe(PUBLIC);
    expect(pubMod.getKitNetwork()).toBe(PUBLIC);
  });

  it("passes networkPassphrase in signTransaction and re-points the kit on network switch", async () => {
    const mod = await loadDefaultKit("TESTNET");
    mod.kit(TESTNET);

    const signed = await mod.signTransaction({
      unsignedTransaction: "AAAA",
      address: "GADDR",
      network: PUBLIC,
      networkPassphrase: PUBLIC,
    });

    expect(signed).toBe(`signed-tx-${PUBLIC}`);
    expect(constructed.map((c) => c.network)).toEqual([TESTNET, PUBLIC]);
    expect(signTxCalls).toHaveLength(1);
    expect(signTxCalls[0]).toEqual({
      network: PUBLIC,
      xdr: "AAAA",
      opts: { address: "GADDR", networkPassphrase: PUBLIC },
    });
  });

  it("passes the active kit networkPassphrase when signTransaction omits explicit networkPassphrase", async () => {
    const mod = await loadDefaultKit("TESTNET");
    mod.kit(PUBLIC);

    await mod.signTransaction({
      unsignedTransaction: "BBBB",
      address: "GADDR",
    });

    expect(signTxCalls).toHaveLength(1);
    expect(signTxCalls[0].opts).toEqual({
      address: "GADDR",
      networkPassphrase: PUBLIC,
    });
  });

  it("passes networkPassphrase in signAuthEntry and rebuilds kit when network changes", async () => {
    const mod = await loadDefaultKit("TESTNET");
    mod.kit(TESTNET);

    const signedAuth = await mod.signAuthEntry({
      authEntry: "AUTH_XDR",
      address: "GADDR",
      network: PUBLIC,
      networkPassphrase: PUBLIC,
    });

    expect(signedAuth).toBe(`signed-auth-${PUBLIC}`);
    expect(constructed.map((c) => c.network)).toEqual([TESTNET, PUBLIC]);
    expect(signAuthCalls).toHaveLength(1);
    expect(signAuthCalls[0]).toEqual({
      network: PUBLIC,
      authEntry: "AUTH_XDR",
      opts: { address: "GADDR", networkPassphrase: PUBLIC },
    });
  });

  it("returns a safe SSR stub when window is undefined that throws a clear error when used", async () => {
    const mod = await loadDefaultKit("TESTNET");
    delete (globalThis as Record<string, unknown>).window;

    const stub = mod.getKit(TESTNET);
    expect(stub).toBeDefined();
    expect(constructed).toHaveLength(0);
    expect(() => stub.openModal({})).toThrow(/browser environment.*SSR/i);
    expect(() => stub.disconnect()).toThrow(
      /Cannot invoke "disconnect" during SSR/i,
    );
    await expect(
      mod.signTransaction({
        unsignedTransaction: "AAAA",
        address: "GADDR",
        networkPassphrase: TESTNET,
      }),
    ).rejects.toThrow(/browser environment.*SSR/i);
    await expect(
      mod.signAuthEntry({
        authEntry: "AUTH_XDR",
        address: "GADDR",
        networkPassphrase: TESTNET,
      }),
    ).rejects.toThrow(/browser environment.*SSR/i);
  });
});
