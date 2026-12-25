import type { Request } from "express";
import {
  InvalidCredentialsError,
  InvalidResetTokenError,
  InvalidVerificationTokenError,
} from "../modules/auth/errors/auth.errors.js";
import { RateLimitedError } from "../shared/errors/rate-limited-error.js";

/**
 * Turns security-relevant failures into structured `warn` logs with a stable
 * `event` field, so alerts can match on it.
 *
 * Never log: emails, passwords, tokens, headers, or query strings.
 * `req.log` already carries the request id.
 */
export class SecurityEvents {
  public report(req: Request, error: unknown): void {
    if (error instanceof InvalidCredentialsError) {
      req.log?.warn({ event: "auth.login_failed", ip: req.ip }, "Login failed");
    } else if (error instanceof RateLimitedError) {
      const locked = error.scope === "account";
      req.log?.warn(
        {
          event: locked ? "auth.account_locked" : "auth.rate_limited",
          ip: req.ip,
          path: req.originalUrl.split("?")[0],
          retryAfterSeconds: error.retryAfterSeconds,
        },
        locked ? "Account temporarily locked" : "Rate limit exceeded",
      );
    } else if (error instanceof InvalidResetTokenError) {
      req.log?.warn(
        {
          event: "auth.reset_token_rejected",
          ip: req.ip,
        },
        "Password reset token rejected",
      );
    } else if (error instanceof InvalidVerificationTokenError) {
      req.log?.warn(
        {
          event: "auth.verification_token_rejected",
          ip: req.ip,
        },
        "Email verification token rejected",
      );
    }
  }
}
