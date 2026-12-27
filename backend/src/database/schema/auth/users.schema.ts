import { sql } from "drizzle-orm";
import {
    pgEnum,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

/**
 * Two-role model: new accounts always start as `listener`; `admin` manages
 * catalog writes and publishing.
 */
export const userRoleEnum = pgEnum("user_role", ["listener", "admin"]);

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    email: varchar("email", { length: 255 }).notNull(),

    username: varchar("username", { length: 30 }).notNull(),

    displayName: varchar("display_name", { length: 100 }).notNull(),

    passwordHash: varchar("password_hash", { length: 255 }).notNull(),

    role: userRoleEnum("role").notNull().default("listener"),

    /** Null until the user proves they own the inbox. */
    emailVerifiedAt: timestamp("email_verified_at", {
      withTimezone: true,
      mode: "date"
    }),

    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),

    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("users_email_unique").on(sql`lower(${table.email})`),

    uniqueIndex("users_username_unique").on(sql`lower(${table.username})`),
  ],
);

export type User = typeof users.$inferSelect;

export type NewUser = typeof users.$inferInsert;
