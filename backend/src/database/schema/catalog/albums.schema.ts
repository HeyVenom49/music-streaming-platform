import {
  date,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { artists } from "./artists.schema.js";

export const albumTypeEnum = pgEnum("album_type", [
  "album",
  "single",
  "ep",
  "compilation",
]);

export const albums = pgTable(
  "albums",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    title: varchar("title", { length: 200 }).notNull(),

    description: text("description"),

    coverImageUrl: text("cover_image_url"),

    albumType: albumTypeEnum("album_type").notNull().default("album"),

    primaryArtistId: uuid("primary_artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "restrict" }),

    releaseDate: date("release_date", { mode: "string" }),

    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),

    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("albums_primary_artist_id_idx").on(table.primaryArtistId),
  ],
);

export type Album = typeof albums.$inferSelect;
export type NewAlbum = typeof albums.$inferInsert;
