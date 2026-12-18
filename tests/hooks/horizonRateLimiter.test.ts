/**
 * @jest-environment jsdom
 *
 * Coverage for #1121's client-side rate-limit guard for Horizon calls.
 */
import { jest } from "@jest/globals";
import {
  HorizonRateLimiter,
  parseRetryAfterMs,
} from "../../src/templates/default/src/lib/horizonRateLimiter";

describe("HorizonRateLimiter (#1121 / #1408)", () => {
  let limiter: HorizonRateLimiter;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-18T12:00:00.000Z"));
    limiter = new HorizonRateLimiter({
      maxRequestsPerWindow: 3,
      windowMs: 1000,
      defaultBackoffMs: 5000,
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("allows requests under the limit", async () => {
    const fn = jest.fn().mockResolvedValue("ok");
    await expect(limiter.execute(fn)).resolves.toBe("ok");
    await expect(limiter.execute(fn)).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
    expect(limiter.isRateLimited()).toBe(false);
    expect(limiter.getRemainingCooldownMs()).toBe(0);
  });

  it("blocks requests exceeding maxRequestsPerWindow and reports real window wait time", async () => {
    const tight = new HorizonRateLimiter({
      maxRequestsPerWindow: 2,
      windowMs: 5000,
      defaultBackoffMs: 1000,
    });
    const fn = jest.fn().mockResolvedValue("ok");
    await tight.execute(fn);
    jest.advanceTimersByTime(1000);
    await tight.execute(fn);

    expect(tight.isRateLimited()).toBe(true);
    // First request occurred at t=0 with windowMs=5000, now t=1000 -> 4000ms left.
    expect(tight.getRemainingCooldownMs()).toBe(0);
    expect(tight.getWaitTimeMs()).toBe(4000);
    await expect(tight.execute(fn)).rejects.toThrow("Please wait 4s");
    expect(fn).toHaveBeenCalledTimes(2);

    jest.advanceTimersByTime(4000);
    expect(tight.isRateLimited()).toBe(false);
    expect(tight.getWaitTimeMs()).toBe(0);
  });

  it("records request timestamps after completion rather than before fn() starts", async () => {
    const singleSlot = new HorizonRateLimiter({
      maxRequestsPerWindow: 1,
      windowMs: 1000,
      defaultBackoffMs: 5000,
    });

    let resolveReq!: (v: string) => void;
    const inflight = singleSlot.execute(
      () =>
        new Promise<string>((res) => {
          resolveReq = res;
        }),
    );

    // While in-flight, completion hasn't happened yet so window slot is not stamped prematurely.
    expect(singleSlot.isRateLimited()).toBe(false);

    jest.advanceTimersByTime(500);
    resolveReq("done");
    await expect(inflight).resolves.toBe("done");

    // Stamped at t=500, so full window expires at t=1500.
    expect(singleSlot.isRateLimited()).toBe(true);
    expect(singleSlot.getWaitTimeMs()).toBe(1000);
  });

  it("triggers backoff on 429 status response", async () => {
    const error429 = { status: 429 };
    const fn = jest.fn().mockRejectedValue(error429);

    await expect(limiter.execute(fn)).rejects.toEqual(error429);
    expect(limiter.isRateLimited()).toBe(true);
    expect(limiter.getRemainingCooldownMs()).toBe(5000);
  });

  it("parses delta-seconds Retry-After from Fetch Headers and plain Axios objects", async () => {
    const fetchHeaders = new Headers({ "Retry-After": "12" });
    await expect(
      limiter.execute(() =>
        Promise.reject({ response: { status: 429, headers: fetchHeaders } }),
      ),
    ).rejects.toBeDefined();
    expect(limiter.getRemainingCooldownMs()).toBe(12_000);

    limiter.reset();
    await expect(
      limiter.execute(() =>
        Promise.reject({
          response: { status: 429, headers: { "retry-after": "7" } },
        }),
      ),
    ).rejects.toBeDefined();
    expect(limiter.getRemainingCooldownMs()).toBe(7_000);
  });

  it("parses HTTP-date Retry-After headers and falls back cleanly on invalid values", async () => {
    const retryDate = new Date(Date.now() + 9000).toUTCString();
    await expect(
      limiter.execute(() =>
        Promise.reject({
          response: { status: 429, headers: { "Retry-After": retryDate } },
        }),
      ),
    ).rejects.toBeDefined();
    expect(limiter.getRemainingCooldownMs()).toBe(9000);

    // Invalid Retry-After must not produce NaN or disable cooldown.
    limiter.reset();
    await expect(
      limiter.execute(() =>
        Promise.reject({
          response: {
            status: 429,
            headers: { "Retry-After": "not-a-valid-date" },
          },
        }),
      ),
    ).rejects.toBeDefined();
    expect(limiter.isRateLimited()).toBe(true);
    expect(limiter.getRemainingCooldownMs()).toBe(5000);

    // Past HTTP-date parses as 0ms instead of negative or NaN.
    expect(parseRetryAfterMs("Thu, 01 Jan 1970 00:00:00 GMT", Date.now())).toBe(
      0,
    );
  });

  it("resets limit state properly", async () => {
    limiter.record429(10);
    expect(limiter.isRateLimited()).toBe(true);
    limiter.reset();
    expect(limiter.isRateLimited()).toBe(false);
    expect(limiter.getRemainingCooldownMs()).toBe(0);
  });
});
