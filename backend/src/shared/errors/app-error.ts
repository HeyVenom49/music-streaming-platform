import type { ErrorCode } from "./error-codes.js";

/**
 * Base class for every expected failure in the application.
 *
 * - `isOperational = true`: a known condition (bad input, conflict, auth failure). The message is safe to show to the client.
 * - `isOperational = false`: a bug or infrastructure failure. The error handler logs it and replaces the message with a generic 500 response.
 */
export class AppError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: ErrorCode,
    public readonly isOperational = true,
  ) {
    super(message);
    this.name = "AppError";
    Error.captureStackTrace?.(this, AppError);
  }
}
