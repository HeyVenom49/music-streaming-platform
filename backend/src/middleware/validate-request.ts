import type { RequestHandler } from "express";
import type { ZodType } from "zod";

/**
 * Validates `req.body`, `req.params`, `req.query` against a Zod schema.
 * Failures go to the error handler (400 with field details).
 */
export class ValidateRequest {
  /** On success `req.body` is replaced by the parsed (trimmed, normalised) data. */
  public body =
    (schema: ZodType): RequestHandler =>
    (req, _res, next) => {
      const result = schema.safeParse(req.body);
      if (!result.success) {
        next(result.error);
        return;
      }
      req.body = result.data;
      next();
    };

  /** Checks only; handlers read the original (now verified) `req.params`. */
  public params =
    (schema: ZodType): RequestHandler =>
    (req, _res, next) => {
      const result = schema.safeParse(req.params);
      if (!result.success) {
        next(result.error);
        return;
      }
      next();
    };

  /**
   * Express 5 exposes `req.query` as a getter, so the parsed value is stored
   * on `res.locals.query` instead of being written back onto the request.
   */
  public query =
    (schema: ZodType): RequestHandler =>
    (req, res, next) => {
      const result = schema.safeParse(req.query);
      if (!result.success) {
        next(result.error);
        return;
      }
      res.locals.query = result.data;
      next();
    };
}
