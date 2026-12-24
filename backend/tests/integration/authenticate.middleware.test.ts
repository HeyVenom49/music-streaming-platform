import { randomUUID } from "node:crypto";

import express from "express";
import { SignJWT } from "jose";
import request from "supertest";
import { eq, like } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { userSessions } from "../../src/database/schema/auth/user-sessions.schema.js";
import { users } from "../../src/database/schema/auth/users.schema.js";
import { Authenticate } from "../../src/middleware/authenticate.js";
import { ErrorHandler } from "../../src/middleware/error-handler.js";
import { DrizzleAuthSessionRepository } from "../../src/modules/auth/repository/auth-session.repository.js";
import { AuthSessionService } from "../../src/modules/auth/services/auth-session.service.js";
import { AuthTokenService } from "../../src/modules/auth/services/auth-token.service.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "authmw-";
const SECRET = "test-secret-that-is-at-least-32-characters-long";
const tokenConfig = {
  accessSecret: SECRET,
  issuer: "test-issuer",
  audience: "test-audience",
  accessTtlSeconds: 900,
  refreshTtlDays: 30,
};

describe("Authenticate middleware", () => {
  const tokens = new AuthTokenService(tokenConfig);
  const sessions = new AuthSessionService(
    new DrizzleAuthSessionRepository(testDb),
    {
      maxActiveSessions: 5,
      absoluteExpirationDays: 30,
      inactivityExpirationDays: 7,
    },
  );
  const authenticate = new Authenticate(tokens, sessions);

  const app = express();
  app.get("/protected", authenticate.handle, (req, res) => {
    res.json({ auth: req.auth });
  });
  app.use(new ErrorHandler().handle);

  let userId: string;
  let sessionId: string;
  let accessToken: string;

  beforeEach(async () => {
    const id = randomUUID().replaceAll("-", "");
    const [user] = await testDb
      .insert(users)
      .values({
        email: `${EMAIL_PREFIX}${id}@example.com`,
        username: `m_${id.slice(0, 20)}`,
        displayName: "Middleware Test",
        passwordHash: "hash",
      })
      .returning({ id: users.id });
    userId = user!.id;

    const session = await testDb.transaction((tx) =>
      sessions.createSession({ userId }, tx),
    );
    sessionId = session.id;
    accessToken = (await tokens.signAccessToken({ userId, sessionId })).token;
  });

  afterEach(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  const get = (authorization?: string) => {
    const req = request(app).get("/protected");
    if (authorization !== undefined) req.set("Authorization", authorization);
    return req;
  };

  const expectRejected = (response: request.Response) => {
    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({
      success: false,
      error: { code: "INVALID_SESSION" },
    });
  };

  it("accepts a valid token and exposes the user and session", async () => {
    const response = await get(`Bearer ${accessToken}`);

    expect(response.status).toBe(200);
    expect(response.body.auth).toEqual({ userId, sessionId });
  });

  it.each([
    ["no header", undefined],
    ["an empty header", ""],
    ["the wrong scheme", "Basic dXNlcjpwYXNz"],
    ["a scheme without a token", "Bearer "],
    ["a garbage token", "Bearer not-a-jwt"],
  ])("rejects %s", async (_name, header) => {
    expectRejected(await get(header));
  });

  it("rejects a token signed with another secret", async () => {
    const forged = await new AuthTokenService({
      ...tokenConfig,
      accessSecret: "another-secret-that-is-at-least-32-characters",
    }).signAccessToken({ userId, sessionId });

    expectRejected(await get(`Bearer ${forged.token}`));
  });

  it("rejects an expired token", async () => {
    const expired = await new SignJWT({ sid: sessionId })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(userId)
      .setIssuer(tokenConfig.issuer)
      .setAudience(tokenConfig.audience)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(new TextEncoder().encode(SECRET));

    expectRejected(await get(`Bearer ${expired}`));
  });

  it("rejects a valid token whose session does not exist", async () => {
    const orphan = await tokens.signAccessToken({
      userId,
      sessionId: randomUUID(),
    });
    expectRejected(await get(`Bearer ${orphan.token}`));
  });

  it("rejects a valid token as soon as its session is revoked", async () => {
    await get(`Bearer ${accessToken}`).expect(200);

    await sessions.revokeSession(sessionId, new Date());

    expectRejected(await get(`Bearer ${accessToken}`));
  });

  it("rejects a valid token once its session has expired", async () => {
    await testDb
      .update(userSessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(userSessions.id, sessionId));

    expectRejected(await get(`Bearer ${accessToken}`));
  });

  it("does not leak why a request was rejected", async () => {
    const missing = await get();
    const garbage = await get("Bearer not-a-jwt");

    expect(missing.body).toEqual(garbage.body);
  });
});
