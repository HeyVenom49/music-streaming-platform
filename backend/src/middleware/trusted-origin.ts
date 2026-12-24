import type { RequestHandler } from "express";

import { ForbiddenError } from "../modules/auth/errors/auth.errors.js";

/**
 * CSRF defence for endpoints authenticated only by a cookie (/refresh).
 * Browsers always send `Origin` on cross-site POSTs and cannot forge it, so
 * requiring it to be one of ours blocks forged requests from other sites.
 * Requests without an Origin header (curl, server-to-server) are refused too,
 * because this endpoint is only meant for our browser app.
 */
export class TrustedOriginGuard {
  private readonly allowed: ReadonlySet<string>;

  constructor(allowedOrigins: readonly string[]) {
    this.allowed = new Set(allowedOrigins);
  }

  public readonly handle: RequestHandler = (req, _res, next) => {
    const origin = req.headers.origin;

    if (!origin || !this.allowed.has(origin)) {
      next(new ForbiddenError("Origin not allowed"));
      return;
    }
    next();
  };
}
