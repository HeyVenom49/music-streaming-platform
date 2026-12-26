import { randomUUID } from "node:crypto";

import { like } from "drizzle-orm";
import pino from "pino";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { env, type Env } from "../../src/config/env.js";
import { createApp } from "../../src/container.js";
import { users } from "../../src/database/schema/auth/users.schema.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "journey-";
const PASSWORD = "Tr0ub4dor&3-lunar-orbit-77";
const ORIGIN = "http://localhost:5173";
const BASE = "/api/v1/auth";

const baseEnv: Env = {
  ...env,
  NODE_ENV: "test",
  JWT_ACCESS_SECRET: "test-secret-that-is-at-least-32-characters-long",
  JWT_ISSUER: "test-issuer",
  JWT_AUDIENCE: "test-audience",
  SESSION_MAX_ACTIVE: 5,
  CORS_ALLOWED_ORIGINS: [ORIGIN],
  TRUST_PROXY: 0,
  REDIS_URL: undefined,
  RATE_LIMIT_LOGIN_IP_MAX: 100_000,
  RATE_LIMIT_LOGIN_ACCOUNT_MAX: 100_000,
  RATE_LIMIT_REGISTER_IP_MAX: 100_000,
  RATE_LIMIT_REFRESH_IP_MAX: 100_000,
  RATE_LIMIT_AUTHENTICATED_MAX: 100_000,
};

const app = createApp({
  db: testDb,
  logger: pino({ level: "silent" }),
  env: baseEnv,
  checkDatabase: async () => undefined,
}).express;

describe("Auth journey (HTTP)", () => {
  let email: string;
  let username: string;

  beforeEach(() => {
    const id = randomUUID().replaceAll("-", "");
    email = `${EMAIL_PREFIX}${id}@example.com`;
    username = `j_${id.slice(0, 20)}`;
  });

  afterAll(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
    await closeTestDatabase();
  });

  const cookieOf = (response: request.Response): string => {
    const header = (response.get("Set-Cookie") ?? []).find((c) =>
      c.startsWith("refresh_token="),
    );
    if (!header) throw new Error("No refresh cookie in response");
    return header.split(";")[0];
  };

  const bearer = (response: request.Response) =>
    `Bearer ${response.body.data.accessToken as string}`;

  const me = (access: request.Response) =>
    request(app).get(`${BASE}/me`).set("Authorization", bearer(access));

  const refresh = (cookie: string) =>
    request(app)
      .post(`${BASE}/refresh`)
      .set("Cookie", cookie)
      .set("Origin", ORIGIN);

  it("registers, logs in, refreshes, logs out, and logs in again", async () => {
    const registered = await request(app).post(`${BASE}/register`).send({
      email,
      username,
      displayName: "Journey",
      password: PASSWORD,
    });
    expect(registered.status).toBe(201);
    expect(registered.body.data.user).toMatchObject({
      email,
      username,
      emailVerified: false,
    });
    expect(cookieOf(registered)).toMatch(/^refresh_token=/);
    const registeredMe = await me(registered).expect(200);
    expect(registeredMe.body.data.user.email).toBe(email);

    const loggedIn = await request(app)
      .post(`${BASE}/login`)
      .send({ email, password: PASSWORD });
    expect(loggedIn.status).toBe(200);
    expect(loggedIn.body.data.user.id).toBe(registered.body.data.user.id);
    const loginCookie = cookieOf(loggedIn);
    expect(loginCookie).not.toBe(cookieOf(registered));
    await me(loggedIn).expect(200);

    const refreshed = await refresh(loginCookie);
    expect(refreshed.status).toBe(200);
    const refreshedCookie = cookieOf(refreshed);
    expect(refreshedCookie).not.toBe(loginCookie);
    expect(JSON.stringify(refreshed.body)).not.toContain("refresh");
    await me(refreshed).expect(200);

    const loggedOut = await request(app)
      .post(`${BASE}/logout`)
      .set("Authorization", bearer(refreshed));
    expect(loggedOut.status).toBe(204);
    const cleared = (loggedOut.get("Set-Cookie") ?? []).find((c) =>
      c.startsWith("refresh_token=;"),
    );
    expect(cleared).toBeDefined();

    await me(refreshed).expect(401);
    await refresh(refreshedCookie).expect(401);

    // Logout ends only the current session. The registration session is
    // still alive until it expires or the user logs out of it.
    await me(registered).expect(200);

    const again = await request(app)
      .post(`${BASE}/login`)
      .send({ email, password: PASSWORD });
    expect(again.status).toBe(200);
    expect(cookieOf(again)).not.toBe(refreshedCookie);
    const againMe = await me(again).expect(200);
    expect(againMe.body.data.user).toMatchObject({
      id: registered.body.data.user.id,
      email,
      emailVerified: false,
    });
  });
});
