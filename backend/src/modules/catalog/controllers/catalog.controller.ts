import type { RequestHandler, Response } from "express";

import type { CatalogService } from "../services/catalog.service.js";
import type {
  AlbumListQueryInput,
  ArtistListQueryInput,
  TrackListQueryInput,
} from "../validators/catalog.validation.js";

/** Public catalog reads may be cached briefly by browsers and CDNs. */
const CATALOG_CACHE_CONTROL = "public, max-age=60";

/**
 * HTTP adapter for CatalogService. Params and queries are already validated
 * by the routes, and Express 5 forwards rejected promises to the error handler.
 */
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  public readonly listArtists: RequestHandler = async (_req, res) => {
    const query = res.locals.query as ArtistListQueryInput;
    const page = await this.catalog.listArtists(query);
    this.send(res, page);
  };

  public readonly getArtist: RequestHandler = async (req, res) => {
    const artist = await this.catalog.getArtist(String(req.params.id));
    this.send(res, artist);
  };

  public readonly listAlbums: RequestHandler = async (_req, res) => {
    const query = res.locals.query as AlbumListQueryInput;
    const page = await this.catalog.listAlbums(query);
    this.send(res, page);
  };

  public readonly getAlbum: RequestHandler = async (req, res) => {
    const album = await this.catalog.getAlbum(String(req.params.id));
    this.send(res, album);
  };

  public readonly listTracks: RequestHandler = async (_req, res) => {
    const query = res.locals.query as TrackListQueryInput;
    const page = await this.catalog.listTracks(query);
    this.send(res, page);
  };

  public readonly getTrack: RequestHandler = async (req, res) => {
    const track = await this.catalog.getTrack(String(req.params.id));
    this.send(res, track);
  };

  public readonly listGenres: RequestHandler = async (_req, res) => {
    const genres = await this.catalog.listGenres();
    this.send(res, genres);
  };

  public readonly getGenre: RequestHandler = async (req, res) => {
    const genre = await this.catalog.getGenre(String(req.params.slug));
    this.send(res, genre);
  };

  private send(res: Response, data: unknown): void {
    res.set("Cache-Control", CATALOG_CACHE_CONTROL);
    res.status(200).json({ success: true, data });
  }
}
