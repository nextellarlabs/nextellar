import { jest } from "@jest/globals";
import fs from "fs-extra";
import os from "os";
import path from "path";

// telemetry.ts resolves its config path through NEXTELLAR_HOME_OVERRIDE
// lazily (see src/lib/nextellar-home.ts), so tests can redirect it to an
// isolated temp dir without mocking the "os" module at all, and never touch
// the real ~/.nextellar/config.json.
const realHome = os.homedir();
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "nextellar-telemetry-"));
process.env.NEXTELLAR_HOME_OVERRIDE = tmpHome;

const mockFetch = jest.fn();

const {
  isTelemetryDisabledByEnv,
  isTruthyEnvFlag,
  readTelemetryConfig,
  setTelemetryEnabled,
  getTelemetryStatus,
  maybeShowTelemetryNotice,
  trackScaffoldEvent,
  flushTelemetry,
  getTelemetryConfigPath,
  resetTelemetryEndpointWarning,
  ALLOWED_PROPERTY_KEYS,
} = await import("../src/lib/telemetry");
const { setVerbose } = await import("../src/lib/verbose");

const baseProperties = {
  template: "default" as const,
  language: "typescript" as const,
  network: "testnet" as const,
  wallets: ["freighter"],
  packageManager: "npm" as const,
  withContracts: false,
  skipInstall: false,
  success: true,
  cliVersion: "1.0.0",
  nodeVersion: process.versions.node,
  os: process.platform,
};

describe("telemetry (#945)", () => {
  const origEnv = { ...process.env };
  let consoleLogSpy: jest.SpiedFunction<typeof console.log>;

  beforeEach(async () => {
    // Fresh config each test — remove any config.json written by the
    // previous test, but keep tmpHome itself (it's baked into telemetry.ts's
    // module-level CONFIG_PATH, see the comment above the mock).
    await fs.remove(path.join(tmpHome, ".nextellar"));
    process.env = { ...origEnv };
    delete process.env.NEXTELLAR_TELEMETRY_DISABLED;
    delete process.env.NEXTELLAR_TELEMETRY_ENDPOINT;
    mockFetch.mockReset();
    mockFetch.mockResolvedValue(new Response(null, { status: 200 }));
    global.fetch = mockFetch as unknown as typeof fetch;
    consoleLogSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterAll(async () => {
    delete process.env.NEXTELLAR_HOME_OVERRIDE;
    await fs.remove(tmpHome);
  });

  afterEach(async () => {
    consoleLogSpy.mockRestore();
  });

  describe("opt-in default", () => {
    it("is disabled by default until explicitly enabled", async () => {
      expect(await getTelemetryStatus()).toBe("disabled");
    });

    it("does not send an event when telemetry has never been enabled", async () => {
      await trackScaffoldEvent(baseProperties);
      await flushTelemetry();
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("sends an event once explicitly enabled", async () => {
      await setTelemetryEnabled(true);
      await trackScaffoldEvent(baseProperties);
      await flushTelemetry();
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("stops sending events after being disabled again", async () => {
      await setTelemetryEnabled(true);
      await setTelemetryEnabled(false);
      await trackScaffoldEvent(baseProperties);
      await flushTelemetry();
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  describe("disable controls", () => {
    it("NEXTELLAR_TELEMETRY_DISABLED env var forces telemetry off regardless of config", async () => {
      await setTelemetryEnabled(true);
      process.env.NEXTELLAR_TELEMETRY_DISABLED = "true";

      expect(isTelemetryDisabledByEnv()).toBe(true);
      expect(await getTelemetryStatus()).toBe("disabled");

      await trackScaffoldEvent(baseProperties);
      await flushTelemetry();
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it.each(["1", "true", "yes", "on", "TRUE", "On"])(
      "accepts %s as a truthy env override value",
      (value) => {
        process.env.NEXTELLAR_TELEMETRY_DISABLED = value;
        expect(isTelemetryDisabledByEnv()).toBe(true);
      },
    );

    it.each(["0", "false", "no", "off", ""])(
      "does not treat %s as a truthy env override value",
      (value) => {
        process.env.NEXTELLAR_TELEMETRY_DISABLED = value;
        expect(isTelemetryDisabledByEnv()).toBe(false);
      },
    );

    it.each(["1", "true", "yes", "on", "TRUE", "On"])(
      "isTruthyEnvFlag treats %s as truthy, shared by other env flags like NEXTELLAR_NO_UPDATE_NOTIFIER",
      (value) => {
        expect(isTruthyEnvFlag(value)).toBe(true);
      },
    );

    it.each(["0", "false", "no", "off", "", undefined])(
      "isTruthyEnvFlag treats %s as falsy",
      (value) => {
        expect(isTruthyEnvFlag(value)).toBe(false);
      },
    );

    it("the --no-telemetry flag (noTelemetryFlag) suppresses a single invocation", async () => {
      await setTelemetryEnabled(true);
      await trackScaffoldEvent(baseProperties, { noTelemetryFlag: true });
      await flushTelemetry();
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("persistent disable via setTelemetryEnabled(false) survives across calls", async () => {
      await setTelemetryEnabled(false);
      const config = await readTelemetryConfig();
      expect(config.telemetry?.enabled).toBe(false);
      expect(await getTelemetryStatus()).toBe("disabled");
    });

    it("persists the setting to config.json inside the temp HOME, not the real one", async () => {
      await setTelemetryEnabled(true);
      await setTelemetryEnabled(false);

      const configPath = getTelemetryConfigPath();
      expect(configPath.startsWith(tmpHome)).toBe(true);
      expect(configPath.startsWith(path.join(realHome, ".nextellar"))).toBe(
        false,
      );

      const onDisk = await fs.readJson(configPath);
      expect(onDisk.telemetry.enabled).toBe(false);
      expect(await getTelemetryStatus()).toBe("disabled");
    });

    it("recomputes the config path from the current override rather than caching it", async () => {
      const secondHome = await fs.mkdtemp(
        path.join(os.tmpdir(), "nextellar-telemetry-override-"),
      );
      const original = process.env.NEXTELLAR_HOME_OVERRIDE;
      try {
        process.env.NEXTELLAR_HOME_OVERRIDE = secondHome;
        expect(getTelemetryConfigPath().startsWith(secondHome)).toBe(true);
        expect(getTelemetryConfigPath().startsWith(tmpHome)).toBe(false);
      } finally {
        process.env.NEXTELLAR_HOME_OVERRIDE = original;
        await fs.remove(secondHome);
      }
    });

    it("env override wins even when the persisted config says enabled", async () => {
      await setTelemetryEnabled(true);
      expect(await getTelemetryStatus()).toBe("enabled");

      process.env.NEXTELLAR_TELEMETRY_DISABLED = "1";
      expect(await getTelemetryStatus()).toBe("disabled");
      expect((await readTelemetryConfig()).telemetry?.enabled).toBe(true);
    });
  });

  describe("no PII in the collected payload", () => {
    it("sends only the documented, non-identifying properties", async () => {
      await setTelemetryEnabled(true);
      await trackScaffoldEvent(baseProperties);
      await flushTelemetry();

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [, requestInit] = mockFetch.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(requestInit.body as string);

      expect(body.event).toBe("scaffold");
      expect(typeof body.anonymousId).toBe("string");
      expect(body.properties).toEqual(baseProperties);

      // No project name, file paths, env vars, or other identifying data
      // anywhere in the payload.
      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain(tmpHome);
      expect(serialized).not.toMatch(/HOME|USER|process\.env/i);
    });

    it("payload contains only the allowlisted, non-identifying keys", async () => {
      await setTelemetryEnabled(true);
      await trackScaffoldEvent(baseProperties);
      await flushTelemetry();

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const body = JSON.parse(
        (mockFetch.mock.calls[0] as [string, RequestInit])[1].body as string,
      );
      expect(Object.keys(body).sort()).toEqual([
        "anonymousId",
        "event",
        "properties",
      ]);
      expect(Object.keys(body.properties).sort()).toEqual(
        [...ALLOWED_PROPERTY_KEYS].sort(),
      );
    });

    it("strips any non-allowlisted field so accidental PII cannot be sent", async () => {
      await setTelemetryEnabled(true);
      const leaky = {
        ...baseProperties,
        projectName: "secret-app",
        cwd: "/Users/me/project",
        home: os.homedir(),
      } as unknown as typeof baseProperties;

      await trackScaffoldEvent(leaky);
      await flushTelemetry();

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const body = JSON.parse(
        (mockFetch.mock.calls[0] as [string, RequestInit])[1].body as string,
      );
      expect(body.properties).not.toHaveProperty("projectName");
      expect(body.properties).not.toHaveProperty("cwd");
      expect(body.properties).not.toHaveProperty("home");
      expect(JSON.stringify(body)).not.toContain("secret-app");
      expect(JSON.stringify(body)).not.toContain(os.homedir());
    });

    it("anonymousId is a random identifier, not derived from machine/user info", async () => {
      await setTelemetryEnabled(true);
      const config = await readTelemetryConfig();
      const anonymousId = config.telemetry?.anonymousId;

      expect(anonymousId).toBeTruthy();
      // UUID or 32-char hex fallback — either way, not a username or hostname.
      expect(anonymousId).not.toBe(os.hostname());
      expect(anonymousId?.length).toBeGreaterThanOrEqual(32);
    });

    it("reuses the same anonymousId across multiple events rather than one per event", async () => {
      await setTelemetryEnabled(true);
      await trackScaffoldEvent(baseProperties);
      await trackScaffoldEvent(baseProperties);
      await flushTelemetry();

      expect(mockFetch).toHaveBeenCalledTimes(2);
      const firstBody = JSON.parse(
        (mockFetch.mock.calls[0] as [string, RequestInit])[1].body as string,
      );
      const secondBody = JSON.parse(
        (mockFetch.mock.calls[1] as [string, RequestInit])[1].body as string,
      );
      expect(firstBody.anonymousId).toBe(secondBody.anonymousId);
    });
  });

  describe("first-run notice", () => {
    it("shows the transparency notice on first run and records noticeShown", async () => {
      await maybeShowTelemetryNotice();

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining("anonymous usage data"),
      );
      const config = await readTelemetryConfig();
      expect(config.telemetry?.noticeShown).toBe(true);
      // Notice alone does not opt the user in.
      expect(config.telemetry?.enabled).toBe(false);
    });

    it("does not show the notice again once already shown", async () => {
      await maybeShowTelemetryNotice();
      consoleLogSpy.mockClear();
      await maybeShowTelemetryNotice();
      expect(consoleLogSpy).not.toHaveBeenCalled();
    });

    it("skips the notice entirely when --no-telemetry is passed", async () => {
      await maybeShowTelemetryNotice({ noTelemetryFlag: true });
      expect(consoleLogSpy).not.toHaveBeenCalled();
    });

    it("skips the notice entirely when disabled by env", async () => {
      process.env.NEXTELLAR_TELEMETRY_DISABLED = "1";
      await maybeShowTelemetryNotice();
      expect(consoleLogSpy).not.toHaveBeenCalled();
    });
  });

  describe("endpoint", () => {
    it("posts to the default endpoint when no override is set", async () => {
      await setTelemetryEnabled(true);
      await trackScaffoldEvent(baseProperties);
      await flushTelemetry();

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("https://nextellar.dev/api/telemetry");
      expect(init.method).toBe("POST");
    });

    it("honors the NEXTELLAR_TELEMETRY_ENDPOINT override", async () => {
      process.env.NEXTELLAR_TELEMETRY_ENDPOINT =
        "http://localhost:9999/custom-telemetry";
      await setTelemetryEnabled(true);
      await trackScaffoldEvent(baseProperties);
      await flushTelemetry();

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect((mockFetch.mock.calls[0] as [string])[0]).toBe(
        "http://localhost:9999/custom-telemetry",
      );
    });

    describe("override validation", () => {
      let consoleErrorSpy: jest.SpiedFunction<typeof console.error>;

      beforeEach(() => {
        resetTelemetryEndpointWarning();
        consoleErrorSpy = jest
          .spyOn(console, "error")
          .mockImplementation(() => {});
      });

      afterEach(() => {
        consoleErrorSpy.mockRestore();
        setVerbose(false);
      });

      async function track(endpoint: string, times = 1): Promise<void> {
        process.env.NEXTELLAR_TELEMETRY_ENDPOINT = endpoint;
        await setTelemetryEnabled(true);
        for (let i = 0; i < times; i++) {
          await trackScaffoldEvent(baseProperties);
        }
        await flushTelemetry();
      }

      it("sends to an https override", async () => {
        await track("https://telemetry.example.com/events");

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect((mockFetch.mock.calls[0] as [string])[0]).toBe(
          "https://telemetry.example.com/events",
        );
      });

      it.each(["http://localhost:9999/t", "http://127.0.0.1:9999/t"])(
        "sends to the http loopback override %s",
        async (endpoint) => {
          await track(endpoint);

          expect(mockFetch).toHaveBeenCalledTimes(1);
          expect((mockFetch.mock.calls[0] as [string])[0]).toBe(endpoint);
        },
      );

      it.each([
        "http://example.com/t",
        "http://localhost.evil.com/t",
        "http://127.0.0.1.evil.com/t",
        "http://localhost@evil.com/t",
        "http://[::1]:9999/t",
      ])("skips sending to the http remote override %s", async (endpoint) => {
        await track(endpoint);

        expect(mockFetch).not.toHaveBeenCalled();
      });

      it.each(["not a url", "localhost:9999/t", "ftp://localhost/t", "   "])(
        "skips sending to the malformed or unsupported override %j",
        async (endpoint) => {
          await track(endpoint);

          expect(mockFetch).not.toHaveBeenCalled();
        },
      );

      it("does not fall back to the default endpoint when an override is rejected", async () => {
        await track("http://example.com/t");

        expect(mockFetch).not.toHaveBeenCalledWith(
          "https://nextellar.dev/api/telemetry",
          expect.anything(),
        );
      });

      it("prints a single warning in verbose mode across repeated rejected sends", async () => {
        setVerbose(true);
        await track("http://example.com/t", 3);

        expect(mockFetch).not.toHaveBeenCalled();
        expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
        expect(consoleErrorSpy).toHaveBeenCalledWith(
          expect.stringContaining("NEXTELLAR_TELEMETRY_ENDPOINT"),
        );
      });

      it("does not echo the rejected value in the warning", async () => {
        setVerbose(true);
        await track("http://user:secret@example.com/t");

        expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
        expect(String(consoleErrorSpy.mock.calls[0][0])).not.toContain(
          "secret",
        );
      });

      it("prints no warning when verbose mode is off", async () => {
        await track("http://example.com/t");

        expect(mockFetch).not.toHaveBeenCalled();
        expect(consoleErrorSpy).not.toHaveBeenCalled();
      });

      it("prints no warning for an accepted override in verbose mode", async () => {
        setVerbose(true);
        await track("https://telemetry.example.com/events");

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(consoleErrorSpy).not.toHaveBeenCalled();
      });
    });

    it("makes no request to a custom endpoint when disabled", async () => {
      process.env.NEXTELLAR_TELEMETRY_ENDPOINT =
        "http://localhost:9999/custom-telemetry";
      await setTelemetryEnabled(false);
      await trackScaffoldEvent(baseProperties);
      await flushTelemetry();

      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  describe("reliability", () => {
    it("does not throw when the endpoint responds with a 500", async () => {
      mockFetch.mockResolvedValue(new Response("boom", { status: 500 }));
      await setTelemetryEnabled(true);

      await expect(trackScaffoldEvent(baseProperties)).resolves.toBeUndefined();
      await expect(flushTelemetry()).resolves.toBeUndefined();
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("does not throw or hang when the endpoint times out", async () => {
      // Shorten the CLI's 3s telemetry timeout so the test stays fast.
      const realSetTimeout = global.setTimeout;
      const setTimeoutSpy = jest
        .spyOn(global, "setTimeout")
        .mockImplementation(((
          fn: () => void,
          ms?: number,
          ...args: unknown[]
        ) =>
          realSetTimeout(
            fn,
            ms === 3000 ? 10 : ms,
            ...args,
          )) as typeof setTimeout);

      // A fetch that never resolves on its own and only settles when aborted.
      mockFetch.mockImplementation(
        (_url: unknown, init: unknown) =>
          new Promise((_resolve, reject) => {
            (init as RequestInit).signal?.addEventListener("abort", () =>
              reject(new Error("aborted")),
            );
          }),
      );

      try {
        await setTelemetryEnabled(true);
        await expect(
          trackScaffoldEvent(baseProperties),
        ).resolves.toBeUndefined();
        await expect(flushTelemetry()).resolves.toBeUndefined();
        expect(mockFetch).toHaveBeenCalledTimes(1);
        const signal = (mockFetch.mock.calls[0] as [string, RequestInit])[1]
          .signal;
        expect(signal?.aborted).toBe(true);
      } finally {
        setTimeoutSpy.mockRestore();
      }
    });

    it("does not throw when fetch throws synchronously", async () => {
      mockFetch.mockImplementation(() => {
        throw new Error("fetch exploded");
      });
      await setTelemetryEnabled(true);

      await expect(trackScaffoldEvent(baseProperties)).resolves.toBeUndefined();
      await expect(flushTelemetry()).resolves.toBeUndefined();
    });

    it("does not throw when the telemetry endpoint is unreachable", async () => {
      mockFetch.mockRejectedValue(new Error("network unreachable"));
      await setTelemetryEnabled(true);
      await expect(trackScaffoldEvent(baseProperties)).resolves.toBeUndefined();
      await expect(flushTelemetry()).resolves.toBeUndefined();
    });

    it("config path lives under the home directory as documented", () => {
      expect(getTelemetryConfigPath()).toContain(".nextellar");
      expect(getTelemetryConfigPath()).toContain("config.json");
    });
  });

  describe("timer lifecycle", () => {
    const TELEMETRY_TIMEOUT_MS = 3000;

    beforeEach(() => {
      // Fake only the timer/clock APIs so fs-extra's async I/O still works.
      jest.useFakeTimers({
        doNotFake: ["nextTick", "setImmediate", "queueMicrotask"],
      });
    });

    afterEach(() => {
      jest.clearAllTimers();
      jest.useRealTimers();
    });

    it("flushTelemetry resolves without waiting out the timeout and leaves no timer behind when requests succeed", async () => {
      await setTelemetryEnabled(true);
      await trackScaffoldEvent(baseProperties);

      const start = Date.now();
      await flushTelemetry();
      const elapsed = Date.now() - start;

      expect(mockFetch).toHaveBeenCalledTimes(1);
      // The fake clock was never advanced, so any wait on the race timer
      // would have hung this test instead of resolving.
      expect(elapsed).toBeLessThan(TELEMETRY_TIMEOUT_MS);
      expect(jest.getTimerCount()).toBe(0);
    });

    it("clears the flush race timer when the request fails", async () => {
      mockFetch.mockRejectedValue(new Error("network unreachable"));
      await setTelemetryEnabled(true);
      await trackScaffoldEvent(baseProperties);

      await expect(flushTelemetry()).resolves.toBeUndefined();
      expect(jest.getTimerCount()).toBe(0);
    });

    it.each([
      ["resolves", () => mockFetch.mockResolvedValue(new Response(null))],
      ["rejects", () => mockFetch.mockRejectedValue(new Error("nope"))],
    ])(
      "clears the abort timer in postTelemetryEvent when fetch %s",
      async (_label, arrange) => {
        arrange();
        await setTelemetryEnabled(true);
        await trackScaffoldEvent(baseProperties);

        // Let the in-flight request settle without calling flushTelemetry,
        // so only the abort timer could still be pending.
        await jest.advanceTimersByTimeAsync(0);

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
      },
    );

    it("keeps the bounded wait: flushTelemetry gives up after TELEMETRY_TIMEOUT_MS when a request hangs", async () => {
      // Never settles on its own; only rejects once the abort timer fires.
      mockFetch.mockImplementation(
        (_url: unknown, init: unknown) =>
          new Promise((_resolve, reject) => {
            (init as RequestInit).signal?.addEventListener("abort", () =>
              reject(new Error("aborted")),
            );
          }),
      );
      await setTelemetryEnabled(true);
      await trackScaffoldEvent(baseProperties);

      let settled = false;
      const flushed = flushTelemetry().then(() => {
        settled = true;
      });

      await jest.advanceTimersByTimeAsync(TELEMETRY_TIMEOUT_MS - 1);
      expect(settled).toBe(false);

      await jest.advanceTimersByTimeAsync(1);
      await flushed;
      expect(settled).toBe(true);
      expect(jest.getTimerCount()).toBe(0);
    });
  });
});
