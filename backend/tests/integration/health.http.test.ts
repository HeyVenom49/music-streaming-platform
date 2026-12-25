import pino from "pino";
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";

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
};

const OK = { success: true, data: { status: "ok" } };

function build(checkDatabase: () => Promise<void>) {
  return createApp({
    db: testDb,
    logger: pino({ level: "silent" }),
    env: baseEnv,
    checkDatabase,
  }).express;
}

afterAll(async () => {
  await closeTestDatabase();
});

describe("Health probes", () => {
  it("reports liveness without touching the database", async () => {
    const checkDatabase = vi.fn(async () => {
      throw new Error("database down");
    });
    const app = build(checkDatabase);

    const response = await request(app).get("/health/live");

    expect(response.status).toBe(200);
    expect(response.body).toEqual(OK);
    expect(checkDatabase).not.toHaveBeenCalled();
  });

  it.each(["/health", "/health/ready"])(
    "reports readiness on %s when the database answers",
    async (path) => {
      const checkDatabase = vi.fn(async () => undefined);
      const response = await request(build(checkDatabase)).get(path);

      expect(response.status).toBe(200);
      expect(response.body).toEqual(OK);
      expect(checkDatabase).toHaveBeenCalledOnce();
    },
  );

  it.each(["/health", "/health/ready"])(
    "returns 503 on %s when the database check fails",
    async (path) => {
      const app = build(async () => {
        throw new Error("database down");
      });

      const response = await request(app).get(path);

      expect(response.status).toBe(503);
      expect(response.body).toEqual({
        success: false,
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "Database unavailable",
        },
      });
    },
  );
});
