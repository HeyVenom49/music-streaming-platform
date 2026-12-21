import { pino } from "pino";
import { env } from "./env.js";

/**
 * Application-wide structured logger.
 *
 * - Output JSON for fast, low-overhead ingestion in production.
 * - Redacts sensitive fields at both root and one-level nested paths so secrets never leak even if an object is logged accidentally.
 */

export const logger = pino({
  level: env.LOG_LEVEL,

  // ISO-8601 timestamps are easier to correlate across services than epoch ms.
  timestamp: pino.stdTimeFunctions.isoTime,

  base: {
    env: env.NODE_ENV,
  },

  redact: {
    paths: [
      "password",
      "*.password",
      "passwordHash",
      "*.passwordHash",
      "token",
      "*.token",
      "accessToken",
      "*.accessToken",
      "refreshToken",
      "*.refreshToken",
      "req.headers.authorization",
      "req.headers.cookie",
      'res.headers["set-cookie"]',
    ],
    censor: "[REDACTED]",
  },
});
