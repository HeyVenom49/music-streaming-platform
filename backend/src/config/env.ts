import "dotenv/config";
import { z } from "zod";

/**
 * Validated runtime configuration.
 *
 * Parsed once at import time: if any variable is missing or invalid,
 * the process exits before the server accepts traffic.
 */

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });

const envSchema = z.object({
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
