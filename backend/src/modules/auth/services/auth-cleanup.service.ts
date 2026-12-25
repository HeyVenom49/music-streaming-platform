import type { Logger } from "pino";

import type { AuthCleanupRepository } from "../types/auth.types.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 1000;

export interface AuthCleanupConfig {
  retentionDays: number;
  batchSize?: number;
}

export interface AuthCleanupResult {
  sessions: number;
  refreshTokens: number;
  passwordResetTokens: number;
  emailVerificationTokens: number;
}

/**
 * Removes sessions, refresh tokens, password reset tokens and email verification tokens that ended
 * more than `retentionDays` ago. Keeping spent tokens for a while preserves
 * refresh-token reuse detection; after the retention period a replayed
 * token is simply unknown.
 */
export class AuthCleanupService {
  private readonly retentionMs: number;
  private readonly batchSize: number;

  constructor(
    private readonly repository: AuthCleanupRepository,
    private readonly logger: Logger,
    config: AuthCleanupConfig,
  ) {
    this.retentionMs = config.retentionDays * DAY_MS;
    this.batchSize = config.batchSize ?? DEFAULT_BATCH_SIZE;

    if (
      !Number.isInteger(config.retentionDays) ||
      config.retentionDays < 1 ||
      !Number.isInteger(this.batchSize) ||
      this.batchSize < 1
    ) {
      throw new Error("Invalid auth cleanup configuration");
    }
  }

  public async run(now: Date = new Date()): Promise<AuthCleanupResult> {
    const cutoff = new Date(now.getTime() - this.retentionMs);

    // Sessions first: their tokens disappear with them (cascade), which
    // leaves less work for the token pass.
    const sessions = await this.deleteInBatches((limit) =>
      this.repository.deleteStaleSessions(cutoff, limit),
    );
    const refreshTokens = await this.deleteInBatches((limit) =>
      this.repository.deleteStaleRefreshTokens(cutoff, limit),
    );
    const passwordResetTokens = await this.deleteInBatches((limit) =>
      this.repository.deleteStalePasswordResetTokens(cutoff, limit),
    );

    const emailVerificationTokens = await this.deleteInBatches((limit) =>
      this.repository.deleteStaleEmailVerificationTokens(cutoff, limit),
    );

    if (
      sessions > 0 ||
      refreshTokens > 0 ||
      passwordResetTokens > 0 ||
      emailVerificationTokens > 0
    ) {
      this.logger.info(
        {
          sessions,
          refreshTokens,
          passwordResetTokens,
          emailVerificationTokens,
          cutoff: cutoff.toISOString(),
        },
        "Auth cleanup removed stale rows",
      );
    }

    return {
      sessions,
      refreshTokens,
      passwordResetTokens,
      emailVerificationTokens,
    };
  }

  /** Repeats until a batch comes back smaller than the batch size. */
  private async deleteInBatches(
    deleteBatch: (limit: number) => Promise<number>,
  ): Promise<number> {
    let total = 0;
    for (;;) {
      const deleted = await deleteBatch(this.batchSize);
      total += deleted;
      if (deleted < this.batchSize) return total;
    }
  }
}
