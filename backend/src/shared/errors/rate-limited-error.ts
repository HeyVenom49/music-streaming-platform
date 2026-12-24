import { AppError } from "./app-error.js";
import { ErrorCodes } from "./error-codes.js";

/** 429. `retryAfterSeconds` becomes the `Retry-After` response header. */
export class RateLimitedError extends AppError {
  constructor(public readonly retryAfterSeconds: number) {
    super(
      "Too many requests. Please try again later.",
      429,
      ErrorCodes.RATE_LIMITED,
    );
    this.name = "RateLimitedError";
  }
}
