import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";

import type { Database, DbClient } from "../../../config/database.js";
import {
  albums,
  artists,
  audioAssets,
  genres,
  trackArtists,
  trackGenres,
  tracks,
} from "../../../database/schema/index.js";
import {
  AlbumNotFoundError,
  ArtistNotFoundError,
  CatalogConflictError,
  GenreNotFoundError,
} from "../errors/catalog.errors.js";
import type {
  AdminTrackListQuery,
  AdminTrackView,
  CatalogAdminRepository,
  CreateAlbumInput,
  CreateArtistInput,
  CreateGenreInput,
  CreateTrackInput,
  TrackStatus,
  UpdateAlbumInput,
  UpdateArtistInput,
  UpdateGenreInput,
  UpdateTrackInput,
} from "../types/catalog-admin.types.js";
import type {
  AlbumView,
  ArtistView,
  GenreView,
  TrackArtistView,
  TrackGenreView,
} from "../types/catalog.types.js";

/** PostgreSQL SQLSTATE codes translated into domain errors. */
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";

const artistColumns = {
  id: artists.id,
  name: artists.name,
  bio: artists.bio,
  imageUrl: artists.imageUrl,
};

const albumColumns = {
  id: albums.id,
  title: albums.title,
  description: albums.description,
  coverImageUrl: albums.coverImageUrl,
  albumType: albums.albumType,
  releaseDate: albums.releaseDate,
  primaryArtistId: artists.id,
  primaryArtistName: artists.name,
};

const adminTrackBaseColumns = {
  id: tracks.id,
  title: tracks.title,
  durationMs: tracks.durationMs,
  discNumber: tracks.discNumber,
  trackNumber: tracks.trackNumber,
  isExplicit: tracks.isExplicit,
  status: tracks.status,
  albumId: albums.id,
  albumTitle: albums.title,
};

const genreColumns = {
  id: genres.id,
  name: genres.name,
  slug: genres.slug,
  description: genres.description,
};

interface AdminTrackBaseRow {
  id: string;
  title: string;
  durationMs: number;
  discNumber: number;
  trackNumber: number | null;
  isExplicit: boolean;
  status: TrackStatus;
  albumId: string | null;
  albumTitle: string | null;
}

interface PostgresError {
  code: string;
  constraint?: string;
}

export class DrizzleCatalogAdminRepository implements CatalogAdminRepository {
  constructor(private readonly db: Database) {}

  public async createArtist(input: CreateArtistInput): Promise<ArtistView> {
    const [artist] = await this.db
      .insert(artists)
      .values({
        name: input.name,
        bio: input.bio ?? null,
        imageUrl: input.imageUrl ?? null,
      })
      .returning(artistColumns);

    return artist;
  }

  public async updateArtist(
    id: string,
    input: UpdateArtistInput,
  ): Promise<ArtistView | null> {
    const values: Partial<typeof artists.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (input.name !== undefined) values.name = input.name;
    if (input.bio !== undefined) values.bio = input.bio;
    if (input.imageUrl !== undefined) values.imageUrl = input.imageUrl;

    const [artist] = await this.db
      .update(artists)
      .set(values)
      .where(eq(artists.id, id))
      .returning(artistColumns);

    return artist ?? null;
  }

  public async deleteArtist(id: string): Promise<boolean> {
    try {
      const [deleted] = await this.db
        .delete(artists)
        .where(eq(artists.id, id))
        .returning({ id: artists.id });
      return Boolean(deleted);
    } catch (error) {
      throw this.mapDeleteError(error);
    }
  }

  public async createAlbum(input: CreateAlbumInput): Promise<AlbumView> {
    try {
      const [inserted] = await this.db
        .insert(albums)
        .values({
          title: input.title,
          description: input.description ?? null,
          coverImageUrl: input.coverImageUrl ?? null,
          albumType: input.albumType,
          primaryArtistId: input.primaryArtistId,
          releaseDate: input.releaseDate ?? null,
        })
        .returning({ id: albums.id });

      const album = await this.findAlbumById(inserted.id);
      if (!album) {
        throw new AlbumNotFoundError();
      }
      return album;
    } catch (error) {
      throw this.mapWriteError(error);
    }
  }

  public async updateAlbum(
    id: string,
    input: UpdateAlbumInput,
  ): Promise<AlbumView | null> {
    const values: Partial<typeof albums.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (input.title !== undefined) values.title = input.title;
    if (input.description !== undefined) values.description = input.description;
    if (input.coverImageUrl !== undefined) {
      values.coverImageUrl = input.coverImageUrl;
    }
    if (input.albumType !== undefined) values.albumType = input.albumType;
    if (input.primaryArtistId !== undefined) {
      values.primaryArtistId = input.primaryArtistId;
    }
    if (input.releaseDate !== undefined) values.releaseDate = input.releaseDate;

    try {
      const [updated] = await this.db
        .update(albums)
        .set(values)
        .where(eq(albums.id, id))
        .returning({ id: albums.id });

      if (!updated) return null;
      return this.findAlbumById(updated.id);
    } catch (error) {
      throw this.mapWriteError(error);
    }
  }

  public async deleteAlbum(id: string): Promise<boolean> {
    try {
      const [deleted] = await this.db
        .delete(albums)
        .where(eq(albums.id, id))
        .returning({ id: albums.id });

      return Boolean(deleted);
    } catch (error) {
      throw this.mapDeleteError(error);
    }
  }

  public async listTracks(
    query: AdminTrackListQuery,
  ): Promise<AdminTrackView[]> {
    const base = this.db
      .select(adminTrackBaseColumns)
      .from(tracks)
      .leftJoin(albums, eq(tracks.albumId, albums.id));

    const conditions: SQL[] = [];
    if (query.status) {
      conditions.push(eq(tracks.status, query.status));
    }

    let rows: AdminTrackBaseRow[];
    if (query.artistId) {
      conditions.push(eq(trackArtists.artistId, query.artistId));
      rows = await base
        .innerJoin(trackArtists, eq(trackArtists.trackId, tracks.id))
        .where(and(...conditions))
        .orderBy(asc(tracks.title), asc(tracks.id))
        .limit(query.limit + 1)
        .offset(query.offset);
    } else if (query.genre) {
      conditions.push(eq(genres.slug, query.genre));
      rows = await base
        .innerJoin(trackGenres, eq(trackGenres.trackId, tracks.id))
        .innerJoin(genres, eq(genres.id, trackGenres.genreId))
        .where(and(...conditions))
        .orderBy(asc(tracks.title), asc(tracks.id))
        .limit(query.limit + 1)
        .offset(query.offset);
    } else {
      if (query.albumId) {
        conditions.push(eq(tracks.albumId, query.albumId));
      }
      rows = await base
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(asc(tracks.title), asc(tracks.id))
        .limit(query.limit + 1)
        .offset(query.offset);
    }

    return this.hydrateTracks(rows, this.db);
  }

  public async findTrackById(
    id: string,
    tx: DbClient = this.db,
  ): Promise<AdminTrackView | null> {
    const rows = await tx
      .select(adminTrackBaseColumns)
      .from(tracks)
      .leftJoin(albums, eq(tracks.albumId, albums.id))
      .where(eq(tracks.id, id))
      .limit(1);

    if (rows.length === 0) return null;

    const [track] = await this.hydrateTracks(rows, tx);
    return track;
  }

  public async createTrack(input: CreateTrackInput): Promise<AdminTrackView> {
    try {
      // Track row + artist/genre links succeed or roll back together.
      return await this.db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(tracks)
          .values({
            title: input.title,
            durationMs: input.durationMs,
            albumId: input.albumId,
            discNumber: input.discNumber,
            trackNumber: input.trackNumber,
            isExplicit: input.isExplicit,
            status: "draft",
          })
          .returning({ id: tracks.id });

        if (input.artists.length > 0) {
          await tx.insert(trackArtists).values(
            input.artists.map((credit) => ({
              trackId: inserted.id,
              artistId: credit.artistId,
              role: credit.role,
            })),
          );
        }

        if (input.genres.length > 0) {
          await tx.insert(trackGenres).values(
            input.genres.map((genreId) => ({
              trackId: inserted.id,
              genreId,
            })),
          );
        }

        const track = await this.findTrackById(inserted.id, tx);
        if (!track) {
          throw new Error("Inserted track could not be reloaded");
        }
        return track;
      });
    } catch (error) {
      throw this.mapWriteError(error);
    }
  }

  public async updateTrack(
    id: string,
    input: UpdateTrackInput,
  ): Promise<AdminTrackView | null> {
    const values: Partial<typeof tracks.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (input.title !== undefined) values.title = input.title;
    if (input.durationMs !== undefined) values.durationMs = input.durationMs;
    if (input.albumId !== undefined) values.albumId = input.albumId;
    if (input.discNumber !== undefined) values.discNumber = input.discNumber;
    if (input.trackNumber !== undefined) values.trackNumber = input.trackNumber;
    if (input.isExplicit !== undefined) values.isExplicit = input.isExplicit;

    try {
      return await this.db.transaction(async (tx) => {
        const [updated] = await tx
          .update(tracks)
          .set(values)
          .where(eq(tracks.id, id))
          .returning({ id: tracks.id });

        if (!updated) return null;

        if (input.artists !== undefined) {
          await tx.delete(trackArtists).where(eq(trackArtists.trackId, id));
          if (input.artists.length > 0) {
            await tx.insert(trackArtists).values(
              input.artists.map((credit) => ({
                trackId: id,
                artistId: credit.artistId,
                role: credit.role,
              })),
            );
          }
        }

        if (input.genres !== undefined) {
          await tx.delete(trackGenres).where(eq(trackGenres.trackId, id));
          if (input.genres.length > 0) {
            await tx.insert(trackGenres).values(
              input.genres.map((genreId) => ({
                trackId: id,
                genreId,
              })),
            );
          }
        }

        return this.findTrackById(id, tx);
      });
    } catch (error) {
      throw this.mapWriteError(error);
    }
  }

  public async updateTrackStatus(
    id: string,
    status: TrackStatus,
  ): Promise<AdminTrackView | null> {
    return this.db.transaction(async (tx) => {
      const [track] = await tx
        .select({ id: tracks.id, status: tracks.status })
        .from(tracks)
        .where(eq(tracks.id, id))
        .for("update");

      if (!track) return null;

      if (status === "published" && track.status !== "published") {
        const [ready] = await tx
          .select({ id: audioAssets.id })
          .from(audioAssets)
          .where(
            and(
              eq(audioAssets.trackId, id),
              eq(audioAssets.isActive, true),
              eq(audioAssets.status, "ready"),
            ),
          )
          .limit(1);

        if (!ready) {
          throw new CatalogConflictError("Track has no ready audio asset");
        }
      }

      await tx
        .update(tracks)
        .set({ status, updatedAt: new Date() })
        .where(eq(tracks.id, id));

      return this.findTrackById(id, tx);
    });
  }

  public async deleteTrack(id: string): Promise<boolean> {
    try {
      const [deleted] = await this.db
        .delete(tracks)
        .where(eq(tracks.id, id))
        .returning({ id: tracks.id });

      return Boolean(deleted);
    } catch (error) {
      throw this.mapDeleteError(error);
    }
  }

  public async createGenre(input: CreateGenreInput): Promise<GenreView> {
    try {
      const [genre] = await this.db
        .insert(genres)
        .values({
          name: input.name,
          slug: input.slug,
          description: input.description ?? null,
        })
        .returning(genreColumns);

      return genre;
    } catch (error) {
      throw this.mapWriteError(error);
    }
  }

  public async updateGenre(
    id: string,
    input: UpdateGenreInput,
  ): Promise<GenreView | null> {
    const values: Partial<typeof genres.$inferInsert> = {};
    if (input.name !== undefined) values.name = input.name;
    if (input.slug !== undefined) values.slug = input.slug;
    if (input.description !== undefined) values.description = input.description;

    try {
      const [genre] = await this.db
        .update(genres)
        .set(values)
        .where(eq(genres.id, id))
        .returning(genreColumns);

      return genre ?? null;
    } catch (error) {
      throw this.mapWriteError(error);
    }
  }

  public async deleteGenre(id: string): Promise<boolean> {
    const [deleted] = await this.db
      .delete(genres)
      .where(eq(genres.id, id))
      .returning({ id: genres.id });

    return Boolean(deleted);
  }

  private async findAlbumById(id: string): Promise<AlbumView | null> {
    const [row] = await this.db
      .select(albumColumns)
      .from(albums)
      .innerJoin(artists, eq(albums.primaryArtistId, artists.id))
      .where(eq(albums.id, id))
      .limit(1);

    if (!row) return null;

    return {
      id: row.id,
      title: row.title,
      description: row.description,
      coverImageUrl: row.coverImageUrl,
      albumType: row.albumType,
      releaseDate: row.releaseDate,
      primaryArtist: {
        id: row.primaryArtistId,
        name: row.primaryArtistName,
      },
    };
  }

  private async hydrateTracks(
    rows: AdminTrackBaseRow[],
    tx: DbClient,
  ): Promise<AdminTrackView[]> {
    if (rows.length === 0) return [];

    const trackIds = rows.map((row) => row.id);

    const [artistRows, genreRows] = await Promise.all([
      tx
        .select({
          trackId: trackArtists.trackId,
          id: artists.id,
          name: artists.name,
          role: trackArtists.role,
        })
        .from(trackArtists)
        .innerJoin(artists, eq(trackArtists.artistId, artists.id))
        .where(inArray(trackArtists.trackId, trackIds))
        .orderBy(
          sql`case when ${trackArtists.role} = 'primary' then 0 else 1 end asc`,
          asc(artists.name),
          asc(artists.id),
        ),

      tx
        .select({
          trackId: trackGenres.trackId,
          id: genres.id,
          name: genres.name,
          slug: genres.slug,
        })
        .from(trackGenres)
        .innerJoin(genres, eq(trackGenres.genreId, genres.id))
        .where(inArray(trackGenres.trackId, trackIds))
        .orderBy(asc(genres.name), asc(genres.id)),
    ]);

    const artistsByTrack = new Map<string, TrackArtistView[]>();
    for (const row of artistRows) {
      const list = artistsByTrack.get(row.trackId) ?? [];
      list.push({ id: row.id, name: row.name, role: row.role });
      artistsByTrack.set(row.trackId, list);
    }

    const genresByTrack = new Map<string, TrackGenreView[]>();
    for (const row of genreRows) {
      const list = genresByTrack.get(row.trackId) ?? [];
      list.push({ id: row.id, name: row.name, slug: row.slug });
      genresByTrack.set(row.trackId, list);
    }

    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      durationMs: row.durationMs,
      discNumber: row.discNumber,
      trackNumber: row.trackNumber,
      isExplicit: row.isExplicit,
      status: row.status,
      album:
        row.albumId !== null && row.albumTitle !== null
          ? { id: row.albumId, title: row.albumTitle }
          : null,
      artists: artistsByTrack.get(row.id) ?? [],
      genres: genresByTrack.get(row.id) ?? [],
    }));
  }

  private mapWriteError(error: unknown): unknown {
    const pgError = this.findPostgresError(error);
    if (!pgError) return error;

    if (pgError.code === UNIQUE_VIOLATION) {
      switch (pgError.constraint) {
        case "genres_slug_unique":
          return new CatalogConflictError("Genre slug already exists");
        case "tracks_album_disc_track_unique":
          return new CatalogConflictError(
            "Track number already taken on this album and disc",
          );
        default:
          return error;
      }
    }

    if (pgError.code === FOREIGN_KEY_VIOLATION) {
      switch (pgError.constraint) {
        case "albums_primary_artist_id_artists_id_fk":
        case "track_artists_artist_id_artists_id_fk":
          return new ArtistNotFoundError();
        case "tracks_album_id_albums_id_fk":
          return new AlbumNotFoundError();
        case "track_genres_genre_id_genres_id_fk":
          return new GenreNotFoundError();
        default:
          return error;
      }
    }

    return error;
  }

  private mapDeleteError(error: unknown): unknown {
    const pgError = this.findPostgresError(error);
    if (pgError?.code !== FOREIGN_KEY_VIOLATION) return error;

    switch (pgError.constraint) {
      case "albums_primary_artist_id_artists_id_fk":
      case "track_artists_artist_id_artists_id_fk":
        return new CatalogConflictError(
          "Artist cannot be deleted while referenced by albums or tracks",
        );
      case "tracks_album_id_albums_id_fk":
        return new CatalogConflictError(
          "Album cannot be deleted while it still has tracks",
        );
      case "audio_assets_track_id_tracks_id_fk":
        return new CatalogConflictError(
          "Track cannot be deleted while it still has audio assets",
        );
      default:
        return error;
    }
  }

  /** Drizzle wraps driver errors; the original `pg` error is on `cause`. */
  private findPostgresError(error: unknown): PostgresError | null {
    if (this.isPostgresError(error)) return error;

    if (
      typeof error === "object" &&
      error !== null &&
      "cause" in error &&
      this.isPostgresError(error.cause)
    ) {
      return error.cause;
    }
    return null;
  }

  private isPostgresError(error: unknown): error is PostgresError {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string"
    );
  }
}
