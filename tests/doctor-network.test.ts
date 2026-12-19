import { jest } from "@jest/globals";
import {
  runDoctor,
  setCommandRunnerForTest,
  setFreeMemoryProviderForTest,
  type CommandRunner,
} from "../src/lib/doctor.js";

const HEALTHY: Record<string, { ok: boolean; out: string }> = {
  "node --version": { ok: true, out: "v20.10.0" },
  "npm --version": { ok: true, out: "10.2.3" },
  "yarn --version": { ok: true, out: "1.22.19" },
  "pnpm --version": { ok: true, out: "8.10.0" },
  "git --version": { ok: true, out: "git version 2.42.0" },
  "rustc --version": { ok: true, out: "rustc 1.73.0" },
  "stellar --version": { ok: true, out: "stellar-cli 20.0.0" },
  "rustup target list --installed": {
    ok: true,
    out: "wasm32-unknown-unknown\nx86_64-apple-darwin",
  },
};

function healthyRunner(): CommandRunner {
  return async (cmd: string) =>
    HEALTHY[cmd] ?? { ok: false, out: "command not found" };
}

async function runJsonDoctor(): Promise<any> {
  const spy = jest.spyOn(console, "log").mockImplementation(() => {});
  try {
    await runDoctor({
      json: true,
      horizonUrl: "https://horizon-testnet.stellar.org",
      sorobanUrl: "https://soroban-testnet.stellar.org",
    });
    const raw = spy.mock.calls.find(
      (c) => typeof c[0] === "string" && c[0].trimStart().startsWith("{"),
    );
    if (!raw) throw new Error("doctor --json produced no JSON output");
    return JSON.parse(raw[0] as string);
  } finally {
    spy.mockRestore();
  }
}

describe("doctor network checks", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    setCommandRunnerForTest(healthyRunner());
    setFreeMemoryProviderForTest(() => 4_000_000_000);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    setCommandRunnerForTest(undefined);
    setFreeMemoryProviderForTest(undefined);
  });

  it("marks Soroban healthy when getHealth returns healthy", async () => {
    global.fetch = jest.fn().mockImplementation(async (_url, init) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        expect(body.method).toBe("getHealth");
        return {
          ok: true,
          status: 200,
          json: async () => ({ result: { status: "healthy" } }),
        };
      }
      return { ok: true, status: 200 };
    }) as unknown as typeof fetch;

    const output = await runJsonDoctor();
    const soroban = output.checks.find((c: any) => c.id === "soroban");
    expect(soroban.ok).toBe(true);
  });

  it("reports the JSON-RPC error message when getHealth fails", async () => {
    global.fetch = jest.fn().mockImplementation(async (_url, init) => {
      if (init?.method === "POST") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ error: { message: "method not found" } }),
        };
      }
      return { ok: true, status: 200 };
    }) as unknown as typeof fetch;

    const output = await runJsonDoctor();
    const soroban = output.checks.find((c: any) => c.id === "soroban");
    expect(soroban.ok).toBe(false);
    expect(soroban.detail).toBe("method not found");
  });

  it("fails Soroban when HTTP 200 is not healthy", async () => {
    global.fetch = jest.fn().mockImplementation(async (_url, init) => {
      if (init?.method === "POST") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ result: { status: "unhealthy" } }),
        };
      }
      return { ok: true, status: 200 };
    }) as unknown as typeof fetch;

    const output = await runJsonDoctor();
    const soroban = output.checks.find((c: any) => c.id === "soroban");
    expect(soroban.ok).toBe(false);
  });

  it("succeeds when Horizon HEAD returns 200", async () => {
    global.fetch = jest.fn().mockImplementation(async (_url, init) => {
      if (init?.method === "POST") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ result: { status: "healthy" } }),
        };
      }
      expect(init?.method).toBe("HEAD");
      return { ok: true, status: 200 };
    }) as unknown as typeof fetch;

    const output = await runJsonDoctor();
    const horizon = output.checks.find((c: any) => c.id === "horizon");
    expect(horizon.ok).toBe(true);
    expect(horizon.detail).toContain("HEAD");
  });

  it("falls back to GET when Horizon HEAD returns 405", async () => {
    global.fetch = jest.fn().mockImplementation(async (_url, init) => {
      if (init?.method === "POST") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ result: { status: "healthy" } }),
        };
      }
      if (init?.method === "HEAD") return { ok: false, status: 405 };
      if (init?.method === "GET") return { ok: true, status: 200 };
      return { ok: false, status: 500 };
    }) as unknown as typeof fetch;

    const output = await runJsonDoctor();
    const horizon = output.checks.find((c: any) => c.id === "horizon");
    expect(horizon.ok).toBe(true);
    expect(horizon.detail).toContain("GET");
  });

  it("fails Horizon on timeout", async () => {
    global.fetch = jest.fn().mockImplementation(async (_url, init) => {
      if (init?.method === "POST") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ result: { status: "healthy" } }),
        };
      }
      const err = new Error("The operation was aborted");
      err.name = "AbortError";
      throw err;
    }) as unknown as typeof fetch;

    const output = await runJsonDoctor();
    const horizon = output.checks.find((c: any) => c.id === "horizon");
    expect(horizon.ok).toBe(false);
    expect(horizon.detail).toMatch(/Unreachable/);
  });
});
