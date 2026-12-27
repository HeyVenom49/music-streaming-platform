import type { DbClient } from "../../../config/database.js";
import type {
  AlbumView,
  ArtistView,
  GenreView,
  TrackListQuery,
  TrackView,
} from "./catalog.types.js";

export type TrackStatus = "draft" | "processing" | "published" | "unavailable";

/** Admin view of a track: includes `status` and covers unpublished rows. */
export interface AdminTrackView extends TrackView {
  status: TrackStatus;
}

export interface AdminTrackListQuery extends TrackListQuery {
  status?: TrackStatus;
}

export interface TrackArtistCreditInput {
  artistId: string;
  role: "primary" | "featured";
}

export interface CreateArtistInput {
  name: string;
  bio?: string | null;
  imageUrl?: string | null;
}

export interface UpdateArtistInput {
  name?: string;
  bio?: string | null;
  imageUrl?: string | null;
}

export interface CreateAlbumInput {
  title: string;
  description?: string | null;
  coverImageUrl?: string | null;
  albumType: AlbumView["albumType"];
  primaryArtistId: string;
  releaseDate?: string | null;
}

export interface UpdateAlbumInput {
  title?: string;
  description?: string | null;
  coverImageUrl?: string | null;
  albumType?: AlbumView["albumType"];
  primaryArtistId?: string;
  releaseDate?: string | null;
}

export interface CreateTrackInput {
  title: string;
  durationMs: number;
  albumId: string | null;
  discNumber: number;
  trackNumber: number | null;
  isExplicit: boolean;
  artists: TrackArtistCreditInput[];
  genres: string[];
}

export interface UpdateTrackInput {
  title?: string;
  durationMs?: number;
  albumId?: string | null;
  discNumber?: number;
  trackNumber?: number | null;
  isExplicit?: boolean;
  /** When provided, replaces the track's full credit list atomically. */
  artists?: TrackArtistCreditInput[];
  /** When provided, replaces the track's full genre list atomically. */
  genres?: string[];
}

export interface CreateGenreInput {
  name: string;
  slug: string;
  description?: string | null;
}

export interface UpdateGenreInput {
  name?: string;
  slug?: string;
  description?: string | null;
}

/**
 * Persistence contract for admin catalog mutations and unpublished track reads.
 *
 * `update*` returns `null` when the target id does not exist; `delete*`
 * returns `false`. Constraint violations (missing FKs, duplicate slugs or
 * track positions, restrict deletes) throw catalog domain errors.
 */
export interface CatalogAdminRepository {
  createArtist(input: CreateArtistInput): Promise<ArtistView>;
  updateArtist(
    id: string,
    input: UpdateArtistInput,
  ): Promise<ArtistView | null>;
  deleteArtist(id: string): Promise<boolean>;

  createAlbum(input: CreateAlbumInput): Promise<AlbumView>;
  updateAlbum(id: string, input: UpdateAlbumInput): Promise<AlbumView | null>;
  deleteAlbum(id: string): Promise<boolean>;

  /** Returns up to `query.limit + 1` rows across all statuses. */
  listTracks(query: AdminTrackListQuery): Promise<AdminTrackView[]>;
  findTrackById(id: string, tx?: DbClient): Promise<AdminTrackView | null>;
  createTrack(input: CreateTrackInput): Promise<AdminTrackView>;
  updateTrack(
    id: string,
    input: UpdateTrackInput,
  ): Promise<AdminTrackView | null>;
  updateTrackStatus(
    id: string,
    status: TrackStatus,
  ): Promise<AdminTrackView | null>;
  deleteTrack(id: string): Promise<boolean>;

  createGenre(input: CreateGenreInput): Promise<GenreView>;
  updateGenre(id: string, input: UpdateGenreInput): Promise<GenreView | null>;
  deleteGenre(id: string): Promise<boolean>;
}
