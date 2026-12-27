import { and, eq, isNull, sql } from "drizzle-orm";

import type { Database, DbClient } from "../../../config/database.js";
import { users } from "../../../database/schema/index.js";
import { EmailTakenError, UsernameTakenError } from "../errors/auth.errors.js";
import type {
  AuthenticatedUser,
  AuthRepository,
  CreateUserInput,
  UserWithPassword,
} from "../types/auth.types.js";

/** PostgreSQL error code for a unique-constraint violation. */
const UNIQUE_VIOLATION = "23505";

/** Columns safe to return to callers (everything except the password hash). */
const publicUserColumns = {
  id: users.id,
  email: users.email,
  username: users.username,
  displayName: users.displayName,
  role: users.role,
  emailVerified: sql<boolean>`${users.emailVerifiedAt} is not null`,
};

interface PostgresError {
  code: string;
  constraint?: string;
}

export class DrizzleAuthRepository implements AuthRepository {
  constructor(private readonly db: Database) {}
  /** Case-insensitive; matches the `lower(email)` unique index.  */
  public async findByEmail(
    email: string,
    tx: DbClient = this.db,
  ): Promise<UserWithPassword | null> {
    const [user] = await tx
      .select({
        ...publicUserColumns,
        passwordHash: users.passwordHash,
      })
      .from(users)
      .where(sql`lower(${users.email}) = lower(${email})`)
      .limit(1);

    return user ?? null;
  }

  public async findById(
    userId: string,
    tx: DbClient = this.db,
  ): Promise<AuthenticatedUser | null> {
    const [user] = await tx
      .select(publicUserColumns)
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    return user ?? null;
  }

  /**
   * Relies on the unique indexes rather than a "check, then insert" query,
   * which would race under concurrent sign-ups.
   */
  public async createUser(
    input: CreateUserInput,
    tx: DbClient = this.db,
  ): Promise<AuthenticatedUser> {
    try {
      const [user] = await tx
        .insert(users)
        .values(input)
        .returning(publicUserColumns);

      if (!user) {
        throw new Error("User insert returned no row");
      }

      return user;
    } catch (error) {
      throw this.mapUniqueViolation(error);
    }
  }

  public async updatePasswordHash(
    userId: string,
    passwordHash: string,
    tx: DbClient = this.db,
  ): Promise<void> {
    await tx.update(users).set({ passwordHash }).where(eq(users.id, userId));
  }

  public async lockPasswordHash(
    userId: string,
    tx: DbClient,
  ): Promise<string | null> {
    const [row] = await tx
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
      .for("update");

    return row?.passwordHash ?? null;
  }

  public async replacePasswordHash(
    userId: string,
    expectedHash: string,
    newHash: string,
    tx: DbClient = this.db,
  ): Promise<boolean> {
    const updated = await tx
      .update(users)
      .set({ passwordHash: newHash })
      .where(and(eq(users.id, userId), eq(users.passwordHash, expectedHash)))
      .returning({ id: users.id });

    return updated.length === 1;
  }

  public async markEmailVerified(
    userId: string,
    at: Date,
    tx: DbClient = this.db,
  ): Promise<boolean> {
    const updated = await tx
      .update(users)
      .set({ emailVerifiedAt: at })
      .where(and(eq(users.id, userId), isNull(users.emailVerifiedAt)))
      .returning({ id: users.id });

    return updated.length === 1;
  }

  /** Turns a unique-constraint violation into a typed, client-friendly error.  */
  private mapUniqueViolation(error: unknown): unknown {
    const pgError = this.findPostgresError(error);
    if (pgError?.code !== UNIQUE_VIOLATION) return error;

    switch (pgError.constraint) {
      case "users_email_unique":
        return new EmailTakenError();
      case "users_username_unique":
        return new UsernameTakenError();
      default:
        return error;
    }
  }

  /** Drizzle wraps driver errors; the original `pg` error is on `cause`. */
  private findPostgresError(error: unknown): PostgresError | null {
    if (this.isPostgresError(error)) return error;

    if (
      typeof error === "object" &&
      error !== null &&
      "cause" in error &&
      this.isPostgresError(error.cause)
    ) {
      return error.cause;
    }
    return null;
  }

  private isPostgresError(error: unknown): error is PostgresError {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string"
    );
  }
}
