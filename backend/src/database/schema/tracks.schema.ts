import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { albums } from "./albums.schema.js";
import { sql } from "drizzle-orm";

export const trackStatusEnum = pgEnum("track_status", [
  "draft",
  "processing",
  "published",
  "unavailable",
]);

export const tracks = pgTable(
  "tracks",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    albumId: uuid("album_id").references(() => albums.id, {
      onDelete: "restrict",
    }),

    title: varchar("title", { length: 200 }).notNull(),

    durationMs: integer("duration_ms").notNull(),

    trackNumber: integer("track_number"),

    discNumber: integer("disc_number").notNull().default(1),

    isExplicit: boolean("is_explicit").notNull().default(false),

    status: trackStatusEnum("status").notNull().default("draft"),

    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),

    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("tracks_album_id_idx").on(table.albumId),

    index("tracks_status_idx").on(table.status),

    index("tracks_title_idx").on(table.title),

    uniqueIndex("tracks_album_disc_track_unique")
      .on(table.albumId, table.discNumber, table.trackNumber)
      .where(
        sql`${table.albumId} IS NOT NULL AND ${table.trackNumber} IS NOT NULL`,
      ),

    check("tracks_duration_positive", sql`${table.durationMs} > 0`),

    check("tracks_disc_number_positive", sql`${table.discNumber} > 0`),

    check(
      "tracks_track_number_positive",
      sql`${table.trackNumber} IS NULL OR ${table.trackNumber} > 0`,
    ),
  ],
);

export type Track = typeof tracks.$inferSelect;
export type NewTrack = typeof tracks.$inferInsert;
