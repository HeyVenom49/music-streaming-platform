import { and, eq, isNull, gt } from "drizzle-orm";

import type { Database, DbClient } from "../../../config/database.js";
import { emailVerificationTokens } from "../../../database/schema/index.js";
import type {
  EmailVerificationRepository,
  EmailVerificationTokenRecord,
  NewEmailVerificationTokenRecord,
} from "../types/auth.types.js";

const columns = {
  id: emailVerificationTokens.id,
  userId: emailVerificationTokens.userId,
  tokenHash: emailVerificationTokens.tokenHash,
  createdAt: emailVerificationTokens.createdAt,
  expiresAt: emailVerificationTokens.expiresAt,
  usedAt: emailVerificationTokens.usedAt,
};

export class DrizzleEmailVerificationRepository implements EmailVerificationRepository {
  constructor(private readonly db: Database) {}

  public async create(
    input: NewEmailVerificationTokenRecord,
    tx: DbClient = this.db,
  ): Promise<EmailVerificationTokenRecord> {
    const [row] = await tx
      .insert(emailVerificationTokens)
      .values(input)
      .returning(columns);

    if (!row) {
      throw new Error("Email verification token insert returned no row");
    }
    return row;
  }

  public async consume(
    tokenHash: string,
    now: Date,
    tx: DbClient = this.db,
  ): Promise<string | null> {
    const [row] = await tx
      .update(emailVerificationTokens)
      .set({ usedAt: now })
      .where(
        and(
          eq(emailVerificationTokens.tokenHash, tokenHash),
          isNull(emailVerificationTokens.usedAt),
          gt(emailVerificationTokens.expiresAt, now),
        ),
      )
      .returning({ userId: emailVerificationTokens.userId });

    return row?.userId ?? null;
  }

  public async invalidateAllForUser(
    userId: string,
    at: Date,
    tx: DbClient = this.db,
  ): Promise<void> {
    await tx
      .update(emailVerificationTokens)
      .set({ usedAt: at })
      .where(
        and(
          eq(emailVerificationTokens.userId, userId),
          isNull(emailVerificationTokens.usedAt),
        ),
      );
  }
}
