import type { RequestHandler } from "express";
import type {} from "pino-http";
import { ErrorCodes } from "../../shared/errors/error-codes.js";

const OK = { success: true, data: { status: "ok" } } as const;

/**
 * Liveness says the process is running. Readiness also checks PostgreSQL,
 * so a database blip does not make the process look dead.
 */
export class HealthController {
  constructor(private readonly checkDatabase: () => Promise<void>) {}

  /** Process is up. Does not touch the database. */
  public readonly live: RequestHandler = (_req, res) => {
    res.status(200).json(OK);
  };

  /** Ready to serve traffic: the database answered. */
  public readonly check: RequestHandler = async (req, res) => {
    try {
      await this.checkDatabase();
      res.status(200).json(OK);
    } catch (error) {
      req.log.error({ err: error }, "Database health check failed");
      res.status(503).json({
        success: false,
        error: {
          code: ErrorCodes.SERVICE_UNAVAILABLE,
          message: "Database unavailable",
        },
      });
    }
  };
}
