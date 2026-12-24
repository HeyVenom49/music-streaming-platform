import { randomUUID } from "node:crypto";

import { inArray, like } from "drizzle-orm";
import pino from "pino";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { refreshTokens } from "../../src/database/schema/auth/refresh-tokens.schema.js";
import { userSessions } from "../../src/database/schema/auth/user-sessions.schema.js";
import { users } from "../../src/database/schema/auth/users.schema.js";
import { DrizzleAuthCleanupRepository } from "../../src/modules/auth/repository/auth-cleanup.repository.js";
import { AuthCleanupService } from "../../src/modules/auth/services/auth-cleanup.service.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "cleanuptest-";
const DAY = 24 * 60 * 60 * 1000;

const ago = (days: number) => new Date(Date.now() - days * DAY);
const ahead = (days: number) => new Date(Date.now() + days * DAY);

describe("Auth cleanup", () => {
  const repository = new DrizzleAuthCleanupRepository(testDb);
  const service = new AuthCleanupService(
    repository,
    pino({ level: "silent" }),
    { retentionDays: 7 },
  );

  let userId: string;

  beforeEach(async () => {
    const id = randomUUID().replaceAll("-", "");
    const [user] = await testDb
      .insert(users)
      .values({
        email: `${EMAIL_PREFIX}${id}@example.com`,
        username: `c_${id.slice(0, 20)}`,
        displayName: "Cleanup Test",
        passwordHash: "hash",
      })
      .returning({ id: users.id });
    userId = user!.id;
  });

  afterEach(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  async function session(
    overrides: Partial<typeof userSessions.$inferInsert> = {},
  ): Promise<string> {
    const [row] = await testDb
      .insert(userSessions)
      .values({
        userId,
        expiresAt: ahead(1),
        absoluteExpiresAt: ahead(30),
        ...overrides,
      })
      .returning({ id: userSessions.id });
    return row!.id;
  }

  async function token(
    sessionId: string,
    overrides: Partial<typeof refreshTokens.$inferInsert> = {},
  ): Promise<string> {
    const [row] = await testDb
      .insert(refreshTokens)
      .values({
        sessionId,
        tokenHash: randomUUID().replaceAll("-", "").repeat(2),
        tokenFamilyId: randomUUID(),
        expiresAt: ahead(10),
        ...overrides,
      })
      .returning({ id: refreshTokens.id });
    return row!.id;
  }

  async function survivors(table: "sessions" | "tokens", ids: string[]) {
    const rows =
      table === "sessions"
        ? await testDb
            .select({ id: userSessions.id })
            .from(userSessions)
            .where(inArray(userSessions.id, ids))
        : await testDb
            .select({ id: refreshTokens.id })
            .from(refreshTokens)
            .where(inArray(refreshTokens.id, ids));
    return new Set(rows.map((r) => r.id));
  }

  describe("sessions", () => {
    it("deletes sessions that ended more than the retention period ago", async () => {
      const inactiveForWeeks = await session({
        expiresAt: ago(10),
        absoluteExpiresAt: ago(2),
      });
      const pastHardDeadline = await session({
        expiresAt: ago(9),
        absoluteExpiresAt: ago(8),
      });
      const revokedLongAgo = await session({ revokedAt: ago(9) });

      await service.run();

      const left = await survivors("sessions", [
        inactiveForWeeks,
        pastHardDeadline,
        revokedLongAgo,
      ]);
      expect(left.size).toBe(0);
    });

    it("keeps active sessions and recently ended ones", async () => {
      const active = await session();
      const expiredYesterday = await session({ expiresAt: ago(1) });
      const revokedYesterday = await session({ revokedAt: ago(1) });
      const justInsideRetention = await session({
        expiresAt: ago(6.9),
        absoluteExpiresAt: ago(6.9),
      });

      await service.run();

      const left = await survivors("sessions", [
        active,
        expiredYesterday,
        revokedYesterday,
        justInsideRetention,
      ]);
      expect(left.size).toBe(4);
    });

    it("removes the refresh tokens of deleted sessions (cascade)", async () => {
      const stale = await session({ expiresAt: ago(10), absoluteExpiresAt: ago(9) });
      const orphaned = await token(stale);

      await service.run();

      expect((await survivors("tokens", [orphaned])).size).toBe(0);
    });
  });

  describe("refresh tokens", () => {
    it("deletes spent tokens older than the retention period, even in a live session", async () => {
      const live = await session();
      const expired = await token(live, { expiresAt: ago(9) });
      const used = await token(live, { usedAt: ago(9) });
      const revoked = await token(live, { revokedAt: ago(9) });

      await service.run();

      expect((await survivors("tokens", [expired, used, revoked])).size).toBe(0);
      expect((await survivors("sessions", [live])).size).toBe(1);
    });

    it("keeps live tokens and recently spent ones (reuse detection still works)", async () => {
      const live = await session();
      const unused = await token(live);
      const usedYesterday = await token(live, { usedAt: ago(1) });
      const revokedYesterday = await token(live, { revokedAt: ago(1) });
      const expiredYesterday = await token(live, { expiresAt: ago(1) });

      await service.run();

      const left = await survivors("tokens", [
        unused,
        usedYesterday,
        revokedYesterday,
        expiredYesterday,
      ]);
      expect(left.size).toBe(4);
    });

    it("does not break the replaced-by chain of surviving tokens", async () => {
      const live = await session();
      const oldUsed = await token(live, { usedAt: ago(9) });
      const newer = await token(live);
      await testDb
        .update(refreshTokens)
        .set({ replacedByTokenId: newer })
        .where(inArray(refreshTokens.id, [oldUsed]));

      await service.run();

      expect((await survivors("tokens", [newer])).size).toBe(1);
    });
  });

  describe("batching and repeat runs", () => {
    it("clears a backlog larger than the batch size", async () => {
      const batched = new AuthCleanupService(
        repository,
        pino({ level: "silent" }),
        { retentionDays: 7, batchSize: 2 },
      );
      const staleSessions = await Promise.all(
        Array.from({ length: 5 }, () =>
          session({ expiresAt: ago(10), absoluteExpiresAt: ago(9) }),
        ),
      );
      const live = await session();
      const staleTokens = await Promise.all(
        Array.from({ length: 5 }, () => token(live, { usedAt: ago(9) })),
      );

      const result = await batched.run();

      expect(result.sessions).toBeGreaterThanOrEqual(5);
      expect(result.refreshTokens).toBeGreaterThanOrEqual(5);
      expect((await survivors("sessions", staleSessions)).size).toBe(0);
      expect((await survivors("tokens", staleTokens)).size).toBe(0);
      expect((await survivors("sessions", [live])).size).toBe(1);
    });

    it("is idempotent: a second run finds nothing of ours left", async () => {
      await session({ expiresAt: ago(10), absoluteExpiresAt: ago(9) });
      await service.run();

      const [second] = await Promise.all([service.run()]);
      expect(second.sessions).toBe(0);
    });

    it("two overlapping runs do not fail or double-delete", async () => {
      const ids = await Promise.all(
        Array.from({ length: 6 }, () =>
          session({ expiresAt: ago(10), absoluteExpiresAt: ago(9) }),
        ),
      );

      await expect(
        Promise.all([service.run(), service.run()]),
      ).resolves.toHaveLength(2);
      expect((await survivors("sessions", ids)).size).toBe(0);
    });

    it("uses the supplied clock for the cutoff", async () => {
      // A stub repository: a real delete with a shifted cutoff would wipe
      // other test files' live rows from the shared database.
      const cutoffs: Date[] = [];
      const stub = {
        deleteStaleSessions: async (cutoff: Date) => {
          cutoffs.push(cutoff);
          return 0;
        },
        deleteStaleRefreshTokens: async (cutoff: Date) => {
          cutoffs.push(cutoff);
          return 0;
        },
      };
      const clocked = new AuthCleanupService(
        stub,
        pino({ level: "silent" }),
        { retentionDays: 7 },
      );

      const now = new Date("2026-06-30T12:00:00.000Z");
      await clocked.run(now);

      expect(cutoffs).toHaveLength(2);
      for (const cutoff of cutoffs) {
        expect(cutoff.toISOString()).toBe("2026-06-23T12:00:00.000Z");
      }
    });
  });

  describe("configuration", () => {
    it.each([
      ["zero retention", { retentionDays: 0 }],
      ["fractional retention", { retentionDays: 1.5 }],
      ["negative retention", { retentionDays: -1 }],
      ["zero batch", { retentionDays: 7, batchSize: 0 }],
      ["fractional batch", { retentionDays: 7, batchSize: 2.5 }],
    ])("rejects %s", (_name, config) => {
      expect(
        () =>
          new AuthCleanupService(repository, pino({ level: "silent" }), config),
      ).toThrow("Invalid auth cleanup configuration");
    });
  });
});
