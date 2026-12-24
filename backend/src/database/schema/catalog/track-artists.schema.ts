import { sql } from "drizzle-orm";
import {
  index,
  pgEnum,
  pgTable,
  primaryKey,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { tracks } from "./tracks.schema.js";
import { artists } from "./artists.schema.js";

export const trackArtistsRoleEnum = pgEnum("track_artist_role", [
  "primary",
  "featured",
]);

export const trackArtists = pgTable(
  "track_artists",
  {
    trackId: uuid("track_id")
      .notNull()
      .references(() => tracks.id, { onDelete: "cascade" }),

    artistId: uuid("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "restrict" }),

    role: trackArtistsRoleEnum("role").notNull().default("primary"),
  },
  (table) => [
    primaryKey({
      columns: [table.trackId, table.artistId],
    }),

    index("track_artists_artist_id_idx").on(table.artistId),

    uniqueIndex("track_artists_one_primary_per_track")
      .on(table.trackId)
      .where(sql`${table.role} = 'primary'`),
  ],
);
