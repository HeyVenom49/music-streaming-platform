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

    // Access tokens (JWT, HS256). Generate a secret: openssl rand -base64 48
    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_ISSUER: z.string().min(1).default("music-streaming-platform"),
    JWT_AUDIENCE: z.string().min(1).default("music-streaming-api"),
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),

    // Refresh tokens (opaque, stored hashed).
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),

    // Seconds after a refresh token is used during which a retry is treated
    // as a lost respones, not theft. 0 = strict reuse detection.
    REFRESH_REUSE_GRACE_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .max(60)
      .default(10),

    // Login sessions (consumed by AuthSessionService).
    SESSION_MAX_ACTIVE: z.coerce.number().int().positive().default(5),
    SESSION_ABSOLUTE_TTL_DAYS: z.coerce.number().int().positive().default(30),
    SESSION_INACTIVITY_TTL_DAYS: z.coerce.number().int().positive().default(7),

    // Browser orgins allowed to call the API with credentials (CORS) and to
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
      .pipe(z.array(z.url({ protocol: /^https?$/ })).min(1)),

    // Number of reverse proxies in front of the app (for the real client IP).
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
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
  });

function loadEnv(): z.infer<typeof envSchema> {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    // Logger depends on env, so console is the only option here.
    console.error(
      "Invalid environment configuration:\n" + z.prettifyError(result.error),
    );
    process.exit(1);
  }

  return result.data;
}

export const env = loadEnv();

export type Env = typeof env;
