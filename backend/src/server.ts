import { createServer, type Server } from "node:http";

import { App } from "./app.js";
import { checkDatabaseConnection, pool } from "./config/database.js";
import { logger } from "./config/logger.js";
import { env } from "./config/env.js";
import { HealthController } from "./modules/health/health.controller.js";
import { NotFoundHandler } from "./middleware/not-found.js";
import { ErrorHandler } from "./middleware/error-handler.js";

const SHUTDOWN_TIMEOUT_MS = 10_000;

/** Owns the HTTP server lifecycle: start, graceful stop, crash handling. */
class ServerRunner {
  private readonly server: Server;
  private isShuttingDown = false;

  constructor(app: App) {
    this.server = createServer(app.express);
  }

  public async start(): Promise<void> {
    try {
      await checkDatabaseConnection();
      logger.info("PostgreSQL connection established");

      this.registerProcessHandlers();

      this.server.listen(env.PORT, () => {
        logger.info(
          { port: env.PORT, environment: env.NODE_ENV },
          "Music Streaming Platform API started",
        );
      });
    } catch (error) {
      logger.fatal({ err: error }, "Application startup failed");
      await pool.end().catch(() => undefined);
      process.exit(1);
    }
  }

  /**
   * Stops accepting new connections, lets in-flight requests finish, then closes the database
   * pool. Forces exit if that takes too long.
   */
  private async shutdown(reason: string, exitCode = 0): Promise<void> {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;

    logger.info({ reason }, "Shutting down");

    const forceExit = setTimeout(() => {
      logger.error("Shutdown timed out; forcing exit");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExit.unref(); // the timer alone must not keep the process alive

    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    await pool.end().catch((err: unknown) => {
      logger.error({ err }, "Failed to close PostgreSQL pool");
    });

    process.exit(exitCode);
  }

  private registerProcessHandlers(): void {
    process.on("SIGTERM", () => void this.shutdown("SIGTERM"));
    process.on("SIGINT", () => void this.shutdown("SIGINT"));

    // Process state is unknown after these; log and exit so the orchestrator can restart a clean instance.
    process.on("unhandledRejection", (reason) => {
      logger.fatal({ err: reason }, "Unhandled promise rejection");
      void this.shutdown("unhandledRejection", 1);
    });
    process.on("uncaughtException", (error) => {
      logger.fatal({ err: error }, "Uncaught exception");
      void this.shutdown("uncaughtException", 1);
    });
  }
}

/** Composition root: the one place where concrete classes are created. */
const app = new App({
  logger,
  healthController: new HealthController(checkDatabaseConnection),
  notFoundHandler: new NotFoundHandler(),
  errorHandler: new ErrorHandler(),
});

void new ServerRunner(app).start();
