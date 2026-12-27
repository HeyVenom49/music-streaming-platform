import {
  AlbumNotFoundError,
  ArtistNotFoundError,
  CatalogConflictError,
  GenreNotFoundError,
  TrackNotFoundError,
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
  Page,
} from "../types/catalog.types.js";

/**
 * Valid non-identical track status transitions. `processing` represents an
 * active ingestion pipeline run, so already-published or unavailable tracks
 * must move back to `draft` before re-entering `processing`.
 */
const ALLOWED_STATUS_TRANSITIONS: Record<TrackStatus, readonly TrackStatus[]> =
  {
    draft: ["processing", "published", "unavailable"],
    processing: ["published", "draft", "unavailable"],
    published: ["unavailable", "draft"],
    unavailable: ["draft", "published"],
  };

/**
 * Admin catalog writes and unpublished track visibility. Enforces typed
 * not-found errors, status transition rules, and lookahead pagination.
 */
export class CatalogAdminService {
  constructor(private readonly repository: CatalogAdminRepository) {}

  public async createArtist(input: CreateArtistInput): Promise<ArtistView> {
    return this.repository.createArtist(input);
  }

  public async updateArtist(
    id: string,
    input: UpdateArtistInput,
  ): Promise<ArtistView> {
    const artist = await this.repository.updateArtist(id, input);
    if (!artist) {
      throw new ArtistNotFoundError();
    }
    return artist;
  }

  public async deleteArtist(id: string): Promise<void> {
    const deleted = await this.repository.deleteArtist(id);
    if (!deleted) {
      throw new ArtistNotFoundError();
    }
  }

  public async createAlbum(input: CreateAlbumInput): Promise<AlbumView> {
    return this.repository.createAlbum(input);
  }

  public async updateAlbum(
    id: string,
    input: UpdateAlbumInput,
  ): Promise<AlbumView> {
    const album = await this.repository.updateAlbum(id, input);
    if (!album) {
      throw new AlbumNotFoundError();
    }
    return album;
  }

  public async deleteAlbum(id: string): Promise<void> {
    const deleted = await this.repository.deleteAlbum(id);
    if (!deleted) {
      throw new AlbumNotFoundError();
    }
  }

  public async listTracks(
    query: AdminTrackListQuery,
  ): Promise<Page<AdminTrackView>> {
    const rows = await this.repository.listTracks(query);
    return this.toPage(rows, query.limit, query.offset);
  }

  public async getTrack(id: string): Promise<AdminTrackView> {
    const track = await this.repository.findTrackById(id);
    if (!track) {
      throw new TrackNotFoundError();
    }
    return track;
  }

  public async createTrack(input: CreateTrackInput): Promise<AdminTrackView> {
    return this.repository.createTrack(input);
  }

  public async updateTrack(
    id: string,
    input: UpdateTrackInput,
  ): Promise<AdminTrackView> {
    const track = await this.repository.updateTrack(id, input);
    if (!track) {
      throw new TrackNotFoundError();
    }
    return track;
  }

  public async updateTrackStatus(
    id: string,
    nextStatus: TrackStatus,
  ): Promise<AdminTrackView> {
    const current = await this.repository.findTrackById(id);
    if (!current) {
      throw new TrackNotFoundError();
    }

    // Setting a track to its current status is an idempotent no-op.
    if (current.status === nextStatus) {
      return current;
    }

    if (!ALLOWED_STATUS_TRANSITIONS[current.status].includes(nextStatus)) {
      throw new CatalogConflictError(
        `Cannot transition track status from ${current.status} to ${nextStatus}`,
      );
    }

    const updated = await this.repository.updateTrackStatus(id, nextStatus);
    if (!updated) {
      throw new TrackNotFoundError();
    }
    return updated;
  }

  public async deleteTrack(id: string): Promise<void> {
    const deleted = await this.repository.deleteTrack(id);
    if (!deleted) {
      throw new TrackNotFoundError();
    }
  }

  public async createGenre(input: CreateGenreInput): Promise<GenreView> {
    return this.repository.createGenre(input);
  }

  public async updateGenre(
    id: string,
    input: UpdateGenreInput,
  ): Promise<GenreView> {
    const genre = await this.repository.updateGenre(id, input);
    if (!genre) {
      throw new GenreNotFoundError();
    }
    return genre;
  }

  public async deleteGenre(id: string): Promise<void> {
    const deleted = await this.repository.deleteGenre(id);
    if (!deleted) {
      throw new GenreNotFoundError();
    }
  }

  /**
   * Repositories fetch `limit + 1` rows; a row beyond `limit` means another
   * page exists and is dropped before returning.
   */
  private toPage<T>(rows: T[], limit: number, offset: number): Page<T> {
    const hasMore = rows.length > limit;
    return {
      items: hasMore ? rows.slice(0, limit) : rows,
      limit,
      offset,
      hasMore,
    };
  }
}
