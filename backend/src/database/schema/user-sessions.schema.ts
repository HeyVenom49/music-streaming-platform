import { index, pgTable, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { users } from "./users.schema.js";

export const userSessions = pgTable(
  "user_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),

    deviceName: varchar("device_name", { length: 150 }),

    userAgent: varchar("user_agent", { length: 500 }),

    ipAddress: varchar("ip_address", { length: 45 }),

    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),

    lastActiveAt: timestamp("last_active_at", {
      withTimezone: true,
      mode: "date",
    })
      .defaultNow()
      .notNull(),

    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),

    absoluteExpiresAt: timestamp("absolute_expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),

    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    index("user_session_user_id_idx").on(table.userId),
    index("user_session_expires_at_idx").on(table.expiresAt),
  ],
);

export type UserSession = typeof userSessions.$inferSelect;

export type NewUserSession = typeof userSessions.$inferInsert;
