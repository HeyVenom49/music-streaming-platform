import pino from "pino";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";

import { env, type Env } from "../../src/config/env.js";
import { createApp } from "../../src/container.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const ORIGIN = "http://localhost:5173";

const baseEnv: Env = {
  ...env,
  NODE_ENV: "test",
  JWT_ACCESS_SECRET: "test-secret-that-is-at-least-32-characters-long",
  JWT_ISSUER: "test-issuer",
  JWT_AUDIENCE: "test-audience",
  CORS_ALLOWED_ORIGINS: [ORIGIN],
  TRUST_PROXY: 0,
  REDIS_URL: undefined,
  RATE_LIMIT_CATALOG_MAX: 2,
};

afterAll(async () => {
  await closeTestDatabase();
});

describe("Catalog rate limiting (HTTP)", () => {
  it("returns 429 with Retry-After once the catalog allowance is exhausted", async () => {
    const app = createApp({
      db: testDb,
      logger: pino({ level: "silent" }),
      env: baseEnv,
      checkDatabase: async () => undefined,
    }).express;

    expect((await request(app).get("/api/v1/genres")).status).toBe(200);
    expect((await request(app).get("/api/v1/artists")).status).toBe(200);

    const blocked = await request(app).get("/api/v1/genres");
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({
      success: false,
      error: { code: "RATE_LIMITED" },
    });
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
  });
});
