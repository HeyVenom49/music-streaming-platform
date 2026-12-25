import { randomUUID } from "node:crypto";

import { like } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { userSessions } from "../../src/database/schema/auth/user-sessions.schema.js";
import { users } from "../../src/database/schema/auth/users.schema.js";
import { DrizzleAuthSessionRepository } from "../../src/modules/auth/repository/auth-session.repository.js";
import type { NewSessionRecord } from "../../src/modules/auth/types/auth.types.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "sessiontest-";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function createUserId(): Promise<string> {
  const id = randomUUID().replaceAll("-", "");
  const [user] = await testDb
    .insert(users)
    .values({
      email: `${EMAIL_PREFIX}${id}@example.com`,
      username: `s_${id.slice(0, 20)}`,
      displayName: "Session Test",
      passwordHash: "hash",
    })
    .returning({ id: users.id });

  return user.id;
}

/** A valid active session record; override fields to make it expired etc. */
function record(
  userId: string,
  overrides: Partial<NewSessionRecord> = {},
): NewSessionRecord {
  return {
    userId,
    ipAddress: "203.0.113.7",
    userAgent: "vitest",
    deviceName: "Test device",
    expiresAt: new Date(Date.now() + HOUR),
    absoluteExpiresAt: new Date(Date.now() + 24 * HOUR),
    ...overrides,
  };
}

describe("DrizzleAuthSessionRepository", () => {
  const repository = new DrizzleAuthSessionRepository(testDb);
  let userId: string;

  beforeEach(async () => {
    userId = await createUserId();
  });

  // Deleting users cascades to their sessions.
  afterEach(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  describe("create and findById", () => {
    it("stores a session with database defaults", async () => {
      const input = record(userId);
      const session = await repository.create(input);

      expect(session).toMatchObject({
        id: expect.any(String),
        userId,
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        deviceName: input.deviceName,
        revokedAt: null,
      });
      expect(session.createdAt).toBeInstanceOf(Date);
      expect(session.lastActiveAt).toBeInstanceOf(Date);
      expect(session.expiresAt.getTime()).toBe(input.expiresAt.getTime());
    });

    it("accepts null client details", async () => {
      const session = await repository.create(
        record(userId, { ipAddress: null, userAgent: null, deviceName: null }),
      );
      expect(session.ipAddress).toBeNull();
    });

    it("finds a session by id", async () => {
      const created = await repository.create(record(userId));
      await expect(repository.findById(created.id)).resolves.toEqual(created);
    });

    it("returns null for an unknown id", async () => {
      await expect(repository.findById(randomUUID())).resolves.toBeNull();
    });
  });

  describe("active sessions", () => {
    it("counts and lists only sessions that are active", async () => {
      const now = new Date();
      const active = await repository.create(record(userId));
      await repository.create(
        record(userId, { expiresAt: new Date(now.getTime() - MINUTE) }),
      );
      await repository.create(
        record(userId, {
          expiresAt: new Date(now.getTime() + HOUR),
          absoluteExpiresAt: new Date(now.getTime() - MINUTE),
        }),
      );
      const revoked = await repository.create(record(userId));
      await repository.revoke(revoked.id, now);

      await expect(repository.countActiveByUserId(userId, now)).resolves.toBe(
        1,
      );

      const list = await repository.findActiveByUserId(userId, now);
      expect(list.map((s) => s.id)).toEqual([active.id]);
    });

    it("orders the list by most recent activity", async () => {
      const older = await repository.create(record(userId));
      const newer = await repository.create(record(userId));
      await repository.touch(
        older.id,
        new Date(Date.now() - HOUR),
        older.expiresAt,
      );
      await repository.touch(newer.id, new Date(), newer.expiresAt);

      const list = await repository.findActiveByUserId(userId, new Date());
      expect(list.map((s) => s.id)).toEqual([newer.id, older.id]);
    });

    it("never includes another user's sessions", async () => {
      const otherUserId = await createUserId();
      await repository.create(record(otherUserId));

      await expect(
        repository.countActiveByUserId(userId, new Date()),
      ).resolves.toBe(0);
      await expect(
        repository.findActiveByUserId(userId, new Date()),
      ).resolves.toEqual([]);
    });
  });

  describe("touch", () => {
    it("updates lastActiveAt and the sliding expiry", async () => {
      const session = await repository.create(record(userId));
      const lastActiveAt = new Date(Date.now() + 5 * MINUTE);
      const expiresAt = new Date(Date.now() + 2 * HOUR);

      await repository.touch(session.id, lastActiveAt, expiresAt);

      const updated = await repository.findById(session.id);
      expect(updated?.lastActiveAt.getTime()).toBe(lastActiveAt.getTime());
      expect(updated?.expiresAt.getTime()).toBe(expiresAt.getTime());
    });

    it("leaves a revoked session unchanged", async () => {
      const session = await repository.create(record(userId));
      await repository.revoke(session.id, new Date());

      await repository.touch(
        session.id,
        new Date(Date.now() + HOUR),
        new Date(Date.now() + 2 * HOUR),
      );

      const after = await repository.findById(session.id);
      expect(after?.expiresAt.getTime()).toBe(session.expiresAt.getTime());
    });
  });

  describe("revoke", () => {
    it("marks the session revoked", async () => {
      const session = await repository.create(record(userId));
      const revokedAt = new Date();

      await repository.revoke(session.id, revokedAt);

      const after = await repository.findById(session.id);
      expect(after?.revokedAt?.getTime()).toBe(revokedAt.getTime());
    });

    it("keeps the original time when revoked twice", async () => {
      const session = await repository.create(record(userId));
      const first = new Date(Date.now() - HOUR);

      await repository.revoke(session.id, first);
      await repository.revoke(session.id, new Date());

      const after = await repository.findById(session.id);
      expect(after?.revokedAt?.getTime()).toBe(first.getTime());
    });

    it("does nothing for an unknown id", async () => {
      await expect(
        repository.revoke(randomUUID(), new Date()),
      ).resolves.toBeUndefined();
    });
  });

  describe("revokeAllByUserId", () => {
    it("revokes every session of that user only", async () => {
      const otherUserId = await createUserId();
      await repository.create(record(userId));
      await repository.create(record(userId));
      const others = await repository.create(record(otherUserId));

      await repository.revokeAllByUserId(userId, new Date());

      await expect(
        repository.countActiveByUserId(userId, new Date()),
      ).resolves.toBe(0);
      await expect(repository.findById(others.id)).resolves.toMatchObject({
        revokedAt: null,
      });
    });
  });

  describe("lockUser (session limit race)", () => {
    const LIMIT = 1;

    /** The check-then-insert a session service performs on login. */
    async function loginAttempt(
      withLock: boolean,
    ): Promise<"created" | "limit"> {
      return testDb.transaction(async (tx) => {
        if (withLock) await repository.lockUser(userId, tx);

        const active = await repository.countActiveByUserId(
          userId,
          new Date(),
          tx,
        );
        await sleep(150); // widen the window in which the race can happen

        if (active >= LIMIT) return "limit";
        await repository.create(record(userId), tx);
        return "created";
      });
    }

    it("without the lock, two simultaneous logins both pass the check", async () => {
      const results = await Promise.all([
        loginAttempt(false),
        loginAttempt(false),
      ]);

      expect(results).toEqual(["created", "created"]); // limit exceeded
      await expect(
        repository.countActiveByUserId(userId, new Date()),
      ).resolves.toBe(2);
    });

    it("with the lock, exactly one simultaneous login gets through", async () => {
      const results = await Promise.all([
        loginAttempt(true),
        loginAttempt(true),
      ]);

      expect([...results].sort()).toEqual(["created", "limit"]);
      await expect(
        repository.countActiveByUserId(userId, new Date()),
      ).resolves.toBe(1);
    });

    it("does not block logins of different users", async () => {
      const otherUserId = await createUserId();

      const started = Date.now();
      await Promise.all([
        testDb.transaction(async (tx) => {
          await repository.lockUser(userId, tx);
          await sleep(300);
        }),
        testDb.transaction(async (tx) => {
          await sleep(50);
          await repository.lockUser(otherUserId, tx);
          expect(Date.now() - started).toBeLessThan(250);
        }),
      ]);
    });
  });

  it("stores sessions in the real table", async () => {
    await repository.create(record(userId));
    const rows = await testDb.select().from(userSessions);
    expect(rows.length).toBeGreaterThan(0);
  });
});
