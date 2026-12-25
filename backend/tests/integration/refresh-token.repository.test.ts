import { randomUUID } from "node:crypto";

import { eq, like } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { refreshTokens } from "../../src/database/schema/auth/refresh-tokens.schema.js";
import { userSessions } from "../../src/database/schema/auth/user-sessions.schema.js";
import { users } from "../../src/database/schema/auth/users.schema.js";
import { DrizzleAuthSessionRepository } from "../../src/modules/auth/repository/auth-session.repository.js";
import { DrizzleRefreshTokenRepository } from "../../src/modules/auth/repository/refresh-token.repository.js";
import type { NewRefreshTokenRecord } from "../../src/modules/auth/types/auth.types.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "refreshtest-";
const HOUR = 60 * 60 * 1000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const randomHash = () => randomUUID().replaceAll("-", "").repeat(2);

describe("DrizzleRefreshTokenRepository", () => {
  const repository = new DrizzleRefreshTokenRepository(testDb);
  const sessions = new DrizzleAuthSessionRepository(testDb);

  async function createUserId(): Promise<string> {
    const id = randomUUID().replaceAll("-", "");
    const [user] = await testDb
      .insert(users)
      .values({
        email: `${EMAIL_PREFIX}${id}@example.com`,
        username: `r_${id.slice(0, 20)}`,
        displayName: "Refresh Test",
        passwordHash: "hash",
      })
      .returning({ id: users.id });
    return user.id;
  }

  async function createSessionId(userId: string): Promise<string> {
    const session = await sessions.create({
      userId,
      ipAddress: null,
      userAgent: null,
      deviceName: null,
      expiresAt: new Date(Date.now() + HOUR),
      absoluteExpiresAt: new Date(Date.now() + 24 * HOUR),
    });
    return session.id;
  }

  function record(
    sessionId: string,
    overrides: Partial<NewRefreshTokenRecord> = {},
  ): NewRefreshTokenRecord {
    return {
      sessionId,
      tokenHash: randomHash(),
      tokenFamilyId: randomUUID(),
      expiresAt: new Date(Date.now() + HOUR),
      ...overrides,
    };
  }

  let userId: string;
  let sessionId: string;

  beforeEach(async () => {
    userId = await createUserId();
    sessionId = await createSessionId(userId);
  });

  // Deleting users cascades to sessions and then to refresh tokens.
  afterEach(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  describe("create and find", () => {
    it("stores a token with database defaults", async () => {
      const input = record(sessionId);
      const token = await repository.create(input);

      expect(token).toMatchObject({
        id: expect.any(String),
        sessionId,
        tokenHash: input.tokenHash,
        tokenFamilyId: input.tokenFamilyId,
        replacedByTokenId: null,
        usedAt: null,
        revokedAt: null,
      });
      expect(token.createdAt).toBeInstanceOf(Date);
      expect(token.expiresAt.getTime()).toBe(input.expiresAt.getTime());
    });

    it("rejects a duplicate hash", async () => {
      const input = record(sessionId);
      await repository.create(input);

      await expect(
        repository.create(record(sessionId, { tokenHash: input.tokenHash })),
      ).rejects.toThrow();
    });

    it("finds a token by hash", async () => {
      const created = await repository.create(record(sessionId));
      await expect(repository.findByHash(created.tokenHash)).resolves.toEqual(
        created,
      );
    });

    it("returns null for an unknown hash", async () => {
      await expect(repository.findByHash(randomHash())).resolves.toBeNull();
    });

    it("finds a token by hash with a row lock", async () => {
      const created = await repository.create(record(sessionId));

      const found = await testDb.transaction((tx) =>
        repository.findByHashForUpdate(created.tokenHash, tx),
      );
      expect(found).toEqual(created);
    });
  });

  describe("markUsed", () => {
    it("marks a fresh token used and links its replacement", async () => {
      const old = await repository.create(record(sessionId));
      const next = await repository.create(
        record(sessionId, { tokenFamilyId: old.tokenFamilyId }),
      );
      const usedAt = new Date();

      await expect(repository.markUsed(old.id, next.id, usedAt)).resolves.toBe(
        true,
      );

      const after = await repository.findByHash(old.tokenHash);
      expect(after?.usedAt?.getTime()).toBe(usedAt.getTime());
      expect(after?.replacedByTokenId).toBe(next.id);
    });

    it("refuses a token that is already used", async () => {
      const old = await repository.create(record(sessionId));
      const a = await repository.create(record(sessionId));
      const b = await repository.create(record(sessionId));

      await repository.markUsed(old.id, a.id, new Date());

      await expect(repository.markUsed(old.id, b.id, new Date())).resolves.toBe(
        false,
      );
      const after = await repository.findByHash(old.tokenHash);
      expect(after?.replacedByTokenId).toBe(a.id);
    });

    it("refuses a revoked token", async () => {
      const old = await repository.create(record(sessionId));
      const next = await repository.create(record(sessionId));
      await repository.revokeBySessionId(sessionId, new Date());

      await expect(
        repository.markUsed(old.id, next.id, new Date()),
      ).resolves.toBe(false);
    });

    it("lets only one of two simultaneous calls win", async () => {
      const old = await repository.create(record(sessionId));
      const a = await repository.create(record(sessionId));
      const b = await repository.create(record(sessionId));

      const results = await Promise.all([
        repository.markUsed(old.id, a.id, new Date()),
        repository.markUsed(old.id, b.id, new Date()),
      ]);

      expect(results.filter(Boolean)).toHaveLength(1);
    });
  });

  describe("findByHashForUpdate (rotation race)", () => {
    /** The read-check-rotate a refresh performs; returns what it decided. */
    async function refreshAttempt(
      tokenHash: string,
      withLock: boolean,
    ): Promise<"rotated" | "reuse"> {
      return testDb.transaction(async (tx) => {
        const token = withLock
          ? await repository.findByHashForUpdate(tokenHash, tx)
          : await repository.findByHash(tokenHash, tx);
        await sleep(150); // widen the race window

        if (!token || token.usedAt) return "reuse";

        const next = await repository.create(
          record(token.sessionId, {
            tokenFamilyId: token.tokenFamilyId,
          }),
          tx,
        );
        const won = await repository.markUsed(
          token.id,
          next.id,
          new Date(),
          tx,
        );
        return won ? "rotated" : "reuse";
      });
    }

    async function countFamily(familyId: string): Promise<number> {
      const rows = await testDb
        .select()
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenFamilyId, familyId));
      return rows.length;
    }

    it("with the lock, the loser sees the token as used and creates nothing", async () => {
      const original = await repository.create(record(sessionId));

      const results = await Promise.all([
        refreshAttempt(original.tokenHash, true),
        refreshAttempt(original.tokenHash, true),
      ]);

      expect([...results].sort()).toEqual(["reuse", "rotated"]);
      // original + exactly one replacement
      await expect(countFamily(original.tokenFamilyId)).resolves.toBe(2);
    });

    it("without the lock, the loser leaves an orphan token behind", async () => {
      const original = await repository.create(record(sessionId));

      const results = await Promise.all([
        refreshAttempt(original.tokenHash, false),
        refreshAttempt(original.tokenHash, false),
      ]);

      // markUsed still allows a single winner...
      expect([...results].sort()).toEqual(["reuse", "rotated"]);
      // ...but the loser already inserted an unused token: original + 2.
      await expect(countFamily(original.tokenFamilyId)).resolves.toBe(3);
    });
  });

  describe("revocation", () => {
    it("revokeFamily revokes that family only", async () => {
      const familyId = randomUUID();
      const a = await repository.create(
        record(sessionId, { tokenFamilyId: familyId }),
      );
      const b = await repository.create(
        record(sessionId, { tokenFamilyId: familyId }),
      );
      const other = await repository.create(record(sessionId));

      await repository.revokeFamily(familyId, new Date());

      expect(
        (await repository.findByHash(a.tokenHash))?.revokedAt,
      ).not.toBeNull();
      expect(
        (await repository.findByHash(b.tokenHash))?.revokedAt,
      ).not.toBeNull();
      expect(
        (await repository.findByHash(other.tokenHash))?.revokedAt,
      ).toBeNull();
    });

    it("keeps the original time when revoked twice", async () => {
      const token = await repository.create(record(sessionId));
      const first = new Date(Date.now() - HOUR);

      await repository.revokeFamily(token.tokenFamilyId, first);
      await repository.revokeFamily(token.tokenFamilyId, new Date());

      const after = await repository.findByHash(token.tokenHash);
      expect(after?.revokedAt?.getTime()).toBe(first.getTime());
    });

    it("revokeBySessionId revokes that session's tokens only", async () => {
      const otherSessionId = await createSessionId(userId);
      const mine = await repository.create(record(sessionId));
      const theirs = await repository.create(record(otherSessionId));

      await repository.revokeBySessionId(sessionId, new Date());

      expect(
        (await repository.findByHash(mine.tokenHash))?.revokedAt,
      ).not.toBeNull();
      expect(
        (await repository.findByHash(theirs.tokenHash))?.revokedAt,
      ).toBeNull();
    });

    it("revokeAllByUserId revokes every session of the user, nobody else", async () => {
      const secondSessionId = await createSessionId(userId);
      const otherUserSessionId = await createSessionId(await createUserId());

      const t1 = await repository.create(record(sessionId));
      const t2 = await repository.create(record(secondSessionId));
      const stranger = await repository.create(record(otherUserSessionId));

      await repository.revokeAllByUserId(userId, new Date());

      expect(
        (await repository.findByHash(t1.tokenHash))?.revokedAt,
      ).not.toBeNull();
      expect(
        (await repository.findByHash(t2.tokenHash))?.revokedAt,
      ).not.toBeNull();
      expect(
        (await repository.findByHash(stranger.tokenHash))?.revokedAt,
      ).toBeNull();
    });
  });

  it("deletes tokens when their session is deleted", async () => {
    const token = await repository.create(record(sessionId));

    await testDb.delete(userSessions).where(eq(userSessions.id, sessionId));

    await expect(repository.findByHash(token.tokenHash)).resolves.toBeNull();
  });
});
