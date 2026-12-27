import type { RequestHandler } from "express";

import type { CatalogAdminService } from "../services/catalog-admin.service.js";
import type {
  AdminTrackListQueryInput,
  CreateAlbumBody,
  CreateArtistBody,
  CreateGenreBody,
  CreateTrackBody,
  UpdateAlbumBody,
  UpdateArtistBody,
  UpdateGenreBody,
  UpdateTrackBody,
  UpdateTrackStatusBody,
} from "../validators/catalog-admin.validation.js";

/**
 * HTTP adapter for CatalogAdminService. Auth, role checks, and request
 * validation run on the routes; Express 5 forwards rejected promises to the
 * error handler.
 */
export class CatalogAdminController {
  constructor(private readonly catalogAdmin: CatalogAdminService) {}

  public readonly createArtist: RequestHandler = async (req, res) => {
    const artist = await this.catalogAdmin.createArtist(
      req.body as CreateArtistBody,
    );
    res.status(201).json({ success: true, data: artist });
  };

  public readonly updateArtist: RequestHandler = async (req, res) => {
    const artist = await this.catalogAdmin.updateArtist(
      String(req.params.id),
      req.body as UpdateArtistBody,
    );
    res.status(200).json({ success: true, data: artist });
  };

  public readonly deleteArtist: RequestHandler = async (req, res) => {
    await this.catalogAdmin.deleteArtist(String(req.params.id));
    res.status(204).send();
  };

  public readonly createAlbum: RequestHandler = async (req, res) => {
    const album = await this.catalogAdmin.createAlbum(
      req.body as CreateAlbumBody,
    );
    res.status(201).json({ success: true, data: album });
  };

  public readonly updateAlbum: RequestHandler = async (req, res) => {
    const album = await this.catalogAdmin.updateAlbum(
      String(req.params.id),
      req.body as UpdateAlbumBody,
    );
    res.status(200).json({ success: true, data: album });
  };

  public readonly deleteAlbum: RequestHandler = async (req, res) => {
    await this.catalogAdmin.deleteAlbum(String(req.params.id));
    res.status(204).send();
  };

  public readonly listTracks: RequestHandler = async (_req, res) => {
    const query = res.locals.query as AdminTrackListQueryInput;
    const page = await this.catalogAdmin.listTracks(query);
    res.status(200).json({ success: true, data: page });
  };

  public readonly getTrack: RequestHandler = async (req, res) => {
    const track = await this.catalogAdmin.getTrack(String(req.params.id));
    res.status(200).json({ success: true, data: track });
  };

  public readonly createTrack: RequestHandler = async (req, res) => {
    const track = await this.catalogAdmin.createTrack(
      req.body as CreateTrackBody,
    );
    res.status(201).json({ success: true, data: track });
  };

  public readonly updateTrack: RequestHandler = async (req, res) => {
    const track = await this.catalogAdmin.updateTrack(
      String(req.params.id),
      req.body as UpdateTrackBody,
    );
    res.status(200).json({ success: true, data: track });
  };

  public readonly updateTrackStatus: RequestHandler = async (req, res) => {
    const body = req.body as UpdateTrackStatusBody;
    const track = await this.catalogAdmin.updateTrackStatus(
      String(req.params.id),
      body.status,
    );
    res.status(200).json({ success: true, data: track });
  };

  public readonly deleteTrack: RequestHandler = async (req, res) => {
    await this.catalogAdmin.deleteTrack(String(req.params.id));
    res.status(204).send();
  };

  public readonly createGenre: RequestHandler = async (req, res) => {
    const genre = await this.catalogAdmin.createGenre(
      req.body as CreateGenreBody,
    );
    res.status(201).json({ success: true, data: genre });
  };

  public readonly updateGenre: RequestHandler = async (req, res) => {
    const genre = await this.catalogAdmin.updateGenre(
      String(req.params.id),
      req.body as UpdateGenreBody,
    );
    res.status(200).json({ success: true, data: genre });
  };

  public readonly deleteGenre: RequestHandler = async (req, res) => {
    await this.catalogAdmin.deleteGenre(String(req.params.id));
    res.status(204).send();
  };
}
