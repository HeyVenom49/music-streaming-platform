import type { RequestHandler } from "express";

import { RateLimitedError } from "../shared/errors/rate-limited-error.js";
import type { RateLimiter } from "../shared/rate-limit/rate-limiter.js";

/**
 * Counts every request from a client IP against one limiter.
 * `req.ip` is only trustworthy when TRUST_PROXY matches the deployment.
 */
export class RateLimitGuard {
  constructor(private readonly limiter: RateLimiter) {}

  public readonly handle: RequestHandler = async (req, _res, next) => {
    const decision = await this.limiter.consume(req.ip ?? "unknown");
    if (!decision.allowed) {
      next(new RateLimitedError(decision.retryAfterSeconds));
      return;
    }
    next();
  };
}
