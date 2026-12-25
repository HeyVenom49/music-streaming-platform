import { inArray, lt, or } from "drizzle-orm";

import type { Database } from "../../../config/database.js";
import {
  emailVerificationTokens,
  passwordResetTokens,
  refreshTokens,
  userSessions,
} from "../../../database/schema/index.js";
import type { AuthCleanupRepository } from "../types/auth.types.js";

/**
 * Deletes in bounded batches ("DELETE ... WHERE id IN (SELECT ... LIMIT n)")
 * so a large backlog never locks many rows in one statement.
 * `lt` on a NULL column is never true, so live rows are not matched.
 */
export class DrizzleAuthCleanupRepository implements AuthCleanupRepository {
  constructor(private readonly db: Database) {}

  public async deleteStaleSessions(
    cutoff: Date,
    limit: number,
  ): Promise<number> {
    const stale = this.db
      .select({ id: userSessions.id })
      .from(userSessions)
      .where(
        or(
          lt(userSessions.expiresAt, cutoff),
          lt(userSessions.absoluteExpiresAt, cutoff),
          lt(userSessions.revokedAt, cutoff),
        ),
      )
      .limit(limit);

    const deleted = await this.db
      .delete(userSessions)
      .where(inArray(userSessions.id, stale))
      .returning({ id: userSessions.id });

    return deleted.length;
  }

  public async deleteStaleRefreshTokens(
    cutoff: Date,
    limit: number,
  ): Promise<number> {
    const stale = this.db
      .select({ id: refreshTokens.id })
      .from(refreshTokens)
      .where(
        or(
          lt(refreshTokens.expiresAt, cutoff),
          lt(refreshTokens.usedAt, cutoff),
          lt(refreshTokens.revokedAt, cutoff),
        ),
      )
      .limit(limit);

    const deleted = await this.db
      .delete(refreshTokens)
      .where(inArray(refreshTokens.id, stale))
      .returning({ id: refreshTokens.id });

    return deleted.length;
  }

  public async deleteStalePasswordResetTokens(
    cutoff: Date,
    limit: number,
  ): Promise<number> {
    const stale = this.db
      .select({ id: passwordResetTokens.id })
      .from(passwordResetTokens)
      .where(
        or(
          lt(passwordResetTokens.expiresAt, cutoff),
          lt(passwordResetTokens.usedAt, cutoff),
        ),
      )
      .limit(limit);

    const deleted = await this.db
      .delete(passwordResetTokens)
      .where(inArray(passwordResetTokens.id, stale))
      .returning({ id: passwordResetTokens.id });

    return deleted.length;
  }

  public async deleteStaleEmailVerificationTokens(
    cutoff: Date,
    limit: number,
  ): Promise<number> {
    const stale = this.db
      .select({ id: emailVerificationTokens.id })
      .from(emailVerificationTokens)
      .where(
        or(
          lt(emailVerificationTokens.expiresAt, cutoff),
          lt(emailVerificationTokens.usedAt, cutoff),
        ),
      )
      .limit(limit);

    const deleted = await this.db
      .delete(emailVerificationTokens)
      .where(inArray(emailVerificationTokens.id, stale))
      .returning({ id: emailVerificationTokens.id });

    return deleted.length;
  }
}
