import { createHash, randomUUID } from "node:crypto";

import { eq, like } from "drizzle-orm";
import pino from "pino";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { passwordResetTokens } from "../../src/database/schema/auth/password-reset-tokens.schema.js";
import { refreshTokens } from "../../src/database/schema/auth/refresh-tokens.schema.js";
import { userSessions } from "../../src/database/schema/auth/user-sessions.schema.js";
import { users } from "../../src/database/schema/auth/users.schema.js";
import {
  InvalidCredentialsError,
  InvalidResetTokenError,
  PasswordPolicyError,
} from "../../src/modules/auth/errors/auth.errors.js";
import { DrizzleAuthRepository } from "../../src/modules/auth/repository/auth.repository.js";
import { DrizzleAuthSessionRepository } from "../../src/modules/auth/repository/auth-session.repository.js";
import { DrizzlePasswordResetRepository } from "../../src/modules/auth/repository/password-reset.repository.js";
import { DrizzleRefreshTokenRepository } from "../../src/modules/auth/repository/refresh-token.repository.js";
import { AuthService } from "../../src/modules/auth/services/auth.service.js";
import { AuthSessionService } from "../../src/modules/auth/services/auth-session.service.js";
import { AuthTokenService } from "../../src/modules/auth/services/auth-token.service.js";
import { PasswordService } from "../../src/modules/auth/services/password.service.js";
import { PasswordResetService } from "../../src/modules/auth/services/password-reset.service.js";
import { PasswordStrengthService } from "../../src/modules/auth/services/password-strength.service.js";
import type { PasswordResetEmail } from "../../src/shared/mail/password-reset-mailer.js";
import {
  hashRateLimitKey,
  RateLimiterFactory,
} from "../../src/shared/rate-limit/rate-limiter.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "pwreset-";
const PASSWORD = "Tr0ub4dor&3-lunar-orbit-77";
const NEW_PASSWORD = "Correct-Horse-Battery-Staple-91";
const OTHER_PASSWORD = "Violet-Tractor-Lantern-Moss-58";
const APP_URL = "https://app.test";
const TTL_MS = 30 * 60_000;

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

describe("PasswordResetService", () => {
  const logger = pino({ level: "silent" });
  const limiters = new RateLimiterFactory(null, logger);
  const usersRepository = new DrizzleAuthRepository(testDb);
  const resets = new DrizzlePasswordResetRepository(testDb);
  const refreshRepository = new DrizzleRefreshTokenRepository(testDb);
  const passwords = new PasswordService(new PasswordStrengthService());
  const sessions = new AuthSessionService(
    new DrizzleAuthSessionRepository(testDb),
    {
      maxActiveSessions: 10,
      absoluteExpirationDays: 30,
      inactivityExpirationDays: 7,
    },
  );

  let sent: PasswordResetEmail[];
  let sendMail: (email: PasswordResetEmail) => Promise<void>;
  let email: string;
  let username: string;
  let auth: AuthService;
  let service: PasswordResetService;
  let requestPoints: number;
  let loginLimiter: ReturnType<RateLimiterFactory["create"]>;

  const build = () => {
    loginLimiter = limiters.create({
      name: `login-account-${randomUUID()}`,
      points: 1,
      windowSeconds: 900,
    });

    auth = new AuthService({
      db: testDb,
      users: usersRepository,
      refreshTokens: refreshRepository,
      passwords,
      sessions,
      tokens: new AuthTokenService({
        accessSecret: "test-secret-that-is-at-least-32-characters-long",
        issuer: "test-issuer",
        audience: "test-audience",
        accessTtlSeconds: 900,
        refreshTtlDays: 30,
      }),
      logger,
      refreshReuseGraceMs: 10_000,
    });

    service = new PasswordResetService({
      db: testDb,
      users: usersRepository,
      resets,
      refreshTokens: refreshRepository,
      sessions,
      passwords,
      mailer: { sendPasswordReset: (mail) => sendMail(mail) },
      logger,
      appUrl: `${APP_URL}/`, // trailing slash must be tolerated
      tokenTtlMs: TTL_MS,
      requestLimiter: limiters.create({
        name: `forgot-${randomUUID()}`,
        points: requestPoints,
        windowSeconds: 3600,
      }),
      loginAccountLimiter: loginLimiter,
    });
  };

  beforeEach(async () => {
    const id = randomUUID().replaceAll("-", "");
    email = `${EMAIL_PREFIX}${id}@example.com`;
    username = `pr_${id.slice(0, 20)}`;
    sent = [];
    sendMail = async (mail) => void sent.push(mail);
    requestPoints = 50;
    build();

    await auth.register({
      email,
      username,
      displayName: "Reset Test",
      password: PASSWORD,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  // --- helpers ---------------------------------------------------------

  const userId = async () => {
    const [row] = await testDb
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email));
    return row.id;
  };

  const tokenOf = (mail: PasswordResetEmail): string => {
    const prefix = `${APP_URL}/reset-password#token=`;
    expect(mail.resetUrl.startsWith(prefix)).toBe(true);
    return mail.resetUrl.slice(prefix.length);
  };

  /** Requests a reset and returns the token from the (fake) email. */
  const requestToken = async (): Promise<string> => {
    const before = sent.length;
    await service.requestReset(email, "203.0.113.5");
    await vi.waitFor(() => expect(sent.length).toBe(before + 1));
    return tokenOf(sent[sent.length - 1]);
  };

  const rowsOf = async (id: string) =>
    testDb
      .select()
      .from(passwordResetTokens)
      .where(eq(passwordResetTokens.userId, id));

  // --- requestReset ----------------------------------------------------

  describe("requestReset", () => {
    it("sends nothing and stores nothing for an unknown email", async () => {
      await expect(
        service.requestReset(
          `${EMAIL_PREFIX}ghost-${randomUUID()}@example.com`,
          null,
        ),
      ).resolves.toBeUndefined();

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sent).toHaveLength(0);
    });

    it("emails a link and stores only the token's hash", async () => {
      const token = await requestToken();

      expect(sent[0].to).toBe(email);
      expect(token.length).toBeGreaterThanOrEqual(40);
      expect(sent[0].expiresAt.getTime()).toBeGreaterThan(Date.now());
      expect(sent[0].expiresAt.getTime()).toBeLessThanOrEqual(
        Date.now() + TTL_MS,
      );

      const rows = await rowsOf(await userId());
      expect(rows).toHaveLength(1);
      expect(rows[0].tokenHash).toBe(sha256(token));
      expect(JSON.stringify(rows)).not.toContain(token);
      expect(rows[0].requestIp).toBe("203.0.113.5");
    });

    it("treats email case and spacing as the same account", async () => {
      await service.requestReset(`  ${email.toUpperCase()} `, null);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
    });

    it("lets only the newest link work", async () => {
      const first = await requestToken();
      const second = await requestToken();

      await expect(
        service.resetPassword({ token: first, newPassword: NEW_PASSWORD }),
      ).rejects.toBeInstanceOf(InvalidResetTokenError);
      await expect(
        service.resetPassword({ token: second, newPassword: NEW_PASSWORD }),
      ).resolves.toBeUndefined();
    });

    it("stops sending after the per-email limit, without failing", async () => {
      requestPoints = 2;
      build();

      for (let i = 0; i < 4; i++) {
        await expect(
          service.requestReset(email, null),
        ).resolves.toBeUndefined();
      }
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sent).toHaveLength(2);
    });

    it("does not fail when the mail provider does", async () => {
      sendMail = async () => {
        throw new Error("provider down");
      };

      await expect(service.requestReset(email, null)).resolves.toBeUndefined();
      // The link is stored, only delivery failed.
      expect(await rowsOf(await userId())).toHaveLength(1);
    });
  });

  // --- resetPassword ---------------------------------------------------

  describe("resetPassword", () => {
    it("sets the new password; the old one stops working", async () => {
      const token = await requestToken();
      await service.resetPassword({ token, newPassword: NEW_PASSWORD });

      await expect(
        auth.login({ email, password: PASSWORD }),
      ).rejects.toBeInstanceOf(InvalidCredentialsError);
      await expect(
        auth.login({ email, password: NEW_PASSWORD }),
      ).resolves.toMatchObject({ user: { email } });
    });

    it("works once only", async () => {
      const token = await requestToken();
      await service.resetPassword({ token, newPassword: NEW_PASSWORD });

      await expect(
        service.resetPassword({ token, newPassword: OTHER_PASSWORD }),
      ).rejects.toBeInstanceOf(InvalidResetTokenError);
      await expect(
        auth.login({ email, password: NEW_PASSWORD }),
      ).resolves.toBeDefined();
    });

    it("signs the user out everywhere", async () => {
      const second = await auth.login({ email, password: PASSWORD });
      const id = await userId();

      const token = await requestToken();
      await service.resetPassword({ token, newPassword: NEW_PASSWORD });

      const sessionRows = await testDb
        .select()
        .from(userSessions)
        .where(eq(userSessions.userId, id));
      expect(sessionRows.length).toBeGreaterThanOrEqual(2);
      expect(sessionRows.every((s) => s.revokedAt !== null)).toBe(true);

      await expect(auth.refresh(second.refreshToken)).rejects.toThrow();
      const tokenRows = await testDb.select().from(refreshTokens);
      const mine = tokenRows.filter((t) =>
        sessionRows.some((s) => s.id === t.sessionId),
      );
      expect(mine.every((t) => t.revokedAt !== null)).toBe(true);
    });

    it("marks the email verified, because the reset proves the inbox", async () => {
      const id = await userId();
      expect((await usersRepository.findById(id))?.emailVerified).toBe(false);

      const token = await requestToken();
      await service.resetPassword({ token, newPassword: NEW_PASSWORD });

      expect((await usersRepository.findById(id))?.emailVerified).toBe(true);
    });

    it("cancels any other outstanding reset links", async () => {
      const token = await requestToken();
      const id = await userId();
      // A second link created directly, as if requested elsewhere.
      await resets.create({
        userId: id,
        tokenHash: sha256("another-outstanding-token-value"),
        expiresAt: new Date(Date.now() + TTL_MS),
        requestIp: null,
      });

      await service.resetPassword({ token, newPassword: NEW_PASSWORD });

      const rows = await rowsOf(id);
      expect(rows.every((r) => r.usedAt !== null)).toBe(true);
    });

    it("clears the failed-login lockout", async () => {
      const key = hashRateLimitKey(email);
      await loginLimiter.consume(key);
      expect((await loginLimiter.check(key)).allowed).toBe(false);

      const token = await requestToken();
      await service.resetPassword({ token, newPassword: NEW_PASSWORD });

      expect((await loginLimiter.check(key)).allowed).toBe(true);
    });

    it("rejects a weak password but keeps the link usable", async () => {
      const token = await requestToken();

      await expect(
        service.resetPassword({ token, newPassword: "aaaaaaaaaaaa1" }),
      ).rejects.toBeInstanceOf(PasswordPolicyError);

      await expect(
        service.resetPassword({ token, newPassword: NEW_PASSWORD }),
      ).resolves.toBeUndefined();
    });

    it("rejects a password built from the user's own details", async () => {
      const token = await requestToken();
      await expect(
        service.resetPassword({
          token,
          newPassword: `${username}-${username}-2026`,
        }),
      ).rejects.toBeInstanceOf(PasswordPolicyError);
    });

    it("rejects an expired link", async () => {
      const raw = "expired-token-value-0123456789abcdef";
      await resets.create({
        userId: await userId(),
        tokenHash: sha256(raw),
        expiresAt: new Date(Date.now() - 1000),
        requestIp: null,
      });

      await expect(
        service.resetPassword({ token: raw, newPassword: NEW_PASSWORD }),
      ).rejects.toBeInstanceOf(InvalidResetTokenError);
    });

    it.each([
      ["unknown", "unknown-token-value-0123456789abcdef"],
      ["empty", ""],
      ["oversized", "x".repeat(500)],
    ])("rejects an %s token", async (_label, token) => {
      await expect(
        service.resetPassword({ token, newPassword: NEW_PASSWORD }),
      ).rejects.toBeInstanceOf(InvalidResetTokenError);
    });

    it("lets only one of two simultaneous redemptions win", async () => {
      const token = await requestToken();

      const results = await Promise.allSettled([
        service.resetPassword({ token, newPassword: NEW_PASSWORD }),
        service.resetPassword({ token, newPassword: OTHER_PASSWORD }),
      ]);

      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const failed = results.find((r) => r.status === "rejected");
      expect((failed as PromiseRejectedResult).reason).toBeInstanceOf(
        InvalidResetTokenError,
      );
    });
  });

  // --- races with login ------------------------------------------------

  describe("login racing a reset", () => {
    it("cannot start a session from the old password after a reset", async () => {
      const token = await requestToken();
      const id = await userId();

      // The reset commits after login verified the password but before it
      // opened its transaction.
      const verify = passwords.verify.bind(passwords);
      vi.spyOn(passwords, "verify").mockImplementation(async (hash, plain) => {
        const ok = await verify(hash, plain);
        await service.resetPassword({ token, newPassword: NEW_PASSWORD });
        return ok;
      });

      await expect(
        auth.login({ email, password: PASSWORD }),
      ).rejects.toBeInstanceOf(InvalidCredentialsError);

      const active = await testDb
        .select()
        .from(userSessions)
        .where(eq(userSessions.userId, id));
      expect(active.every((s) => s.revokedAt !== null)).toBe(true);
    });

    it("cannot overwrite the new password with a rehash of the old one", async () => {
      const token = await requestToken();

      vi.spyOn(passwords, "needsRehash").mockReturnValue(true);
      const rehash = passwords.rehash.bind(passwords);
      vi.spyOn(passwords, "rehash").mockImplementation(async (plain) => {
        const hashed = await rehash(plain);
        await service.resetPassword({ token, newPassword: NEW_PASSWORD });
        return hashed;
      });

      await expect(
        auth.login({ email, password: PASSWORD }),
      ).rejects.toBeInstanceOf(InvalidCredentialsError);

      vi.restoreAllMocks();
      await expect(
        auth.login({ email, password: NEW_PASSWORD }),
      ).resolves.toBeDefined();
      await expect(
        auth.login({ email, password: PASSWORD }),
      ).rejects.toBeInstanceOf(InvalidCredentialsError);
    });

    it("still upgrades an outdated hash on a normal login", async () => {
      vi.spyOn(passwords, "needsRehash").mockReturnValue(true);
      const before = (await usersRepository.findByEmail(email))!.passwordHash;

      await expect(
        auth.login({ email, password: PASSWORD }),
      ).resolves.toBeDefined();

      const after = (await usersRepository.findByEmail(email))!.passwordHash;
      expect(after).not.toBe(before);
    });
  });
});
