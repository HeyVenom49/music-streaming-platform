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

import { emailVerificationTokens } from "../../src/database/schema/auth/email-verification-tokens.schema.js";
import { users } from "../../src/database/schema/auth/users.schema.js";
import { InvalidVerificationTokenError } from "../../src/modules/auth/errors/auth.errors.js";
import { DrizzleAuthRepository } from "../../src/modules/auth/repository/auth.repository.js";
import { DrizzleAuthSessionRepository } from "../../src/modules/auth/repository/auth-session.repository.js";
import { DrizzleEmailVerificationRepository } from "../../src/modules/auth/repository/email-verification.repository.js";
import { DrizzleRefreshTokenRepository } from "../../src/modules/auth/repository/refresh-token.repository.js";
import { AuthService } from "../../src/modules/auth/services/auth.service.js";
import { AuthSessionService } from "../../src/modules/auth/services/auth-session.service.js";
import { AuthTokenService } from "../../src/modules/auth/services/auth-token.service.js";
import { EmailVerificationService } from "../../src/modules/auth/services/email-verification.service.js";
import { PasswordService } from "../../src/modules/auth/services/password.service.js";
import { PasswordStrengthService } from "../../src/modules/auth/services/password-strength.service.js";
import { RateLimitedError } from "../../src/shared/errors/rate-limited-error.js";
import type { EmailVerificationEmail } from "../../src/shared/mail/email-verification-mailer.js";
import { RateLimiterFactory } from "../../src/shared/rate-limit/rate-limiter.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "emailverifysvc-";
const PASSWORD = "Tr0ub4dor&3-lunar-orbit-77";
const APP_URL = "https://app.test";
const TTL_MS = 24 * 60 * 60 * 1000;

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

describe("EmailVerificationService", () => {
  const logger = pino({ level: "silent" });
  const limiters = new RateLimiterFactory(null, logger);
  const usersRepository = new DrizzleAuthRepository(testDb);
  const tokens = new DrizzleEmailVerificationRepository(testDb);

  let sent: EmailVerificationEmail[];
  let sendMail: (email: EmailVerificationEmail) => Promise<void>;
  let email: string;
  let username: string;
  let auth: AuthService;
  let service: EmailVerificationService;
  let resendPoints: number;

  const build = () => {
    service = new EmailVerificationService({
      db: testDb,
      users: usersRepository,
      tokens,
      mailer: { sendEmailVerification: (mail) => sendMail(mail) },
      logger,
      appUrl: `${APP_URL}/`,
      tokenTtlMs: TTL_MS,
      resendLimiter: limiters.create({
        name: `resend-${randomUUID()}`,
        points: resendPoints,
        windowSeconds: 3600,
      }),
    });

    auth = new AuthService({
      db: testDb,
      users: usersRepository,
      refreshTokens: new DrizzleRefreshTokenRepository(testDb),
      passwords: new PasswordService(new PasswordStrengthService()),
      sessions: new AuthSessionService(
        new DrizzleAuthSessionRepository(testDb),
        {
          maxActiveSessions: 10,
          absoluteExpirationDays: 30,
          inactivityExpirationDays: 7,
        },
      ),
      tokens: new AuthTokenService({
        accessSecret: "test-secret-that-is-at-least-32-characters-long",
        issuer: "test-issuer",
        audience: "test-audience",
        accessTtlSeconds: 900,
        refreshTtlDays: 30,
      }),
      logger,
      refreshReuseGraceMs: 10_000,
      emailVerification: service,
    });
  };

  beforeEach(async () => {
    const id = randomUUID().replaceAll("-", "");
    email = `${EMAIL_PREFIX}${id}@example.com`;
    username = `ev_${id.slice(0, 20)}`;
    sent = [];
    sendMail = async (mail) => void sent.push(mail);
    resendPoints = 50;
    build();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  const userId = async () => {
    const [row] = await testDb
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email));
    return row.id;
  };

  const tokenOf = (mail: EmailVerificationEmail): string => {
    const prefix = `${APP_URL}/verify-email#token=`;
    expect(mail.verifyUrl.startsWith(prefix)).toBe(true);
    return mail.verifyUrl.slice(prefix.length);
  };

  const sendAndWait = async (): Promise<string> => {
    const before = sent.length;
    const id = await userId();
    const user = await usersRepository.findById(id);
    if (!user) throw new Error("user missing");
    await service.sendVerification(user);
    await vi.waitFor(() => expect(sent.length).toBe(before + 1));
    return tokenOf(sent[sent.length - 1]);
  };

  const register = () =>
    auth.register({
      email,
      username,
      displayName: "Verify Service",
      password: PASSWORD,
    });

  it("rejects a non-positive TTL at construction", () => {
    expect(
      () =>
        new EmailVerificationService({
          db: testDb,
          users: usersRepository,
          tokens,
          mailer: { sendEmailVerification: async () => undefined },
          logger,
          appUrl: APP_URL,
          tokenTtlMs: 0,
          resendLimiter: limiters.create({
            name: `resend-${randomUUID()}`,
            points: 1,
            windowSeconds: 60,
          }),
        }),
    ).toThrow("Invalid email verification TTL configuration");
  });

  describe("register", () => {
    it("creates an unverified account and emails a link, storing only the hash", async () => {
      const result = await register();
      expect(result.user.emailVerified).toBe(false);

      await vi.waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0].to).toBe(email);
      const token = tokenOf(sent[0]);

      const rows = await testDb
        .select()
        .from(emailVerificationTokens)
        .where(eq(emailVerificationTokens.userId, result.user.id));
      expect(rows).toHaveLength(1);
      expect(rows[0].tokenHash).toBe(sha256(token));
      expect(JSON.stringify(rows)).not.toContain(token);
    });

    it("still registers when the mail provider fails", async () => {
      sendMail = async () => {
        throw new Error("provider down");
      };
      const result = await register();
      expect(result.user).toMatchObject({ email, emailVerified: false });

      const rows = await testDb
        .select()
        .from(emailVerificationTokens)
        .where(eq(emailVerificationTokens.userId, result.user.id));
      expect(rows).toHaveLength(1);
    });

    it("still registers when issuing the link throws", async () => {
      auth = new AuthService({
        db: testDb,
        users: usersRepository,
        refreshTokens: new DrizzleRefreshTokenRepository(testDb),
        passwords: new PasswordService(new PasswordStrengthService()),
        sessions: new AuthSessionService(
          new DrizzleAuthSessionRepository(testDb),
          {
            maxActiveSessions: 10,
            absoluteExpirationDays: 30,
            inactivityExpirationDays: 7,
          },
        ),
        tokens: new AuthTokenService({
          accessSecret: "test-secret-that-is-at-least-32-characters-long",
          issuer: "test-issuer",
          audience: "test-audience",
          accessTtlSeconds: 900,
          refreshTtlDays: 30,
        }),
        logger,
        refreshReuseGraceMs: 10_000,
        emailVerification: {
          sendVerification: async () => {
            throw new Error("verification store down");
          },
        },
      });

      await expect(register()).resolves.toMatchObject({
        user: { email, emailVerified: false },
      });
    });
  });

  describe("verify", () => {
    it("marks the email verified and the link cannot be reused", async () => {
      await register();
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      const token = tokenOf(sent[0]);

      await service.verify(token);
      expect(
        (await usersRepository.findById(await userId()))?.emailVerified,
      ).toBe(true);

      await expect(service.verify(token)).rejects.toBeInstanceOf(
        InvalidVerificationTokenError,
      );
    });

    it("lets only the newest link work", async () => {
      await register();
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      const first = tokenOf(sent[0]);
      const second = await sendAndWait();

      await expect(service.verify(first)).rejects.toBeInstanceOf(
        InvalidVerificationTokenError,
      );
      await expect(service.verify(second)).resolves.toBeUndefined();
    });

    it("rejects an expired link with the same error as an unknown one", async () => {
      await register();
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      const token = tokenOf(sent[0]);

      await testDb
        .update(emailVerificationTokens)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(emailVerificationTokens.tokenHash, sha256(token)));

      await expect(service.verify(token)).rejects.toMatchObject({
        statusCode: 400,
        code: "INVALID_VERIFICATION_TOKEN",
        message: "This verification link is invalid or has expired",
      });
      await expect(service.verify("not-a-real-token")).rejects.toBeInstanceOf(
        InvalidVerificationTokenError,
      );
      expect(
        (await usersRepository.findById(await userId()))?.emailVerified,
      ).toBe(false);
    });

    it("rejects empty and oversized tokens without a database hit mattering", async () => {
      await expect(service.verify("")).rejects.toBeInstanceOf(
        InvalidVerificationTokenError,
      );
      await expect(service.verify("x".repeat(129))).rejects.toBeInstanceOf(
        InvalidVerificationTokenError,
      );
    });

    it("lets only one of two simultaneous redeems succeed", async () => {
      await register();
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      const token = tokenOf(sent[0]);

      const results = await Promise.allSettled([
        service.verify(token),
        service.verify(token),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    });
  });

  describe("resend", () => {
    it("sends a new link to an unverified user", async () => {
      await register();
      await vi.waitFor(() => expect(sent).toHaveLength(1));

      await service.resend(await userId());
      await vi.waitFor(() => expect(sent).toHaveLength(2));
    });

    it("does nothing once the email is verified, and does not fail", async () => {
      await register();
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      await service.verify(tokenOf(sent[0]));

      await expect(service.resend(await userId())).resolves.toBeUndefined();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sent).toHaveLength(1);
    });

    it("is limited per user", async () => {
      resendPoints = 1;
      build();
      await register();
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      const id = await userId();

      await expect(service.resend(id)).resolves.toBeUndefined();
      await expect(service.resend(id)).rejects.toBeInstanceOf(RateLimitedError);
    });
  });
});
