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

const EMAIL_PREFIX = "pwhttp-";
const PASSWORD = "Tr0ub4dor&3-lunar-orbit-77";
const NEW_PASSWORD = "Correct-Horse-Battery-Staple-91";
const ORIGIN = "http://localhost:5173";
const BASE = "/api/v1/auth";
const MAIL_MESSAGE = "[dev mail] Email not sent (log transport)";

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
};

describe("Password reset (HTTP)", () => {
  let logLines: string[];
  let email: string;
  let username: string;

  /** A fresh app per call, so counters start empty. Logs go to `logLines`. */
  const build = (overrides: Partial<Env> = {}) =>
    createApp({
      db: testDb,
      logger: pino(
        { level: "info" },
        { write: (line: string) => void logLines.push(line) },
      ),
      env: { ...baseEnv, ...overrides },
      checkDatabase: async () => undefined,
    }).express;

  type TestApp = ReturnType<typeof build>;

  beforeEach(() => {
    const id = randomUUID().replaceAll("-", "");
    email = `${EMAIL_PREFIX}${id}@example.com`;
    username = `pw_${id.slice(0, 20)}`;
    logLines = [];
  });

  afterEach(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  // --- helpers ---------------------------------------------------------

  const register = (app: TestApp) =>
    request(app).post(`${BASE}/register`).send({
      email,
      username,
      displayName: "Pw Http",
      password: PASSWORD,
    });

  const login = (app: TestApp, password = PASSWORD, address = email) =>
    request(app).post(`${BASE}/login`).send({ email: address, password });

  const forgot = (app: TestApp, address = email) =>
    request(app).post(`${BASE}/forgot-password`).send({ email: address });

  const reset = (app: TestApp, token: string, newPassword = NEW_PASSWORD) =>
    request(app).post(`${BASE}/reset-password`).send({ token, newPassword });

  /** Reset links the dev mailer "sent" to this address, oldest first. */
  const linksFor = (address: string): string[] =>
    logLines
      .map((line) => JSON.parse(line) as Record<string, string>)
      .filter((entry) => entry.msg === MAIL_MESSAGE && entry.to === address)
      // Register also logs a verification link; keep only reset links.
      .map((entry) => /https?:\/\/\S+/.exec(entry.text)?.[0] ?? "")
      .filter((link) => link.includes("/reset-password#token="));

  const tokenFrom = (link: string): string => {
    const [base, token] = link.split("#token=");
    expect(base).toBe("https://app.test/reset-password");
    return token;
  };

  /** Requests a reset and returns the token from the logged link. */
  const requestToken = async (app: TestApp): Promise<string> => {
    const before = linksFor(email).length;
    await forgot(app).expect(202);
    await vi.waitFor(() => expect(linksFor(email).length).toBe(before + 1));
    return tokenFrom(linksFor(email).at(-1)!);
  };

  const expectLimited = (response: request.Response) => {
    expect(response.status).toBe(429);
    expect(response.body.error.code).toBe("RATE_LIMITED");
    expect(Number(response.headers["retry-after"])).toBeGreaterThanOrEqual(1);
  };

  // --- POST /forgot-password -------------------------------------------

  describe("POST /forgot-password", () => {
    it("answers identically for known and unknown emails", async () => {
      const app = build();
      await register(app).expect(201);

      const known = await forgot(app).expect(202);
      const unknown = await forgot(
        app,
        `${EMAIL_PREFIX}ghost-${randomUUID()}@example.com`,
      ).expect(202);

      expect(unknown.body).toEqual(known.body);
      expect(known.body.success).toBe(true);
    });

    it("emails a link only when the account exists", async () => {
      const app = build();
      await register(app).expect(201);
      const ghost = `${EMAIL_PREFIX}ghost-${randomUUID()}@example.com`;

      await forgot(app).expect(202);
      await forgot(app, ghost).expect(202);

      await vi.waitFor(() => expect(linksFor(email)).toHaveLength(1));
      expect(linksFor(ghost)).toHaveLength(0);
    });

    it("puts the token in the URL fragment, not the query string", async () => {
      const app = build();
      await register(app).expect(201);
      await requestToken(app);

      const link = linksFor(email)[0];
      expect(link).toContain("/reset-password#token=");
      expect(link).not.toContain("?");
    });

    it("rejects a malformed or unexpected body", async () => {
      const app = build();

      await request(app).post(`${BASE}/forgot-password`).send({}).expect(400);
      await request(app)
        .post(`${BASE}/forgot-password`)
        .send({ email: "not-an-email" })
        .expect(400);
      await request(app)
        .post(`${BASE}/forgot-password`)
        .send({ email, extra: true })
        .expect(400);
    });

    it("limits requests per IP", async () => {
      const app = build({ RATE_LIMIT_FORGOT_PASSWORD_IP_MAX: 2 });

      await forgot(app).expect(202);
      await forgot(app).expect(202);
      expectLimited(await forgot(app));
    });

    it("keeps answering 202 but stops emailing past the per-email limit", async () => {
      const app = build({ RATE_LIMIT_FORGOT_PASSWORD_ACCOUNT_MAX: 1 });
      await register(app).expect(201);

      await forgot(app).expect(202);
      await forgot(app).expect(202);
      await forgot(app).expect(202);

      await vi.waitFor(() => expect(linksFor(email)).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(linksFor(email)).toHaveLength(1);
    });
  });

  // --- POST /reset-password --------------------------------------------

  describe("POST /reset-password", () => {
    it("changes the password and ends every session", async () => {
      const app = build();
      const registered = await register(app).expect(201);
      const loggedIn = await login(app).expect(200);
      const cookie = (loggedIn.headers["set-cookie"] as unknown as string[])
        .find((c) => c.startsWith("refresh_token="))!
        .split(";")[0];
      const accessToken = registered.body.data.accessToken as string;

      const token = await requestToken(app);
      const response = await reset(app, token).expect(204);
      expect(response.headers["cache-control"]).toBe("no-store");

      // Old password is dead, new one works.
      await login(app, PASSWORD).expect(401);
      await login(app, NEW_PASSWORD).expect(200);

      // Existing sessions are gone: access token and refresh cookie.
      await request(app)
        .get(`${BASE}/me`)
        .set("Authorization", `Bearer ${accessToken}`)
        .expect(401);
      await request(app)
        .post(`${BASE}/refresh`)
        .set("Origin", ORIGIN)
        .set("Cookie", cookie)
        .expect(401);
    });

    it("works once only", async () => {
      const app = build();
      await register(app).expect(201);
      const token = await requestToken(app);

      await reset(app, token).expect(204);
      const again = await reset(app, token, "Violet-Tractor-Lantern-Moss-58");

      expect(again.status).toBe(400);
      expect(again.body.error.code).toBe("INVALID_RESET_TOKEN");
      await login(app, NEW_PASSWORD).expect(200);
    });

    it("rejects an unknown token with a generic error", async () => {
      const app = build();
      const response = await reset(app, "x".repeat(43));

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("INVALID_RESET_TOKEN");
    });

    it("rejects a weak password and keeps the link usable", async () => {
      const app = build();
      await register(app).expect(201);
      const token = await requestToken(app);

      const weak = await reset(app, token, "aaaaaaaaaaaa1");
      expect(weak.status).toBe(400);
      expect(weak.body.error.code).toBe("PASSWORD_POLICY_VIOLATION");

      await reset(app, token).expect(204);
    });

    it("rejects a malformed or unexpected body", async () => {
      const app = build();

      await request(app).post(`${BASE}/reset-password`).send({}).expect(400);
      await request(app)
        .post(`${BASE}/reset-password`)
        .send({ token: "short", newPassword: NEW_PASSWORD })
        .expect(400);
      await request(app)
        .post(`${BASE}/reset-password`)
        .send({ token: "x".repeat(43), newPassword: "short" })
        .expect(400);
      await request(app)
        .post(`${BASE}/reset-password`)
        .send({ token: "x".repeat(43), newPassword: NEW_PASSWORD, admin: true })
        .expect(400);
    });

    it("limits attempts per IP", async () => {
      const app = build({ RATE_LIMIT_RESET_PASSWORD_IP_MAX: 2 });

      await reset(app, "x".repeat(43)).expect(400);
      await reset(app, "x".repeat(43)).expect(400);
      expectLimited(await reset(app, "x".repeat(43)));
    });

    it("lifts a failed-login lockout", async () => {
      const app = build({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: 2 });
      await register(app).expect(201);

      await login(app, "wrong-password-123").expect(401);
      await login(app, "wrong-password-123").expect(401);
      expectLimited(await login(app, NEW_PASSWORD));

      const token = await requestToken(app);
      await reset(app, token).expect(204);

      await login(app, NEW_PASSWORD).expect(200);
    });
  });
});
