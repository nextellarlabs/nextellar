import { jest } from "@jest/globals";
import defaultConfig from "../src/templates/default/next.config.js";
import minimal from "../src/templates/minimal/next.config.js";
import defi from "../src/templates/defi/next.config.js";

type Config = {
  headers(): Promise<
    Array<{ source: string; headers: Array<{ key: string; value: string }> }>
  >;
};

// Jest loads .js under the JS templates' package.json as CommonJS.
const jsConfig = (name: string) =>
  jest.requireActual<{ default: Config }>(
    `../src/templates/${name}/next.config.js`,
  ).default;

const configs = [
  ["default", defaultConfig],
  ["minimal", minimal],
  ["defi", defi],
  ["js-template", jsConfig("js-template")],
  ["js-minimal", jsConfig("js-minimal")],
  ["js-defi", jsConfig("js-defi")],
] as const;

describe.each(configs)("%s CSP", (_, config) => {
  const env = process.env;
  beforeEach(() => {
    process.env = { ...env };
    delete process.env.CSP_ANCHOR_ORIGINS;
    delete process.env.CSP_NETWORK_ORIGINS;
    delete process.env.NEXT_PUBLIC_HORIZON_URL;
    delete process.env.NEXT_PUBLIC_SOROBAN_URL;
  });
  afterEach(() => {
    process.env = env;
  });

  async function directives() {
    const rules = await (config as Config).headers();
    const headers = rules.find((rule) => rule.source === "/:path*")!.headers;
    const policy = headers.find(
      (h) => h.key === "Content-Security-Policy",
    )!.value;
    return Object.fromEntries(
      policy.split("; ").map((rule) => {
        const [name, ...sources] = rule.split(" ");
        return [name, sources];
      }),
    );
  }

  test("keeps iframe and connection defaults without an allowlist", async () => {
    const policy = await directives();
    expect(policy["frame-src"]).toEqual(["'self'", "https://connect.ledger.com"]);
    expect(policy["frame-ancestors"]).toEqual(["'none'"]);
    expect(policy["default-src"]).toEqual(["'self'"]);
    expect(policy["connect-src"]).toEqual(
      expect.arrayContaining([
        "https://horizon.stellar.org",
        "https://soroban-testnet.stellar.org",
        "wss://relay.walletconnect.com",
        "chrome-extension:",
      ]),
    );
  });

  test("allows anchor discovery and SEP-24 frames, with network endpoints only in connect-src", async () => {
    process.env.CSP_ANCHOR_ORIGINS =
      " https://ANCHOR.test:443,https://anchor.test/, https://kyc.test:8443 ";
    process.env.NEXT_PUBLIC_HORIZON_URL = "https://horizon.test/api";
    process.env.NEXT_PUBLIC_SOROBAN_URL = "https://rpc.test/?key=private";
    process.env.CSP_NETWORK_ORIGINS =
      "http://localhost:8000, https://custom.test";
    const policy = await directives();
    const anchors = ["https://anchor.test", "https://kyc.test:8443"];
    expect(policy["frame-src"]).toEqual(["'self'", "https://connect.ledger.com", ...anchors]);
    const sources = policy["connect-src"];
    expect(sources).toEqual(
      expect.arrayContaining([
        ...anchors,
        "https://horizon.test",
        "https://rpc.test",
        "http://localhost:8000",
        "https://custom.test",
      ]),
    );
    expect(new Set(sources).size).toBe(sources.length);
    expect(JSON.stringify(policy)).not.toContain("private");
  });

  test("ignores invalid sources and directive injection", async () => {
    const baseline = await directives();
    const invalid =
      "*,https://*.test,not-a-url,,javascript:alert(1),https://user:pass@host.test,https://a.test; script-src *,https://b.test:bad";
    process.env.CSP_ANCHOR_ORIGINS = invalid;
    process.env.CSP_NETWORK_ORIGINS = invalid;
    expect(await directives()).toEqual(baseline);
  });
});
