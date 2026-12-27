import { randomUUID } from "node:crypto";

import { eq, like } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { users } from "../../src/database/schema/auth/users.schema.js";
import {
  EmailTakenError,
  UsernameTakenError,
} from "../../src/modules/auth/errors/auth.errors.js";
import { DrizzleAuthRepository } from "../../src/modules/auth/repository/auth.repository.js";
import type { CreateUserInput } from "../../src/modules/auth/types/auth.types.js";
import { AppError } from "../../src/shared/errors/app-error.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "repotest-";

/** Unique, valid input per call so tests never collide with each other. */
function newUser(overrides: Partial<CreateUserInput> = {}): CreateUserInput {
  const id = randomUUID().replaceAll("-", "");
  return {
    email: `${EMAIL_PREFIX}${id}@example.com`,
    username: `u_${id.slice(0, 20)}`,
    displayName: "Repo Test",
    passwordHash: "hash-1",
    ...overrides,
  };
}

describe("DrizzleAuthRepository", () => {
  const repository = new DrizzleAuthRepository(testDb);

  afterEach(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  describe("createUser", () => {
    it("returns the public fields and never the password hash", async () => {
      const input = newUser();
      const created = await repository.createUser(input);

      expect(created).toEqual({
        id: expect.any(String),
        email: input.email,
        username: input.username,
        displayName: input.displayName,
        role: "listener",
        emailVerified: false,
      });
      expect(created).not.toHaveProperty("passwordHash");
    });

    it("rejects a duplicate email regardless of letter case", async () => {
      const input = newUser();
      await repository.createUser(input);

      await expect(
        repository.createUser(newUser({ email: input.email.toUpperCase() })),
      ).rejects.toBeInstanceOf(EmailTakenError);
    });

    it("rejects a duplicate username regardless of letter case", async () => {
      const input = newUser();
      await repository.createUser(input);

      await expect(
        repository.createUser(
          newUser({ username: input.username.toUpperCase() }),
        ),
      ).rejects.toBeInstanceOf(UsernameTakenError);
    });

    it("lets exactly one of two simultaneous sign-ups win", async () => {
      const email = newUser().email;

      const results = await Promise.allSettled([
        repository.createUser(newUser({ email })),
        repository.createUser(newUser({ email })),
      ]);

      const failures = results.filter((r) => r.status === "rejected");
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(failures[0].reason).toBeInstanceOf(EmailTakenError);
    });

    it("does not disguise unrelated database errors", async () => {
      const error = await repository
        .createUser(newUser({ displayName: "x".repeat(101) }))
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(AppError);
    });
  });

  describe("findByEmail", () => {
    it("finds a user in any letter case and includes the hash", async () => {
      const input = newUser();
      const created = await repository.createUser(input);

      const found = await repository.findByEmail(input.email.toUpperCase());

      expect(found).toEqual({ ...created, passwordHash: "hash-1" });
    });

    it("returns null for an unknown email", async () => {
      await expect(
        repository.findByEmail(`${EMAIL_PREFIX}missing@example.com`),
      ).resolves.toBeNull();
    });
  });

  describe("findById", () => {
    it("finds a user without exposing the hash", async () => {
      const created = await repository.createUser(newUser());

      const found = await repository.findById(created.id);

      expect(found).toEqual(created);
      expect(found).not.toHaveProperty("passwordHash");
    });

    it("returns null for an unknown id", async () => {
      await expect(repository.findById(randomUUID())).resolves.toBeNull();
    });
  });

  describe("markEmailVerified", () => {
    it("marks an unverified user once and keeps the original time", async () => {
      const created = await repository.createUser(newUser());
      expect(created.emailVerified).toBe(false);

      const first = new Date("2026-01-01T00:00:00.000Z");
      await expect(
        repository.markEmailVerified(created.id, first),
      ).resolves.toBe(true);
      await expect(
        repository.markEmailVerified(
          created.id,
          new Date("2026-02-01T00:00:00.000Z"),
        ),
      ).resolves.toBe(false);

      const [row] = await testDb
        .select({ at: users.emailVerifiedAt })
        .from(users)
        .where(eq(users.id, created.id));
      expect(row?.at?.getTime()).toBe(first.getTime());
      expect((await repository.findById(created.id))?.emailVerified).toBe(true);
    });

    it("returns false for an unknown user", async () => {
      await expect(
        repository.markEmailVerified(randomUUID(), new Date()),
      ).resolves.toBe(false);
    });
  });

  describe("updatePasswordHash", () => {
    it("replaces the stored hash", async () => {
      const input = newUser();
      const created = await repository.createUser(input);

      await repository.updatePasswordHash(created.id, "hash-2");

      const found = await repository.findByEmail(input.email);
      expect(found?.passwordHash).toBe("hash-2");
    });
  });

  describe("transactions", () => {
    it("rolls back a user created inside a failed transaction", async () => {
      const input = newUser();

      await expect(
        testDb.transaction(async (tx) => {
          await repository.createUser(input, tx);
          throw new Error("force rollback");
        }),
      ).rejects.toThrow("force rollback");

      await expect(repository.findByEmail(input.email)).resolves.toBeNull();
    });

    it("sees its own uncommitted writes and commits on success", async () => {
      const input = newUser();

      await testDb.transaction(async (tx) => {
        await repository.createUser(input, tx);
        await expect(
          repository.findByEmail(input.email, tx),
        ).resolves.not.toBeNull();
        await expect(repository.findByEmail(input.email)).resolves.toBeNull();
      });

      await expect(repository.findByEmail(input.email)).resolves.not.toBeNull();
    });
  });
});
