import { pathToFileURL } from "node:url";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { pino } from "pino";

/** Any fixed number works; every migrate run must use the same one. */
const MIGRATION_LOCK_ID = 727_001;
const DEFAULT_MIGRATIONS_FOLDER = "./drizzle";

/**
 * Applies pending migrations. A session-level advisory lock makes concurrent
 * runs (two deploys at once) wait for each other instead of racing.
 * Already-applied migrations are skipped, so re-running is safe.
 */
export async function runMigrations(
  connectionString: string,
  migrationsFolder = DEFAULT_MIGRATIONS_FOLDER,
): Promise<void> {
  const client = new Client({
    connectionString,
    application_name: "sonara-migrate",
  });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);
    await migrate(drizzle(client), { migrationsFolder });
  } finally {
    // Ending the session also releases the advisory lock, even after a failure.
    await client.end();
  }
}

/** Only needs DATABASE_URL: does not load the app's full env config. */
async function main(): Promise<void> {
  const logger = pino({ name: "migrate" });
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    logger.fatal("DATABASE_URL is not set");
    process.exit(1);
  }

  logger.info("Applying database migrations");
  try {
    await runMigrations(connectionString);
    logger.info("Database migrations complete");
  } catch (error) {
    logger.fatal({ err: error }, "Database migrations failed");
    process.exit(1);
  }
}

// Run only when executed directly, not when imported (tests).
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  void main();
}
