import { randomUUID } from "node:crypto";

import { eq, like } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { emailVerificationTokens } from "../../src/database/schema/auth/email-verification-tokens.schema.js";
import { users } from "../../src/database/schema/auth/users.schema.js";
import { DrizzleEmailVerificationRepository } from "../../src/modules/auth/repository/email-verification.repository.js";
import type { NewEmailVerificationTokenRecord } from "../../src/modules/auth/types/auth.types.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "emailverifyrepo-";
const HOUR = 60 * 60 * 1000;

const randomHash = () => randomUUID().replaceAll("-", "").repeat(2);

describe("DrizzleEmailVerificationRepository", () => {
  const repository = new DrizzleEmailVerificationRepository(testDb);

  let userId: string;

  async function createUserId(): Promise<string> {
    const id = randomUUID().replaceAll("-", "");
    const [user] = await testDb
      .insert(users)
      .values({
        email: `${EMAIL_PREFIX}${id}@example.com`,
        username: `v_${id.slice(0, 20)}`,
        displayName: "Verify Test",
        passwordHash: "hash",
      })
      .returning({ id: users.id });
    return user.id;
  }

  function record(
    overrides: Partial<NewEmailVerificationTokenRecord> = {},
  ): NewEmailVerificationTokenRecord {
    return {
      userId,
      tokenHash: randomHash(),
      expiresAt: new Date(Date.now() + HOUR),
      ...overrides,
    };
  }

  beforeEach(async () => {
    userId = await createUserId();
  });

  afterEach(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  describe("create", () => {
    it("stores the token unused and returns it", async () => {
      const input = record();
      const created = await repository.create(input);

      expect(created).toMatchObject({
        userId,
        tokenHash: input.tokenHash,
        usedAt: null,
      });
      expect(created.expiresAt.getTime()).toBe(input.expiresAt.getTime());
    });

    it("refuses a duplicate hash", async () => {
      const input = record();
      await repository.create(input);
      await expect(repository.create(input)).rejects.toThrow();
    });

    it("is removed with its user (cascade)", async () => {
      const input = record();
      await repository.create(input);

      await testDb.delete(users).where(eq(users.id, userId));
      await expect(
        repository.consume(input.tokenHash, new Date()),
      ).resolves.toBeNull();
    });
  });

  describe("consume", () => {
    it("redeems a live token once and returns its user", async () => {
      const input = record();
      await repository.create(input);
      const now = new Date();

      await expect(repository.consume(input.tokenHash, now)).resolves.toBe(
        userId,
      );
      await expect(
        repository.consume(input.tokenHash, now),
      ).resolves.toBeNull();
    });

    it("refuses an unknown, expired or already used token", async () => {
      await expect(
        repository.consume(randomHash(), new Date()),
      ).resolves.toBeNull();

      const expired = record({ expiresAt: new Date(Date.now() - 1000) });
      await repository.create(expired);
      await expect(
        repository.consume(expired.tokenHash, new Date()),
      ).resolves.toBeNull();

      const live = record();
      await repository.create(live);
      await repository.invalidateAllForUser(userId, new Date());
      await expect(
        repository.consume(live.tokenHash, new Date()),
      ).resolves.toBeNull();
    });

    it("lets only one of two simultaneous redeems win", async () => {
      const input = record();
      await repository.create(input);
      const now = new Date();

      const results = await Promise.all([
        repository.consume(input.tokenHash, now),
        repository.consume(input.tokenHash, now),
      ]);

      expect(results.filter((r) => r === userId)).toHaveLength(1);
      expect(results.filter((r) => r === null)).toHaveLength(1);
    });
  });

  describe("invalidateAllForUser", () => {
    it("cancels unused tokens of that user and leaves other users alone", async () => {
      const mine = record();
      await repository.create(mine);
      const otherId = await createUserId();
      const theirs = record({ userId: otherId });
      await repository.create(theirs);

      await repository.invalidateAllForUser(userId, new Date());

      const [mineRow] = await testDb
        .select({ usedAt: emailVerificationTokens.usedAt })
        .from(emailVerificationTokens)
        .where(eq(emailVerificationTokens.tokenHash, mine.tokenHash));
      const [theirRow] = await testDb
        .select({ usedAt: emailVerificationTokens.usedAt })
        .from(emailVerificationTokens)
        .where(eq(emailVerificationTokens.tokenHash, theirs.tokenHash));

      expect(mineRow?.usedAt).toBeInstanceOf(Date);
      expect(theirRow?.usedAt).toBeNull();
      await expect(
        repository.consume(theirs.tokenHash, new Date()),
      ).resolves.toBe(otherId);
    });
  });
});
