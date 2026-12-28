import type { ErrorRequestHandler, Response } from "express";
import type {} from "pino-http";
import { type ErrorCode, ErrorCodes } from "../shared/errors/error-codes.js";
import { ZodError } from "zod";
import { AppError } from "../shared/errors/app-error.js";
import { RateLimitedError } from "../shared/errors/rate-limited-error.js";
import { SecurityEvents } from "./security-events.js";
import multer from "multer";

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
 * 4. Other 4xx http-errors (corrupt compression, unsupported encoding) -> 400 / 415
 * 5. Anything else -> logged, generic 500 (details never leak)
 */
export class ErrorHandler {
  /** Arrow property so `this` stays bound when Express invokes it*/
  private readonly security = new SecurityEvents();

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

    // Upload limits: an oversized file is 413, any other bad form is 400.
    if (error instanceof multer.MulterError) {
      if (error.code === "LIMIT_FILE_SIZE") {
        this.send(res, 413, ErrorCodes.PAYLOAD_TOO_LARGE, "File too large");
      } else {
        this.send(res, 400, ErrorCodes.VALIDATION_ERROR, error.message);
      }
      return;
    }

    // Busboy parse failures are client errors, not MulterError instances.
    if (this.isMalformedMultipartError(error)) {
      this.send(res, 400, ErrorCodes.VALIDATION_ERROR, "Bad request");
      return;
    }

    if (error instanceof AppError && error.isOperational) {
      this.security.report(req, error);
      if (error instanceof RateLimitedError) {
        res.setHeader("Retry-After", String(error.retryAfterSeconds));
      }
      this.send(res, error.statusCode, error.code, error.message);
      return;
    }

    // Client errors raised by middleware (http-errors), e.g. body-parser
    // decompression, charset or encoding failures. They carry a 4xx `status`
    // but not always a body-parser `type`, so match on the status itself.
    if (this.isClientHttpError(error)) {
      if (error.status === 415) {
        this.send(
          res,
          415,
          ErrorCodes.UNSUPPORTED_MEDIA_TYPE,
          "Unsupported media type",
        );
      } else {
        this.send(res, 400, ErrorCodes.VALIDATION_ERROR, "Bad request");
      }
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

  private isClientHttpError(
    error: unknown,
  ): error is Error & { status: number } {
    return (
      error instanceof Error &&
      "status" in error &&
      typeof error.status === "number" &&
      error.status >= 400 &&
      error.status < 500
    );
  }

  private isMalformedMultipartError(error: unknown): error is Error {
    return (
      error instanceof Error &&
      (error.message === "Unexpected end of form" ||
        error.message === "Unexpected end of file" ||
        error.message === "Malformed part header" ||
        error.message === "Malformed content type" ||
        error.message === "Missing Content-Type" ||
        error.message.startsWith("Multipart: "))
    );
  }
}
