import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";

import { testDb, closeTestDatabase } from "../setup/database.js";

import { users } from "../../src/database/schema/auth/users.schema.js";
import { userSessions } from "../../src/database/schema/auth/user-sessions.schema.js";
import { refreshTokens } from "../../src/database/schema/auth/refresh-tokens.schema.js";

describe("Authentication database constraints", () => {
  let userId: string;
  let sessionId: string;

  const uniqueSuffix = () => randomUUID();

  const uniqueUsername = (prefix: string) =>
    `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

  beforeEach(async () => {
    const suffix = uniqueSuffix();

    const [user] = await testDb
      .insert(users)
      .values({
        email: `test-${suffix}@example.com`,
        username: uniqueUsername("test"),
        displayName: "Test User",
        passwordHash: "test-password-hash",
      })
      .returning();

    userId = user.id;

    const [session] = await testDb
      .insert(userSessions)
      .values({
        userId,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        absoluteExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      })
      .returning();

    sessionId = session.id;
  });

  afterEach(async () => {
    if (!userId) return;

    // User deletion cascades to sessions and refresh tokens.
    await testDb.delete(users).where(eq(users.id, userId));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  it("should reject duplicate emails regardless of casing", async () => {
    const email = `duplicate-${uniqueSuffix()}@example.com`;

    await testDb.insert(users).values({
      email,
      username: uniqueUsername("first"),
      displayName: "First User",
      passwordHash: "hash",
    });

    await expect(
      testDb.insert(users).values({
        email: email.toUpperCase(),
        username: uniqueUsername("second"),
        displayName: "Second User",
        passwordHash: "hash",
      }),
    ).rejects.toThrow();
  });

  it("should reject duplicate usernames regardless of casing", async () => {
    const username = uniqueUsername("duplicate");

    await testDb.insert(users).values({
      email: `first-${uniqueSuffix()}@example.com`,
      username,
      displayName: "First User",
      passwordHash: "hash",
    });

    await expect(
      testDb.insert(users).values({
        email: `second-${uniqueSuffix()}@example.com`,
        username: username.toUpperCase(),
        displayName: "Second User",
        passwordHash: "hash",
      }),
    ).rejects.toThrow();
  });

  it("should reject a session belonging to a nonexistent user", async () => {
    await expect(
      testDb.insert(userSessions).values({
        userId: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000),
        absoluteExpiresAt: new Date(Date.now() + 120_000),
      }),
    ).rejects.toThrow();
  });

  it("should reject duplicate refresh token hashes", async () => {
    const tokenHash = randomUUID();

    await testDb.insert(refreshTokens).values({
      sessionId,
      tokenHash,
      tokenFamilyId: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000),
    });

    await expect(
      testDb.insert(refreshTokens).values({
        sessionId,
        tokenHash,
        tokenFamilyId: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000),
      }),
    ).rejects.toThrow();
  });

  it("should reject a refresh token belonging to a nonexistent session", async () => {
    await expect(
      testDb.insert(refreshTokens).values({
        sessionId: randomUUID(),
        tokenHash: randomUUID(),
        tokenFamilyId: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000),
      }),
    ).rejects.toThrow();
  });

  it("should allow a refresh token to reference its replacement", async () => {
    const tokenFamilyId = randomUUID();

    const [oldToken] = await testDb
      .insert(refreshTokens)
      .values({
        sessionId,
        tokenHash: randomUUID(),
        tokenFamilyId,
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning();

    const [newToken] = await testDb
      .insert(refreshTokens)
      .values({
        sessionId,
        tokenHash: randomUUID(),
        tokenFamilyId,
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning();

    await testDb
      .update(refreshTokens)
      .set({
        replacedByTokenId: newToken.id,
        usedAt: new Date(),
      })
      .where(eq(refreshTokens.id, oldToken.id));

    const [updatedToken] = await testDb
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.id, oldToken.id));

    expect(updatedToken.replacedByTokenId).toBe(newToken.id);
  });

  it("should cascade session deletion to its refresh tokens", async () => {
    await testDb.insert(refreshTokens).values({
      sessionId,
      tokenHash: randomUUID(),
      tokenFamilyId: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000),
    });

    await testDb.delete(userSessions).where(eq(userSessions.id, sessionId));

    const remainingTokens = await testDb
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.sessionId, sessionId));

    expect(remainingTokens).toHaveLength(0);
  });

  it("should cascade user deletion to sessions and refresh tokens", async () => {
    await testDb.insert(refreshTokens).values({
      sessionId,
      tokenHash: randomUUID(),
      tokenFamilyId: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000),
    });

    await testDb.delete(users).where(eq(users.id, userId));

    const remainingSessions = await testDb
      .select()
      .from(userSessions)
      .where(eq(userSessions.userId, userId));

    const remainingTokens = await testDb
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.sessionId, sessionId));

    expect(remainingSessions).toHaveLength(0);
    expect(remainingTokens).toHaveLength(0);

    // Prevent afterEach from trying to delete the same user again.
    userId = "";
  });
});
