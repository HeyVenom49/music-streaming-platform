import "dotenv/config";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

export default async function setup() {
  const url = process.env.TEST_DATABASE_URL;

  if (!url) throw new Error("TEST_DATABASE_URL is not set");

  const parsed = new URL(url);
  if (!parsed.hostname || !parsed.pathname.endsWith("_test")) {
    throw new Error("TEST_DATABASE_URL must point to a *_test database");
  }

  const pool = new Pool({ connectionString: url, max: 1 });

  try {
    await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });
  } finally {
    await pool.end();
  }
}
