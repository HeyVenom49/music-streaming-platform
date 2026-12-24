import { and, eq, isNull } from "drizzle-orm";

import type { Database, DbClient } from "../../../config/database.js";
import { passwordResetTokens } from "../../../database/schema/index.js";
import type {
  NewPasswordResetTokenRecord,
  PasswordResetRepository,
  PasswordResetTokenRecord,
} from "../types/auth.types.js";

const columns = {
  id: passwordResetTokens.id,
  userId: passwordResetTokens.userId,
  tokenHash: passwordResetTokens.tokenHash,
  createdAt: passwordResetTokens.createdAt,
  expiresAt: passwordResetTokens.expiresAt,
  usedAt: passwordResetTokens.usedAt,
};

export class DrizzlePasswordResetRepository implements PasswordResetRepository {
  constructor(private readonly db: Database) {}

  public async create(
    input: NewPasswordResetTokenRecord,
    tx: DbClient = this.db,
  ): Promise<PasswordResetTokenRecord> {
    const [row] = await tx
      .insert(passwordResetTokens)
      .values(input)
      .returning(columns);

    return row!;
  }

  public async findByHash(
    tokenHash: string,
    tx: DbClient = this.db,
  ): Promise<PasswordResetTokenRecord | null> {
    const [row] = await tx
      .select(columns)
      .from(passwordResetTokens)
      .where(eq(passwordResetTokens.tokenHash, tokenHash))
      .limit(1);

    return row ?? null;
  }

  public async findByHashForUpdate(
    tokenHash: string,
    tx: DbClient,
  ): Promise<PasswordResetTokenRecord | null> {
    const [row] = await tx
      .select(columns)
      .from(passwordResetTokens)
      .where(eq(passwordResetTokens.tokenHash, tokenHash))
      .limit(1)
      .for("update");

    return row ?? null;
  }

  public async markUsed(
    id: string,
    usedAt: Date,
    tx: DbClient = this.db,
  ): Promise<boolean> {
    const updated = await tx
      .update(passwordResetTokens)
      .set({ usedAt })
      .where(
        and(eq(passwordResetTokens.id, id), isNull(passwordResetTokens.usedAt)),
      )
      .returning({ id: passwordResetTokens.id });
    return updated.length === 1;
  }

  public async invalidateAllForUser(
    userId: string,
    at: Date,
    tx: DbClient = this.db,
  ): Promise<void> {
    await tx
      .update(passwordResetTokens)
      .set({ usedAt: at })
      .where(
        and(
          eq(passwordResetTokens.userId, userId),
          isNull(passwordResetTokens.usedAt),
        ),
      );
  }
}
