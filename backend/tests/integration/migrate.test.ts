import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMigrations } from "../../src/scripts/migrate.js";

const backendRoot = process.cwd();
const tsx = path.resolve(backendRoot, "../node_modules/.bin/tsx");
const migrationsFolder = path.join(backendRoot, "drizzle");

const journal = JSON.parse(
  readFileSync(path.join(migrationsFolder, "meta/_journal.json"), "utf8"),
) as { entries: unknown[] };
const EXPECTED_MIGRATIONS = journal.entries.length;

const adminUrl = process.env.TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TEST_DATABASE_URL is not set");

/** Same server and credentials as the test DB, a different database name. */
function urlFor(database: string): string {
  const url = new URL(adminUrl as string);
  url.pathname = `/${database}`;
  return url.toString();
}

async function withClient<T>(
  connectionString: string,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

const scratch: string[] = [];

/** A new empty database, dropped in afterAll. */
async function createScratchDatabase(): Promise<string> {
  const name = `migrate_${randomUUID().replaceAll("-", "").slice(0, 16)}_test`;
  await withClient(adminUrl as string, (c) =>
    c.query(`CREATE DATABASE ${name}`),
  );
  scratch.push(name);
  return urlFor(name);
}

const appliedCount = (url: string) =>
  withClient(url, async (c) => {
    const r = await c.query(
      "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
    );
    return r.rows[0].n as number;
  });

const tableExists = (url: string, table: string) =>
  withClient(url, async (c) => {
    const r = await c.query("SELECT to_regclass($1) AS t", [`public.${table}`]);
    return r.rows[0].t !== null;
  });

afterAll(async () => {
  for (const name of scratch) {
    await withClient(adminUrl, (c) =>
      c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
    );
  }
});

describe("runMigrations", () => {
  let url: string;

  beforeAll(async () => {
    url = await createScratchDatabase();
  });

  it("applies every migration to an empty database", async () => {
    await runMigrations(url, migrationsFolder);

    expect(await appliedCount(url)).toBe(EXPECTED_MIGRATIONS);
    expect(await tableExists(url, "users")).toBe(true);
  });

  it("is a no-op when run again", async () => {
    await runMigrations(url, migrationsFolder);
    await runMigrations(url, migrationsFolder);

    expect(await appliedCount(url)).toBe(EXPECTED_MIGRATIONS);
  });

  it("lets parallel runs against a fresh database all succeed (advisory lock)", async () => {
    const fresh = await createScratchDatabase();

    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => runMigrations(fresh, migrationsFolder)),
    );

    expect(results.map((r) => r.status)).toEqual(Array(4).fill("fulfilled"));
    expect(await appliedCount(fresh)).toBe(EXPECTED_MIGRATIONS);
  });

  it("rejects when the database is unreachable", async () => {
    await expect(
      runMigrations(
        "postgresql://nobody:pw@127.0.0.1:1/none",
        migrationsFolder,
      ),
    ).rejects.toThrow();
  });

  it("rejects for a missing migrations folder, and a later run still works", async () => {
    const fresh = await createScratchDatabase();

    await expect(
      runMigrations(fresh, path.join(backendRoot, "no-such-folder")),
    ).rejects.toThrow();

    // The failed run released its lock: this one must not hang.
    await runMigrations(fresh, migrationsFolder);
    expect(await appliedCount(fresh)).toBe(EXPECTED_MIGRATIONS);
  });
});

describe("migrate script (as run by `npm run db:migrate:prod`)", () => {
  const run = (vars: Record<string, string>) => {
    const result = spawnSync(tsx, ["src/scripts/migrate.ts"], {
      cwd: backendRoot,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", ...vars },
      timeout: 30_000,
    });
    return {
      status: result.status,
      output: `${result.stdout}${result.stderr}`,
    };
  };

  it("migrates the database named by DATABASE_URL and exits 0", async () => {
    const fresh = await createScratchDatabase();

    const result = run({ DATABASE_URL: fresh });

    expect(result.status).toBe(0);
    expect(await appliedCount(fresh)).toBe(EXPECTED_MIGRATIONS);
    expect(await tableExists(fresh, "users")).toBe(true);
  });

  it("exits 1 when DATABASE_URL is missing", () => {
    const result = run({});

    expect(result.status).toBe(1);
    expect(result.output).toContain("DATABASE_URL is not set");
  });

  it("exits 1 on failure and never prints the connection string", () => {
    const result = run({
      DATABASE_URL: "postgresql://nobody:s3cr3t-pw@127.0.0.1:1/none",
    });

    expect(result.status).toBe(1);
    expect(result.output).toContain("Database migrations failed");
    expect(result.output).not.toContain("s3cr3t-pw");
  });
});
