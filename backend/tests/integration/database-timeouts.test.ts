import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildPoolConfig } from "../../src/config/database.js";

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("TEST_DATABASE_URL is not set");

const STATEMENT_TIMEOUT_MS = 500;

describe("Database safety timeouts (real PostgreSQL)", () => {
  let pool: Pool;

  beforeAll(() => {
    pool = new Pool(
      buildPoolConfig({
        connectionString: url,
        max: 3,
        statementTimeoutMs: STATEMENT_TIMEOUT_MS,
      }),
    );
    // Same as production: an error on an idle pooled client must not crash.
    pool.on("error", () => undefined);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("applies the settings to every session", async () => {
    const { rows } = await pool.query(
      `SELECT current_setting('statement_timeout') AS statement,
              current_setting('idle_in_transaction_session_timeout') AS idle,
              current_setting('application_name') AS app`,
    );

    expect(rows[0]).toEqual({
      statement: `${STATEMENT_TIMEOUT_MS}ms`,
      idle: `${STATEMENT_TIMEOUT_MS}ms`,
      app: "sonara-api",
    });
  });

  it("cancels a statement that runs too long", async () => {
    const started = Date.now();

    await expect(pool.query("SELECT pg_sleep(5)")).rejects.toMatchObject({
      code: "57014", // query_canceled
    });

    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it("lets quick statements through", async () => {
    const { rows } = await pool.query("SELECT 1 AS ok");

    expect(rows[0].ok).toBe(1);
  });

  it("keeps working after a cancelled statement", async () => {
    await expect(pool.query("SELECT pg_sleep(5)")).rejects.toThrow();

    const { rows } = await pool.query("SELECT 2 AS ok");
    expect(rows[0].ok).toBe(2);
  });

  it("cancels a statement stuck waiting for a lock", async () => {
    const holder = await pool.connect();
    const waiter = await pool.connect();
    try {
      // A session-level lock outside any transaction, so the holder never
      // trips the idle-in-transaction timeout and keeps the lock throughout.
      await holder.query("SELECT pg_advisory_lock(424242)");

      // The same lock from another session waits, then is cancelled.
      await expect(
        waiter.query("SELECT pg_advisory_lock(424242)"),
      ).rejects.toMatchObject({ code: "57014" });
    } finally {
      // Destroying the connections also drops any session-level lock.
      holder.release(true);
      waiter.release(true);
    }
  });

  it("ends a session left idle inside a transaction", async () => {
    const client = await pool.connect();
    // The server closes this connection; without a listener the client's
    // error event would be thrown as an uncaught exception.
    client.on("error", () => undefined);

    try {
      await client.query("BEGIN");
      await client.query("SELECT 1");
      await new Promise((resolve) =>
        setTimeout(resolve, STATEMENT_TIMEOUT_MS * 3),
      );

      await expect(client.query("SELECT 1")).rejects.toThrow();
    } finally {
      client.release(true); // discard the broken connection
    }

    // The pool recovers with a fresh connection.
    const { rows } = await pool.query("SELECT 3 AS ok");
    expect(rows[0].ok).toBe(3);
  });
});
