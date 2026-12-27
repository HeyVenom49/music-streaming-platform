import { randomUUID } from "node:crypto";

import { eq, like } from "drizzle-orm";
import pino from "pino";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { env, type Env } from "../../src/config/env.js";
import { createApp } from "../../src/container.js";
import { userSessions } from "../../src/database/schema/auth/user-sessions.schema.js";
import { users } from "../../src/database/schema/auth/users.schema.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "http-";
const PASSWORD = "Tr0ub4dor&3-lunar-orbit-77";
const ORIGIN = "http://localhost:5173";
const BASE = "/api/v1/auth";

const baseEnv: Env = {
  ...env,
  NODE_ENV: "test",
  JWT_ACCESS_SECRET: "test-secret-that-is-at-least-32-characters-long",
  JWT_ISSUER: "test-issuer",
  JWT_AUDIENCE: "test-audience",
  SESSION_MAX_ACTIVE: 3,
  CORS_ALLOWED_ORIGINS: [ORIGIN],
  TRUST_PROXY: 0,
  // These tests hit the endpoints far more often than real users; limits
  // are covered in auth.rate-limit.http.test.ts.
  RATE_LIMIT_LOGIN_IP_MAX: 100_000,
  RATE_LIMIT_LOGIN_ACCOUNT_MAX: 100_000,
  RATE_LIMIT_REGISTER_IP_MAX: 100_000,
  RATE_LIMIT_REFRESH_IP_MAX: 100_000,
};

const build = (overrides: Partial<Env> = {}) =>
  createApp({
    db: testDb,
    logger: pino({ level: "silent" }),
    env: { ...baseEnv, ...overrides },
    checkDatabase: async () => undefined,
  }).express;

describe("Auth HTTP API", () => {
  const app = build({ REFRESH_REUSE_GRACE_SECONDS: 10 });
  const strictApp = build({ REFRESH_REUSE_GRACE_SECONDS: 0 });

  let email: string;
  let username: string;

  beforeEach(() => {
    const id = randomUUID().replaceAll("-", "");
    email = `${EMAIL_PREFIX}${id}@example.com`;
    username = `h_${id.slice(0, 20)}`;
  });

  afterEach(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  // --- helpers ---------------------------------------------------------

  const body = (overrides: Record<string, unknown> = {}) => ({
    email,
    username,
    displayName: "Http Test",
    password: PASSWORD,
    ...overrides,
  });

  const register = (
    target: typeof app = app,
    overrides: Record<string, unknown> = {},
  ) => request(target).post(`${BASE}/register`).send(body(overrides));

  const login = (target: typeof app = app, address = email) =>
    request(target)
      .post(`${BASE}/login`)
      .send({ email: address, password: PASSWORD });

  const setCookies = (response: request.Response): string[] =>
    response.get("Set-Cookie") ?? [];

  /** "refresh_token=value" from a Set-Cookie header, ready to send back. */
  const cookieOf = (response: request.Response): string => {
    const header = setCookies(response).find((c) =>
      c.startsWith("refresh_token="),
    );
    if (!header) throw new Error("No refresh cookie in response");
    return header.split(";")[0];
  };

  const refresh = (
    cookie: string,
    target: typeof app = app,
    origin: string | null = ORIGIN,
  ) => {
    const req = request(target).post(`${BASE}/refresh`).set("Cookie", cookie);
    if (origin) req.set("Origin", origin);
    return req;
  };

  const bearer = (response: request.Response) =>
    `Bearer ${response.body.data.accessToken as string}`;

  const expectCookieCleared = (response: request.Response) => {
    const header = setCookies(response).find((c) =>
      c.startsWith("refresh_token=;"),
    );
    expect(header).toBeDefined();
    expect(header).toContain("Expires=Thu, 01 Jan 1970");
  };

  // --- register --------------------------------------------------------

  describe("POST /register", () => {
    it("creates the account, returns tokens and sets the refresh cookie", async () => {
      const response = await register();

      expect(response.status).toBe(201);
      expect(response.body).toEqual({
        success: true,
        data: {
          user: {
            id: expect.any(String),
            email,
            username,
            displayName: "Http Test",
            role: "listener",
            emailVerified: false,
          },
          accessToken: expect.any(String),
          accessTokenExpiresAt: expect.any(String),
        },
      });
      expect(
        Date.parse(response.body.data.accessTokenExpiresAt),
      ).toBeGreaterThan(Date.now());
    });

    it("keeps the refresh token out of the body and sets a hardened cookie", async () => {
      const response = await register();

      const text = JSON.stringify(response.body);
      expect(text).not.toContain("refresh");
      expect(text).not.toContain("passwordHash");

      const [header] = setCookies(response);
      expect(header).toContain("refresh_token=");
      expect(header).toContain("HttpOnly");
      expect(header).toContain("SameSite=Strict");
      expect(header).toContain("Path=/api/v1/auth");
    });

    it("forbids caching of token responses", async () => {
      const response = await register();
      expect(response.headers["cache-control"]).toBe("no-store");
    });

    it("records client details on the session", async () => {
      const response = await request(app)
        .post(`${BASE}/register`)
        .set("User-Agent", "vitest-agent/1.0")
        .set("X-Device-Name", "Pixel 9")
        .send(body());

      const [session] = await testDb
        .select()
        .from(userSessions)
        .where(eq(userSessions.userId, response.body.data.user.id));
      expect(session).toMatchObject({
        userAgent: "vitest-agent/1.0",
        deviceName: "Pixel 9",
      });
      expect(session?.ipAddress).toBeTruthy();
    });

    it("truncates oversized client details instead of failing", async () => {
      const response = await request(app)
        .post(`${BASE}/register`)
        .set("X-Device-Name", "d".repeat(400))
        .send(body());

      expect(response.status).toBe(201);
      const [session] = await testDb
        .select()
        .from(userSessions)
        .where(eq(userSessions.userId, response.body.data.user.id));
      expect(session?.deviceName).toHaveLength(150);
    });

    it("rejects an invalid body with field details and no cookie", async () => {
      const response = await register(app, {
        username: "x",
        password: "short",
      });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      const fields = response.body.error.details.map(
        (d: { field: string }) => d.field,
      );
      expect(fields).toEqual(expect.arrayContaining(["username", "password"]));
      expect(setCookies(response)).toEqual([]);
    });

    it("rejects unknown fields (mass assignment)", async () => {
      const response = await register(app, { isAdmin: true });
      expect(response.status).toBe(400);

      const withRole = await register(app, { role: "admin" });
      expect(withRole.status).toBe(400);
    });

    it("rejects malformed JSON", async () => {
      const response = await request(app)
        .post(`${BASE}/register`)
        .set("Content-Type", "application/json")
        .send("{broken");
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    });

    it("rejects a weak password", async () => {
      const response = await register(app, { password: "password1234" });
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("PASSWORD_POLICY_VIOLATION");
    });

    it("rejects a duplicate email with 409", async () => {
      await register();
      const response = await register(app, {
        email: email.toUpperCase(),
        username: `${username}x`,
      });

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("EMAIL_ALREADY_EXISTS");
      expect(setCookies(response)).toEqual([]);
    });

    it("rejects a duplicate username with 409", async () => {
      await register();
      const response = await register(app, {
        email: `${EMAIL_PREFIX}other-${randomUUID()}@example.com`,
      });

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("USERNAME_ALREADY_EXISTS");
    });
  });

  // --- login -----------------------------------------------------------

  describe("POST /login", () => {
    beforeEach(async () => {
      await register();
    });

    it("signs in and sets a new cookie", async () => {
      const response = await login();

      expect(response.status).toBe(200);
      expect(response.body.data.user.email).toBe(email);
      expect(setCookies(response)).toHaveLength(1);
      expect(response.headers["cache-control"]).toBe("no-store");
    });

    it("gives identical 401s for a wrong password and an unknown email", async () => {
      const wrongPassword = await request(app)
        .post(`${BASE}/login`)
        .send({ email, password: `${PASSWORD}-wrong` });
      const unknownEmail = await login(
        app,
        `${EMAIL_PREFIX}nobody@example.com`,
      );

      expect(wrongPassword.status).toBe(401);
      expect(wrongPassword.body.error.code).toBe("INVALID_CREDENTIALS");
      expect(unknownEmail.status).toBe(401);
      expect(unknownEmail.body).toEqual(wrongPassword.body);
      expect(setCookies(wrongPassword)).toEqual([]);
    });

    it("rejects an invalid body", async () => {
      const response = await request(app)
        .post(`${BASE}/login`)
        .send({ email: "not-an-email", password: "" });
      expect(response.status).toBe(400);
    });

    it("answers 409 once the session limit is reached", async () => {
      await login(); // 2 sessions (register + this)
      await login(); // 3 sessions = limit

      const response = await login();
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("SESSION_LIMIT_REACHED");
      expect(setCookies(response)).toEqual([]);
    });
  });

  // --- /me and bearer auth --------------------------------------------

  describe("GET /me", () => {
    it("returns the current user", async () => {
      const registered = await register();

      const response = await request(app)
        .get(`${BASE}/me`)
        .set("Authorization", bearer(registered));

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        success: true,
        data: { user: registered.body.data.user },
      });
    });

    it.each([
      ["no token", undefined],
      ["a garbage token", "Bearer nonsense"],
      ["the wrong scheme", "Basic abc"],
    ])("answers 401 INVALID_SESSION for %s", async (_name, header) => {
      const req = request(app).get(`${BASE}/me`);
      if (header) req.set("Authorization", header);
      const response = await req;

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe("INVALID_SESSION");
    });
  });

  // --- refresh ---------------------------------------------------------

  describe("POST /refresh", () => {
    it("rotates the cookie and returns a working access token", async () => {
      const registered = await register();
      const oldCookie = cookieOf(registered);

      const response = await refresh(oldCookie);

      expect(response.status).toBe(200);
      expect(cookieOf(response)).not.toBe(oldCookie);
      expect(JSON.stringify(response.body)).not.toContain("refresh");
      expect(response.headers["cache-control"]).toBe("no-store");

      await request(app)
        .get(`${BASE}/me`)
        .set("Authorization", bearer(response))
        .expect(200);
    });

    it("rejects a request without the cookie", async () => {
      await register();
      const response = await request(app)
        .post(`${BASE}/refresh`)
        .set("Origin", ORIGIN);

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe("INVALID_SESSION");
    });

    it("rejects a missing or foreign Origin (CSRF) without consuming the token", async () => {
      const registered = await register();
      const cookie = cookieOf(registered);

      const noOrigin = await refresh(cookie, app, null);
      const foreign = await refresh(cookie, app, "https://evil.example.com");

      expect(noOrigin.status).toBe(403);
      expect(foreign.status).toBe(403);
      expect(foreign.body.error.code).toBe("FORBIDDEN");

      // The forged attempts must not have used up the real token.
      await refresh(cookie).expect(200);
    });

    it("rejects a garbage cookie and clears it", async () => {
      const response = await refresh("refresh_token=garbage");

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe("INVALID_SESSION");
      expectCookieCleared(response);
    });

    it("treats a replayed token as theft: 401, cookie cleared, session dead", async () => {
      const registered = await register(strictApp);
      const stolen = cookieOf(registered);

      const legit = await refresh(stolen, strictApp);
      expect(legit.status).toBe(200);

      const replay = await refresh(stolen, strictApp);
      expect(replay.status).toBe(401);
      expect(replay.body.error.code).toBe("REFRESH_TOKEN_REUSED");
      expectCookieCleared(replay);

      // Everything from that session is dead, including the legit client's.
      await refresh(cookieOf(legit), strictApp).expect(401);
      await request(strictApp)
        .get(`${BASE}/me`)
        .set("Authorization", bearer(legit))
        .expect(401);
    });

    it("tolerates a lost-response retry within the grace window", async () => {
      const registered = await register();
      const cookie = cookieOf(registered);

      await refresh(cookie).expect(200);
      const retry = await refresh(cookie);

      expect(retry.status).toBe(200);
    });
  });

  // --- logout ----------------------------------------------------------

  describe("POST /logout", () => {
    it("ends the session at once and clears the cookie", async () => {
      const registered = await register();

      const response = await request(app)
        .post(`${BASE}/logout`)
        .set("Authorization", bearer(registered));

      expect(response.status).toBe(204);
      expectCookieCleared(response);

      await request(app)
        .get(`${BASE}/me`)
        .set("Authorization", bearer(registered))
        .expect(401);
      await refresh(cookieOf(registered)).expect(401);
    });

    it("requires authentication", async () => {
      await request(app).post(`${BASE}/logout`).expect(401);
    });
  });

  describe("POST /logout-all", () => {
    it("ends every session of the user, and only theirs", async () => {
      const first = await register();
      const second = await login();
      const stranger = await register(app, {
        email: `${EMAIL_PREFIX}s-${randomUUID()}@example.com`,
        username: `s_${randomUUID().replaceAll("-", "").slice(0, 20)}`,
      });

      await request(app)
        .post(`${BASE}/logout-all`)
        .set("Authorization", bearer(first))
        .expect(204);

      await request(app)
        .get(`${BASE}/me`)
        .set("Authorization", bearer(first))
        .expect(401);
      await request(app)
        .get(`${BASE}/me`)
        .set("Authorization", bearer(second))
        .expect(401);
      await request(app)
        .get(`${BASE}/me`)
        .set("Authorization", bearer(stranger))
        .expect(200);
    });
  });

  // --- sessions --------------------------------------------------------

  describe("sessions", () => {
    it("lists active sessions and flags the current one", async () => {
      const first = await register();
      const second = await login();

      const response = await request(app)
        .get(`${BASE}/sessions`)
        .set("Authorization", bearer(second));

      expect(response.status).toBe(200);
      const { sessions } = response.body.data;
      expect(sessions).toHaveLength(2);
      expect(
        sessions.filter((s: { isCurrent: boolean }) => s.isCurrent),
      ).toHaveLength(1);
      expect(JSON.stringify(sessions)).not.toContain("refresh");
      expect(first.status).toBe(201);
    });

    it("revokes another device, leaving the current one alive", async () => {
      const current = await register();
      const other = await login();

      const list = await request(app)
        .get(`${BASE}/sessions`)
        .set("Authorization", bearer(current));
      const otherId = list.body.data.sessions.find(
        (s: { isCurrent: boolean }) => !s.isCurrent,
      ).id;

      await request(app)
        .delete(`${BASE}/sessions/${otherId}`)
        .set("Authorization", bearer(current))
        .expect(204);

      await refresh(cookieOf(other)).expect(401);
      await request(app)
        .get(`${BASE}/me`)
        .set("Authorization", bearer(current))
        .expect(200);
    });

    it("clears the cookie when the user revokes their current session", async () => {
      const current = await register();
      const list = await request(app)
        .get(`${BASE}/sessions`)
        .set("Authorization", bearer(current));
      const ownId = list.body.data.sessions[0].id;

      const response = await request(app)
        .delete(`${BASE}/sessions/${ownId}`)
        .set("Authorization", bearer(current));

      expect(response.status).toBe(204);
      expectCookieCleared(response);
    });

    it("answers 404 for someone else's session and for an unknown id", async () => {
      const mine = await register();
      const stranger = await register(app, {
        email: `${EMAIL_PREFIX}t-${randomUUID()}@example.com`,
        username: `t_${randomUUID().replaceAll("-", "").slice(0, 20)}`,
      });
      const strangerList = await request(app)
        .get(`${BASE}/sessions`)
        .set("Authorization", bearer(stranger));
      const strangerSessionId = strangerList.body.data.sessions[0].id;

      for (const id of [strangerSessionId, randomUUID()]) {
        const response = await request(app)
          .delete(`${BASE}/sessions/${id}`)
          .set("Authorization", bearer(mine));
        expect(response.status).toBe(404);
        expect(response.body.error.code).toBe("NOT_FOUND");
      }
      await request(app)
        .get(`${BASE}/me`)
        .set("Authorization", bearer(stranger))
        .expect(200);
    });

    it("rejects a malformed session id", async () => {
      const mine = await register();
      const response = await request(app)
        .delete(`${BASE}/sessions/not-a-uuid`)
        .set("Authorization", bearer(mine));
      expect(response.status).toBe(400);
    });

    it("requires authentication", async () => {
      await request(app).get(`${BASE}/sessions`).expect(401);
      await request(app).delete(`${BASE}/sessions/${randomUUID()}`).expect(401);
    });
  });

  // --- cross-cutting ---------------------------------------------------

  describe("CORS, headers and routing", () => {
    it("allows credentialed requests from the configured origin", async () => {
      const response = await request(app)
        .post(`${BASE}/login`)
        .set("Origin", ORIGIN)
        .send({ email: "x@example.com", password: "x" });

      expect(response.headers["access-control-allow-origin"]).toBe(ORIGIN);
      expect(response.headers["access-control-allow-credentials"]).toBe("true");
    });

    it("sends no CORS headers to an unknown origin", async () => {
      const response = await request(app)
        .post(`${BASE}/login`)
        .set("Origin", "https://evil.example.com")
        .send({ email: "x@example.com", password: "x" });

      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("answers a preflight for the configured origin", async () => {
      const response = await request(app)
        .options(`${BASE}/login`)
        .set("Origin", ORIGIN)
        .set("Access-Control-Request-Method", "POST")
        .set(
          "Access-Control-Request-Headers",
          "content-type,authorization,x-device-name",
        );

      expect(response.status).toBe(204);
      expect(response.headers["access-control-allow-origin"]).toBe(ORIGIN);
      expect(response.headers["access-control-allow-methods"]).toContain(
        "POST",
      );
    });

    it("sends security headers and hides the framework", async () => {
      const response = await request(app).get("/health");

      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["x-powered-by"]).toBeUndefined();
    });

    it("answers unknown routes with a JSON 404", async () => {
      const response = await request(app).get(`${BASE}/does-not-exist`);

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({
        success: false,
        error: { code: "NOT_FOUND" },
      });
    });
  });
});
