import {
  AlbumNotFoundError,
  ArtistNotFoundError,
  GenreNotFoundError,
  TrackNotFoundError,
} from "../errors/catalog.errors.js";
import type {
  AlbumDetailView,
  AlbumListQuery,
  AlbumView,
  ArtistListQuery,
  ArtistView,
  CatalogRepository,
  GenreView,
  Page,
  TrackListQuery,
  TrackView,
} from "../types/catalog.types.js";

/**
 * Public catalog reads. Owns the visibility and pagination rules so routes
 * and repositories stay thin.
 */
export class CatalogService {
  constructor(private readonly repository: CatalogRepository) {}

  public async listArtists(query: ArtistListQuery): Promise<Page<ArtistView>> {
    const rows = await this.repository.listArtists(query);
    return this.toPage(rows, query.limit, query.offset);
  }

  public async getArtist(id: string): Promise<ArtistView> {
    const artist = await this.repository.findArtistById(id);
    if (!artist) {
      throw new ArtistNotFoundError();
    }
    return artist;
  }

  public async listAlbums(query: AlbumListQuery): Promise<Page<AlbumView>> {
    const rows = await this.repository.listAlbums(query);
    return this.toPage(rows, query.limit, query.offset);
  }

  public async getAlbum(id: string): Promise<AlbumDetailView> {
    const album = await this.repository.findAlbumById(id);
    if (!album) {
      throw new AlbumNotFoundError();
    }

    // Draft and other unpublished tracks stay hidden on the album response.
    const tracks = await this.repository.listPublishedAlbumTracks(album.id);
    return { ...album, tracks };
  }

  public async listTracks(query: TrackListQuery): Promise<Page<TrackView>> {
    const rows = await this.repository.listPublishedTracks(query);
    return this.toPage(rows, query.limit, query.offset);
  }

  public async getTrack(id: string): Promise<TrackView> {
    // Unpublished tracks come back null from the repository and throw the
    // exact same 404 as a missing id.
    const track = await this.repository.findPublishedTrackById(id);
    if (!track) {
      throw new TrackNotFoundError();
    }
    return track;
  }

  public async listGenres(): Promise<GenreView[]> {
    return this.repository.listGenres();
  }

  public async getGenre(slug: string): Promise<GenreView> {
    const genre = await this.repository.findGenreBySlug(slug);
    if (!genre) {
      throw new GenreNotFoundError();
    }
    return genre;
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
