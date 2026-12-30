import "dotenv/config";
import { z } from "zod";

/**
 * Validated runtime configuration.
 *
 * Parsed once at import time: if any variable is missing or invalid,
 * the process exits before the server accepts traffic.
 */

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });

// Values copied from .env.example must never reach production.
const PLACEHOLDER_SECRET =
  /^(replace-with|change-?me|your[-_]|example|secret$)/i;

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),

    // Env values are strings; coerce "4000" -> 4000.
    PORT: z.coerce.number().int().min(1).max(65_535).default(4000),

    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),

    DATABASE_URL: postgresUrl,

    // Only required by the test suite.
    TEST_DATABASE_URL: postgresUrl.optional(),

    // Connection pool size per app instance.
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

    // PostgreSQL cancels any statement running longer than this, so a stuck
    // query cannot hold a pooled connection (and row locks) indefinitely.
    DB_STATEMENT_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(300_000)
      .default(10_000),

    PASSWORD_HASH_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(16)
      .default(2),
    PASSWORD_HASH_MAX_QUEUE: z.coerce
      .number()
      .int()
      .min(0)
      .max(1000)
      .default(50),

    // Access tokens (JWT, HS256). Generate a secret: openssl rand -base64 48
    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_ISSUER: z.string().min(1).default("music-streaming-platform"),
    JWT_AUDIENCE: z.string().min(1).default("music-streaming-api"),
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),

    // Refresh tokens (opaque, stored hashed).
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),

    // Seconds after a refresh token is used during which a retry is treated
    // as a lost response, not theft. 0 = strict reuse detection.
    REFRESH_REUSE_GRACE_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .max(60)
      .default(10),

    // Login sessions (consumed by AuthSessionService).
    SESSION_MAX_ACTIVE: z.coerce.number().int().positive().default(10),
    SESSION_ABSOLUTE_TTL_DAYS: z.coerce.number().int().positive().default(30),
    SESSION_INACTIVITY_TTL_DAYS: z.coerce.number().int().positive().default(7),

    // Browser origins allowed to call the API with credentials (CORS) and to
    // use the cookie-based /refresh endpoint. Comma-separated.
    CORS_ALLOWED_ORIGINS: z
      .string()
      .default("http://localhost:5173")
      .transform((value) =>
        value
          .split(",")
          .map((origin) => origin.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url({ protocol: /^https?$/ })).min(1))
      .transform((origins) => origins.map((origin) => new URL(origin).origin)),

    // Number of reverse proxies in front of the app (for the real client IP).
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),

    // Background purge of expired sessions/refresh tokens. 0 disables it.
    AUTH_CLEANUP_INTERVAL_MINUTES: z.coerce
      .number()
      .int()
      .min(0)
      .max(1440)
      .default(60),
    // How long ended sessions and spent tokens are kept before deletion.
    AUTH_CLEANUP_RETENTION_DAYS: z.coerce
      .number()
      .int()
      .min(1)
      .max(365)
      .default(7),

    // Redis, used for rate limiting. Optional in development (falls back to
    // in-memory counters), required in production.
    REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),
    TEST_REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),

    // Rate limits: max attempts per window. Windows are fixed in code.
    RATE_LIMIT_LOGIN_IP_MAX: z.coerce.number().int().positive().default(10),
    RATE_LIMIT_LOGIN_ACCOUNT_MAX: z.coerce.number().int().positive().default(5),
    RATE_LIMIT_REGISTER_IP_MAX: z.coerce.number().int().positive().default(5),
    RATE_LIMIT_REFRESH_IP_MAX: z.coerce.number().int().positive().default(60),

    RATE_LIMIT_AUTHENTICATED_MAX: z.coerce
      .number()
      .int()
      .min(1)
      .max(10_000)
      .default(120),

    // Frontend base URL; reset links point here.
    APP_URL: z.url({ protocol: /^https?$/ }).default("http://localhost:5173"),

    // "log" prints emails to the log (development only).
    MAIL_TRANSPORT: z.enum(["log"]).default("log"),

    PASSWORD_RESET_TTL_MINUTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(120)
      .default(30),
    RATE_LIMIT_FORGOT_PASSWORD_IP_MAX: z.coerce
      .number()
      .int()
      .positive()
      .default(5),
    RATE_LIMIT_FORGOT_PASSWORD_ACCOUNT_MAX: z.coerce
      .number()
      .int()
      .positive()
      .default(3),
    RATE_LIMIT_RESET_PASSWORD_IP_MAX: z.coerce
      .number()
      .int()
      .positive()
      .default(10),

    EMAIL_VERIFICATION_TTL_HOURS: z.coerce
      .number()
      .int()
      .min(1)
      .max(168)
      .default(24),
    RATE_LIMIT_VERIFY_EMAIL_IP_MAX: z.coerce
      .number()
      .int()
      .positive()
      .default(10),
    RATE_LIMIT_RESEND_VERIFICATION_MAX: z.coerce
      .number()
      .int()
      .positive()
      .default(3),

    // Per IP across public catalog reads (1 minute window).
    RATE_LIMIT_CATALOG_MAX: z.coerce.number().int().positive().default(120),

    // Per sign-in admin across /api/v1/admin/* (1 minute window).
    RATE_LIMIT_ADMIN_CATALOG_MAX: z.coerce
      .number()
      .int()
      .positive()
      .default(120),

    // Where uploaded source audio is stored, relative to the working directory.
    AUDIO_STORAGE_DIR: z.string().min(1).default("var/audio"),
    // Largest accepted source audio file (100 MiB).
    AUDIO_UPLOAD_MAX_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .default(104_857_600),

    AUDIO_RECONCILE_INTERVAL_MINUTES: z.coerce
      .number()
      .int()
      .min(0)
      .max(1440)
      .default(15),
    AUDIO_RECONCILE_GRACE_MINUTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(1440)
      .default(15),
    AUDIO_RECONCILE_TEMP_GRACE_MINUTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(10_080)
      .default(60),

    AUDIO_PROCESS_INTERVAL_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .max(86_400)
      .default(10),
    AUDIO_FFMPEG_TIMEOUT_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .max(3600)
      .default(600),
    AUDIO_PROCESS_STALE_MINUTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(1440)
      .default(15),
    FFMPEG_PATH: z.string().min(1).default("ffmpeg"),
    FFPROBE_PATH: z.string().min(1).default("ffprobe"),
    AUDIO_FFMPEG_RUNNER: z.enum(["binary", "docker"]).default("binary"),
    AUDIO_FFMPEG_IMAGE: z
      .string()
      .min(1)
      .default("jrottenberg/ffmpeg:7.1-alpine"),
  })
  .superRefine((data, ctx) => {
    if (
      data.NODE_ENV === "production" &&
      PLACEHOLDER_SECRET.test(data.JWT_ACCESS_SECRET)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["JWT_ACCESS_SECRET"],
        message: "Placeholder secret is not allowed in production",
      });
    }

    if (data.SESSION_INACTIVITY_TTL_DAYS > data.SESSION_ABSOLUTE_TTL_DAYS) {
      ctx.addIssue({
        code: "custom",
        path: ["SESSION_INACTIVITY_TTL_DAYS"],
        message: "Must not exceed SESSION_ABSOLUTE_TTL_DAYS",
      });
    }

    if (data.NODE_ENV === "production" && !data.REDIS_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["REDIS_URL"],
        message:
          "Required in production so rate limits are shared across instances",
      });
    }

    if (data.NODE_ENV === "production" && data.MAIL_TRANSPORT === "log") {
      ctx.addIssue({
        code: "custom",
        path: ["MAIL_TRANSPORT"],
        message: "Log transport would leak reset links into production logs",
      });
    }

    if (
      data.NODE_ENV === "production" &&
      !data.APP_URL.startsWith("https://")
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["APP_URL"],
        message: "Must use https in production",
      });
    }
  });

function loadEnv(): z.infer<typeof envSchema> {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    // Logger depends on env, so console is the only option here.
    // oxlint-disable-next-line no-console -- the logger depends on env, so it doesn't exist yet
    console.error(
      "Invalid environment configuration:\n" + z.prettifyError(result.error),
    );
    process.exit(1);
  }

  return result.data;
}

export const env = loadEnv();

export type Env = typeof env;
