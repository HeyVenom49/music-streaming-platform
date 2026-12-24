import type { ErrorRequestHandler, Response } from "express";
import type {} from "pino-http";
import { type ErrorCode, ErrorCodes } from "../shared/errors/error-codes.js";
import { ZodError } from "zod";
import { AppError } from "../shared/errors/app-error.js";
import { RateLimitedError } from "../shared/errors/rate-limited-error.js";

/** Errors thrown by `express.json()` carry a `type` such as "entity.too.large". */
interface BodyParserError extends Error {
  type?: string;
}

/**
 * Global error handler. Register it after all routes.
 *
 * Handled, in order:
 * 1. Zod validation error -> 400
 * 2. Body parser errors -> 400 (bad JSON) / 413 (too large)
 * 3. Operational `AppError`s -> their own status and message
 * 4. Anything else -> logged, generic 500 (details never leak)
 */
export class ErrorHandler {
  /** Arrow property so `this` stays bound when Express invokes it*/
  public readonly handle: ErrorRequestHandler = (error, req, res, next) => {
    // Headers already sent: let Express close the connection.
    if (res.headersSent) {
      next(error);
      return;
    }

    if (error instanceof ZodError) {
      this.send(
        res,
        400,
        ErrorCodes.VALIDATION_ERROR,
        "Request validation failed",
        error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      );
      return;
    }

    if (this.isBodyParserError(error)) {
      if (error.type === "entity.parse.failed") {
        this.send(res, 400, ErrorCodes.VALIDATION_ERROR, "Malformed JSON body");
        return;
      }
      if (error.type === "entity.too.large") {
        this.send(
          res,
          413,
          ErrorCodes.PAYLOAD_TOO_LARGE,
          "Request body too large",
        );
        return;
      }
    }

    if (error instanceof AppError && error.isOperational) {
      if (error instanceof RateLimitedError) {
        res.setHeader("Retry-After", String(error.retryAfterSeconds));
      }
      this.send(res, error.statusCode, error.code, error.message);
      return;
    }

    // Bug or infrastructure failure: log everything, tell the client nothing.
    req.log?.error({ err: error }, "Unhandled application error");
    this.send(
      res,
      500,
      ErrorCodes.INTERNAL_SERVER_ERROR,
      "Something went wrong",
    );
  };

  private send(
    res: Response,
    status: number,
    code: ErrorCode,
    message: string,
    details?: unknown,
  ): void {
    res.status(status).json({
      success: false,
      error: { code, message, ...(details !== undefined && { details }) },
    });
  }

  private isBodyParserError(error: unknown): error is BodyParserError {
    return error instanceof Error && "type" in error;
  }
}
