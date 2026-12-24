import { Redis } from "ioredis";
import type { Logger } from "pino";

/**
 * Creates the Redis client used by the rate limiter.
 *
 * `enableOfflineQueue: false` makes commands fail immediately while Redis is
 * unreachable instead of queueing (which would stall every login). The
 * limiter then falls back to in-memory counters.
 */
export function createRedis(url: string, logger: Logger): Redis {
  const client = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 5_000,
    commandTimeout: 1_000,
    retryStrategy: (attempt) => Math.min(attempt * 200, 5_000),
  });

  client.on("ready", () => logger.info("Redis connection ready"));
  client.on("error", (error) =>
    logger.warn({ err: error }, "Redis connection error"),
  );

  return client;
}

/** Graceful close; falls back to a hard disconnect if QUIT fails. */
export async function closeRedis(client: Redis): Promise<void> {
  try {
    await client.quit();
  } catch {
    client.disconnect();
  }
}
