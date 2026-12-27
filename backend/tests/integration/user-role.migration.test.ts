import { randomUUID } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { runMigrations } from "../../src/scripts/migrate.js";

const MIGRATION_TAG = "0005_user_role";
const migrationsFolder = path.join(process.cwd(), "drizzle");

const adminUrl = process.env.TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TEST_DATABASE_URL is not set");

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

/** A copy of the migrations folder that stops just before `0005_user_role`. */
function migrationsBeforeUserRole(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "migrations-before-role-"));
  cpSync(migrationsFolder, dir, { recursive: true });
  const journalPath = path.join(dir, "meta/_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries: { tag: string }[];
  };
  const index = journal.entries.findIndex((e) => e.tag === MIGRATION_TAG);
  if (index === -1) {
    throw new Error(`${MIGRATION_TAG} is not in the migration journal`);
  }
  const before = journal.entries.slice(0, index);
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: before }));
  return dir;
}

const scratch: string[] = [];
const tempDirs: string[] = [];

afterAll(async () => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  for (const name of scratch) {
    await withClient(adminUrl, (c) =>
      c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
    );
  }
});

describe("0005_user_role migration", () => {
  it("defaults existing and new users to listener and enforces the enum", async () => {
    const name = `rolemig_${randomUUID().replaceAll("-", "").slice(0, 12)}_test`;
    await withClient(adminUrl, (c) => c.query(`CREATE DATABASE ${name}`));
    scratch.push(name);
    const url = urlFor(name);

    const beforeDir = migrationsBeforeUserRole();
    tempDirs.push(beforeDir);
    await runMigrations(url, beforeDir);

    await withClient(url, (c) =>
      c.query(
        `INSERT INTO users (email, username, display_name, password_hash)
         VALUES ('existing@example.test', 'existinguser', 'Existing User', 'x')`,
      ),
    );

    await runMigrations(url, migrationsFolder);

    await withClient(url, async (c) => {
      const existing = await c.query(
        `SELECT role FROM users WHERE username = 'existinguser'`,
      );
      expect(existing.rows[0].role).toBe("listener");

      await c.query(
        `INSERT INTO users (email, username, display_name, password_hash)
         VALUES ('fresh@example.test', 'freshuser', 'Fresh User', 'x')`,
      );
      const fresh = await c.query(
        `SELECT role FROM users WHERE username = 'freshuser'`,
      );
      expect(fresh.rows[0].role).toBe("listener");

      await expect(
        c.query(
          `INSERT INTO users (email, username, display_name, password_hash, role)
           VALUES ('bad@example.test', 'baduser', 'Bad User', 'x', 'superadmin')`,
        ),
      ).rejects.toThrow();
    });
  });
});
