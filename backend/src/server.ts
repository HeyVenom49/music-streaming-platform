import { createServer, type Server } from "node:http";

import type { App } from "./app.js";
import { createApp, createJobs } from "./container.js";
import type { PeriodicJob } from "./shared/jobs/periodic-job.js";
import { checkDatabaseConnection, db, pool } from "./config/database.js";
import type { Redis } from "ioredis";
import { closeRedis, createRedis } from "./config/redis.js";
import { logger } from "./config/logger.js";
import { env } from "./config/env.js";
const SHUTDOWN_TIMEOUT_MS = 10_000;

/** Owns the HTTP server lifecycle: start, graceful stop, crash handling. */
class ServerRunner {
  private readonly server: Server;
  private isShuttingDown = false;

  constructor(
    app: App,
    private readonly jobs: readonly PeriodicJob[],
    private readonly redis: Redis | null,
  ) {
    this.server = createServer(app.express);
  }

  public async start(): Promise<void> {
    try {
      await checkDatabaseConnection();
      logger.info("PostgreSQL connection established");

      this.registerProcessHandlers();

      this.server.listen(env.PORT, () => {
        logger.info(
          {
            port: env.PORT,
            environment: env.NODE_ENV,
            trustProxy: env.TRUST_PROXY,
            rateLimitStore: this.redis ? "redis" : "memory",
          },
          "Sonara API started",
        );
        for (const job of this.jobs) job.start();
      });
    } catch (error) {
      logger.fatal({ err: error }, "Application startup failed");
      await pool.end().catch(() => undefined);

      if (this.redis) await closeRedis(this.redis);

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

    // A running cleanup must finish before the pool closes under it.
    await Promise.all(this.jobs.map((job) => job.stop()));

    await pool.end().catch((err: unknown) => {
      logger.error({ err }, "Failed to close PostgreSQL pool");
    });

    if (this.redis) await closeRedis(this.redis);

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
const redis = env.REDIS_URL ? createRedis(env.REDIS_URL, logger) : null;

const app = createApp({
  db,
  logger,
  env,
  redis,
  checkDatabase: checkDatabaseConnection,
});

const backgroundJobs = createJobs({
  db,
  logger,
  env,
});

void new ServerRunner(app, backgroundJobs, redis).start();
