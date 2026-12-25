import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DbClient } from "../../src/config/database.js";
import {
  InvalidSessionError,
  SessionLimitReachedError,
  SessionNotFoundError,
} from "../../src/modules/auth/errors/auth.errors.js";
import { AuthSessionService } from "../../src/modules/auth/services/auth-session.service.js";
import type {
  AuthSession,
  AuthSessionRepository,
  AuthSessionServiceConfig,
  NewSessionRecord,
} from "../../src/modules/auth/types/auth.types.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const START = new Date("2026-01-01T00:00:00.000Z");
const fakeTx = {} as DbClient;

/** In-memory repository; same rules as the SQL one. */
class FakeSessionRepository implements AuthSessionRepository {
  public readonly sessions = new Map<string, AuthSession>();
  public readonly lockedUsers: string[] = [];
  public touchCalls = 0;

  public async lockUser(userId: string): Promise<void> {
    this.lockedUsers.push(userId);
  }

  public async create(input: NewSessionRecord): Promise<AuthSession> {
    const now = new Date();
    const session: AuthSession = {
      ...input,
      id: randomUUID(),
      createdAt: now,
      lastActiveAt: now,
      revokedAt: null,
    };
    this.sessions.set(session.id, session);
    return session;
  }

  public async findById(sessionId: string): Promise<AuthSession | null> {
    return this.sessions.get(sessionId) ?? null;
  }

  public async findActiveByUserId(
    userId: string,
    now: Date,
  ): Promise<AuthSession[]> {
    return [...this.sessions.values()].filter(
      (s) =>
        s.userId === userId &&
        !s.revokedAt &&
        s.expiresAt > now &&
        s.absoluteExpiresAt > now,
    );
  }

  public async countActiveByUserId(userId: string, now: Date): Promise<number> {
    return (await this.findActiveByUserId(userId, now)).length;
  }

  public async touch(
    sessionId: string,
    lastActiveAt: Date,
    expiresAt: Date,
  ): Promise<void> {
    this.touchCalls++;
    const s = this.sessions.get(sessionId);
    if (s && !s.revokedAt) {
      this.sessions.set(sessionId, { ...s, lastActiveAt, expiresAt });
    }
  }

  public async revoke(sessionId: string, revokedAt: Date): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (s && !s.revokedAt) this.sessions.set(sessionId, { ...s, revokedAt });
  }

  public async revokeAllByUserId(
    userId: string,
    revokedAt: Date,
  ): Promise<void> {
    for (const s of this.sessions.values()) {
      if (s.userId === userId) await this.revoke(s.id, revokedAt);
    }
  }
}

const baseConfig: AuthSessionServiceConfig = {
  maxActiveSessions: 2,
  absoluteExpirationDays: 30,
  inactivityExpirationDays: 7,
};

describe("AuthSessionService", () => {
  let repository: FakeSessionRepository;
  let service: AuthSessionService;

  const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    repository = new FakeSessionRepository();
    service = new AuthSessionService(repository, baseConfig);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("constructor", () => {
    it.each([
      ["zero max sessions", { maxActiveSessions: 0 }],
      ["fractional max sessions", { maxActiveSessions: 1.5 }],
      ["negative max sessions", { maxActiveSessions: -1 }],
      ["zero absolute days", { absoluteExpirationDays: 0 }],
      ["NaN inactivity days", { inactivityExpirationDays: Number.NaN }],
      [
        "inactivity longer than absolute",
        { inactivityExpirationDays: 31, absoluteExpirationDays: 30 },
      ],
      ["negative touch interval", { touchIntervalMs: -1 }],
    ])("rejects %s", (_name, override) => {
      expect(
        () =>
          new AuthSessionService(repository, { ...baseConfig, ...override }),
      ).toThrow("Invalid auth session configuration");
    });

    it("accepts inactivity equal to absolute", () => {
      expect(
        () =>
          new AuthSessionService(repository, {
            ...baseConfig,
            inactivityExpirationDays: 30,
          }),
      ).not.toThrow();
    });
  });

  describe("createSession", () => {
    it("sets both deadlines from now and defaults metadata to null", async () => {
      const session = await service.createSession({ userId: "u1" }, fakeTx);

      expect(session.expiresAt.getTime()).toBe(START.getTime() + 7 * DAY);
      expect(session.absoluteExpiresAt.getTime()).toBe(
        START.getTime() + 30 * DAY,
      );
      expect(session.ipAddress).toBeNull();
      expect(session.userAgent).toBeNull();
      expect(session.deviceName).toBeNull();
    });

    it("stores provided metadata", async () => {
      const session = await service.createSession(
        {
          userId: "u1",
          ipAddress: "1.2.3.4",
          userAgent: "ua",
          deviceName: "d",
        },
        fakeTx,
      );
      expect(session).toMatchObject({
        ipAddress: "1.2.3.4",
        userAgent: "ua",
        deviceName: "d",
      });
    });

    it("locks the user before counting", async () => {
      await service.createSession({ userId: "u1" }, fakeTx);
      expect(repository.lockedUsers).toEqual(["u1"]);
    });

    it("rejects once the limit is reached", async () => {
      await service.createSession({ userId: "u1" }, fakeTx);
      await service.createSession({ userId: "u1" }, fakeTx);

      await expect(
        service.createSession({ userId: "u1" }, fakeTx),
      ).rejects.toBeInstanceOf(SessionLimitReachedError);
    });

    it("limits per user, not globally", async () => {
      await service.createSession({ userId: "u1" }, fakeTx);
      await service.createSession({ userId: "u1" }, fakeTx);

      await expect(
        service.createSession({ userId: "u2" }, fakeTx),
      ).resolves.toBeDefined();
    });

    it("does not count revoked or expired sessions", async () => {
      const first = await service.createSession({ userId: "u1" }, fakeTx);
      await service.createSession({ userId: "u1" }, fakeTx);
      await service.revokeSession(first.id, new Date());

      await expect(
        service.createSession({ userId: "u1" }, fakeTx),
      ).resolves.toBeDefined();

      advance(8 * DAY); // all remaining sessions expire from inactivity
      await expect(
        service.createSession({ userId: "u1" }, fakeTx),
      ).resolves.toBeDefined();
    });
  });

  describe("getActiveSession", () => {
    it("returns an active session", async () => {
      const created = await service.createSession({ userId: "u1" }, fakeTx);
      await expect(service.getActiveSession(created.id)).resolves.toEqual(
        created,
      );
    });

    it("rejects unknown, revoked and expired sessions alike", async () => {
      await expect(
        service.getActiveSession(randomUUID()),
      ).rejects.toBeInstanceOf(InvalidSessionError);

      const revoked = await service.createSession({ userId: "u1" }, fakeTx);
      await service.revokeSession(revoked.id, new Date());
      await expect(service.getActiveSession(revoked.id)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );

      const idle = await service.createSession({ userId: "u1" }, fakeTx);
      advance(7 * DAY); // exactly at the deadline counts as expired
      await expect(service.getActiveSession(idle.id)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
    });

    it("rejects past the absolute deadline even if recently active", async () => {
      const session = await service.createSession({ userId: "u1" }, fakeTx);

      // Keep it alive by activity every 6 days until just before day 30.
      for (let day = 6; day < 30; day += 6) {
        advance(6 * DAY);
        const current = await service.getActiveSession(session.id);
        await service.touchSession(current);
      }
      advance(6 * DAY); // day 30: absolute deadline reached
      await expect(service.getActiveSession(session.id)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
    });
  });

  describe("touchSession", () => {
    it("skips the write when the last one was recent", async () => {
      const session = await service.createSession({ userId: "u1" }, fakeTx);
      advance(4 * MINUTE);

      await service.touchSession(session);
      expect(repository.touchCalls).toBe(0);
    });

    it("writes after the throttle interval and slides the deadline", async () => {
      const session = await service.createSession({ userId: "u1" }, fakeTx);
      advance(5 * MINUTE);

      await service.touchSession(session);

      const updated = await repository.findById(session.id);
      expect(repository.touchCalls).toBe(1);
      expect(updated?.lastActiveAt.getTime()).toBe(Date.now());
      expect(updated?.expiresAt.getTime()).toBe(Date.now() + 7 * DAY);
    });

    it("writes immediately when forced", async () => {
      const session = await service.createSession({ userId: "u1" }, fakeTx);

      await service.touchSession(session, { force: true });
      expect(repository.touchCalls).toBe(1);
    });

    it("never slides past the absolute deadline", async () => {
      const session = await service.createSession({ userId: "u1" }, fakeTx);
      advance(28 * DAY); // inactivity would become day 35, absolute is day 30
      const current = (await repository.findById(session.id))!;
      // Simulate a still-valid session near its end.
      repository.sessions.set(session.id, {
        ...current,
        expiresAt: new Date(Date.now() + DAY),
      });

      await service.touchSession((await repository.findById(session.id))!);

      const updated = await repository.findById(session.id);
      expect(updated?.expiresAt.getTime()).toBe(
        session.absoluteExpiresAt.getTime(),
      );
    });

    it("respects a custom touch interval", async () => {
      const custom = new AuthSessionService(repository, {
        ...baseConfig,
        touchIntervalMs: 0,
      });
      const session = await custom.createSession({ userId: "u1" }, fakeTx);

      await custom.touchSession(session);
      expect(repository.touchCalls).toBe(1);
    });
  });

  describe("listActiveSessions", () => {
    it("returns only the user's active sessions", async () => {
      const mine = await service.createSession({ userId: "u1" }, fakeTx);
      await service.createSession({ userId: "u2" }, fakeTx);
      const gone = await service.createSession({ userId: "u1" }, fakeTx);
      await service.revokeSession(gone.id, new Date());

      const list = await service.listActiveSessions("u1");
      expect(list.map((s) => s.id)).toEqual([mine.id]);
    });
  });

  describe("revocation", () => {
    it("revokeOwnedSession revokes the user's own session", async () => {
      const session = await service.createSession({ userId: "u1" }, fakeTx);

      await service.revokeOwnedSession("u1", session.id, new Date());

      expect((await repository.findById(session.id))?.revokedAt).not.toBeNull();
    });

    it("revokeOwnedSession hides other users' sessions as not found", async () => {
      const session = await service.createSession({ userId: "u1" }, fakeTx);

      await expect(
        service.revokeOwnedSession("u2", session.id, new Date()),
      ).rejects.toBeInstanceOf(SessionNotFoundError);
      expect((await repository.findById(session.id))?.revokedAt).toBeNull();
    });

    it("revokeOwnedSession reports unknown ids as not found", async () => {
      await expect(
        service.revokeOwnedSession("u1", randomUUID(), new Date()),
      ).rejects.toBeInstanceOf(SessionNotFoundError);
    });

    it("revokeAllByUserId revokes only that user's sessions", async () => {
      await service.createSession({ userId: "u1" }, fakeTx);
      const other = await service.createSession({ userId: "u2" }, fakeTx);

      await service.revokeAllByUserId("u1", new Date());

      await expect(service.listActiveSessions("u1")).resolves.toEqual([]);
      await expect(service.getActiveSession(other.id)).resolves.toBeDefined();
    });
  });
});
