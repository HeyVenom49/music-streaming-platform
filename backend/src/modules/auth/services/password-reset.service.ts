import { createHash, randomBytes } from "node:crypto";

import type { Logger } from "pino";
import type { Database } from "../../../config/database.js";
import type {
  AuthRepository,
  PasswordResetRepository,
  RefreshTokenRepository,
  ResetPasswordInput,
} from "../types/auth.types.js";
import type { PasswordService } from "./password.service.js";
import type { AuthSessionService } from "./auth-session.service.js";
import type { PasswordResetMailer } from "../../../shared/mail/password-reset-mailer.js";
import type { RateLimiter } from "../../../shared/rate-limit/rate-limiter.js";
import { hashRateLimitKey } from "../../../shared/rate-limit/rate-limiter.js";
import { InvalidResetTokenError } from "../errors/auth.errors.js";

const MAX_TOKEN_LENGTH = 128;

export interface PasswordResetServiceDependencies {
  db: Database;
  users: AuthRepository;
  resets: PasswordResetRepository;
  refreshTokens: RefreshTokenRepository;
  sessions: AuthSessionService;
  passwords: PasswordService;
  mailer: PasswordResetMailer;
  logger: Logger;
  /** Frontend base URL, e.g. https://app.example.com */
  appUrl: string;
  tokenTtlMs: number;
  /** Counts reset emails per address. */
  requestLimiter: RateLimiter;
  /** Cleared after a reset so a locked-out user can sign in again. */
  loginAccountLimiter?: RateLimiter;
}

/**
 * Forgot-password flow. Only the SHA-256 of a reset token is stored; the
 * token itself exists only in the emailed link.
 */
export class PasswordResetService {
  private readonly appUrl: string;

  constructor(private readonly deps: PasswordResetServiceDependencies) {
    if (!Number.isFinite(deps.tokenTtlMs) || deps.tokenTtlMs <= 0) {
      throw new Error("Invalid password reset TTL configuration");
    }
    this.appUrl = deps.appUrl.replace(/\/+$/, "");
  }

  /**
   * Starts a reset. Returns nothing and never fails for unknown emails, so
   * callers cannot tell whether an account exists. The email is not awaited,
   * so a slow mail provider does not leak that an account exists either.
   */
  public async requestReset(
    rawEmail: string,
    requestIp: string | null,
  ): Promise<void> {
    const email = this.normalizeEmail(rawEmail);

    const gate = await this.deps.requestLimiter.consume(
      hashRateLimitKey(email),
    );
    if (!gate.allowed) {
      this.deps.logger.warn("Password reset request throttled");
      return;
    }

    const user = await this.deps.users.findByEmail(email);
    if (!user) return;

    const token = randomBytes(32).toString("base64url");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.deps.tokenTtlMs);

    await this.deps.db.transaction(async (tx) => {
      // Only the newest link works.
      await this.deps.resets.invalidateAllForUser(user.id, now, tx);
      await this.deps.resets.create(
        {
          userId: user.id,
          tokenHash: this.hashToken(token),
          expiresAt,
          requestIp,
        },
        tx,
      );
    });

    void this.deps.mailer
      .sendPasswordReset({
        to: user.email,
        resetUrl: `${this.appUrl}/reset-password#token=${token}`,
        expiresAt,
      })
      .catch((err: unknown) => {
        this.deps.logger.error(
          { err, userId: user.id },
          "Failed to send password reset email",
        );
      });

    this.deps.logger.info({ userId: user.id }, "Password reset requested");
  }

  /**
   * Sets a new password from a reset token, single use. Signs the user out
   * everywhere.
   * @throws InvalidResetTokenError, PasswordPolicyError
   */
  public async resetPassword(input: ResetPasswordInput): Promise<void> {
    if (input.token.length === 0 || input.token.length > MAX_TOKEN_LENGTH) {
      throw new InvalidResetTokenError();
    }
    const tokenHash = this.hashToken(input.token);

    // Cheap early checks, so slow hashing is only spent on a live token.
    const early = await this.deps.resets.findByHash(tokenHash);
    if (!early || early.usedAt || early.expiresAt <= new Date()) {
      throw new InvalidResetTokenError();
    }

    const user = await this.deps.users.findById(early.userId);
    if (!user) throw new InvalidResetTokenError();

    // Outside the transaction: argon2 is slow. A weak password is rejected
    // here and the token stays valid, so the user can try again.
    const passwordHash = await this.deps.passwords.hash(input.newPassword, [
      user.email,
      user.username,
      user.displayName,
    ]);

    await this.deps.db.transaction(async (tx) => {
      const now = new Date();

      const token = await this.deps.resets.findByHashForUpdate(tokenHash, tx);
      if (!token || token.usedAt || token.expiresAt <= now) {
        throw new InvalidResetTokenError();
      }

      // Serialises with login (which locks the same row).
      await this.deps.users.lockPasswordHash(user.id, tx);

      if (!(await this.deps.resets.markUsed(token.id, now, tx))) {
        throw new InvalidResetTokenError();
      }

      await this.deps.users.updatePasswordHash(user.id, passwordHash, tx);
      // Completing a reset proves the user controls the inbox.
      await this.deps.users.markEmailVerified(user.id, now, tx);
      await this.deps.resets.invalidateAllForUser(user.id, now, tx);
      await this.deps.sessions.revokeAllByUserId(user.id, now, tx);
      await this.deps.refreshTokens.revokeAllByUserId(user.id, now, tx);
    });

    await this.deps.loginAccountLimiter?.reset(
      hashRateLimitKey(this.normalizeEmail(user.email)),
    );

    this.deps.logger.info({ userId: user.id }, "Password reset completed");
  }

  private hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }
}
