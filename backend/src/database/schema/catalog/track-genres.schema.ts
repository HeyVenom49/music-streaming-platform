import { index, pgTable, primaryKey, uuid } from "drizzle-orm/pg-core";
import { tracks } from "./tracks.schema.js";
import { genres } from "./genres.schema.js";

export const trackGenres = pgTable(
  "track_genres",
  {
    trackId: uuid("track_id")
      .notNull()
      .references(() => tracks.id, { onDelete: "cascade" }),

    genreId: uuid("genre_id")
      .notNull()
      .references(() => genres.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({
      columns: [table.trackId, table.genreId],
    }),

    index("track_genres_genre_id_idx").on(table.genreId),
  ],
);
