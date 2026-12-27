/** Public artist. Timestamps stay in the database */
export interface ArtistView {
  id: string;
  name: string;
  bio: string | null;
  imageUrl: string | null;
}

/**
 * Public album. Artists and albums have no publish flag, so a row is
 * visible whenever it exists.
 */
export interface AlbumView {
  id: string;
  title: string;
  description: string | null;
  coverImageUrl: string | null;
  albumType: "album" | "single" | "ep" | "compilation";
  /** `YYYY-MM-DD`, matching the date column. */
  releaseDate: string | null;
  primaryArtist: { id: string; name: string };
}

export interface TrackArtistView {
  id: string;
  name: string;
  role: "primary" | "featured";
}

export interface TrackGenreView {
  id: string;
  name: string;
  slug: string;
}

/**
 * Public track. `status` is omitted: a track in a response is published.
 * Audio files are a later system and are never included.
 */
export interface TrackView {
  id: string;
  title: string;
  durationMs: number;
  discNumber: number;
  /** Null when the column is null. */
  trackNumber: number | null;
  isExplicit: boolean;
  /** Null when the track is not on an album. */
  album: { id: string; title: string } | null;
  artists: TrackArtistView[];
  genres: TrackGenreView[];
}

/** Album detail adds its published tracks. Drafts on the album stay hidden. */
export interface AlbumDetailView extends AlbumView {
  tracks: TrackView[];
}

export interface GenreView {
  id: string;
  name: string;
  slug: string;
  description: string | null;
}

/**
 * One list page. `hasMore` is true when another matching row exists.
 * The extra row is fetched, then dropped, so the query needs no count.
 */
export interface Page<T> {
  items: T[];
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface ArtistListQuery {
  limit: number;
  offset: number;
}

export interface AlbumListQuery extends ArtistListQuery {
  /** Limits albums to this primary artist. Featured appearances are excluded. */
  artistId?: string;
}

export interface TrackListQuery extends ArtistListQuery {
  albumId?: string;
  /** Matches either a primary or a featured credit. */
  artistId?: string;
  genre?: string;
}

/**
 * Persistence contract for catalog reads. The service depends on this
 * interface, not on Drizzle.
 *
 * List methods return up to `limit + 1` rows, already sorted, so the
 * service can set `hasMore` without a second query. Track lists and
 * `findPublishedTrackById` return published tracks only.
 */
export interface CatalogRepository {
  listArtists(query: ArtistListQuery): Promise<ArtistView[]>;
  findArtistById(id: string): Promise<ArtistView | null>;
  listAlbums(query: AlbumListQuery): Promise<AlbumView[]>;
  findAlbumById(id: string): Promise<AlbumView | null>;
  /** Published tracks only, in disc, track, title, then id order. */
  listPublishedAlbumTracks(albumId: string): Promise<TrackView[]>;
  listPublishedTracks(query: TrackListQuery): Promise<TrackView[]>;
  findPublishedTrackById(id: string): Promise<TrackView | null>;
  listGenres(): Promise<GenreView[]>;
  findGenreBySlug(slug: string): Promise<GenreView | null>;
}
