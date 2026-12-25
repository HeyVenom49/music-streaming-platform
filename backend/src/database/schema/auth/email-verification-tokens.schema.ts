import { index, pgTable, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";

import { users } from "./users.schema.js";

/** One-time email verification tokens. Only the SHA-256 hash is stored. */
export const emailVerificationTokens = pgTable(
    "email_verification_tokens",
    {
        id: uuid("id").defaultRandom().primaryKey(),

        userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),

        tokenHash: varchar("token_hash", {length: 64}).notNull(),

        createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),

        expiresAt: timestamp("expires_at", {
            withTimezone: true,
            mode: "date",
        }).notNull(),

        /** Set when redeemed or replaced by a newer link. */
        usedAt: timestamp("used_at", {withTimezone: true, mode: "date"}),
    },
    (table) => [
        uniqueIndex("email_verification_tokens_token_hash_unique").on(table.tokenHash),
        index("email_verification_tokens_user_id_idx").on(table.userId),
        index("email_verification_tokens_expires_at_idx").on(table.expiresAt),
    ]
);

export type EmailVerificationTokenType = typeof emailVerificationTokens.$inferSelect;
export type NewEmailVerificationTokenType = typeof emailVerificationTokens.$inferInsert;
