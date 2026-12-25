import { randomUUID } from "node:crypto";

import { eq, like } from "drizzle-orm";
import pino from "pino";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { refreshTokens } from "../../src/database/schema/auth/refresh-tokens.schema.js";
import { userSessions } from "../../src/database/schema/auth/user-sessions.schema.js";
import { users } from "../../src/database/schema/auth/users.schema.js";
import {
  InvalidSessionError,
  RefreshTokenReusedError,
  SessionNotFoundError,
} from "../../src/modules/auth/errors/auth.errors.js";
import { DrizzleAuthRepository } from "../../src/modules/auth/repository/auth.repository.js";
import { DrizzleAuthSessionRepository } from "../../src/modules/auth/repository/auth-session.repository.js";
import { DrizzleRefreshTokenRepository } from "../../src/modules/auth/repository/refresh-token.repository.js";
import { AuthService } from "../../src/modules/auth/services/auth.service.js";
import { AuthSessionService } from "../../src/modules/auth/services/auth-session.service.js";
import { AuthTokenService } from "../../src/modules/auth/services/auth-token.service.js";
import { PasswordService } from "../../src/modules/auth/services/password.service.js";
import { PasswordStrengthService } from "../../src/modules/auth/services/password-strength.service.js";
import type { AuthResult } from "../../src/modules/auth/types/auth.types.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "authref-";
const PASSWORD = "Tr0ub4dor&3-lunar-orbit-77";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("AuthService (refresh, logout, sessions)", () => {
  const tokens = new AuthTokenService({
    accessSecret: "test-secret-that-is-at-least-32-characters-long",
    issuer: "test-issuer",
    audience: "test-audience",
    accessTtlSeconds: 900,
    refreshTtlDays: 30,
  });
  const sessions = new AuthSessionService(
    new DrizzleAuthSessionRepository(testDb),
    {
      maxActiveSessions: 5,
      absoluteExpirationDays: 30,
      inactivityExpirationDays: 7,
    },
  );
  const passwords = new PasswordService(new PasswordStrengthService());

  let logLines: string[];

  const buildService = (refreshReuseGraceMs: number) =>
    new AuthService({
      db: testDb,
      users: new DrizzleAuthRepository(testDb),
      refreshTokens: new DrizzleRefreshTokenRepository(testDb),
      passwords,
      sessions,
      tokens,
      refreshReuseGraceMs,
      logger: pino(
        { level: "debug" },
        { write: (line: string) => void logLines.push(line) },
      ),
    });

  let service: AuthService; // 10 s grace
  let strict: AuthService; // grace disabled
  let email: string;
  let first: AuthResult; // the user's first login (register)

  async function registerUser(svc: AuthService): Promise<AuthResult> {
    const id = randomUUID().replaceAll("-", "");
    const userEmail = `${EMAIL_PREFIX}${id}@example.com`;
    const result = await svc.register({
      email: userEmail,
      username: `f_${id.slice(0, 20)}`,
      displayName: "Refresh Test",
      password: PASSWORD,
    });
    email = userEmail;
    return result;
  }

  async function tokenRowsOf(sessionId: string) {
    return testDb
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.sessionId, sessionId));
  }

  async function rowByToken(rawToken: string) {
    const [row] = await testDb
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, tokens.hashRefreshToken(rawToken)));
    return row;
  }

  beforeEach(async () => {
    logLines = [];
    service = buildService(10_000);
    strict = buildService(0);
    first = await registerUser(service);
  });

  afterEach(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  describe("constructor", () => {
    it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
      "rejects grace %s",
      (grace) => {
        expect(() => buildService(grace)).toThrow(
          "Invalid refresh reuse grace configuration",
        );
      },
    );
  });

  describe("refresh: normal rotation", () => {
    it("issues new tokens for the same user and session", async () => {
      const next = await service.refresh(first.refreshToken);

      expect(next.refreshToken).not.toBe(first.refreshToken);
      expect(next.user.id).toBe(first.user.id);
      expect(next.session.id).toBe(first.session.id);
      expect(next.user).not.toHaveProperty("passwordHash");
      await expect(tokens.verifyAccessToken(next.accessToken)).resolves.toEqual(
        {
          userId: first.user.id,
          sessionId: first.session.id,
        },
      );
    });

    it("marks the old token used and links it to the new one in the same family", async () => {
      const next = await service.refresh(first.refreshToken);

      const oldRow = await rowByToken(first.refreshToken);
      const newRow = await rowByToken(next.refreshToken);
      expect(oldRow?.usedAt).not.toBeNull();
      expect(oldRow?.replacedByTokenId).toBe(newRow?.id);
      expect(newRow?.tokenFamilyId).toBe(oldRow?.tokenFamilyId);
      expect(newRow?.usedAt).toBeNull();
    });

    it("keeps working along a chain of rotations", async () => {
      let current = first;
      for (let i = 0; i < 3; i++) {
        current = await service.refresh(current.refreshToken);
      }
      await expect(
        tokens.verifyAccessToken(current.accessToken),
      ).resolves.toBeDefined();
      await expect(tokenRowsOf(first.session.id)).resolves.toHaveLength(4);
    });

    it("records activity on the session", async () => {
      const [before] = await testDb
        .select()
        .from(userSessions)
        .where(eq(userSessions.id, first.session.id));
      await sleep(30);

      await service.refresh(first.refreshToken);

      const [after] = await testDb
        .select()
        .from(userSessions)
        .where(eq(userSessions.id, first.session.id));
      expect(after.lastActiveAt.getTime()).toBeGreaterThan(
        before.lastActiveAt.getTime(),
      );
    });
  });

  describe("refresh: invalid tokens", () => {
    it.each([
      ["unknown", () => "a".repeat(43)],
      ["empty", () => ""],
      ["oversized", () => "a".repeat(600)],
    ])("rejects an %s token", async (_name, make) => {
      await expect(service.refresh(make())).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
    });

    it("rejects an expired token", async () => {
      await testDb
        .update(refreshTokens)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(refreshTokens.sessionId, first.session.id));

      await expect(service.refresh(first.refreshToken)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
    });

    it("rejects a token whose session expired, creating nothing", async () => {
      await testDb
        .update(userSessions)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(userSessions.id, first.session.id));

      await expect(service.refresh(first.refreshToken)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
      await expect(tokenRowsOf(first.session.id)).resolves.toHaveLength(1);
    });
  });

  describe("refresh: reuse detection (strict, no grace)", () => {
    it("treats a replayed token as theft and revokes the session", async () => {
      const next = await strict.refresh(first.refreshToken);

      await expect(strict.refresh(first.refreshToken)).rejects.toBeInstanceOf(
        RefreshTokenReusedError,
      );

      // The session is dead and so is the token issued by the legit rotation.
      const [session] = await testDb
        .select()
        .from(userSessions)
        .where(eq(userSessions.id, first.session.id));
      expect(session?.revokedAt).not.toBeNull();
      await expect(strict.refresh(next.refreshToken)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
      const rows = await tokenRowsOf(first.session.id);
      expect(rows.every((row) => row.revokedAt !== null)).toBe(true);
    });

    it("logs the detection without leaking tokens", async () => {
      const next = await strict.refresh(first.refreshToken);
      await strict.refresh(first.refreshToken).catch(() => {});

      const output = logLines.join("\n");
      expect(output).toContain("reuse detected");
      expect(output).not.toContain(first.refreshToken);
      expect(output).not.toContain(next.refreshToken);
    });

    it("only one of two simultaneous refreshes can win", async () => {
      const results = await Promise.allSettled([
        strict.refresh(first.refreshToken),
        strict.refresh(first.refreshToken),
      ]);

      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const rejected = results.find((r) => r.status === "rejected");
      expect((rejected as PromiseRejectedResult).reason).toBeInstanceOf(
        RefreshTokenReusedError,
      );
    });
  });

  describe("refresh: grace window", () => {
    it("lets a retry through and issues a different token in the same family", async () => {
      const a = await service.refresh(first.refreshToken);
      const b = await service.refresh(first.refreshToken); // lost-response retry

      expect(b.refreshToken).not.toBe(a.refreshToken);
      expect(b.session.id).toBe(first.session.id);

      // Both replacements are usable; the session stays alive.
      await expect(service.refresh(a.refreshToken)).resolves.toBeDefined();
      await expect(service.refresh(b.refreshToken)).resolves.toBeDefined();

      const rows = await tokenRowsOf(first.session.id);
      expect(new Set(rows.map((r) => r.tokenFamilyId)).size).toBe(1);
      expect(rows.some((r) => r.revokedAt !== null)).toBe(false);
    });

    it("keeps the original replacement link on the used token", async () => {
      const a = await service.refresh(first.refreshToken);
      await service.refresh(first.refreshToken);

      const oldRow = await rowByToken(first.refreshToken);
      const aRow = await rowByToken(a.refreshToken);
      expect(oldRow?.replacedByTokenId).toBe(aRow?.id);
    });

    it("handles two tabs refreshing at the same moment", async () => {
      const [a, b] = await Promise.all([
        service.refresh(first.refreshToken),
        service.refresh(first.refreshToken),
      ]);

      expect(a.refreshToken).not.toBe(b.refreshToken);
      // original + two replacements
      await expect(tokenRowsOf(first.session.id)).resolves.toHaveLength(3);
    });

    it("treats a replay after the window as theft", async () => {
      const shortGrace = buildService(200);
      const original = await shortGrace.login({ email, password: PASSWORD });
      await shortGrace.refresh(original.refreshToken);

      await sleep(350);

      await expect(
        shortGrace.refresh(original.refreshToken),
      ).rejects.toBeInstanceOf(RefreshTokenReusedError);
    });

    it("does not extend the window to revoked tokens", async () => {
      await service.refresh(first.refreshToken);
      await service.logout(first.session.id);

      await expect(service.refresh(first.refreshToken)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
    });
  });

  describe("logout", () => {
    it("revokes the session and its refresh tokens", async () => {
      await service.logout(first.session.id);

      await expect(service.refresh(first.refreshToken)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
      await expect(
        sessions.getActiveSession(first.session.id),
      ).rejects.toBeInstanceOf(InvalidSessionError);
    });

    it("is safe to call twice and for unknown sessions", async () => {
      await service.logout(first.session.id);
      await expect(service.logout(first.session.id)).resolves.toBeUndefined();
      await expect(service.logout(randomUUID())).resolves.toBeUndefined();
    });
  });

  describe("logoutAll", () => {
    it("ends every session of the user and nobody else's", async () => {
      const second = await service.login({ email, password: PASSWORD });
      const stranger = await registerUser(service);

      await service.logoutAll(first.user.id);

      await expect(service.refresh(first.refreshToken)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
      await expect(service.refresh(second.refreshToken)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
      await expect(
        service.refresh(stranger.refreshToken),
      ).resolves.toBeDefined();
    });
  });

  describe("listSessions", () => {
    it("lists active sessions and flags the current one", async () => {
      const second = await service.login({ email, password: PASSWORD });

      const list = await service.listSessions(first.user.id, second.session.id);

      expect(list).toHaveLength(2);
      expect(list.filter((s) => s.isCurrent).map((s) => s.id)).toEqual([
        second.session.id,
      ]);
      expect(Object.keys(list[0]).sort()).toEqual(
        [
          "createdAt",
          "deviceName",
          "id",
          "ipAddress",
          "isCurrent",
          "lastActiveAt",
          "userAgent",
        ].sort(),
      );
    });

    it("hides revoked sessions and other users' sessions", async () => {
      await registerUser(service);
      await service.logout(first.session.id);

      await expect(
        service.listSessions(first.user.id, first.session.id),
      ).resolves.toEqual([]);
    });
  });

  describe("revokeSession", () => {
    it("revokes another of the user's own sessions and its tokens", async () => {
      const second = await service.login({ email, password: PASSWORD });

      await service.revokeSession(first.user.id, second.session.id);

      await expect(service.refresh(second.refreshToken)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
      await expect(service.refresh(first.refreshToken)).resolves.toBeDefined();
    });

    it("reports someone else's session as not found and leaves it alone", async () => {
      const stranger = await registerUser(service);

      await expect(
        service.revokeSession(first.user.id, stranger.session.id),
      ).rejects.toBeInstanceOf(SessionNotFoundError);
      await expect(
        service.refresh(stranger.refreshToken),
      ).resolves.toBeDefined();
    });

    it("reports an unknown session as not found", async () => {
      await expect(
        service.revokeSession(first.user.id, randomUUID()),
      ).rejects.toBeInstanceOf(SessionNotFoundError);
    });
  });
});
