import express, { type Express } from "express";
import type { Logger, SerializedRequest, SerializedResponse } from "pino";
import type { HealthController } from "./modules/health/health.controller.js";
import type { NotFoundHandler } from "./middleware/not-found.js";
import type { ErrorHandler } from "./middleware/error-handler.js";
import helmet from "helmet";
import { pinoHttp } from "pino-http";

import cookieParser from "cookie-parser";
import cors from "cors";
import type { AuthRoutes } from "./modules/auth/routes/auth.routes.js";
import { noStore } from "./middleware/no-store.js";
import type { CatalogRoutes } from "./modules/catalog/routes/catalog.routes.js";
import type { CatalogAdminRoutes } from "./modules/catalog/routes/catalog-admin.routes.js";
import type { AudioAdminRoutes } from "./modules/audio/routes/audio-admin.routes.js";

/** Auth requests are a few hundred bytes; anything bigger is abuse. */
const AUTH_BODY_LIMIT = "16kb";
const ADMIN_BODY_LIMIT = "64kb";
const DEFAULT_BODY_LIMIT = "1mb";

export interface AppDependencies {
  logger: Logger;
  healthController: HealthController;
  authRoutes: AuthRoutes;
  catalogRoutes: CatalogRoutes;
  catalogAdminRoutes: CatalogAdminRoutes;
  audioAdminRoutes: AudioAdminRoutes;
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
    // Request logging first: every request gets an id and a log line, including
    // one rejected later (CORS, oversized or malformed bodies), and `req.log`
    // exists for the error handler.
    this.express.use(
      pinoHttp({
        logger: this.deps.logger,
        // Health probes would otherwise flood the logs.
        autoLogging: {
          ignore: (req) =>
            req.url === "/health" ||
            req.url === "/health/live" ||
            req.url === "/health/ready",
        },
        // Log only what's useful; skip headers and the other noise.
        serializers: {
          req: (req: SerializedRequest) => ({
            id: req.id,
            method: req.method,
            url: req.url?.split("?")[0],
          }),
          res: (res: SerializedResponse) => ({ statusCode: res.statusCode }),
        },
      }),
    );

    this.express.use("/api/v1/auth", noStore);
    this.express.use("/api/v1/admin", noStore);

    // Security headers, so they apply to every response, including errors.
    this.express.use(helmet());

    // Only our frontend(s) may call the API with credentials (cookies).
    this.express.use(
      cors({
        origin: [...this.deps.corsAllowedOrigins],
        credentials: true,
        methods: ["GET", "POST", "PATCH", "DELETE"],
        maxAge: 600,
      }),
    );

    // Auth bodies are tiny, so cap them tightly. Must come before the general
    // parser: once a body is parsed, a later parser skips it.
    this.express.use("/api/v1/auth", express.json({ limit: AUTH_BODY_LIMIT }));
    this.express.use(
      "/api/v1/admin",
      express.json({ limit: ADMIN_BODY_LIMIT }),
    );

    // Explicit size limit stops oversized bodies from exhausting memory.
    this.express.use(express.json({ limit: DEFAULT_BODY_LIMIT }));

    // Populates req.cookies (needed for the refresh cookie).
    this.express.use(cookieParser());
  }

  private registerRoutes(): void {
    this.express.get("/health/live", this.deps.healthController.live);
    this.express.get("/health/ready", this.deps.healthController.check);
    this.express.get("/health", this.deps.healthController.check);
    this.express.use("/api/v1/auth", this.deps.authRoutes.router);
    this.express.use("/api/v1/admin", this.deps.catalogAdminRoutes.router);
    this.express.use("/api/v1/admin", this.deps.audioAdminRoutes.router);
    this.express.use("/api/v1", this.deps.catalogRoutes.router);
  }

  /** Must run last, in this order: 404 first, then the error handler.*/
  private registerErrorHandling(): void {
    this.express.use(this.deps.notFoundHandler.handle);
    this.express.use(this.deps.errorHandler.handle);
  }
}
