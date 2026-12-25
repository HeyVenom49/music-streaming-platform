import type { RequestHandler } from "express";

/** Auth responses hold tokens and personal data: no browser or proxy may cache them. */
export const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
};
