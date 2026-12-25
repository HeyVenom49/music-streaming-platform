import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";

import { like } from "drizzle-orm";
import pino from "pino";
import request from "supertest";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { env, type Env } from "../../src/config/env.js";
import { createApp } from "../../src/container.js";
import { users } from "../../src/database/schema/auth/users.schema.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "secevents-";
const PASSWORD = "Tr0ub4dor&3-lunar-orbit-77";
const WRONG_PASSWORD = "Wr0ng-Passw0rd-entirely-different-99";
const RESET_TOKEN = "reset-token-that-is-long-enough-0123456789abcdef";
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
  REDIS_URL: undefined,
  RATE_LIMIT_LOGIN_IP_MAX: 100_000,
  RATE_LIMIT_LOGIN_ACCOUNT_MAX: 100_000,
  RATE_LIMIT_REGISTER_IP_MAX: 100_000,
  RATE_LIMIT_REFRESH_IP_MAX: 100_000,
  RATE_LIMIT_RESET_PASSWORD_IP_MAX: 100_000,
};

interface LogLine {
  event?: string;
  ip?: string;
  path?: string;
  retryAfterSeconds?: number;
  level: number;
  [key: string]: unknown;
}

describe("Security event logs (HTTP)", () => {
  let lines: string[];
  let email: string;

  /** Everything the logger wrote, as raw text and as parsed events. */
  const raw = () => lines.join("");
  const events = (): LogLine[] =>
    lines
      .map((line) => JSON.parse(line) as LogLine)
      .filter((entry) => typeof entry.event === "string");
  const eventNames = () => events().map((entry) => entry.event);

  const build = (overrides: Partial<Env> = {}) => {
    const sink = new Writable({
      write(chunk, _encoding, done) {
        lines.push(String(chunk));
        done();
      },
    });
    return createApp({
      db: testDb,
      logger: pino({ level: "debug" }, sink),
      env: { ...baseEnv, ...overrides },
      checkDatabase: async () => undefined,
    }).express;
  };

  const register = (app: ReturnType<typeof build>) =>
    request(app)
      .post(`${BASE}/register`)
      .send({
        email,
        username: `se_${randomUUID().replaceAll("-", "").slice(0, 20)}`,
        displayName: "Sec Events",
        password: PASSWORD,
      });

  const login = (
    app: ReturnType<typeof build>,
    password = PASSWORD,
    address = email,
  ) => request(app).post(`${BASE}/login`).send({ email: address, password });

  beforeEach(() => {
    lines = [];
    email = `${EMAIL_PREFIX}${randomUUID().replaceAll("-", "")}@example.com`;
  });

  afterEach(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  describe("auth.login_failed", () => {
    it("is logged for a wrong password, with the client IP", async () => {
      const app = build();
      await register(app);
      lines.length = 0;

      expect((await login(app, WRONG_PASSWORD)).status).toBe(401);

      const found = events().filter((e) => e.event === "auth.login_failed");
      expect(found).toHaveLength(1);
      expect(found[0]?.ip).toEqual(expect.any(String));
      expect(found[0]?.level).toBe(40); // warn
    });

    it("is logged for an unknown email, identical in shape", async () => {
      const app = build();
      const known = build();
      await register(known);
      lines.length = 0;

      await login(app, PASSWORD, `nobody-${email}`);
      const unknown = events().find((e) => e.event === "auth.login_failed");
      lines.length = 0;
      await login(known, WRONG_PASSWORD);
      const wrong = events().find((e) => e.event === "auth.login_failed");

      expect(Object.keys(unknown ?? {}).sort()).toEqual(
        Object.keys(wrong ?? {}).sort(),
      );
    });

    it("is not logged for a successful login", async () => {
      const app = build();
      await register(app);
      lines.length = 0;

      expect((await login(app)).status).toBe(200);

      expect(eventNames()).toEqual([]);
    });
  });

  describe("rate limiting", () => {
    it("logs auth.rate_limited with the path when the IP limit is hit", async () => {
      const app = build({ RATE_LIMIT_LOGIN_IP_MAX: 2 });
      await login(app);
      await login(app);
      lines.length = 0;

      const blocked = await login(app);

      expect(blocked.status).toBe(429);
      const found = events().filter((e) => e.event === "auth.rate_limited");
      expect(found).toHaveLength(1);
      expect(found[0]?.path).toBe(`${BASE}/login`);
      expect(found[0]?.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(eventNames()).not.toContain("auth.account_locked");
    });

    it("logs auth.account_locked, not auth.rate_limited, for an account lockout", async () => {
      const app = build({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: 2 });
      await register(app);
      await login(app, WRONG_PASSWORD);
      await login(app, WRONG_PASSWORD);
      lines.length = 0;

      const locked = await login(app, WRONG_PASSWORD);

      expect(locked.status).toBe(429);
      expect(eventNames()).toEqual(["auth.account_locked"]);
    });

    it("does not log the path's query string", async () => {
      const app = build({ RATE_LIMIT_LOGIN_IP_MAX: 1 });
      await request(app).post(`${BASE}/login?secret=hunter2`).send({});
      lines.length = 0;

      await request(app).post(`${BASE}/login?secret=hunter2`).send({});

      const found = events().find((e) => e.event === "auth.rate_limited");
      expect(found?.path).toBe(`${BASE}/login`);
      expect(raw()).not.toContain("hunter2");
    });
  });

  describe("auth.reset_token_rejected", () => {
    it("is logged for an unknown reset token", async () => {
      const app = build();

      const response = await request(app)
        .post(`${BASE}/reset-password`)
        .send({ token: RESET_TOKEN, newPassword: PASSWORD });

      expect(response.status).toBe(400);
      expect(eventNames()).toEqual(["auth.reset_token_rejected"]);
    });
  });

  describe("auth.verification_token_rejected", () => {
    it("is logged for an unknown verification token, without the token", async () => {
      const app = build();
      const token = "unknown-verification-token-0123456789";

      const response = await request(app)
        .post(`${BASE}/verify-email`)
        .send({ token });

      expect(response.status).toBe(400);
      expect(eventNames()).toEqual(["auth.verification_token_rejected"]);
      expect(raw()).not.toContain(token);
    });
  });

  describe("auth.rate_limited on resend", () => {
    it("logs a resend cap as rate_limited, not as an account lockout", async () => {
      const app = build({ RATE_LIMIT_RESEND_VERIFICATION_MAX: 1 });
      const registered = await register(app);
      expect(registered.status).toBe(201);
      const accessToken = registered.body.data.accessToken as string;
      lines = [];

      const resend = () =>
        request(app)
          .post(`${BASE}/resend-verification`)
          .set("Authorization", `Bearer ${accessToken}`);

      await resend().expect(204);
      const limited = await resend();
      expect(limited.status).toBe(429);
      expect(eventNames()).toEqual(["auth.rate_limited"]);
      expect(eventNames()).not.toContain("auth.account_locked");
    });
  });

  describe("silence and secrecy", () => {
    it("logs no security event for client validation errors", async () => {
      const app = build();

      await request(app).post(`${BASE}/login`).send({});
      await request(app)
        .post(`${BASE}/login`)
        .set("Content-Type", "application/json")
        .send("{bad json");

      expect(eventNames()).toEqual([]);
    });

    it("never writes the email, passwords or tokens to the log", async () => {
      const app = build({
        RATE_LIMIT_LOGIN_ACCOUNT_MAX: 2,
        RATE_LIMIT_LOGIN_IP_MAX: 6,
      });
      await register(app);
      // Register logs a verification email through the dev-only log transport,
      // which prints the recipient. Production refuses that transport.
      await vi.waitFor(() =>
        expect(raw()).toContain("[dev mail] Email not sent (log transport)"),
      );
      lines = [];
      await login(app, WRONG_PASSWORD); // login_failed
      await login(app, WRONG_PASSWORD, `nobody-${email}`); // unknown email
      await login(app, WRONG_PASSWORD); // account_locked
      await request(app)
        .post(`${BASE}/reset-password`)
        .send({ token: RESET_TOKEN, newPassword: PASSWORD });
      // forgot-password is left out on purpose: the dev-only "log" mail
      // transport prints the recipient and link, and production refuses it.
      for (let i = 0; i < 6; i++) await login(app, WRONG_PASSWORD);

      expect(eventNames()).toEqual(
        expect.arrayContaining([
          "auth.login_failed",
          "auth.account_locked",
          "auth.rate_limited",
          "auth.reset_token_rejected",
        ]),
      );
      const output = raw();
      expect(output).not.toContain(email);
      expect(output).not.toContain(EMAIL_PREFIX);
      expect(output).not.toContain(PASSWORD);
      expect(output).not.toContain(WRONG_PASSWORD);
      expect(output).not.toContain(RESET_TOKEN);
    });
  });
});
