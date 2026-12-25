import type { Request, RequestHandler } from "express";

import { RateLimitedError } from "../shared/errors/rate-limited-error.js";
import type { RateLimiter } from "../shared/rate-limit/rate-limiter.js";

/** Picks what a request is counted against. */
export type RateLimitKey = (req: Request) => string;

/** Default: the client IP. Only trustworthy when TRUST_PROXY matches the deployment. */
export const byIP: RateLimitKey = (req) => req.ip ?? "unknown";

/** For routes behind `Authenticate`: one allowance per user, whatever the IP. */
export const byUser: RateLimitKey = (req) => {
  if (!req.auth) {
    // Wiring mistake: the guard was placed before `Authenticate`.
    throw new Error("byUser rate-limit key used before authenticate");
  }
  return req.auth.userId;
};

/** Counts every request against one limiter, keyed by `keyOf`. */
export class RateLimitGuard {
  constructor(
    private readonly limiter: RateLimiter,
    private readonly keyOf: RateLimitKey = byIP,
  ) {}

  public readonly handle: RequestHandler = async (req, _res, next) => {
    const decision = await this.limiter.consume(this.keyOf(req));
    if (!decision.allowed) {
      next(new RateLimitedError(decision.retryAfterSeconds));
      return;
    }
    next();
  };
}
