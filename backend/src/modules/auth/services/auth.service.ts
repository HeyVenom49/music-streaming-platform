import { randomUUID } from "node:crypto";

import type { Logger } from "pino";

import type { Database, DbClient } from "../../../config/database.js";
import {
  InvalidCredentialsError,
  InvalidSessionError,
  RefreshTokenReusedError,
} from "../errors/auth.errors.js";
import type {
  AuthenticatedUser,
  AuthRepository,
  AuthResult,
  AuthSession,
  LoginInput,
  RefreshTokenRepository,
  RegisterInput,
  SessionMetadata,
  SessionSummary,
} from "../types/auth.types.js";
import type { AuthSessionService } from "./auth-session.service.js";
import type { AuthTokenService } from "./auth-token.service.js";
import {
  MAX_PASSWORD_LENGTH,
  type PasswordService,
} from "./password.service.js";
import { RateLimitedError } from "../../../shared/errors/rate-limited-error.js";
import {
  hashRateLimitKey,
  type RateLimiter,
} from "../../../shared/rate-limit/rate-limiter.js";
import type { EmailVerificationService } from "./email-verification.service.js";

const MAX_REFRESH_TOKEN_LENGTH = 512;

export interface AuthServiceDependencies {
  db: Database;
  users: AuthRepository;
  refreshTokens: RefreshTokenRepository;
  passwords: PasswordService;
  sessions: AuthSessionService;
  tokens: AuthTokenService;
  logger: Logger;
  /** 0 disables the grace window (strict reuse detection). */
  refreshReuseGraceMs: number;
  /** Counts failed logins per account. Optional so tests can omit it. */
  loginAccountLimiter?: RateLimiter;
  /** Sends the first verification link after sign-up. Optional so tests can omit it. */
  emailVerification?: Pick<EmailVerificationService, "sendVerification">;
}

type RefreshOutcome =
  { status: "rotated"; result: AuthResult } | { status: "reused" };

/**
 * Use cases of the auth module. Combines users, passwords, sessions and
 * tokens; owns the database transactions. Never logs emails or secrets.
 */
export class AuthService {
  constructor(private readonly deps: AuthServiceDependencies) {
    if (
      !Number.isFinite(deps.refreshReuseGraceMs) ||
      deps.refreshReuseGraceMs < 0
    ) {
      throw new Error("Invalid refresh reuse grace configuration");
    }
  }

  /**
   * Creates the account and signs the user in.
   * @throws PasswordPolicyError, EmailTakenError, UsernameTakenError
   */
  public async register(input: RegisterInput): Promise<AuthResult> {
    const email = this.normalizeEmail(input.email);

    // Hash before the transaction: argon2 is slow and should not hold a
    // database connection while it runs.
    const passwordHash = await this.deps.passwords.hash(input.password, [
      email,
      input.username,
      input.displayName,
    ]);

    const result = await this.deps.db.transaction(async (tx) => {
      const user = await this.deps.users.createUser(
        {
          email,
          username: input.username,
          displayName: input.displayName,
          passwordHash,
        },
        tx,
      );

      return this.startSession(user, input, tx);
    });

    this.deps.logger.info(
      { userId: result.user.id, sessionId: result.session.id },
      "User registered",
    );
    await this.issueEmailVerification(result.user);
    return result;
  }

  /**
   * Verifies credentials and signs the user in.
   * Unknown email, wrong password and oversized password all produce the
   * same error and take similar time, so callers cannot probe for accounts.
   *
   * Every attempt is counted against the account before any password work
   * and forgiven on success. Counting only after a failed check would let a
   * burst of parallel guesses all pass the gate first.
   *
   * @throws InvalidCredentialsError, RateLimitedError, SessionLimitReachedError
   */
  public async login(input: LoginInput): Promise<AuthResult> {
    // Cheap guard against feeding huge inputs to the slow hash function.
    if (input.password.length > MAX_PASSWORD_LENGTH) {
      throw new InvalidCredentialsError();
    }

    const email = this.normalizeEmail(input.email);
    const limiter = this.deps.loginAccountLimiter;
    // Hashed so the limiter store never holds an email in the clear.
    const limitKey = hashRateLimitKey(email);

    // Also runs for unknown emails, so locking does not reveal whether an
    // account exists.
    if (limiter) {
      const gate = await limiter.consume(limitKey);
      if (!gate.allowed)
        throw new RateLimitedError(gate.retryAfterSeconds, "account");
    }

    const user = await this.deps.users.findByEmail(email);

    if (!user) {
      await this.deps.passwords.verifyDummy(input.password);
      throw new InvalidCredentialsError();
    }

    const valid = await this.deps.passwords.verify(
      user.passwordHash,
      input.password,
    );
    if (!valid) {
      throw new InvalidCredentialsError();
    }

    await limiter?.reset(limitKey);

    // The hash that is stored now (the upgraded one, if the rehash succeeded).
    const verifiedHash = await this.upgradePasswordHashIfNeeded(
      user.id,
      user.passwordHash,
      input.password,
    );

    const result = await this.deps.db.transaction(async (tx) => {
      // A password reset may have committed since we verified. Locking the
      // row and comparing hashes means a reset's "revoke all sessions" can
      // never be followed by a session created from the old password.
      const current = await this.deps.users.lockPasswordHash(user.id, tx);
      if (current !== verifiedHash) {
        throw new InvalidCredentialsError();
      }
      return this.startSession(user, input, tx);
    });

    this.deps.logger.info(
      { userId: result.user.id, sessionId: result.session.id },
      "User logged in",
    );
    return result;
  }

  /**
   * Exchanges a refresh token for a new access + refresh token (rotation).
   *
   * - Unknown, revoked or expired token: InvalidSessionError.
   * - Token already used, outside the grace window: treated as theft. The
   *   whole session is revoked and RefreshTokenReusedError is thrown.
   * - Token already used, inside the grace window: assumed to be a lost
   *   response or a second tab. A new token is issued in the same family.
   *   The server stores only hashes, so the earlier replacement cannot be
   *   re-sent; both stay valid until used.
   *
   * @throws InvalidSessionError, RefreshTokenReusedError
   */
  public async refresh(rawToken: string): Promise<AuthResult> {
    if (rawToken.length === 0 || rawToken.length > MAX_REFRESH_TOKEN_LENGTH) {
      throw new InvalidSessionError();
    }

    const tokenHash = this.deps.tokens.hashRefreshToken(rawToken);

    const outcome = await this.deps.db.transaction(
      async (tx): Promise<RefreshOutcome> => {
        const now = new Date();

        // Row lock: simultaneous refreshes with one token run one at a time.
        const token = await this.deps.refreshTokens.findByHashForUpdate(
          tokenHash,
          tx,
        );

        if (!token || token.revokedAt || token.expiresAt <= now) {
          throw new InvalidSessionError();
        }

        let isGraceRetry = false;
        if (token.usedAt) {
          const grace = this.deps.refreshReuseGraceMs;
          isGraceRetry =
            grace > 0 && now.getTime() - token.usedAt.getTime() <= grace;

          if (!isGraceRetry) {
            // Revoke inside the transaction and return (not throw), so the
            // revocation commits. The error is thrown after the commit.
            await this.deps.refreshTokens.revokeFamily(
              token.tokenFamilyId,
              now,
              tx,
            );
            await this.deps.sessions.revokeSession(token.sessionId, now, tx);

            this.deps.logger.warn(
              {
                sessionId: token.sessionId,
                tokenFamilyId: token.tokenFamilyId,
              },
              "Refresh token reuse detected; session revoked",
            );
            return { status: "reused" };
          }
        }

        const session = await this.deps.sessions.getActiveSession(
          token.sessionId,
          tx,
        );
        const user = await this.deps.users.findById(session.userId, tx);
        if (!user) {
          throw new InvalidSessionError();
        }

        const next = await this.issueRefreshToken(
          session,
          token.tokenFamilyId,
          tx,
        );

        if (!isGraceRetry) {
          const marked = await this.deps.refreshTokens.markUsed(
            token.id,
            next.id,
            now,
            tx,
          );
          // Cannot fail while we hold the row lock; guards the invariant.
          if (!marked) {
            throw new InvalidSessionError();
          }
        }

        await this.deps.sessions.touchSession(session, { force: true, tx });

        const access = await this.deps.tokens.signAccessToken({
          userId: user.id,
          sessionId: session.id,
        });

        return {
          status: "rotated",
          result: {
            user,
            session,
            accessToken: access.token,
            accessTokenExpiresAt: access.expiresAt,
            refreshToken: next.token,
            refreshTokenExpiresAt: next.expiresAt,
          },
        };
      },
    );

    if (outcome.status === "reused") {
      throw new RefreshTokenReusedError();
    }
    return outcome.result;
  }

  /** Ends one session (this device). Safe to call twice. */
  public async logout(sessionId: string): Promise<void> {
    const now = new Date();

    await this.deps.db.transaction(async (tx) => {
      await this.deps.sessions.revokeSession(sessionId, now, tx);
      await this.deps.refreshTokens.revokeBySessionId(sessionId, now, tx);
    });

    this.deps.logger.info({ sessionId }, "User logged out");
  }

  /** Ends every session of the user (all devices). */
  public async logoutAll(userId: string): Promise<void> {
    const now = new Date();

    await this.deps.db.transaction(async (tx) => {
      await this.deps.sessions.revokeAllByUserId(userId, now, tx);
      await this.deps.refreshTokens.revokeAllByUserId(userId, now, tx);
    });

    this.deps.logger.info({ userId }, "User logged out everywhere");
  }

  public async listSessions(
    userId: string,
    currentSessionId: string,
  ): Promise<SessionSummary[]> {
    const sessions = await this.deps.sessions.listActiveSessions(userId);

    return sessions.map((session) => ({
      id: session.id,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
      deviceName: session.deviceName,
      createdAt: session.createdAt,
      lastActiveAt: session.lastActiveAt,
      isCurrent: session.id === currentSessionId,
    }));
  }

  /**
   * Ends one of the user's own sessions (another device).
   * @throws SessionNotFoundError if it does not exist or is not theirs.
   */
  public async revokeSession(userId: string, sessionId: string): Promise<void> {
    const now = new Date();

    await this.deps.db.transaction(async (tx) => {
      await this.deps.sessions.revokeOwnedSession(userId, sessionId, now, tx);
      await this.deps.refreshTokens.revokeBySessionId(sessionId, now, tx);
    });

    this.deps.logger.info({ userId, sessionId }, "Session revoked by user");
  }

  /** @throws InvalidSessionError if the account no longer exists. */
  public async getUser(userId: string): Promise<AuthenticatedUser> {
    const user = await this.deps.users.findById(userId);

    if (!user) {
      throw new InvalidSessionError();
    }
    return user;
  }

  // ---------------------------------------------------------------------
  // Helpers shared with the refresh / logout use cases.
  // ---------------------------------------------------------------------

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  /** Best effort: the account is already committed and sign-up must not fail here.*/

  private async issueEmailVerification(user: AuthenticatedUser): Promise<void> {
    try {
      await this.deps.emailVerification?.sendVerification(user);
    } catch (error) {
      this.deps.logger.error(
        { err: error, userId: user.id },
        "Failed to issue email verification",
      );
    }
  }
  /**
   * Re-hashes with current parameters when the stored hash is outdated.
   * Best effort: a failure must never block a valid login.
   */
  private async upgradePasswordHashIfNeeded(
    userId: string,
    currentHash: string,
    password: string,
  ): Promise<string> {
    try {
      if (!this.deps.passwords.needsRehash(currentHash)) return currentHash;

      const newHash = await this.deps.passwords.rehash(password);
      const replaced = await this.deps.users.replacePasswordHash(
        userId,
        currentHash,
        newHash,
      );
      return replaced ? newHash : currentHash;
    } catch (error) {
      this.deps.logger.warn({ err: error, userId }, "Password rehash failed");
      return currentHash;
    }
  }

  /** New session + first refresh token (starts a new token family). */
  private async startSession(
    user: AuthenticatedUser,
    metadata: SessionMetadata,
    tx: DbClient,
  ): Promise<AuthResult> {
    const session = await this.deps.sessions.createSession(
      {
        userId: user.id,
        ipAddress: metadata.ipAddress ?? null,
        userAgent: metadata.userAgent ?? null,
        deviceName: metadata.deviceName ?? null,
      },
      tx,
    );

    const refresh = await this.issueRefreshToken(session, randomUUID(), tx);
    const access = await this.deps.tokens.signAccessToken({
      userId: user.id,
      sessionId: session.id,
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
        emailVerified: user.emailVerified,
      },
      session,
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt,
      refreshToken: refresh.token,
      refreshTokenExpiresAt: refresh.expiresAt,
    };
  }

  /**
   * Stores a new refresh token in the given family. Its expiry never goes
   *  past the session's hard deadline, so a token cannot outlive its session.
   */
  private async issueRefreshToken(
    session: AuthSession,
    tokenFamilyId: string,
    tx: DbClient,
  ): Promise<{ id: string; token: string; expiresAt: Date }> {
    const generated = this.deps.tokens.generateRefreshToken();
    const expiresAt = new Date(
      Math.min(
        generated.expiresAt.getTime(),
        session.absoluteExpiresAt.getTime(),
      ),
    );

    const stored = await this.deps.refreshTokens.create(
      {
        sessionId: session.id,
        tokenHash: generated.tokenHash,
        tokenFamilyId,
        expiresAt,
      },
      tx,
    );

    return { id: stored.id, token: generated.token, expiresAt };
  }
}
