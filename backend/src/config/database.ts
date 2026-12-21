import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "../database/schema/index.js";
import { Pool } from "pg";
import { env } from "./env.js";
import { logger } from "./logger.js";

export type Database = NodePgDatabase<typeof schema>;

/** The `tx` object Drizzle passes to `db.transaction(async (tx) => ...)`. */

export type DbTransaction = Parameters<
  Parameters<Database["transaction"]>[0]
>[0];

/**
 * Anything that can run a query: the root database or an open transaction.
 * Repositories accept this so services decide where transactions begin and end.
 */
export type DbClient = Database | DbTransaction;

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

// Without a listener, an error on an idle pooled client crashes the process.
pool.on("error", (error) => {
  logger.error({ err: error }, "Unexpected error on idle PostgreSQL client");
});

export const db: Database = drizzle(pool, { schema });

/** Throws if PostgreSQL is unreachable. Used at startup and by /health. */
export async function checkDatabaseConnection(): Promise<void> {
  await pool.query("SELECT 1");
}
