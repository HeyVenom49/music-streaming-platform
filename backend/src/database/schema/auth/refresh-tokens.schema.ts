import {
  type AnyPgColumn,
  index,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { userSessions } from "./user-sessions.schema.js";

export const refreshTokens = pgTable(
  "refresh_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    sessionId: uuid("session_id")
      .notNull()
      .references(() => userSessions.id, { onDelete: "cascade" }),

    tokenHash: varchar("token_hash", { length: 255 }).notNull(),

    tokenFamilyId: uuid("token_family_id").notNull(),

    replacedByTokenId: uuid("replaced_by_token_id").references(
      (): AnyPgColumn => refreshTokens.id,
      { onDelete: "set null" },
    ),

    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),

    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),

    usedAt: timestamp("used_at", { withTimezone: true, mode: "date" }),

    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("refresh_tokens_token_hash_unique").on(table.tokenHash),
    index("refresh_tokens_session_id_idx").on(table.sessionId),

    index("refresh_tokens_family_id_idx").on(table.tokenFamilyId),

    index("refresh_tokens_expires_at_idx").on(table.expiresAt),
  ],
);

export type RefreshToken = typeof refreshTokens.$inferSelect;

export type NewRefreshToken = typeof refreshTokens.$inferInsert;
