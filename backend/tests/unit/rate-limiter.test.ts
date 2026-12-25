import type { Logger } from "pino";
import { describe, expect, it, vi } from "vitest";

import {
  hashRateLimitKey,
  RateLimiterFactory,
} from "../../src/shared/rate-limit/rate-limiter.js";

function makeLogger() {
  return { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
}

function makeFactory() {
  const logger = makeLogger();
  return {
    logger,
    factory: new RateLimiterFactory(null, logger as unknown as Logger),
  };
}

let counter = 0;
const uniqueName = () => `unit-${process.pid}-${counter++}`;

describe("RateLimiterFactory (memory backend)", () => {
  it("allows up to `points` hits and blocks the next one", async () => {
    const { factory } = makeFactory();
    const limiter = factory.create({
      name: uniqueName(),
      points: 3,
      windowSeconds: 60,
    });

    for (let i = 0; i < 3; i++) {
      expect((await limiter.consume("k")).allowed).toBe(true);
    }
    const blocked = await limiter.consume("k");
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("keeps keys independent", async () => {
    const { factory } = makeFactory();
    const limiter = factory.create({
      name: uniqueName(),
      points: 1,
      windowSeconds: 60,
    });

    await limiter.consume("a");
    expect((await limiter.consume("a")).allowed).toBe(false);
    expect((await limiter.consume("b")).allowed).toBe(true);
  });

  it("check does not count a hit", async () => {
    const { factory } = makeFactory();
    const limiter = factory.create({
      name: uniqueName(),
      points: 2,
      windowSeconds: 60,
    });

    for (let i = 0; i < 10; i++) {
      expect((await limiter.check("k")).allowed).toBe(true);
    }
    expect((await limiter.consume("k")).allowed).toBe(true);
  });

  it("check blocks once the allowance is used up", async () => {
    const { factory } = makeFactory();
    const limiter = factory.create({
      name: uniqueName(),
      points: 2,
      windowSeconds: 60,
    });

    await limiter.consume("k");
    expect((await limiter.check("k")).allowed).toBe(true);
    await limiter.consume("k");

    const decision = await limiter.check("k");
    expect(decision.allowed).toBe(false);
    expect(decision.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  });

  it("reset forgets the key", async () => {
    const { factory } = makeFactory();
    const limiter = factory.create({
      name: uniqueName(),
      points: 1,
      windowSeconds: 60,
    });

    await limiter.consume("k");
    expect((await limiter.check("k")).allowed).toBe(false);

    await limiter.reset("k");
    expect((await limiter.check("k")).allowed).toBe(true);
    expect((await limiter.consume("k")).allowed).toBe(true);
  });

  it("allows again after the window passes", async () => {
    vi.useFakeTimers();
    try {
      const { factory } = makeFactory();
      const limiter = factory.create({
        name: uniqueName(),
        points: 1,
        windowSeconds: 10,
      });

      await limiter.consume("k");
      expect((await limiter.consume("k")).allowed).toBe(false);

      await vi.advanceTimersByTimeAsync(10_500);
      expect((await limiter.consume("k")).allowed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("limiters with different names do not share counters", async () => {
    const { factory } = makeFactory();
    const a = factory.create({
      name: uniqueName(),
      points: 1,
      windowSeconds: 60,
    });
    const b = factory.create({
      name: uniqueName(),
      points: 1,
      windowSeconds: 60,
    });

    await a.consume("k");
    expect((await a.consume("k")).allowed).toBe(false);
    expect((await b.consume("k")).allowed).toBe(true);
  });

  it("fails open and logs when the underlying limiter throws", async () => {
    const logger = makeLogger();
    const factory = new RateLimiterFactory(null, logger as unknown as Logger);
    const limiter = factory.create({
      name: uniqueName(),
      points: 1,
      windowSeconds: 60,
    });

    // Reach the private adapter's inner limiter to simulate a store fault.
    const inner = (limiter as unknown as { limiter: Record<string, unknown> })
      .limiter;
    const boom = vi.fn().mockRejectedValue(new Error("store down"));
    inner.consume = boom;
    inner.get = boom;
    inner.delete = boom;

    expect((await limiter.consume("k")).allowed).toBe(true);
    expect((await limiter.check("k")).allowed).toBe(true);
    await expect(limiter.reset("k")).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledTimes(3);
  });

  it.each([
    { name: "", points: 1, windowSeconds: 1 },
    { name: "x", points: 0, windowSeconds: 1 },
    { name: "x", points: 1.5, windowSeconds: 1 },
    { name: "x", points: 1, windowSeconds: 0 },
    { name: "x", points: 1, windowSeconds: Number.NaN },
  ])("rejects an invalid rule %o", (rule) => {
    const { factory } = makeFactory();
    expect(() => factory.create(rule)).toThrow(/Invalid rate limit rule/);
  });
});

describe("hashRateLimitKey", () => {
  it("is deterministic, hex, and hides the input", () => {
    const hash = hashRateLimitKey("user@example.com");
    expect(hash).toBe(hashRateLimitKey("user@example.com"));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain("user");
    expect(hash).not.toBe(hashRateLimitKey("other@example.com"));
  });
});
