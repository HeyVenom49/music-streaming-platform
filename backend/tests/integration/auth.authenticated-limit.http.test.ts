import { randomUUID } from "node:crypto";

import { like } from "drizzle-orm";
import pino from "pino";
import request from "supertest";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { env, type Env } from "../../src/config/env.js";
import { createApp } from "../../src/container.js";
import { users } from "../../src/database/schema/auth/users.schema.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "authlimit-";
const PASSWORD = "Tr0ub4dor&3-lunar-orbit-77";
const ORIGIN = "http://localhost:5173";
const BASE = "/api/v1/auth";
const LIMIT = 5;

const baseEnv: Env = {
  ...env,
  NODE_ENV: "test",
  JWT_ACCESS_SECRET: "test-secret-that-is-at-least-32-characters-long",
  JWT_ISSUER: "test-issuer",
  JWT_AUDIENCE: "test-audience",
  SESSION_MAX_ACTIVE: 50,
  CORS_ALLOWED_ORIGINS: [ORIGIN],
  TRUST_PROXY: 0,
  REDIS_URL: undefined, // memory-backed limiters
  RATE_LIMIT_LOGIN_IP_MAX: 100_000,
  RATE_LIMIT_LOGIN_ACCOUNT_MAX: 100_000,
  RATE_LIMIT_REGISTER_IP_MAX: 100_000,
  RATE_LIMIT_REFRESH_IP_MAX: 100_000,
  RATE_LIMIT_AUTHENTICATED_MAX: LIMIT,
};

const build = (overrides: Partial<Env> = {}) =>
  createApp({
    db: testDb,
    logger: pino({ level: "silent" }),
    env: { ...baseEnv, ...overrides },
    checkDatabase: async () => undefined,
  }).express;

type TestApp = ReturnType<typeof build>;

/** Registers a fresh user and returns its access token. */
async function signUp(app: TestApp): Promise<string> {
  const id = randomUUID().replaceAll("-", "");
  const response = await request(app)
    .post(`${BASE}/register`)
    .send({
      email: `${EMAIL_PREFIX}${id}@example.com`,
      username: `al_${id.slice(0, 20)}`,
      displayName: "Auth Limit",
      password: PASSWORD,
    });
  expect(response.status).toBe(201);
  return response.body.data.accessToken as string;
}

const me = (app: TestApp, token: string) =>
  request(app).get(`${BASE}/me`).set("Authorization", `Bearer ${token}`);

// Hooks live at file level so the pool outlives both describe blocks.
afterEach(async () => {
  await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
});

afterAll(async () => {
  await closeTestDatabase();
});

describe("Authenticated-user rate limit (HTTP)", () => {
  it("blocks a user after the allowance with 429 and Retry-After", async () => {
    const app = build();
    const token = await signUp(app);

    for (let i = 0; i < LIMIT; i++) {
      expect((await me(app, token)).status).toBe(200);
    }
    const blocked = await me(app, token);

    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("RATE_LIMITED");
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThanOrEqual(1);
  });

  it("shares one allowance across all bearer routes", async () => {
    const app = build();
    const token = await signUp(app);
    const auth = { Authorization: `Bearer ${token}` };

    await request(app).get(`${BASE}/me`).set(auth);
    await request(app).get(`${BASE}/sessions`).set(auth);
    await request(app).get(`${BASE}/me`).set(auth);
    await request(app).get(`${BASE}/sessions`).set(auth);
    await request(app).get(`${BASE}/me`).set(auth);

    expect((await request(app).get(`${BASE}/sessions`).set(auth)).status).toBe(
      429,
    );
    expect((await request(app).post(`${BASE}/logout`).set(auth)).status).toBe(
      429,
    );
  });

  it("counts per user: another user on the same IP is unaffected", async () => {
    const app = build();
    const heavy = await signUp(app);
    const light = await signUp(app);

    for (let i = 0; i < LIMIT; i++) await me(app, heavy);

    expect((await me(app, heavy)).status).toBe(429);
    expect((await me(app, light)).status).toBe(200);
  });

  it("does not count requests that fail authentication", async () => {
    const app = build();
    const token = await signUp(app);

    for (let i = 0; i < LIMIT * 3; i++) {
      expect((await me(app, "not-a-token")).status).toBe(401);
    }
    expect((await request(app).get(`${BASE}/me`)).status).toBe(401);

    expect((await me(app, token)).status).toBe(200);
  });

  it("does not limit the public auth routes", async () => {
    const app = build();
    for (let i = 0; i < LIMIT * 3; i++) {
      const response = await request(app)
        .post(`${BASE}/login`)
        .send({ email: "nobody@example.com", password: PASSWORD });
      expect(response.status).toBe(401);
    }
  });

  it("restores access in a fresh window (fresh app = empty counters)", async () => {
    const token = await signUp(build());
    const first = build();
    for (let i = 0; i < LIMIT; i++) await me(first, token);
    expect((await me(first, token)).status).toBe(429);

    expect((await me(build(), token)).status).toBe(200);
  });
});

describe("Cache-Control: no-store on /api/v1/auth", () => {
  const expectNoStore = (response: request.Response) =>
    expect(response.headers["cache-control"]).toBe("no-store");

  it("is set on success responses", async () => {
    const app = build();
    const token = await signUp(app);
    expectNoStore(await me(app, token));
    expectNoStore(
      await request(app)
        .get(`${BASE}/sessions`)
        .set("Authorization", `Bearer ${token}`),
    );
  });

  it("is set on the register response that carries tokens", async () => {
    const app = build();
    const id = randomUUID().replaceAll("-", "");
    const response = await request(app)
      .post(`${BASE}/register`)
      .send({
        email: `${EMAIL_PREFIX}${id}@example.com`,
        username: `al_${id.slice(0, 20)}`,
        displayName: "Auth Limit",
        password: PASSWORD,
      });
    expect(response.status).toBe(201);
    expectNoStore(response);
  });

  it("is set on error responses: 400, 401, 404, 413 and 429", async () => {
    const app = build();
    const token = await signUp(app);

    expectNoStore(await request(app).post(`${BASE}/login`).send({}));
    expectNoStore(await me(app, "bad"));
    expectNoStore(await request(app).get(`${BASE}/does-not-exist`));
    expectNoStore(
      await request(app)
        .post(`${BASE}/login`)
        .send({ email: "a@example.com", password: "x".repeat(20_000) }),
    );
    for (let i = 0; i < LIMIT; i++) await me(app, token);
    const limited = await me(app, token);
    expect(limited.status).toBe(429);
    expectNoStore(limited);
  });

  it("is not forced on routes outside /api/v1/auth", async () => {
    const response = await request(build()).get("/health");
    expect(response.headers["cache-control"]).not.toBe("no-store");
  });
});
