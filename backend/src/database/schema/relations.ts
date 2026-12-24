import { relations } from "drizzle-orm";
import { users } from "./auth/users.schema.js";
import { userSessions } from "./auth/user-sessions.schema.js";
import { refreshTokens } from "./auth/refresh-tokens.schema.js";
import { artists } from "./catalog/artists.schema.js";
import { albums } from "./catalog/albums.schema.js";
import { trackArtists } from "./catalog/track-artists.schema.js";
import { tracks } from "./catalog/tracks.schema.js";
import { trackGenres } from "./catalog/track-genres.schema.js";
import { audioAssets } from "./audio/audio-assets.schema.js";
import { genres } from "./catalog/genres.schema.js";
import { audioVariants } from "./audio/audio-variants.schema.js";

// Authentication relationships

export const usersRelations = relations(users, ({ many }) => ({
  sessions: many(userSessions),
}));

export const userSessionsRelations = relations(
  userSessions,
  ({ one, many }) => ({
    user: one(users, {
      fields: [userSessions.userId],
      references: [users.id],
    }),
    refreshTokens: many(refreshTokens),
  }),
);

export const refreshTokensRelations = relations(
  refreshTokens,
  ({ one, many }) => ({
    session: one(userSessions, {
      fields: [refreshTokens.sessionId],
      references: [userSessions.id],
    }),
    replacedBy: one(refreshTokens, {
      fields: [refreshTokens.replacedByTokenId],
      references: [refreshTokens.id],
      relationName: "tokenRotation",
    }),
    previousToken: many(refreshTokens, {
      relationName: "tokenRotation",
    }),
  }),
);

// Music catalog relationships

export const artistsRelations = relations(artists, ({ many }) => ({
  primaryArtist: many(albums),
  trackCredits: many(trackArtists),
}));

export const albumsRelations = relations(albums, ({ one, many }) => ({
  primaryArtist: one(artists, {
    fields: [albums.primaryArtistId],
    references: [artists.id],
  }),
  tracks: many(tracks),
}));

export const trackRelations = relations(tracks, ({ one, many }) => ({
  album: one(albums, {
    fields: [tracks.albumId],
    references: [albums.id],
  }),
  artists: many(trackArtists),
  genres: many(trackGenres),
  audioAssets: many(audioAssets),
}));

export const genresRelations = relations(genres, ({ many }) => ({
  tracks: many(trackGenres),
}));

export const trackArtistsRelations = relations(trackArtists, ({ one }) => ({
  track: one(tracks, {
    fields: [trackArtists.trackId],
    references: [tracks.id],
  }),
  artist: one(artists, {
    fields: [trackArtists.artistId],
    references: [artists.id],
  }),
}));

export const trackGenresRelations = relations(trackGenres, ({ one }) => ({
  track: one(tracks, {
    fields: [trackGenres.trackId],
    references: [tracks.id],
  }),
  genre: one(genres, {
    fields: [trackGenres.genreId],
    references: [genres.id],
  }),
}));

// Audio relationships

export const audioAssetsRelations = relations(audioAssets, ({ one, many }) => ({
  track: one(tracks, {
    fields: [audioAssets.trackId],
    references: [tracks.id],
  }),
  variants: many(audioVariants),
}));

export const audioVariantsRelations = relations(audioVariants, ({ one }) => ({
  audioAsset: one(audioAssets, {
    fields: [audioVariants.audioAssetId],
    references: [audioAssets.id],
  }),
}));
