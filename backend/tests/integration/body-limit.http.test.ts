import pino from "pino";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";

import { env, type Env } from "../../src/config/env.js";
import { createApp } from "../../src/container.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const BASE = "/api/v1/auth";

const baseEnv: Env = {
  ...env,
  NODE_ENV: "test",
  JWT_ACCESS_SECRET: "test-secret-that-is-at-least-32-characters-long",
  JWT_ISSUER: "test-issuer",
  JWT_AUDIENCE: "test-audience",
  CORS_ALLOWED_ORIGINS: ["http://localhost:5173"],
  TRUST_PROXY: 0,
  REDIS_URL: undefined,
  RATE_LIMIT_LOGIN_IP_MAX: 100_000,
  RATE_LIMIT_LOGIN_ACCOUNT_MAX: 100_000,
  RATE_LIMIT_REGISTER_IP_MAX: 100_000,
  RATE_LIMIT_REFRESH_IP_MAX: 100_000,
  RATE_LIMIT_FORGOT_PASSWORD_IP_MAX: 100_000,
  RATE_LIMIT_FORGOT_PASSWORD_ACCOUNT_MAX: 100_000,
  RATE_LIMIT_RESET_PASSWORD_IP_MAX: 100_000,
};

const build = (overrides: Partial<Env> = {}) =>
  createApp({
    db: testDb,
    logger: pino({ level: "silent" }),
    env: { ...baseEnv, ...overrides },
    checkDatabase: async () => undefined,
  }).express;

/** A syntactically valid JSON body of roughly `bytes` bytes. */
const jsonOfSize = (bytes: number): string =>
  JSON.stringify({ email: "a@example.com", padding: "x".repeat(bytes) });

const postJson = (app: ReturnType<typeof build>, path: string, body: string) =>
  request(app).post(path).set("Content-Type", "application/json").send(body);

describe("Request body limits", () => {
  afterAll(async () => {
    await closeTestDatabase();
  });

  describe.each(["/register", "/login", "/forgot-password", "/reset-password"])(
    "POST %s",
    (path) => {
      it("refuses a body over the auth limit with 413", async () => {
        const response = await postJson(
          build(),
          `${BASE}${path}`,
          jsonOfSize(20_000),
        );

        expect(response.status).toBe(413);
        expect(response.body.success).toBe(false);
        expect(response.body.error.code).toBe("PAYLOAD_TOO_LARGE");
      });

      it("lets a body just under the limit through to validation", async () => {
        const response = await postJson(
          build(),
          `${BASE}${path}`,
          jsonOfSize(15_000),
        );

        // Unknown field -> strict schema -> 400. The point: not 413.
        expect(response.status).toBe(400);
        expect(response.body.error.code).toBe("VALIDATION_ERROR");
      });
    },
  );

  it("rejects oversized bodies before the rate limiter counts them", async () => {
    const app = build({ RATE_LIMIT_LOGIN_IP_MAX: 1 });

    for (let i = 0; i < 3; i++) {
      await postJson(app, `${BASE}/login`, jsonOfSize(20_000)).expect(413);
    }
    // The single allowed attempt is still available.
    await request(app)
      .post(`${BASE}/login`)
      .send({ email: "nobody@example.com", password: "whatever-password-1" })
      .expect(401);
  });

  it("keeps the larger default limit outside the auth routes", async () => {
    const response = await postJson(
      build(),
      "/api/v1/other",
      jsonOfSize(20_000),
    );

    expect(response.status).toBe(404);
  });
});
