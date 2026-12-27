import type { DbClient } from "../../../config/database.js";

export type UserRole = "listener" | "admin";

/** Public user data. Never contains the password hash. */
export interface AuthenticatedUser {
  id: string;
  email: string;
  username: string;
  displayName: string;
  role: UserRole;
  emailVerified: boolean;
}

/** Internal only: includes the hash so the login flow can verify a password. */
export interface UserWithPassword extends AuthenticatedUser {
  passwordHash: string;
}

export interface CreateUserInput {
  email: string;
  username: string;
  displayName: string;
  passwordHash: string;
}

/**
 * Persistence contract for users. The auth service depends on this interface,
 * not on Drizzle, so it can be tested with an in-memeroy fake.
 *
 * Every method takes an optional `tx` so the service decides where a database
 * transaction begins and ends.
 */
export interface AuthRepository {
  /** Case-insensitive lookup. */
  findByEmail(email: string, tx?: DbClient): Promise<UserWithPassword | null>;

  findById(userId: string, tx?: DbClient): Promise<AuthenticatedUser | null>;

  /**
   * @throws EmailTakenError / UsernameTakenError on unique-constraint violations.
   */
  createUser(input: CreateUserInput, tx?: DbClient): Promise<AuthenticatedUser>;

  updatePasswordHash(
    userId: string,
    passwordHash: string,
    tx?: DbClient,
  ): Promise<void>;

  /**
   * Row-locks the user until the tranaction ends and returns the stored
   * passowrd hash (null if the user is gone). Requires a transaction
   */
  lockPasswordHash(userId: string, tx: DbClient): Promise<string | null>;

  /** Compare-and-swap: false if the stored hash is no longer `expectedHash`. */
  replacePasswordHash(
    userId: string,
    expectedHash: string,
    newHash: string,
    tx?: DbClient,
  ): Promise<boolean>;

  /**
   * Marks the email verified. Only writes if it is not verified yet, so the
   * original verification time is kept.
   * @returns true if this call changed the row
   */
  markEmailVerified(userId: string, at: Date, tx?: DbClient): Promise<boolean>;
}

export interface AuthSession {
  id: string;
  userId: string;
  ipAddress: string | null;
  userAgent: string | null;
  deviceName: string | null;
  createdAt: Date;
  lastActiveAt: Date;
  /** Inactivity deadline; moves forward while the session is used. */
  expiresAt: Date;
  /** Hard deadline fixed at creation; never extended. */
  absoluteExpiresAt: Date;
  revokedAt: Date | null;
}

export interface NewSessionRecord {
  userId: string;
  ipAddress: string | null;
  userAgent: string | null;
  deviceName: string | null;
  expiresAt: Date;
  absoluteExpiresAt: Date;
}

/** Persistence contract for login sessions. Methods accept an optional `tx`. */
export interface AuthSessionRepository {
  /**
   * Blocks other transactions that lock the same user until this one ends.
   * Used to make "count sessions, then insert" atomic.
   */
  lockUser(userId: string, tx: DbClient): Promise<void>;

  create(input: NewSessionRecord, tx?: DbClient): Promise<AuthSession>;

  findById(sessionId: string, tx?: DbClient): Promise<AuthSession | null>;

  /** Active = not revoked and both deadlines still in the future. */
  findActiveByUserId(
    userId: string,
    now: Date,
    tx?: DbClient,
  ): Promise<AuthSession[]>;

  countActiveByUserId(
    userId: string,
    now: Date,
    tx?: DbClient,
  ): Promise<number>;

  /** Records activity and slides the inactivity deadline. */
  touch(
    sessionId: string,
    lastActiveAt: Date,
    expiresAt: Date,
    tx?: DbClient,
  ): Promise<void>;

  /** Idempotent; keeps the original `revokedAt` if already revoked. */
  revoke(sessionId: string, revokedAt: Date, tx?: DbClient): Promise<void>;

  revokeAllByUserId(
    userId: string,
    revokedAt: Date,
    tx?: DbClient,
  ): Promise<void>;
}

/** Device and network details recorded when a session is created. */
export interface SessionMetadata {
  ipAddress?: string | null;
  userAgent?: string | null;
  deviceName?: string | null;
}

export interface CreateSessionInput extends SessionMetadata {
  userId: string;
}

export interface AuthSessionServiceConfig {
  maxActiveSessions: number;
  absoluteExpirationDays: number;
  inactivityExpirationDays: number;
  /** Minimum gap between `lastActiveAt` writes. Defaults to 5 minutes. */
  touchIntervalMs?: number;
}

export interface AuthTokenServiceConfig {
  accessSecret: string;
  issuer: string;
  audience: string;
  accessTtlSeconds: number;
  refreshTtlDays: number;
}

/** What an access token proves: who the user is, and which session it belongs to. */
export interface AccessTokenClaims {
  userId: string;
  sessionId: string;
}

export interface IssuedAccessToken {
  token: string;
  expiresAt: Date;
}

export interface GeneratedRefreshToken {
  /** Sent to the client once; never stored. */
  token: string;
  /** What the database stores (SHA-256, hex). */
  tokenHash: string;
  expiresAt: Date;
}

export interface AuthRefreshToken {
  id: string;
  sessionId: string;
  tokenHash: string;
  /** Shared by every token in one rotation chain. */
  tokenFamilyId: string;
  replacedByTokenId: string | null;
  expiresAt: Date;
  createdAt: Date;
  /** Set when the token has been exchanged for a new one. */
  usedAt: Date | null;
  revokedAt: Date | null;
}

export interface NewRefreshTokenRecord {
  sessionId: string;
  tokenHash: string;
  tokenFamilyId: string;
  expiresAt: Date;
}

/** Persistence contract for refresh tokens (rotation and reuse detection). */
export interface RefreshTokenRepository {
  create(
    input: NewRefreshTokenRecord,
    tx?: DbClient,
  ): Promise<AuthRefreshToken>;

  findByHash(
    tokenHash: string,
    tx?: DbClient,
  ): Promise<AuthRefreshToken | null>;

  /**
   * Same as `findByHash`, but locks the row until the transaction ends, so
   * two simultaneous refreshes with one token cannot both succeed.
   */
  findByHashForUpdate(
    tokenHash: string,
    tx: DbClient,
  ): Promise<AuthRefreshToken | null>;

  /**
   * Marks a token as exchanged. Returns false if it was already used or
   * revoked (someone else got there first).
   */
  markUsed(
    tokenId: string,
    replacedByTokenId: string,
    usedAt: Date,
    tx?: DbClient,
  ): Promise<boolean>;

  /** Revokes every token of one rotation chain. Used on reuse detection. */
  revokeFamily(
    tokenFamilyId: string,
    revokedAt: Date,
    tx?: DbClient,
  ): Promise<void>;

  revokeBySessionId(
    sessionId: string,
    revokedAt: Date,
    tx?: DbClient,
  ): Promise<void>;

  /** Revokes the tokens of all sessions that belong to the user. */
  revokeAllByUserId(
    userId: string,
    revokedAt: Date,
    tx?: DbClient,
  ): Promise<void>;
}

export interface RegisterInput extends SessionMetadata {
  email: string;
  username: string;
  displayName: string;
  password: string;
}

export interface LoginInput extends SessionMetadata {
  email: string;
  password: string;
}

/** Returned by register, login and refresh. */
export interface AuthResult {
  user: AuthenticatedUser;
  session: AuthSession;
  accessToken: string;
  accessTokenExpiresAt: Date;
  /** Goes into the httpOnly cookie; never into the JSON body. */
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}

/** What a user sees in "your devices". Never includes tokens. */
export interface SessionSummary {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  deviceName: string | null;
  createdAt: Date;
  lastActiveAt: Date;
  isCurrent: boolean;
}

/** Batched deletion of auth rows that are no longer needed. */
export interface AuthCleanupRepository {
  /**
   * Deletes up to `limit` sessions that ended before `cutoff` (expired or
   * revoked). Their refresh tokens are removed by ON DELETE CASCADE.
   * @returns number of deleted sessions
   */
  deleteStaleSessions(cutoff: Date, limit: number): Promise<number>;

  /**
   * Deletes up to `limit` refresh tokens that expired, were used or were
   * revoked before `cutoff`.
   * @returns number of deleted tokens
   */
  deleteStaleRefreshTokens(cutoff: Date, limit: number): Promise<number>;

  /**
   * Deletes up to `limit` password reset tokens that expired or were used
   * (or invalidated) before `cutoff`. Unused, unexpired tokens are never
   * matched.
   * @returns number of deleted tokens
   */
  deleteStalePasswordResetTokens(cutoff: Date, limit: number): Promise<number>;

  /**
   * Deletes up to `limit` email verification tokens that expired or were
   * used (or invalidated) before `cutoff`. Unused, unexpired tokens are
   * never matched.
   * @returns number of deleted tokens
   */
  deleteStaleEmailVerificationTokens(
    cutoff: Date,
    limit: number,
  ): Promise<number>;
}

// ---------------------------------------------------------------------------
// Password reset
// ---------------------------------------------------------------------------

export interface PasswordResetTokenRecord {
  id: string;
  userId: string;
  tokenHash: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface NewPasswordResetTokenRecord {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  requestIp: string | null;
}

export interface PasswordResetRepository {
  create(
    input: NewPasswordResetTokenRecord,
    tx?: DbClient,
  ): Promise<PasswordResetTokenRecord>;

  findByHash(
    tokenHash: string,
    tx?: DbClient,
  ): Promise<PasswordResetTokenRecord | null>;

  /** Row-locks the token until the transaction ends; requires a transaction. */
  findByHashForUpdate(
    tokenHash: string,
    tx: DbClient,
  ): Promise<PasswordResetTokenRecord | null>;

  /** Compare-and-swap: false if the token was already used. */
  markUsed(id: string, usedAt: Date, tx?: DbClient): Promise<boolean>;

  /** Cancels every unused token of the user. */
  invalidateAllForUser(userId: string, at: Date, tx?: DbClient): Promise<void>;
}

export interface ResetPasswordInput {
  token: string;
  newPassword: string;
}

// ---------------------------------------------------------------------------
// Email verification
// ---------------------------------------------------------------------------

export interface EmailVerificationTokenRecord {
  id: string;
  userId: string;
  tokenHash: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface NewEmailVerificationTokenRecord {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
}

export interface EmailVerificationRepository {
  create(
    input: NewEmailVerificationTokenRecord,
    tx?: DbClient,
  ): Promise<EmailVerificationTokenRecord>;

  /**
   * Redeems a token in one atomic statement: succeeds only if it exists, is
   * unused and has not expired at `now`.
   * @returns the token's user id, or null if it cannot be used
   */
  consume(tokenHash: string, now: Date, tx?: DbClient): Promise<string | null>;

  /** Cancels every unused token of the user (only the newest link works). */
  invalidateAllForUser(userId: string, at: Date, tx?: DbClient): Promise<void>;
}
