import type { RequestHandler } from "express";
import { AppError } from "../shared/errors/app-error.js";
import { ErrorCodes } from "../shared/errors/error-codes.js";

/** Catch-all for unknown routes. Register after all routers. */
export class NotFoundHandler {
  public readonly handle: RequestHandler = (req, _res, next) => {
    next(
      new AppError(
        `Route ${req.method} ${req.path} not found`,
        404,
        ErrorCodes.NOT_FOUND,
      ),
    );
  };
}
