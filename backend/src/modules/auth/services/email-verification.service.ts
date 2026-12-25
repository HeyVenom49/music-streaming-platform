import { createHash, randomBytes } from "node:crypto";

import type { Logger } from "pino";

import type { Database } from "../../../config/database.js";
import { RateLimitedError } from "../../../shared/errors/rate-limited-error.js";
import type { EmailVerificationMailer } from "../../../shared/mail/email-verification-mailer.js";
import type { RateLimiter } from "../../../shared/rate-limit/rate-limiter.js";
import { InvalidVerificationTokenError } from "../errors/auth.errors.js";
import type {
  AuthenticatedUser,
  AuthRepository,
  EmailVerificationRepository,
} from "../types/auth.types.js";

const MAX_TOKEN_LENGTH = 128;

export interface EmailVerificationServiceDependencies {
  db: Database;
  users: AuthRepository;
  tokens: EmailVerificationRepository;
  mailer: EmailVerificationMailer;
  logger: Logger;
  /** Frontend base URL, e.g. https://app.example.com */
  appUrl: string;
  tokenTtlMs: number;
  /** Counts resend requests per user. */
  resendLimiter: RateLimiter;
}

/**
 * Email verification flow. Only the SHA-256 of a token is stored; the token
 * itself exists only in the emailed link.
 */
export class EmailVerificationService {
  private readonly appUrl: string;

  constructor(private readonly deps: EmailVerificationServiceDependencies) {
    if (!Number.isFinite(deps.tokenTtlMs) || deps.tokenTtlMs <= 0) {
      throw new Error("Invalid email verification TTL configuration");
    }
    this.appUrl = deps.appUrl.replace(/\/+$/, "");
  }

  /**
   * Issues a new link (older ones stop working) and emails it. The email is
   * not awaited: a failed send is logged and the user can ask for a resend.
   */
  public async sendVerification(
    user: Pick<AuthenticatedUser, "id" | "email">,
  ): Promise<void> {
    const token = randomBytes(32).toString("base64url");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.deps.tokenTtlMs);

    await this.deps.db.transaction(async (tx) => {
      await this.deps.tokens.invalidateAllForUser(user.id, now, tx);
      await this.deps.tokens.create(
        { userId: user.id, tokenHash: this.hashToken(token), expiresAt },
        tx,
      );
    });

    void this.deps.mailer
      .sendEmailVerification({
        to: user.email,
        verifyUrl: `${this.appUrl}/verify-email#token=${token}`,
        expiresAt,
      })
      .catch((err: unknown) => {
        this.deps.logger.error(
          { err, userId: user.id },
          "Failed to send verification email",
        );
      });

    this.deps.logger.info({ userId: user.id }, "Email verification sent");
  }

  /**
   * Sends a new link to a signed-in user. Does nothing if the email is
   * already verified; the caller responds the same way in both cases.
   * @throws RateLimitedError
   */
  public async resend(userId: string): Promise<void> {
    const gate = await this.deps.resendLimiter.consume(userId);
    if (!gate.allowed) {
      throw new RateLimitedError(gate.retryAfterSeconds);
    }

    const user = await this.deps.users.findById(userId);
    if (!user || user.emailVerified) return;

    await this.sendVerification(user);
  }

  /**
   * Redeems a link: single use, and only the newest unexpired one works.
   * @throws InvalidVerificationTokenError
   */
  public async verify(rawToken: string): Promise<void> {
    if (rawToken.length === 0 || rawToken.length > MAX_TOKEN_LENGTH) {
      throw new InvalidVerificationTokenError();
    }
    const tokenHash = this.hashToken(rawToken);

    const userId = await this.deps.db.transaction(async (tx) => {
      const now = new Date();
      const owner = await this.deps.tokens.consume(tokenHash, now, tx);
      if (!owner) throw new InvalidVerificationTokenError();

      await this.deps.users.markEmailVerified(owner, now, tx);
      await this.deps.tokens.invalidateAllForUser(owner, now, tx);
      return owner;
    });

    this.deps.logger.info({ userId }, "Email verified");
  }

  private hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }
}
