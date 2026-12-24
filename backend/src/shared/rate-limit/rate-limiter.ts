import { createHash } from "node:crypto";

import type { Redis } from "ioredis";
import {
  type RateLimiterAbstract,
  RateLimiterMemory,
  RateLimiterRedis,
  RateLimiterRes,
} from "rate-limiter-flexible";
import type { Logger } from "pino";

export interface RateLimitRule {
  /** Namespaces the keys in Redis, e.g. "login-ip". */
  name: string;
  /** Hits allowed per window. */
  points: number;
  windowSeconds: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Seconds until the caller may try again (0 when allowed). */
  retryAfterSeconds: number;
}

export interface RateLimiter {
  /** Counts one hit for `key`; blocked once the window's allowance is used. */
  consume(key: string): Promise<RateLimitDecision>;
  /** Looks at the state without counting a hit. */
  check(key: string): Promise<RateLimitDecision>;
  /** Forgets the key (e.g. after a successful login) */
  reset(key: string): Promise<void>;
}

const ALLOWED: RateLimitDecision = { allowed: true, retryAfterSeconds: 0 };

/** Hashes identifiers (emails) so Redis never stores them in the clear. */
export function hashRateLimitKey(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Adapter over rate-limiter-flexible.
 *
 * Store errors never reach callers: the underlying limiter already falls
 * back to per-instance memory when Redis fails (insurance limiter), and if
 * even that fails the request is allowed and the error logged, so a limiter
 * fault cannot take authentication down
 */
class FlexibleRateLimiter implements RateLimiter {
  constructor(
    private readonly limiter: RateLimiterAbstract,
    private readonly points: number,
    private readonly name: string,
    private readonly logger: Logger,
  ) {}

  public async consume(key: string): Promise<RateLimitDecision> {
    try {
      await this.limiter.consume(key);
      return ALLOWED;
    } catch (error) {
      if (error instanceof RateLimiterRes) return this.blocked(error);
      return this.failOpen(error);
    }
  }

  public async check(key: string): Promise<RateLimitDecision> {
    try {
      const state = await this.limiter.get(key);
      if (state && state.consumedPoints >= this.points) {
        return this.blocked(state);
      }
      return ALLOWED;
    } catch (error) {
      return this.failOpen(error);
    }
  }

  public async reset(key: string): Promise<void> {
    try {
      await this.limiter.delete(key);
    } catch (error) {
      this.failOpen(error);
    }
  }

  private blocked(state: RateLimiterRes): RateLimitDecision {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(state.msBeforeNext / 1000)),
    };
  }

  private failOpen(error: unknown): RateLimitDecision {
    this.logger.error(
      { err: error, limiter: this.name },
      "Rate limiter failed; allowing the request",
    );
    return ALLOWED;
  }
}

/** Creates limiters backed by Redis, or by memory when Redis is not configured. */
export class RateLimiterFactory {
  constructor(
    private readonly redis: Redis | null,
    private readonly logger: Logger,
  ) {}

  public create(rule: RateLimitRule): RateLimiter {
    if (
      !rule.name ||
      !Number.isInteger(rule.points) ||
      rule.points < 1 ||
      !Number.isInteger(rule.windowSeconds) ||
      rule.windowSeconds < 1
    ) {
      throw new Error(`Invalid rate limit rule: ${rule.name || "(unnamed)"}`);
    }

    const options = {
      keyPrefix: `rl:${rule.name}`,
      points: rule.points,
      duration: rule.windowSeconds,
    };

    const limiter = this.redis
      ? new RateLimiterRedis({
          ...options,
          storeClient: this.redis,
          // Used automatically while Redis is unreachable.
          insuranceLimiter: new RateLimiterMemory(options),
        })
      : new RateLimiterMemory(options);

    return new FlexibleRateLimiter(
      limiter,
      rule.points,
      rule.name,
      this.logger,
    );
  }
}
