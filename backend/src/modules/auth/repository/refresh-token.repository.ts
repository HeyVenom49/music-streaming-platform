import { and, eq, inArray, isNull } from "drizzle-orm";

import type { Database, DbClient } from "../../../config/database.js";
import { refreshTokens, userSessions } from "../../../database/schema/index.js";
import type {
  AuthRefreshToken,
  NewRefreshTokenRecord,
  RefreshTokenRepository,
} from "../types/auth.types.js";

export class DrizzleRefreshTokenRepository implements RefreshTokenRepository {
  constructor(private readonly db: Database) {}

  public async create(
    input: NewRefreshTokenRecord,
    tx: DbClient = this.db,
  ): Promise<AuthRefreshToken> {
    const [token] = await tx.insert(refreshTokens).values(input).returning();

    if (!token) {
      throw new Error("Refresh token insert returned no row");
    }

    return token;
  }

  public async findByHash(
    tokenHash: string,
    tx: DbClient = this.db,
  ): Promise<AuthRefreshToken | null> {
    const [token] = await tx
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, tokenHash))
      .limit(1);

    return token ?? null;
  }

  // No default for `tx`: a row lock outside a transaction is released at once.
  public async findByHashForUpdate(
    tokenHash: string,
    tx: DbClient,
  ): Promise<AuthRefreshToken | null> {
    const [token] = await tx
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, tokenHash))
      .limit(1)
      .for("update");

    return token ?? null;
  }

  public async markUsed(
    tokenId: string,
    replacedByTokenId: string,
    usedAt: Date,
    tx: DbClient = this.db,
  ): Promise<boolean> {
    const updated = await tx
      .update(refreshTokens)
      .set({ usedAt, replacedByTokenId })
      .where(
        and(
          eq(refreshTokens.id, tokenId),
          isNull(refreshTokens.usedAt),
          isNull(refreshTokens.revokedAt),
        ),
      )
      .returning({ id: refreshTokens.id });

    return updated.length > 0;
  }

  public async revokeFamily(
    tokenFamilyId: string,
    revokedAt: Date,
    tx: DbClient = this.db,
  ): Promise<void> {
    await tx
      .update(refreshTokens)
      .set({ revokedAt })
      .where(
        and(
          eq(refreshTokens.tokenFamilyId, tokenFamilyId),
          isNull(refreshTokens.revokedAt),
        ),
      );
  }

  public async revokeBySessionId(
    sessionId: string,
    revokedAt: Date,
    tx: DbClient = this.db,
  ): Promise<void> {
    await tx
      .update(refreshTokens)
      .set({ revokedAt })
      .where(
        and(
          eq(refreshTokens.sessionId, sessionId),
          isNull(refreshTokens.revokedAt),
        ),
      );
  }

  public async revokeAllByUserId(
    userId: string,
    revokedAt: Date,
    tx: DbClient = this.db,
  ): Promise<void> {
    // refresh_tokens has no user column; reach the user through sessions.
    const userSessionIds = tx
      .select({ id: userSessions.id })
      .from(userSessions)
      .where(eq(userSessions.userId, userId));

    await tx
      .update(refreshTokens)
      .set({ revokedAt })
      .where(
        and(
          inArray(refreshTokens.sessionId, userSessionIds),
          isNull(refreshTokens.revokedAt),
        ),
      );
  }
}
