import { Redis } from "ioredis";
import type { Logger } from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { closeRedis, createRedis } from "../../src/config/redis.js";
import { RateLimiterFactory } from "../../src/shared/rate-limit/rate-limiter.js";

const url = process.env.TEST_REDIS_URL;
const RUN_ID = `it-${process.pid}-${Date.now()}`;

function makeLogger() {
  return { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
}

let counter = 0;
const uniqueName = () => `${RUN_ID}-${counter++}`;

describe.skipIf(!url)("RateLimiterFactory (Redis backend)", () => {
  const logger = makeLogger();
  const log = logger as unknown as Logger;
  let redis: Redis;
  let cleaner: Redis;

  beforeAll(async () => {
    redis = createRedis(url as string, log);
    cleaner = new Redis(url as string);
    // No offline queue: commands sent before the connection is ready fail.
    if (redis.status !== "ready") {
      await new Promise<void>((resolve, reject) => {
        redis.once("ready", resolve);
        redis.once("end", () => reject(new Error("Redis closed before ready")));
      });
    }
  });

  afterAll(async () => {
    const keys = await cleaner.keys(`rl:${RUN_ID}-*`);
    if (keys.length > 0) await cleaner.del(...keys);
    cleaner.disconnect();
    await closeRedis(redis);
  });

  it("stores counters in Redis under the prefixed key", async () => {
    const name = uniqueName();
    const limiter = new RateLimiterFactory(redis, log).create({
      name,
      points: 2,
      windowSeconds: 60,
    });

    await limiter.consume("k");
    expect(await cleaner.keys(`rl:${name}*`)).toHaveLength(1);
    const ttl = await cleaner.pttl(`rl:${name}:k`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60_000);
  });

  it("shares counters between two limiter instances (multi-instance)", async () => {
    const name = uniqueName();
    const rule = { name, points: 2, windowSeconds: 60 };
    const a = new RateLimiterFactory(redis, log).create(rule);
    const b = new RateLimiterFactory(redis, log).create(rule);

    expect((await a.consume("k")).allowed).toBe(true);
    expect((await b.consume("k")).allowed).toBe(true);
    expect((await a.consume("k")).allowed).toBe(false);
    expect((await b.check("k")).allowed).toBe(false);
  });

  it("is atomic under concurrency", async () => {
    const limiter = new RateLimiterFactory(redis, log).create({
      name: uniqueName(),
      points: 5,
      windowSeconds: 60,
    });

    const results = await Promise.all(
      Array.from({ length: 25 }, () => limiter.consume("k")),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    expect(results.filter((r) => !r.allowed)).toHaveLength(20);
  });

  it("reset clears the Redis key", async () => {
    const limiter = new RateLimiterFactory(redis, log).create({
      name: uniqueName(),
      points: 1,
      windowSeconds: 60,
    });

    await limiter.consume("k");
    expect((await limiter.check("k")).allowed).toBe(false);
    await limiter.reset("k");
    expect((await limiter.check("k")).allowed).toBe(true);
  });

  it("falls back to in-memory limiting when Redis is unreachable", async () => {
    // Nothing listens on this port; commands fail immediately (no offline queue).
    const quietLogger = makeLogger();
    const dead = createRedis(
      "redis://127.0.0.1:1",
      quietLogger as unknown as Logger,
    );
    try {
      const limiter = new RateLimiterFactory(
        dead,
        quietLogger as unknown as Logger,
      ).create({ name: uniqueName(), points: 2, windowSeconds: 60 });

      const started = Date.now();
      const decisions = [
        await limiter.consume("k"),
        await limiter.consume("k"),
        await limiter.consume("k"),
      ];

      expect(decisions.map((d) => d.allowed)).toEqual([true, true, false]);
      expect(Date.now() - started).toBeLessThan(3_000);
      expect(quietLogger.error).not.toHaveBeenCalled();
    } finally {
      dead.disconnect();
    }
  });
});
