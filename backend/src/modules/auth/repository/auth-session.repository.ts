import { and, count, desc, eq, gt, isNull, type SQL, sql } from "drizzle-orm";

import type { Database, DbClient } from "../../../config/database.js";
import { userSessions } from "../../../database/schema/index.js";
import type {
  AuthSession,
  AuthSessionRepository,
  NewSessionRecord,
} from "../types/auth.types.js";

export class DrizzleAuthSessionRepository implements AuthSessionRepository {
  constructor(private readonly db: Database) {}

  /**
   * Transaction-scoped advisory lock keyed by user. Released automatically on
   * commit or rollback; only blocks other session creations for the same user.
   */
  public async lockUser(userId: string, tx: DbClient): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
  }

  public async create(
    input: NewSessionRecord,
    tx: DbClient = this.db,
  ): Promise<AuthSession> {
    const [session] = await tx.insert(userSessions).values(input).returning();

    if (!session) {
      throw new Error("Session insert returned no row");
    }
    return session;
  }

  public async findById(
    sessionId: string,
    tx: DbClient = this.db,
  ): Promise<AuthSession | null> {
    const [session] = await tx
      .select()
      .from(userSessions)
      .where(eq(userSessions.id, sessionId))
      .limit(1);

    return session ?? null;
  }

  public async findActiveByUserId(
    userId: string,
    now: Date,
    tx: DbClient = this.db,
  ): Promise<AuthSession[]> {
    return tx
      .select()
      .from(userSessions)
      .where(and(eq(userSessions.userId, userId), this.isActive(now)))
      .orderBy(desc(userSessions.lastActiveAt));
  }

  public async countActiveByUserId(
    userId: string,
    now: Date,
    tx: DbClient = this.db,
  ): Promise<number> {
    const [row] = await tx
      .select({ total: count() })
      .from(userSessions)
      .where(and(eq(userSessions.userId, userId), this.isActive(now)));

    return row?.total ?? 0;
  }

  public async touch(
    sessionId: string,
    lastActiveAt: Date,
    expiresAt: Date,
    tx: DbClient = this.db,
  ): Promise<void> {
    await tx
      .update(userSessions)
      .set({ lastActiveAt, expiresAt })
      .where(
        and(eq(userSessions.id, sessionId), isNull(userSessions.revokedAt)),
      );
  }

  public async revoke(
    sessionId: string,
    revokedAt: Date,
    tx: DbClient = this.db,
  ): Promise<void> {
    await tx
      .update(userSessions)
      .set({ revokedAt })
      .where(
        and(eq(userSessions.id, sessionId), isNull(userSessions.revokedAt)),
      );
  }

  public async revokeAllByUserId(
    userId: string,
    revokedAt: Date,
    tx: DbClient = this.db,
  ): Promise<void> {
    await tx
      .update(userSessions)
      .set({ revokedAt })
      .where(
        and(eq(userSessions.userId, userId), isNull(userSessions.revokedAt)),
      );
  }

  /** Not revoked, and neither deadline has passed. */
  private isActive(now: Date): SQL | undefined {
    return and(
      isNull(userSessions.revokedAt),
      gt(userSessions.expiresAt, now),
      gt(userSessions.absoluteExpiresAt, now),
    );
  }
}
