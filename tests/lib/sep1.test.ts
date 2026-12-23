import { StellarToml } from "@stellar/stellar-sdk";
import {
  fetchStellarToml,
  normalizeStellarTomlDomain,
  clearStellarTomlCache,
  StellarTomlError,
  getStellarTomlCacheSize,
  STELLAR_TOML_CACHE_MAX_ENTRIES,
} from "../../src/templates/default/src/lib/sep1";

// `StellarToml.Resolver.resolve` already covers HTTP fetching, TOML parsing,
// HTTPS-only enforcement, and max-size enforcement inside the SDK itself —
// spy on just that entry point so `fetchStellarToml` is tested against its
// own normalization/caching/error-wrapping logic, not a reimplementation of
// the SDK's network or parsing behavior.
const mockResolve = jest.spyOn(StellarToml.Resolver, "resolve");

describe("sep1 (#1050)", () => {
  beforeEach(() => {
    mockResolve.mockReset();
    clearStellarTomlCache();
  });

  describe("normalizeStellarTomlDomain", () => {
    it("lowercases a valid domain", () => {
      expect(normalizeStellarTomlDomain("Example.COM")).toBe("example.com");
    });

    it("trims whitespace", () => {
      expect(normalizeStellarTomlDomain("  example.com  ")).toBe("example.com");
    });

    it("accepts a subdomain", () => {
      expect(normalizeStellarTomlDomain("anchor.example.com")).toBe(
        "anchor.example.com",
      );
    });

    it("rejects a URL with a scheme", () => {
      expect(() => normalizeStellarTomlDomain("https://example.com")).toThrow(
        StellarTomlError,
      );
    });

    it("rejects a domain with a path", () => {
      expect(() =>
        normalizeStellarTomlDomain("example.com/.well-known/stellar.toml"),
      ).toThrow(StellarTomlError);
    });

    it("rejects a domain with a port", () => {
      expect(() => normalizeStellarTomlDomain("example.com:8080")).toThrow(
        StellarTomlError,
      );
    });

    it("rejects a domain with userinfo", () => {
      expect(() => normalizeStellarTomlDomain("user:pass@example.com")).toThrow(
        StellarTomlError,
      );
    });

    it("rejects a domain with a query string", () => {
      expect(() => normalizeStellarTomlDomain("example.com?x=1")).toThrow(
        StellarTomlError,
      );
    });

    it("rejects a bare hostname with no TLD label", () => {
      expect(() => normalizeStellarTomlDomain("localhost")).toThrow(
        StellarTomlError,
      );
    });
  });

  describe("fetchStellarToml", () => {
    it("returns the parsed stellar.toml for a valid domain", async () => {
      mockResolve.mockResolvedValue({
        SIGNING_KEY: "GSIGNINGKEY",
        NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
      } as never);

      const result = await fetchStellarToml("example.com");

      expect(result.SIGNING_KEY).toBe("GSIGNINGKEY");
      expect(mockResolve).toHaveBeenCalledWith(
        "example.com",
        expect.objectContaining({ allowHttp: undefined }),
      );
    });

    it("normalizes the domain before resolving", async () => {
      mockResolve.mockResolvedValue({} as never);

      await fetchStellarToml("Example.COM");

      expect(mockResolve).toHaveBeenCalledWith(
        "example.com",
        expect.anything(),
      );
    });

    it("rejects a malformed domain without calling the resolver", async () => {
      await expect(fetchStellarToml("not a domain")).rejects.toThrow(
        StellarTomlError,
      );
      expect(mockResolve).not.toHaveBeenCalled();
    });

    it("wraps a resolver failure in StellarTomlError", async () => {
      mockResolve.mockRejectedValue(new Error("network failure"));

      await expect(fetchStellarToml("example.com")).rejects.toThrow(
        StellarTomlError,
      );
      await expect(fetchStellarToml("example.com")).rejects.toThrow(
        /network failure/,
      );
    });

    it("wraps a malformed-TOML failure in StellarTomlError", async () => {
      mockResolve.mockRejectedValue(new Error("Parsing error on line 3"));

      await expect(fetchStellarToml("example.com")).rejects.toThrow(
        /Parsing error/,
      );
    });

    it("caches a successful result for repeated calls", async () => {
      mockResolve.mockResolvedValue({ SIGNING_KEY: "G1" } as never);

      await fetchStellarToml("example.com");
      await fetchStellarToml("example.com");

      expect(mockResolve).toHaveBeenCalledTimes(1);
    });

    it("caches per normalized domain, not per raw input casing", async () => {
      mockResolve.mockResolvedValue({ SIGNING_KEY: "G1" } as never);

      await fetchStellarToml("Example.com");
      await fetchStellarToml("example.COM");

      expect(mockResolve).toHaveBeenCalledTimes(1);
    });

    it("does not cache across different domains", async () => {
      mockResolve
        .mockResolvedValueOnce({ SIGNING_KEY: "G1" } as never)
        .mockResolvedValueOnce({ SIGNING_KEY: "G2" } as never);

      const a = await fetchStellarToml("a.example.com");
      const b = await fetchStellarToml("b.example.com");

      expect(a.SIGNING_KEY).toBe("G1");
      expect(b.SIGNING_KEY).toBe("G2");
      expect(mockResolve).toHaveBeenCalledTimes(2);
    });

    it("refetches once the TTL has elapsed", async () => {
      mockResolve.mockResolvedValue({ SIGNING_KEY: "G1" } as never);

      await fetchStellarToml("example.com", { cacheTtlMs: 10 });
      await new Promise((r) => setTimeout(r, 20));
      await fetchStellarToml("example.com", { cacheTtlMs: 10 });

      expect(mockResolve).toHaveBeenCalledTimes(2);
    });

    it("bypasses the cache with forceRefresh", async () => {
      mockResolve.mockResolvedValue({ SIGNING_KEY: "G1" } as never);

      await fetchStellarToml("example.com");
      await fetchStellarToml("example.com", { forceRefresh: true });

      expect(mockResolve).toHaveBeenCalledTimes(2);
    });

    it("does not cache when cacheTtlMs is 0", async () => {
      mockResolve.mockResolvedValue({ SIGNING_KEY: "G1" } as never);

      await fetchStellarToml("example.com", { cacheTtlMs: 0 });
      await fetchStellarToml("example.com", { cacheTtlMs: 0 });

      expect(mockResolve).toHaveBeenCalledTimes(2);
    });

    it("coalesces concurrent in-flight requests for the same domain", async () => {
      let resolveFn!: (v: StellarToml.Api.StellarToml) => void;
      mockResolve.mockReturnValue(
        new Promise((r) => {
          resolveFn = r;
        }) as never,
      );

      const p1 = fetchStellarToml("example.com");
      const p2 = fetchStellarToml("example.com");
      resolveFn({ SIGNING_KEY: "G1" });

      const [r1, r2] = await Promise.all([p1, p2]);

      expect(r1.SIGNING_KEY).toBe("G1");
      expect(r2.SIGNING_KEY).toBe("G1");
      expect(mockResolve).toHaveBeenCalledTimes(1);
    });

    it("forwards allowHttp and timeout options to the resolver", async () => {
      mockResolve.mockResolvedValue({} as never);

      await fetchStellarToml("example.com", {
        allowHttp: true,
        timeout: 5000,
      });

      expect(mockResolve).toHaveBeenCalledWith("example.com", {
        allowHttp: true,
        timeout: 5000,
      });
    });
  });

  describe("concurrent refresh and in-flight bookkeeping", () => {
    type Toml = StellarToml.Api.StellarToml;
    const deferred = () => {
      let resolve!: (v: Toml) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<Toml>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    it("shares one request between concurrent forceRefresh calls", async () => {
      const d = deferred();
      mockResolve.mockReturnValue(d.promise as never);

      const p1 = fetchStellarToml("example.com", { forceRefresh: true });
      const p2 = fetchStellarToml("example.com", { forceRefresh: true });
      d.resolve({ SIGNING_KEY: "G1" });

      await Promise.all([p1, p2]);
      expect(mockResolve).toHaveBeenCalledTimes(1);
    });

    it("lets a forceRefresh join a request already in flight", async () => {
      const d = deferred();
      mockResolve.mockReturnValue(d.promise as never);

      const p1 = fetchStellarToml("example.com");
      const p2 = fetchStellarToml("example.com", { forceRefresh: true });
      d.resolve({ SIGNING_KEY: "G1" });

      expect((await p2).SIGNING_KEY).toBe("G1");
      await p1;
      expect(mockResolve).toHaveBeenCalledTimes(1);
    });

    it("only lets the owning call clear its in-flight entry", async () => {
      const first = deferred();
      const second = deferred();
      mockResolve
        .mockReturnValueOnce(first.promise as never)
        .mockReturnValueOnce(second.promise as never);

      const p1 = fetchStellarToml("example.com");
      clearStellarTomlCache(); // drops the first entry from the map
      const p2 = fetchStellarToml("example.com"); // new owner
      expect(mockResolve).toHaveBeenCalledTimes(2);

      first.resolve({ SIGNING_KEY: "OLD" });
      await p1;

      // p1 finishing must not have removed p2's in-flight entry: a third
      // caller still joins p2 instead of starting a third request.
      const p3 = fetchStellarToml("example.com");
      expect(mockResolve).toHaveBeenCalledTimes(2);

      second.resolve({ SIGNING_KEY: "NEW" });
      expect((await p2).SIGNING_KEY).toBe("NEW");
      expect((await p3).SIGNING_KEY).toBe("NEW");
    });

    it("does not let a stale response overwrite the cache after a clear", async () => {
      const stale = deferred();
      mockResolve
        .mockReturnValueOnce(stale.promise as never)
        .mockResolvedValueOnce({ SIGNING_KEY: "NEW" } as never);

      const p1 = fetchStellarToml("example.com");
      clearStellarTomlCache();
      await fetchStellarToml("example.com"); // caches NEW

      stale.resolve({ SIGNING_KEY: "OLD" });
      await p1;

      expect((await fetchStellarToml("example.com")).SIGNING_KEY).toBe("NEW");
      expect(mockResolve).toHaveBeenCalledTimes(2);
    });

    it("clears the in-flight entry after a failure so the next call retries", async () => {
      mockResolve.mockRejectedValueOnce(new Error("boom"));
      await expect(
        fetchStellarToml("example.com", { negativeCacheTtlMs: 0 }),
      ).rejects.toThrow(StellarTomlError);

      mockResolve.mockResolvedValueOnce({ SIGNING_KEY: "G1" } as never);
      const result = await fetchStellarToml("example.com", {
        negativeCacheTtlMs: 0,
      });
      expect(result.SIGNING_KEY).toBe("G1");
    });
  });

  describe("cache key", () => {
    it("does not serve an allowHttp result to an HTTPS-only caller", async () => {
      mockResolve
        .mockResolvedValueOnce({ SIGNING_KEY: "HTTP" } as never)
        .mockResolvedValueOnce({ SIGNING_KEY: "HTTPS" } as never);

      const viaHttp = await fetchStellarToml("example.com", {
        allowHttp: true,
      });
      const viaHttps = await fetchStellarToml("example.com");

      expect(viaHttp.SIGNING_KEY).toBe("HTTP");
      expect(viaHttps.SIGNING_KEY).toBe("HTTPS");
      expect(mockResolve).toHaveBeenCalledTimes(2);
    });

    it("treats allowHttp: false and undefined as the same key", async () => {
      mockResolve.mockResolvedValue({ SIGNING_KEY: "G1" } as never);

      await fetchStellarToml("example.com");
      await fetchStellarToml("example.com", { allowHttp: false });

      expect(mockResolve).toHaveBeenCalledTimes(1);
    });
  });

  describe("bounded cache", () => {
    it("never holds more than STELLAR_TOML_CACHE_MAX_ENTRIES domains", async () => {
      mockResolve.mockResolvedValue({ SIGNING_KEY: "G1" } as never);
      const total = STELLAR_TOML_CACHE_MAX_ENTRIES + 25;

      for (let i = 0; i < total; i++) {
        await fetchStellarToml(`d${i}.example.com`);
      }

      expect(getStellarTomlCacheSize()).toBe(STELLAR_TOML_CACHE_MAX_ENTRIES);
    });

    it("evicts the oldest entry first", async () => {
      mockResolve.mockResolvedValue({ SIGNING_KEY: "G1" } as never);
      for (let i = 0; i < STELLAR_TOML_CACHE_MAX_ENTRIES + 1; i++) {
        await fetchStellarToml(`d${i}.example.com`);
      }
      mockResolve.mockClear();

      await fetchStellarToml("d0.example.com"); // evicted -> refetch
      expect(mockResolve).toHaveBeenCalledTimes(1);
      await fetchStellarToml(`d${STELLAR_TOML_CACHE_MAX_ENTRIES}.example.com`); // newest -> still cached
      expect(mockResolve).toHaveBeenCalledTimes(1);
    });
  });

  describe("negative caching", () => {
    it("remembers a failure so a down domain is not re-fetched", async () => {
      mockResolve.mockRejectedValue(new Error("503"));

      await expect(fetchStellarToml("down.example.com")).rejects.toThrow(/503/);
      await expect(fetchStellarToml("down.example.com")).rejects.toThrow(
        StellarTomlError,
      );

      expect(mockResolve).toHaveBeenCalledTimes(1);
    });

    it("retries once the negative TTL has elapsed", async () => {
      const now = jest.spyOn(Date, "now");
      now.mockReturnValue(1_000_000);
      mockResolve.mockRejectedValueOnce(new Error("503"));
      await expect(fetchStellarToml("down.example.com")).rejects.toThrow();

      now.mockReturnValue(1_000_000 + 31_000);
      mockResolve.mockResolvedValueOnce({ SIGNING_KEY: "G1" } as never);
      const result = await fetchStellarToml("down.example.com");
      now.mockRestore();

      expect(result.SIGNING_KEY).toBe("G1");
      expect(mockResolve).toHaveBeenCalledTimes(2);
    });

    it("forceRefresh bypasses a cached failure", async () => {
      mockResolve.mockRejectedValueOnce(new Error("503"));
      await expect(fetchStellarToml("down.example.com")).rejects.toThrow();

      mockResolve.mockResolvedValueOnce({ SIGNING_KEY: "G1" } as never);
      const result = await fetchStellarToml("down.example.com", {
        forceRefresh: true,
      });

      expect(result.SIGNING_KEY).toBe("G1");
    });

    it("does not cache failures when cacheTtlMs is 0", async () => {
      mockResolve.mockRejectedValue(new Error("503"));

      await expect(
        fetchStellarToml("down.example.com", { cacheTtlMs: 0 }),
      ).rejects.toThrow();
      await expect(
        fetchStellarToml("down.example.com", { cacheTtlMs: 0 }),
      ).rejects.toThrow();

      expect(mockResolve).toHaveBeenCalledTimes(2);
    });

    it("does not cache malformed-domain errors", async () => {
      await expect(fetchStellarToml("not a domain")).rejects.toThrow();
      expect(getStellarTomlCacheSize()).toBe(0);
    });
  });
});
