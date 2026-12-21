import type { RequestHandler } from "express";
import type {} from "pino-http";
import { ErrorCodes } from "../../shared/errors/error-codes.js";

/** Liveness and database readiness probe for load balancers. */
export class HealthController {
  constructor(private readonly checkDatabase: () => Promise<void>) {}

  public readonly check: RequestHandler = async (req, res) => {
    try {
      await this.checkDatabase();
      res.status(200).json({ success: true, data: { status: "ok" } });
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
