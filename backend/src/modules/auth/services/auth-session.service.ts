import type { DbClient } from "../../../config/database.js";
import {
  InvalidSessionError,
  SessionLimitReachedError,
  SessionNotFoundError,
} from "../errors/auth.errors.js";
import type {
  AuthSession,
  AuthSessionRepository,
  AuthSessionServiceConfig,
  CreateSessionInput,
} from "../types/auth.types.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Manages login sessions (one per device).
 *
 * Every session has two deadlines:
 * - `expiresAt` (inactivity): pushed forward while the session is used,
 * - `absoluteExpiresAt`: fixed at creation; force a fresh
 * login eventually, even for a constantly active session.
 */

export class AuthSessionService {
  private readonly maxActiveSessions: number;
  private readonly absoluteTtlMs: number;
  private readonly inactivityTtlMs: number;
  private readonly touchIntervalMs: number;

  constructor(
    private readonly repository: AuthSessionRepository,
    config: AuthSessionServiceConfig,
  ) {
    this.maxActiveSessions = config.maxActiveSessions;
    this.absoluteTtlMs = config.absoluteExpirationDays * DAY_MS;
    this.inactivityTtlMs = config.inactivityExpirationDays * DAY_MS;
    this.touchIntervalMs = config.touchIntervalMs ?? DEFAULT_TOUCH_INTERVAL_MS;

    if (
      !Number.isInteger(this.maxActiveSessions) ||
      this.maxActiveSessions <= 0 ||
      !(this.absoluteTtlMs > 0) ||
      !(this.inactivityTtlMs > 0) ||
      this.inactivityTtlMs > this.absoluteTtlMs ||
      !(this.touchIntervalMs >= 0)
    ) {
      throw new Error("Invalid auth session configuration");
    }
  }

  /**
   * Creates a session, enforcing the per-user limit.
   *
   * Must run inside a transaction: the per-user lock make "count, then insert" atomic,
   * so parallel logins cannot both slip under the limit.
   *
   * @throws SessionLimitReachedError
   */
  public async createSession(
    input: CreateSessionInput,
    tx: DbClient,
  ): Promise<AuthSession> {
    const now = new Date();

    await this.repository.lockUser(input.userId, tx);

    const activeCount = await this.repository.countActiveByUserId(
      input.userId,
      now,
      tx,
    );
    if (activeCount >= this.maxActiveSessions) {
      throw new SessionLimitReachedError();
    }

    return this.repository.create(
      {
        userId: input.userId,
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent ?? null,
        deviceName: input.deviceName ?? null,
        expiresAt: new Date(now.getTime() + this.inactivityTtlMs),
        absoluteExpiresAt: new Date(now.getTime() + this.absoluteTtlMs),
      },
      tx,
    );
  }

  /**
   * Returns the session if it exists, not revoked and has not expired.
   * @throws InvalidSessionError otherwise (one error for all cases, so the
   * response does not reveal why).
   */
  public async getActiveSession(
    sessionId: string,
    tx?: DbClient,
  ): Promise<AuthSession> {
    const session = await this.repository.findById(sessionId, tx);

    if (!session || session.revokedAt) {
      throw new InvalidSessionError();
    }

    const now = Date.now();
    if (
      session.expiresAt.getTime() <= now ||
      session.absoluteExpiresAt.getTime() <= now
    ) {
      throw new InvalidSessionError();
    }

    return session;
  }

  /**
   * Records activity and slides the inactivity deadline, never past the absolute deadline.
   * Skipped when the last write was recent, unless `force` is set (e.g. when a refresh token
   * is used).
   */
  public async touchSession(
    session: AuthSession,
    options: { force?: boolean; tx?: DbClient } = {},
  ): Promise<void> {
    const now = new Date();
    const sinceLastTouch = now.getTime() - session.lastActiveAt.getTime();

    if (!options.force && sinceLastTouch < this.touchIntervalMs) {
      return;
    }

    const expiresAt = new Date(
      Math.min(
        now.getTime() + this.inactivityTtlMs,
        session.absoluteExpiresAt.getTime(),
      ),
    );

    await this.repository.touch(session.id, now, expiresAt, options.tx);
  }

  public async listActiveSessions(userId: string): Promise<AuthSession[]> {
    return this.repository.findActiveByUserId(userId, new Date());
  }

  /** Revokes any session by id. Safe to call twice. */
  public async revokeSession(
    sessionId: string,
    revokedAt: Date,
    tx?: DbClient,
  ): Promise<void> {
    await this.repository.revoke(sessionId, revokedAt, tx);
  }

  /**
   * Revokes a session only if it belongs to `userId`.
   * Reports "not found" for someone else's session so ids cannot be probed.
   *
   * @throws SessionNotFoundError
   */
  public async revokeOwnedSession(
    userId: string,
    sessionId: string,
    revokedAt: Date,
    tx?: DbClient,
  ): Promise<void> {
    const session = await this.repository.findById(sessionId, tx);

    if (!session || session.userId !== userId) {
      throw new SessionNotFoundError();
    }

    await this.repository.revoke(sessionId, revokedAt, tx);
  }

  public async revokeAllByUserId(
    userId: string,
    revokedAt: Date,
    tx?: DbClient,
  ): Promise<void> {
    await this.repository.revokeAllByUserId(userId, revokedAt, tx);
  }
}
