import { randomUUID } from "node:crypto";

import { eq, like } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { passwordResetTokens } from "../../src/database/schema/auth/password-reset-tokens.schema.js";
import { users } from "../../src/database/schema/auth/users.schema.js";
import { DrizzlePasswordResetRepository } from "../../src/modules/auth/repository/password-reset.repository.js";
import type { NewPasswordResetTokenRecord } from "../../src/modules/auth/types/auth.types.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "pwresettest-";
const HOUR = 60 * 60 * 1000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const randomHash = () => randomUUID().replaceAll("-", "").repeat(2);

describe("DrizzlePasswordResetRepository", () => {
  const repository = new DrizzlePasswordResetRepository(testDb);

  let userId: string;

  async function createUserId(): Promise<string> {
    const id = randomUUID().replaceAll("-", "");
    const [user] = await testDb
      .insert(users)
      .values({
        email: `${EMAIL_PREFIX}${id}@example.com`,
        username: `p_${id.slice(0, 20)}`,
        displayName: "Reset Test",
        passwordHash: "hash",
      })
      .returning({ id: users.id });
    return user.id;
  }

  function record(
    overrides: Partial<NewPasswordResetTokenRecord> = {},
  ): NewPasswordResetTokenRecord {
    return {
      userId,
      tokenHash: randomHash(),
      expiresAt: new Date(Date.now() + HOUR),
      requestIp: "203.0.113.7",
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

  describe("create / findByHash", () => {
    it("stores the token and returns it unused", async () => {
      const input = record();
      const created = await repository.create(input);

      expect(created).toMatchObject({
        userId,
        tokenHash: input.tokenHash,
        usedAt: null,
      });
      expect(created.expiresAt.getTime()).toBe(input.expiresAt.getTime());

      await expect(repository.findByHash(input.tokenHash)).resolves.toEqual(
        created,
      );
    });

    it("stores the requesting IP", async () => {
      const created = await repository.create(
        record({ requestIp: "2001:db8::1" }),
      );

      const [row] = await testDb
        .select({ ip: passwordResetTokens.requestIp })
        .from(passwordResetTokens)
        .where(eq(passwordResetTokens.id, created.id));
      expect(row?.ip).toBe("2001:db8::1");
    });

    it("accepts a null IP", async () => {
      await expect(
        repository.create(record({ requestIp: null })),
      ).resolves.toBeDefined();
    });

    it("returns null for an unknown hash", async () => {
      await expect(repository.findByHash(randomHash())).resolves.toBeNull();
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
      await expect(repository.findByHash(input.tokenHash)).resolves.toBeNull();
    });
  });

  describe("markUsed", () => {
    it("marks the token once and then refuses", async () => {
      const created = await repository.create(record());
      const at = new Date();

      await expect(repository.markUsed(created.id, at)).resolves.toBe(true);
      await expect(repository.markUsed(created.id, new Date())).resolves.toBe(
        false,
      );

      const after = await repository.findByHash(created.tokenHash);
      expect(after?.usedAt?.getTime()).toBe(at.getTime());
    });

    it("lets only one of two simultaneous calls win", async () => {
      const created = await repository.create(record());

      const results = await Promise.all([
        repository.markUsed(created.id, new Date()),
        repository.markUsed(created.id, new Date()),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
    });
  });

  describe("invalidateAllForUser", () => {
    it("cancels the user's unused tokens only, keeping the original usedAt", async () => {
      const a = await repository.create(record());
      const b = await repository.create(record());
      const spent = await repository.create(record());
      const firstUse = new Date(Date.now() - HOUR);
      await repository.markUsed(spent.id, firstUse);

      const otherUser = await createUserId();
      const stranger = await repository.create(record({ userId: otherUser }));

      await repository.invalidateAllForUser(userId, new Date());

      expect((await repository.findByHash(a.tokenHash))?.usedAt).not.toBeNull();
      expect((await repository.findByHash(b.tokenHash))?.usedAt).not.toBeNull();
      expect(
        (await repository.findByHash(spent.tokenHash))?.usedAt?.getTime(),
      ).toBe(firstUse.getTime());
      expect(
        (await repository.findByHash(stranger.tokenHash))?.usedAt,
      ).toBeNull();
    });
  });

  describe("findByHashForUpdate", () => {
    it("serialises two redemptions: the second sees the token as used", async () => {
      const created = await repository.create(record());

      const redeem = (): Promise<"redeemed" | "already used"> =>
        testDb.transaction(async (tx) => {
          const token = await repository.findByHashForUpdate(
            created.tokenHash,
            tx,
          );
          await sleep(150); // widen the race window
          if (!token || token.usedAt) return "already used";
          const won = await repository.markUsed(token.id, new Date(), tx);
          return won ? "redeemed" : "already used";
        });

      const results = await Promise.all([redeem(), redeem()]);
      expect([...results].sort()).toEqual(["already used", "redeemed"]);
    });
  });
});
