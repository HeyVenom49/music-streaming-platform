import { randomUUID } from "node:crypto";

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

const EMAIL_PREFIX = "verifyhttp-";
const PASSWORD = "Tr0ub4dor&3-lunar-orbit-77";
const NEW_PASSWORD = "Correct-Horse-Battery-Staple-91";
const ORIGIN = "http://localhost:5173";
const BASE = "/api/v1/auth";
const MAIL_MESSAGE = "[dev mail] Email not sent (log transport)";
const UNKNOWN_TOKEN = "unknown-verification-token-0123456789";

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
  APP_URL: "https://app.test",
  RATE_LIMIT_LOGIN_IP_MAX: 100_000,
  RATE_LIMIT_LOGIN_ACCOUNT_MAX: 100_000,
  RATE_LIMIT_REGISTER_IP_MAX: 100_000,
  RATE_LIMIT_REFRESH_IP_MAX: 100_000,
  RATE_LIMIT_FORGOT_PASSWORD_IP_MAX: 100_000,
  RATE_LIMIT_FORGOT_PASSWORD_ACCOUNT_MAX: 100_000,
  RATE_LIMIT_RESET_PASSWORD_IP_MAX: 100_000,
  RATE_LIMIT_AUTHENTICATED_MAX: 100_000,
  RATE_LIMIT_VERIFY_EMAIL_IP_MAX: 100_000,
  RATE_LIMIT_RESEND_VERIFICATION_MAX: 100_000,
};

type TestApp = ReturnType<typeof build>;

let logLines: string[];

const build = (overrides: Partial<Env> = {}) =>
  createApp({
    db: testDb,
    logger: pino(
      { level: "debug" },
      { write: (line: string) => void logLines.push(line) },
    ),
    env: { ...baseEnv, ...overrides },
    checkDatabase: async () => undefined,
  }).express;

describe("Email verification (HTTP)", () => {
  let email: string;
  let username: string;

  beforeEach(() => {
    const id = randomUUID().replaceAll("-", "");
    email = `${EMAIL_PREFIX}${id}@example.com`;
    username = `vh_${id.slice(0, 20)}`;
    logLines = [];
  });

  afterEach(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  const register = (app: TestApp) =>
    request(app).post(`${BASE}/register`).send({
      email,
      username,
      displayName: "Verify Http",
      password: PASSWORD,
    });

  const verify = (app: TestApp, token: string) =>
    request(app).post(`${BASE}/verify-email`).send({ token });

  const resend = (app: TestApp, accessToken: string) =>
    request(app)
      .post(`${BASE}/resend-verification`)
      .set("Authorization", `Bearer ${accessToken}`);

  const me = (app: TestApp, accessToken: string) =>
    request(app)
      .get(`${BASE}/me`)
      .set("Authorization", `Bearer ${accessToken}`);

  /** Verification links the dev mailer "sent" to this address, oldest first. */
  const linksFor = (address: string): string[] =>
    logLines
      .map((line) => JSON.parse(line) as Record<string, string>)
      .filter((entry) => entry.msg === MAIL_MESSAGE && entry.to === address)
      .map((entry) => /https?:\/\/\S+/.exec(entry.text)?.[0] ?? "")
      .filter((link) => link.includes("/verify-email#token="));

  const tokenFrom = (link: string): string => {
    const [base, token] = link.split("#token=");
    expect(base).toBe("https://app.test/verify-email");
    return token;
  };

  const registerAndToken = async (app: TestApp) => {
    const response = await register(app).expect(201);
    expect(response.body.data.user.emailVerified).toBe(false);
    await vi.waitFor(() => expect(linksFor(email)).toHaveLength(1));
    return {
      accessToken: response.body.data.accessToken as string,
      token: tokenFrom(linksFor(email)[0]),
    };
  };

  it("verifies the email from the mailed link and shows it on /me", async () => {
    const app = build();
    const { accessToken, token } = await registerAndToken(app);

    const before = await me(app, accessToken).expect(200);
    expect(before.body.data.user.emailVerified).toBe(false);

    await verify(app, token).expect(204);

    const after = await me(app, accessToken).expect(200);
    expect(after.body.data.user.emailVerified).toBe(true);
    expect(after.headers["cache-control"]).toBe("no-store");
  });

  it("rejects a reused, unknown or malformed token with one error", async () => {
    const app = build();
    const { token } = await registerAndToken(app);
    await verify(app, token).expect(204);

    for (const bad of [token, UNKNOWN_TOKEN]) {
      const response = await verify(app, bad);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("INVALID_VERIFICATION_TOKEN");
      expect(response.body.error.message).toBe(
        "This verification link is invalid or has expired",
      );
    }

    for (const bad of ["short", "x".repeat(129)]) {
      const response = await verify(app, bad);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    }
  });

  it("resends a link, and only the newest one works", async () => {
    const app = build();
    const { accessToken, token: first } = await registerAndToken(app);

    await resend(app, accessToken).expect(204);
    await vi.waitFor(() => expect(linksFor(email)).toHaveLength(2));
    const second = tokenFrom(linksFor(email)[1]);

    await verify(app, first).expect(400);
    await verify(app, second).expect(204);
  });

  it("answers 204 to a resend after the email is verified, without mailing", async () => {
    const app = build();
    const { accessToken, token } = await registerAndToken(app);
    await verify(app, token).expect(204);

    await resend(app, accessToken).expect(204);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(linksFor(email)).toHaveLength(1);
  });

  it("requires a Bearer token to resend", async () => {
    const app = build();
    await registerAndToken(app);

    const response = await request(app).post(`${BASE}/resend-verification`);
    expect(response.status).toBe(401);
  });

  it("rate-limits verify-email per IP and resend per user", async () => {
    const app = build({
      RATE_LIMIT_VERIFY_EMAIL_IP_MAX: 2,
      RATE_LIMIT_RESEND_VERIFICATION_MAX: 1,
    });
    const { accessToken } = await registerAndToken(app);

    await verify(app, UNKNOWN_TOKEN).expect(400);
    await verify(app, UNKNOWN_TOKEN).expect(400);
    const limitedVerify = await verify(app, UNKNOWN_TOKEN);
    expect(limitedVerify.status).toBe(429);

    await resend(app, accessToken).expect(204);
    const limitedResend = await resend(app, accessToken);
    expect(limitedResend.status).toBe(429);
    expect(limitedResend.body.error.code).toBe("RATE_LIMITED");
  });

  it("marks the email verified when a password reset completes", async () => {
    const app = build();
    await registerAndToken(app);

    await request(app)
      .post(`${BASE}/forgot-password`)
      .send({ email })
      .expect(202);

    const resetLink = async () =>
      logLines
        .map((line) => JSON.parse(line) as Record<string, string>)
        .map((entry) => /https?:\/\/\S+/.exec(entry.text ?? "")?.[0] ?? "")
        .find((link) => link.includes("/reset-password#token="));

    await vi.waitFor(async () => expect(await resetLink()).toBeDefined());
    const resetToken = (await resetLink())!.split("#token=")[1];

    await request(app)
      .post(`${BASE}/reset-password`)
      .send({ token: resetToken, newPassword: NEW_PASSWORD })
      .expect(204);

    const login = await request(app)
      .post(`${BASE}/login`)
      .send({ email, password: NEW_PASSWORD })
      .expect(200);
    const after = await me(app, login.body.data.accessToken).expect(200);
    expect(after.body.data.user.emailVerified).toBe(true);
  });
});
