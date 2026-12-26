import { and, asc, eq, inArray, sql } from "drizzle-orm";

import type { Database } from "../../../config/database.js";
import {
  albums,
  artists,
  genres,
  trackArtists,
  trackGenres,
  tracks,
} from "../../../database/schema/index.js";
import type {
  AlbumListQuery,
  AlbumView,
  ArtistListQuery,
  ArtistView,
  CatalogRepository,
  GenreView,
  TrackArtistView,
  TrackGenreView,
  TrackListQuery,
  TrackView,
} from "../types/catalog.types.js";

/** Columns exposed for artists; timestamps stay internal. */
const artistColumns = {
  id: artists.id,
  name: artists.name,
  bio: artists.bio,
  imageUrl: artists.imageUrl,
};

/** Columns exposed for albums, joined with their primary artist. */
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

/** Columns exposed for tracks; `status` and timestamps stay internal. */
const trackBaseColumns = {
  id: tracks.id,
  title: tracks.title,
  durationMs: tracks.durationMs,
  discNumber: tracks.discNumber,
  trackNumber: tracks.trackNumber,
  isExplicit: tracks.isExplicit,
  albumId: albums.id,
  albumTitle: albums.title,
};

const genreColumns = {
  id: genres.id,
  name: genres.name,
  slug: genres.slug,
  description: genres.description,
};

interface AlbumRow {
  id: string;
  title: string;
  description: string | null;
  coverImageUrl: string | null;
  albumType: AlbumView["albumType"];
  releaseDate: string | null;
  primaryArtistId: string;
  primaryArtistName: string;
}

interface TrackBaseRow {
  id: string;
  title: string;
  durationMs: number;
  discNumber: number;
  trackNumber: number | null;
  isExplicit: boolean;
  albumId: string | null;
  albumTitle: string | null;
}

const isPublished = eq(tracks.status, "published");

export class DrizzleCatalogRepository implements CatalogRepository {
  constructor(private readonly db: Database) {}

  public async listArtists(query: ArtistListQuery): Promise<ArtistView[]> {
    // Ask for `limit + 1` rows so the service can set `hasMore` without a count.
    return this.db
      .select(artistColumns)
      .from(artists)
      .orderBy(asc(artists.name), asc(artists.id))
      .limit(query.limit + 1)
      .offset(query.offset);
  }

  public async findArtistById(id: string): Promise<ArtistView | null> {
    const [artist] = await this.db
      .select(artistColumns)
      .from(artists)
      .where(eq(artists.id, id))
      .limit(1);

    return artist ?? null;
  }

  public async listAlbums(query: AlbumListQuery): Promise<AlbumView[]> {
    const base = this.db
      .select(albumColumns)
      .from(albums)
      .innerJoin(artists, eq(albums.primaryArtistId, artists.id));

    const rows = await (
      query.artistId
        ? base.where(eq(albums.primaryArtistId, query.artistId))
        : base
    )
      .orderBy(asc(albums.title), asc(albums.id))
      .limit(query.limit + 1)
      .offset(query.offset);

    return rows.map((row) => this.mapAlbum(row));
  }

  public async findAlbumById(id: string): Promise<AlbumView | null> {
    const [row] = await this.db
      .select(albumColumns)
      .from(albums)
      .innerJoin(artists, eq(albums.primaryArtistId, artists.id))
      .where(eq(albums.id, id))
      .limit(1);

    return row ? this.mapAlbum(row) : null;
  }

  public async listPublishedAlbumTracks(albumId: string): Promise<TrackView[]> {
    const rows = await this.db
      .select(trackBaseColumns)
      .from(tracks)
      .leftJoin(albums, eq(tracks.albumId, albums.id))
      .where(and(eq(tracks.albumId, albumId), isPublished))
      .orderBy(
        asc(tracks.discNumber),
        sql`${tracks.trackNumber} asc nulls last`,
        asc(tracks.title),
        asc(tracks.id),
      );

    return this.hydrateTracks(rows);
  }

  public async listPublishedTracks(
    query: TrackListQuery,
  ): Promise<TrackView[]> {
    const base = this.db
      .select(trackBaseColumns)
      .from(tracks)
      .leftJoin(albums, eq(tracks.albumId, albums.id));

    let rows: TrackBaseRow[];
    if (query.artistId) {
      // `(track_id, artist_id)` is the primary key, so this join never duplicates rows.
      rows = await base
        .innerJoin(trackArtists, eq(trackArtists.trackId, tracks.id))
        .where(and(isPublished, eq(trackArtists.artistId, query.artistId)))
        .orderBy(asc(tracks.title), asc(tracks.id))
        .limit(query.limit + 1)
        .offset(query.offset);
    } else if (query.genre) {
      // `(track_id, genre_id)` is unique and `genres.slug` is unique, so no duplicates.
      rows = await base
        .innerJoin(trackGenres, eq(trackGenres.trackId, tracks.id))
        .innerJoin(genres, eq(genres.id, trackGenres.genreId))
        .where(and(isPublished, eq(genres.slug, query.genre)))
        .orderBy(asc(tracks.title), asc(tracks.id))
        .limit(query.limit + 1)
        .offset(query.offset);
    } else {
      rows = await base
        .where(
          query.albumId
            ? and(isPublished, eq(tracks.albumId, query.albumId))
            : isPublished,
        )
        .orderBy(asc(tracks.title), asc(tracks.id))
        .limit(query.limit + 1)
        .offset(query.offset);
    }

    return this.hydrateTracks(rows);
  }

  public async findPublishedTrackById(id: string): Promise<TrackView | null> {
    const rows = await this.db
      .select(trackBaseColumns)
      .from(tracks)
      .leftJoin(albums, eq(tracks.albumId, albums.id))
      .where(and(eq(tracks.id, id), isPublished))
      .limit(1);

    if (rows.length === 0) {
      return null;
    }

    const [track] = await this.hydrateTracks(rows);
    return track;
  }

  public async listGenres(): Promise<GenreView[]> {
    return this.db
      .select(genreColumns)
      .from(genres)
      .orderBy(asc(genres.name), asc(genres.id));
  }

  public async findGenreBySlug(slug: string): Promise<GenreView | null> {
    const [genre] = await this.db
      .select(genreColumns)
      .from(genres)
      .where(eq(genres.slug, slug))
      .limit(1);

    return genre ?? null;
  }

  private mapAlbum(row: AlbumRow): AlbumView {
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

  /**
   * Loads artists and genres in two separate queries instead of joining both
   * onto `tracks`, avoiding a Cartesian product on tracks with multiple credits.
   */
  private async hydrateTracks(rows: TrackBaseRow[]): Promise<TrackView[]> {
    if (rows.length === 0) {
      return [];
    }

    const trackIds = rows.map((row) => row.id);

    const [artistRows, genreRows] = await Promise.all([
      this.db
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
      this.db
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
      album:
        row.albumId !== null && row.albumTitle !== null
          ? { id: row.albumId, title: row.albumTitle }
          : null,
      artists: artistsByTrack.get(row.id) ?? [],
      genres: genresByTrack.get(row.id) ?? [],
    }));
  }
}
