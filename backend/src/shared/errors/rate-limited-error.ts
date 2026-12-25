import { AppError } from "./app-error.js";
import { ErrorCodes } from "./error-codes.js";

/** What ran out: the caller's IP allowance, or one account's login allowance. */
export type RateLimitScope = "ip" | "account";

/** 429. `retryAfterSeconds` becomes the `Retry-After` response header. */
export class RateLimitedError extends AppError {
  constructor(
    public readonly retryAfterSeconds: number,
    public readonly scope: RateLimitScope = "ip",
  ) {
    super(
      "Too many requests. Please try again later.",
      429,
      ErrorCodes.RATE_LIMITED,
    );
    this.name = "RateLimitedError";
  }
}
