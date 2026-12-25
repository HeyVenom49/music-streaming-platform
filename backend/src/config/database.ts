import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "../database/schema/index.js";
import { Pool, type PoolConfig } from "pg";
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

export interface PoolSettings {
  connectionString: string;
  max: number;
  statementTimeoutMs: number;
}

/**
 * Pool options, including the safety timeouts. Kept as a pure function so the
 * values can be tested without opening a connection.
 */
export function buildPoolConfig(settings: PoolSettings): PoolConfig {
  return {
    connectionString: settings.connectionString,
    max: settings.max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: "sonara-api",
    // Server side: PostgreSQL cancels the statement (lock waits count too).
    statement_timeout: settings.statementTimeoutMs,
    // Client side backstop, slightly later, in case the server cannot answer.
    query_timeout: settings.statementTimeoutMs + 2_000,
    // A transaction left open and idle (lost client, crashed handler) would
    // hold its row locks; PostgreSQL ends its session instead.
    idle_in_transaction_session_timeout: settings.statementTimeoutMs,
  };
}

export const pool = new Pool(
  buildPoolConfig({
    connectionString: env.DATABASE_URL,
    max: env.DB_POOL_MAX,
    statementTimeoutMs: env.DB_STATEMENT_TIMEOUT_MS,
  }),
);

// Without a listener, an error on an idle pooled client crashes the process.
pool.on("error", (error) => {
  logger.error({ err: error }, "Unexpected error on idle PostgreSQL client");
});

export const db: Database = drizzle(pool, { schema });

/** Throws if PostgreSQL is unreachable. Used at startup and by /health. */
export async function checkDatabaseConnection(): Promise<void> {
  await pool.query("SELECT 1");
}
