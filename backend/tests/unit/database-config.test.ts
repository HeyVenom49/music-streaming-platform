import { describe, expect, it } from "vitest";

import { buildPoolConfig } from "../../src/config/database.js";

const base = {
  connectionString: "postgresql://user:pass@localhost:5432/db",
  max: 7,
  statementTimeoutMs: 10_000,
};

describe("buildPoolConfig", () => {
  it("passes the connection string and pool size through", () => {
    const config = buildPoolConfig(base);

    expect(config.connectionString).toBe(base.connectionString);
    expect(config.max).toBe(7);
  });

  it("sets the server-side statement timeout", () => {
    expect(buildPoolConfig(base).statement_timeout).toBe(10_000);
  });

  it("keeps the client-side backstop later than the server timeout", () => {
    const config = buildPoolConfig(base);

    expect(config.query_timeout).toBeGreaterThan(
      config.statement_timeout as number,
    );
    expect(config.query_timeout).toBe(12_000);
  });

  it("ends sessions that sit idle inside a transaction", () => {
    expect(buildPoolConfig(base).idle_in_transaction_session_timeout).toBe(
      10_000,
    );
  });

  it("names the connections so they can be told apart in pg_stat_activity", () => {
    expect(buildPoolConfig(base).application_name).toBe("sonara-api");
  });

  it("follows the configured timeout", () => {
    const config = buildPoolConfig({ ...base, statementTimeoutMs: 2_500 });

    expect(config.statement_timeout).toBe(2_500);
    expect(config.query_timeout).toBe(4_500);
    expect(config.idle_in_transaction_session_timeout).toBe(2_500);
  });

  it("keeps connection and idle timeouts bounded", () => {
    const config = buildPoolConfig(base);

    expect(config.connectionTimeoutMillis).toBeGreaterThan(0);
    expect(config.idleTimeoutMillis).toBeGreaterThan(0);
  });
});
