import "dotenv/config";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../../src/database/schema/index.js";

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error("TEST_DATABASE_URL is not set");

export const testPool = new Pool({ connectionString, max: 5 });

export const testDb = drizzle(testPool, { schema });

export async function closeTestDatabase() {
  await testPool.end();
}
