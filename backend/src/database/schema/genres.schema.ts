import {
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const genres = pgTable(
  "genres",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    name: varchar("name", { length: 100 }).notNull(),

    slug: varchar("slug", { length: 120 }).notNull(),

    description: text("description"),

    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [uniqueIndex("genres_slug_unique").on(table.slug)],
);

export type Genre = typeof genres.$inferSelect;
export type NewGenre = typeof genres.$inferInsert;
