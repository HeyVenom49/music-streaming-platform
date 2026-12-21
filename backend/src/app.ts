import express, { type Express } from "express";
import type { Logger } from "pino";
import { HealthController } from "./modules/health/health.controller.js";
import { NotFoundHandler } from "./middleware/not-found.js";
import { ErrorHandler } from "./middleware/error-handler.js";
import helmet from "helmet";
import { pinoHttp } from "pino-http";

export interface AppDependencies {
  logger: Logger;
  healthController: HealthController;
  notFoundHandler: NotFoundHandler;
  errorHandler: ErrorHandler;
}

/**
 * Builds and configures the Express application.
 *
 * Does not listen on port (that's `server.ts`), so tests can load the app and inject fake without opening a socket.
 */
export class App {
  public readonly express: Express;

  constructor(private readonly deps: AppDependencies) {
    this.express = express();
    this.registerMiddleware();
    this.registerRoutes();
    this.registerErrorHandling();
  }

  private registerMiddleware(): void {
    // Security headers first so they apply to every response, including errors.
    this.express.use(helmet());

    // Explicit size limit stops oversized bodies from exhausting memory.
    this.express.use(express.json({ limit: "1mb" }));

    // Structured request/response logging; also provide `req.log`.
    this.express.use(
      pinoHttp({
        logger: this.deps.logger,
        // Health probes would otherwise flood the logs.
        autoLogging: { ignore: (req) => req.url === "/health" },
        // Log only what's useful; skip headers and the other noise.
        serializers: {
          req: (req) => ({ id: req.id, method: req.method, url: req.url }),
          res: (res) => ({ statusCode: res.statusCode }),
        },
      }),
    );
  }

  private registerRoutes(): void {
    this.express.get("/health", this.deps.healthController.check);
  }

  /** Must run last, in this order: 404 first, then the error handler.*/
  private registerErrorHandling(): void {
    this.express.use(this.deps.notFoundHandler.handle);
    this.express.use(this.deps.errorHandler.handle);
  }
}
