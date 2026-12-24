import express, { type Express } from "express";
import type { Logger } from "pino";
import { HealthController } from "./modules/health/health.controller.js";
import { NotFoundHandler } from "./middleware/not-found.js";
import { ErrorHandler } from "./middleware/error-handler.js";
import helmet from "helmet";
import { pinoHttp } from "pino-http";

import cookieParser from "cookie-parser";
import cors from "cors";
import type { AuthRoutes } from "./modules/auth/routes/auth.routes.js";

/** Auth requests are a few hundred bytes; anything bigger is abuse. */
const AUTH_BODY_LIMIT = "16kb";
const DEFAULT_BODY_LIMIT = "1mb";

export interface AppDependencies {
  logger: Logger;
  healthController: HealthController;
  authRoutes: AuthRoutes;
  notFoundHandler: NotFoundHandler;
  errorHandler: ErrorHandler;
  corsAllowedOrigins: readonly string[];
  /** Number of reverse proxies in front of the app; 0 = none. */
  trustProxy: number;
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
    // Makes req.ip the real client IP when behind N proxies.
    this.express.set("trust proxy", deps.trustProxy);
    this.registerMiddleware();
    this.registerRoutes();
    this.registerErrorHandling();
  }

  private registerMiddleware(): void {
    // Security headers first so they apply to every response, including errors.
    this.express.use(helmet());

    // Only our frontend(s) may call the API with credentials (cookies).
    this.express.use(
      cors({
        origin: [...this.deps.corsAllowedOrigins],
        credentials: true,
        methods: ["GET", "POST", "DELETE"],
        maxAge: 600,
      }),
    );

    // Auth bodies are tiny, so cap them tightly. Must come before the general
    // parser: once a body is parsed, a later parser skips it.
    this.express.use("/api/v1/auth", express.json({ limit: AUTH_BODY_LIMIT }));

    // Explicit size limit stops oversized bodies from exhausting memory.
    this.express.use(express.json({ limit: DEFAULT_BODY_LIMIT }));

    // Populates req.cookies (needed for the refresh cookie).
    this.express.use(cookieParser());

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
    this.express.use("/api/v1/auth", this.deps.authRoutes.router);
  }

  /** Must run last, in this order: 404 first, then the error handler.*/
  private registerErrorHandling(): void {
    this.express.use(this.deps.notFoundHandler.handle);
    this.express.use(this.deps.errorHandler.handle);
  }
}
