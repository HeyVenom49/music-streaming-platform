import { randomUUID } from "node:crypto";

import { like } from "drizzle-orm";
import pino from "pino";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { env, type Env } from "../../src/config/env.js";
import { closeRedis, createRedis } from "../../src/config/redis.js";
import { createApp } from "../../src/container.js";
import { hashRateLimitKey } from "../../src/shared/rate-limit/rate-limiter.js";
import { users } from "../../src/database/schema/auth/users.schema.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "ratelimit-";
const PASSWORD = "Tr0ub4dor&3-lunar-orbit-77";
const ORIGIN = "http://localhost:5173";
const BASE = "/api/v1/auth";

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
};

/** A fresh app per call, so every test starts with empty counters. */
const build = (overrides: Partial<Env> = {}) =>
  createApp({
    db: testDb,
    logger: pino({ level: "silent" }),
    env: { ...baseEnv, ...overrides },
    checkDatabase: async () => undefined,
  }).express;

describe("Auth rate limiting (HTTP)", () => {
  let email: string;
  let username: string;

  beforeEach(() => {
    const id = randomUUID().replaceAll("-", "");
    email = `${EMAIL_PREFIX}${id}@example.com`;
    username = `rl_${id.slice(0, 20)}`;
  });

  afterEach(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  const register = (app: ReturnType<typeof build>, overrides = {}) =>
    request(app)
      .post(`${BASE}/register`)
      .send({
        email,
        username,
        displayName: "Rate Limit",
        password: PASSWORD,
        ...overrides,
      });

  const login = (
    app: ReturnType<typeof build>,
    password = PASSWORD,
    address = email,
  ) => request(app).post(`${BASE}/login`).send({ email: address, password });

  const expectLimited = (response: request.Response) => {
    expect(response.status).toBe(429);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe("RATE_LIMITED");
    const retryAfter = Number(response.headers["retry-after"]);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
  };

  describe("per-IP limits", () => {
    it("limits /register, counting every attempt", async () => {
      const app = build({ RATE_LIMIT_REGISTER_IP_MAX: 2 });

      // Invalid bodies still count: the limiter runs before validation.
      await request(app).post(`${BASE}/register`).send({}).expect(400);
      await request(app).post(`${BASE}/register`).send({}).expect(400);

      expectLimited(await register(app));
    });

    it("limits /login per IP even for different accounts", async () => {
      const app = build({ RATE_LIMIT_LOGIN_IP_MAX: 3 });

      for (let i = 0; i < 3; i++) {
        await login(app, PASSWORD, `nobody-${i}@example.com`).expect(401);
      }
      expectLimited(await login(app, PASSWORD, "another@example.com"));
    });

    it("limits /refresh, but forged origins do not use the allowance", async () => {
      const app = build({ RATE_LIMIT_REFRESH_IP_MAX: 2 });
      const refresh = (origin: string) =>
        request(app)
          .post(`${BASE}/refresh`)
          .set("Origin", origin)
          .set("Cookie", "refresh_token=nope");

      // Wrong origin: refused by the origin guard before the limiter counts.
      for (let i = 0; i < 5; i++) {
        await refresh("https://evil.example").expect(403);
      }
      await refresh(ORIGIN).expect(401);
      await refresh(ORIGIN).expect(401);
      expectLimited(await refresh(ORIGIN));
    });

    it("keeps counters independent per app instance (fresh limiters)", async () => {
      const a = build({ RATE_LIMIT_LOGIN_IP_MAX: 1 });
      const b = build({ RATE_LIMIT_LOGIN_IP_MAX: 1 });

      await login(a).expect(401);
      expectLimited(await login(a));
      await login(b).expect(401);
    });
  });

  describe.skipIf(!process.env.TEST_REDIS_URL)("Redis-backed", () => {
    it("shares the account lock between two app instances", async () => {
      const logger = pino({ level: "silent" });
      const redis = createRedis(process.env.TEST_REDIS_URL as string, logger);
      await new Promise<void>((resolve) => redis.once("ready", resolve));

      try {
        const make = () =>
          createApp({
            db: testDb,
            logger,
            env: { ...baseEnv, RATE_LIMIT_LOGIN_ACCOUNT_MAX: 2 },
            checkDatabase: async () => undefined,
            redis,
          }).express;
        const first = make();
        const second = make();

        await login(first, "wrong-password-123").expect(401);
        await login(second, "wrong-password-123").expect(401);
        // Two failures spread over two instances: both are now locked.
        expectLimited(await login(first));
        expectLimited(await login(second));
      } finally {
        await redis.del(
          `rl:login-account:${hashRateLimitKey(email)}`,
          "rl:login-ip:127.0.0.1",
        );
        await closeRedis(redis);
      }
    });
  });

  describe("per-account failed-login limit", () => {
    it("locks the account after too many failures, even with the right password", async () => {
      const app = build({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: 3 });
      await register(app).expect(201);

      for (let i = 0; i < 3; i++) {
        await login(app, "wrong-password-123").expect(401);
      }

      const locked = await login(app);
      expectLimited(locked);
    });

    it("applies to unknown emails too, so lockout does not reveal accounts", async () => {
      const app = build({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: 2 });
      const ghost = `${EMAIL_PREFIX}ghost-${randomUUID()}@example.com`;

      await login(app, PASSWORD, ghost).expect(401);
      await login(app, PASSWORD, ghost).expect(401);
      expectLimited(await login(app, PASSWORD, ghost));
    });

    it("does not count successful logins", async () => {
      const app = build({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: 2 });
      await register(app).expect(201);

      for (let i = 0; i < 6; i++) {
        await login(app).expect(200);
      }
    });

    it("resets the failure count after a successful login", async () => {
      const app = build({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: 3 });
      await register(app).expect(201);

      await login(app, "wrong-password-123").expect(401);
      await login(app, "wrong-password-123").expect(401);
      await login(app).expect(200); // resets the counter

      await login(app, "wrong-password-123").expect(401);
      await login(app, "wrong-password-123").expect(401);
      await login(app).expect(200); // still allowed: only 2 failures since reset
    });

    it("treats email case and spacing as the same account", async () => {
      const app = build({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: 2 });
      await register(app).expect(201);

      await login(app, "wrong-password-123", email.toUpperCase()).expect(401);
      await login(app, "wrong-password-123", ` ${email} `).expect(401);
      expectLimited(await login(app));
    });

    it("keeps accounts independent", async () => {
      const app = build({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: 2 });
      await register(app).expect(201);
      const other = `${EMAIL_PREFIX}other-${randomUUID()}@example.com`;

      await login(app, "wrong-password-123").expect(401);
      await login(app, "wrong-password-123").expect(401);
      expectLimited(await login(app));

      await login(app, PASSWORD, other).expect(401); // not locked, just unknown
    });

    describe("parallel bursts", () => {
      const BURST = 30;
      const LIMIT = 5;

      it("lets only the allowed number of simultaneous wrong guesses through", async () => {
        const app = build({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: LIMIT });
        await register(app).expect(201);

        const responses = await Promise.all(
          Array.from({ length: BURST }, () => login(app, "wrong-password-123")),
        );

        const processed = responses.filter((r) => r.status === 401).length;
        const blocked = responses.filter((r) => r.status === 429).length;
        expect(processed).toBe(LIMIT);
        expect(blocked).toBe(BURST - LIMIT);
      });

      it("does the same for an email that does not exist", async () => {
        const app = build({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: LIMIT });
        const ghost = `${EMAIL_PREFIX}ghost-${randomUUID()}@example.com`;

        const responses = await Promise.all(
          Array.from({ length: BURST }, () => login(app, PASSWORD, ghost)),
        );

        expect(responses.filter((r) => r.status === 401)).toHaveLength(LIMIT);
        expect(responses.filter((r) => r.status === 429)).toHaveLength(
          BURST - LIMIT,
        );
      });

      it("blocks the right password too once a burst has used the allowance", async () => {
        const app = build({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: LIMIT });
        await register(app).expect(201);

        await Promise.all(
          Array.from({ length: BURST }, () => login(app, "wrong-password-123")),
        );

        expectLimited(await login(app));
      });
    });
  });
});
