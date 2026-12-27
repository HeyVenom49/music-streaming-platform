import { randomUUID } from "node:crypto";

import argon2 from "argon2";
import { eq, like } from "drizzle-orm";
import pino from "pino";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { refreshTokens } from "../../src/database/schema/auth/refresh-tokens.schema.js";
import { userSessions } from "../../src/database/schema/auth/user-sessions.schema.js";
import { users } from "../../src/database/schema/auth/users.schema.js";
import {
  EmailTakenError,
  InvalidCredentialsError,
  PasswordPolicyError,
  SessionLimitReachedError,
  UsernameTakenError,
} from "../../src/modules/auth/errors/auth.errors.js";
import { DrizzleAuthRepository } from "../../src/modules/auth/repository/auth.repository.js";
import { DrizzleAuthSessionRepository } from "../../src/modules/auth/repository/auth-session.repository.js";
import { DrizzleRefreshTokenRepository } from "../../src/modules/auth/repository/refresh-token.repository.js";
import { AuthService } from "../../src/modules/auth/services/auth.service.js";
import { AuthSessionService } from "../../src/modules/auth/services/auth-session.service.js";
import { AuthTokenService } from "../../src/modules/auth/services/auth-token.service.js";
import { PasswordService } from "../../src/modules/auth/services/password.service.js";
import { PasswordStrengthService } from "../../src/modules/auth/services/password-strength.service.js";
import type { AuthTokenServiceConfig } from "../../src/modules/auth/types/auth.types.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "authsvc-";
const PASSWORD = "Tr0ub4dor&3-lunar-orbit-77";
const DAY = 24 * 60 * 60 * 1000;

const tokenConfig: AuthTokenServiceConfig = {
  accessSecret: "test-secret-that-is-at-least-32-characters-long",
  issuer: "test-issuer",
  audience: "test-audience",
  accessTtlSeconds: 900,
  refreshTtlDays: 30,
};

describe("AuthService (register & login)", () => {
  const authRepository = new DrizzleAuthRepository(testDb);
  const refreshRepository = new DrizzleRefreshTokenRepository(testDb);
  const passwords = new PasswordService(new PasswordStrengthService());
  const sessions = new AuthSessionService(
    new DrizzleAuthSessionRepository(testDb),
    {
      maxActiveSessions: 2,
      absoluteExpirationDays: 30,
      inactivityExpirationDays: 7,
    },
  );
  const tokens = new AuthTokenService(tokenConfig);

  let logLines: string[];
  let service: AuthService;

  const buildService = (tokenService = tokens) =>
    new AuthService({
      db: testDb,
      users: authRepository,
      refreshTokens: refreshRepository,
      passwords,
      sessions,
      tokens: tokenService,
      refreshReuseGraceMs: 10_000,
      logger: pino(
        { level: "debug" },
        {
          write: (line: string) => void logLines.push(line),
        },
      ),
    });

  let email: string;
  let username: string;

  const registerInput = () => ({
    email,
    username,
    displayName: "Auth Service",
    password: PASSWORD,
    ipAddress: "203.0.113.9",
    userAgent: "vitest",
    deviceName: "Test device",
  });

  beforeEach(() => {
    const id = randomUUID().replaceAll("-", "");
    email = `${EMAIL_PREFIX}${id}@example.com`;
    username = `a_${id.slice(0, 20)}`;
    logLines = [];
    service = buildService();
  });

  afterEach(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  async function findUserRow() {
    const [row] = await testDb
      .select()
      .from(users)
      .where(eq(users.email, email));
    return row;
  }

  async function countSessionsFor(userId: string): Promise<number> {
    const rows = await testDb
      .select()
      .from(userSessions)
      .where(eq(userSessions.userId, userId));
    return rows.length;
  }

  describe("register", () => {
    it("creates the user, a session and tokens", async () => {
      const result = await service.register(registerInput());

      expect(result.user).toEqual({
        id: expect.any(String),
        email,
        username,
        displayName: "Auth Service",
        role: "listener",
        emailVerified: false,
      });
      expect(result.user).not.toHaveProperty("passwordHash");
      expect(result.session).toMatchObject({
        userId: result.user.id,
        ipAddress: "203.0.113.9",
        userAgent: "vitest",
        deviceName: "Test device",
      });

      await expect(
        tokens.verifyAccessToken(result.accessToken),
      ).resolves.toEqual({
        userId: result.user.id,
        sessionId: result.session.id,
      });
    });

    it("stores an argon2 hash, never the password", async () => {
      await service.register(registerInput());

      const row = await findUserRow();
      expect(row?.passwordHash).toMatch(/^\$argon2id\$/);
      expect(row?.passwordHash).not.toContain(PASSWORD);
    });

    it("stores only the hash of the refresh token", async () => {
      const result = await service.register(registerInput());

      const [stored] = await testDb
        .select()
        .from(refreshTokens)
        .where(eq(refreshTokens.sessionId, result.session.id));

      expect(stored?.tokenHash).toBe(
        tokens.hashRefreshToken(result.refreshToken),
      );
      expect(stored?.tokenHash).not.toBe(result.refreshToken);
      expect(stored?.usedAt).toBeNull();
    });

    it("lowercases and trims the email", async () => {
      const result = await service.register({
        ...registerInput(),
        email: `  ${email.toUpperCase()}  `,
      });
      expect(result.user.email).toBe(email);
    });

    it("rejects a duplicate email regardless of case", async () => {
      await service.register(registerInput());

      await expect(
        service.register({
          ...registerInput(),
          email: email.toUpperCase(),
          username: `${username}x`,
        }),
      ).rejects.toBeInstanceOf(EmailTakenError);
    });

    it("rejects a duplicate username", async () => {
      await service.register(registerInput());

      await expect(
        service.register({
          ...registerInput(),
          email: `${EMAIL_PREFIX}other-${randomUUID()}@example.com`,
        }),
      ).rejects.toBeInstanceOf(UsernameTakenError);
    });

    it("rejects a weak password and creates nothing", async () => {
      await expect(
        service.register({ ...registerInput(), password: "password1234" }),
      ).rejects.toBeInstanceOf(PasswordPolicyError);

      await expect(findUserRow()).resolves.toBeUndefined();
    });
  });

  describe("login", () => {
    beforeEach(async () => {
      await service.register(registerInput());
    });

    it("signs in with the right credentials", async () => {
      const result = await service.login({ email, password: PASSWORD });

      expect(result.user.email).toBe(email);
      await expect(
        tokens.verifyAccessToken(result.accessToken),
      ).resolves.toMatchObject({ userId: result.user.id });
      expect(result.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it("ignores email case and surrounding spaces", async () => {
      await expect(
        service.login({
          email: `  ${email.toUpperCase()} `,
          password: PASSWORD,
        }),
      ).resolves.toBeDefined();
    });

    it("records the client details on the new session", async () => {
      const result = await service.login({
        email,
        password: PASSWORD,
        ipAddress: "198.51.100.4",
        userAgent: "other",
      });
      expect(result.session).toMatchObject({
        ipAddress: "198.51.100.4",
        userAgent: "other",
        deviceName: null,
      });
    });

    it("gives the same error for a wrong password and an unknown email", async () => {
      const wrongPassword = await service
        .login({ email, password: `${PASSWORD}-wrong` })
        .catch((e: unknown) => e);
      const unknownEmail = await service
        .login({
          email: `${EMAIL_PREFIX}nobody@example.com`,
          password: PASSWORD,
        })
        .catch((e: unknown) => e);

      expect(wrongPassword).toBeInstanceOf(InvalidCredentialsError);
      expect(unknownEmail).toBeInstanceOf(InvalidCredentialsError);
      expect((wrongPassword as Error).message).toBe(
        (unknownEmail as Error).message,
      );
    });

    it("rejects an oversized password without hashing it", async () => {
      await expect(
        service.login({ email, password: "a".repeat(10_000) }),
      ).rejects.toBeInstanceOf(InvalidCredentialsError);
    });

    it("creates nothing when the login fails", async () => {
      const userId = (await findUserRow()).id;
      const before = await countSessionsFor(userId);

      await service
        .login({ email, password: "wrong-password-123" })
        .catch(() => {});

      await expect(countSessionsFor(userId)).resolves.toBe(before);
    });

    it("enforces the session limit", async () => {
      // register already created session 1; limit is 2
      await service.login({ email, password: PASSWORD });

      await expect(
        service.login({ email, password: PASSWORD }),
      ).rejects.toBeInstanceOf(SessionLimitReachedError);

      const userId = (await findUserRow()).id;
      await expect(countSessionsFor(userId)).resolves.toBe(2);
    });

    it("cannot exceed the limit with simultaneous logins", async () => {
      // limit 2, 1 existing session -> only one of these may succeed
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () =>
          service.login({ email, password: PASSWORD }),
        ),
      );

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter(
        (r): r is PromiseRejectedResult => r.status === "rejected",
      );
      expect(fulfilled).toHaveLength(1);
      expect(
        rejected.every((r) => r.reason instanceof SessionLimitReachedError),
      ).toBe(true);

      const userId = (await findUserRow()).id;
      await expect(countSessionsFor(userId)).resolves.toBe(2);
    });

    it("upgrades an outdated password hash on login", async () => {
      const weakerHash = await argon2.hash(PASSWORD, {
        type: argon2.argon2id,
        memoryCost: 4096,
        timeCost: 1,
        parallelism: 1,
      });
      await testDb
        .update(users)
        .set({ passwordHash: weakerHash })
        .where(eq(users.email, email));

      await service.login({ email, password: PASSWORD });

      const row = await findUserRow();
      expect(row?.passwordHash).not.toBe(weakerHash);
      expect(passwords.needsRehash(row.passwordHash)).toBe(false);
      await expect(passwords.verify(row.passwordHash, PASSWORD)).resolves.toBe(
        true,
      );
    });

    it("keeps the hash unchanged when it is already current", async () => {
      const before = (await findUserRow()).passwordHash;
      await service.login({ email, password: PASSWORD });
      expect((await findUserRow()).passwordHash).toBe(before);
    });
  });

  describe("refresh token expiry", () => {
    it("never outlives the session's hard deadline", async () => {
      const longLived = buildService(
        new AuthTokenService({ ...tokenConfig, refreshTtlDays: 365 }),
      );

      const result = await longLived.register(registerInput());

      expect(result.refreshTokenExpiresAt.getTime()).toBe(
        result.session.absoluteExpiresAt.getTime(),
      );
    });

    it("uses the configured lifetime when shorter than the session", async () => {
      const shortLived = buildService(
        new AuthTokenService({ ...tokenConfig, refreshTtlDays: 1 }),
      );

      const result = await shortLived.register(registerInput());

      const lifetime = result.refreshTokenExpiresAt.getTime() - Date.now();
      expect(lifetime).toBeGreaterThan(DAY - 60_000);
      expect(lifetime).toBeLessThanOrEqual(DAY);
    });
  });

  describe("logging", () => {
    it("never writes emails, passwords or tokens to the log", async () => {
      const registered = await service.register(registerInput());
      const loggedIn = await service
        .login({ email, password: PASSWORD })
        .catch(() => null);
      await service
        .login({ email, password: "wrong-password-123" })
        .catch(() => {});

      const output = logLines.join("\n");
      expect(output).toContain("User registered");
      for (const secret of [
        email,
        PASSWORD,
        "wrong-password-123",
        registered.accessToken,
        registered.refreshToken,
        loggedIn?.accessToken ?? "n/a",
        loggedIn?.refreshToken ?? "n/a",
      ]) {
        expect(output).not.toContain(secret);
      }
    });
  });
});
