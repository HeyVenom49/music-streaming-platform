import { Router } from "express";

import type { Authenticate } from "../../../middleware/authenticate.js";
import type { RateLimitGuard } from "../../../middleware/rate-limit.js";
import type { RequireRole } from "../../../middleware/require-role.js";
import type { ValidateRequest } from "../../../middleware/validate-request.js";
import type { CatalogAdminController } from "../controllers/catalog-admin.controller.js";
import {
  adminTrackListQuerySchema,
  createArtistSchema,
  createGenreSchema,
  createAlbumSchema,
  createTrackSchema,
  updateAlbumSchema,
  updateArtistSchema,
  updateGenreSchema,
  updateTrackSchema,
  updateTrackStatusSchema,
} from "../validators/catalog-admin.validation.js";
import { idParamsSchema } from "../validators/catalog.validation.js";

/**
 * Mounted at `/api/v1/admin`. Every route requires a valid session, a live
 * `admin` role check, and a per-admin rate-limit token before validation runs.
 */
export class CatalogAdminRoutes {
  public readonly router: Router;

  constructor(
    controller: CatalogAdminController,
    authenticate: Authenticate,
    requireRole: RequireRole,
    validate: ValidateRequest,
    rateLimit: RateLimitGuard,
  ) {
    const router = Router();
    // Run role check before rateLimit so listener 403s do not spend quota.
    const adminGuard = [
      authenticate.handle,
      requireRole.allow("admin"),
      rateLimit.handle,
    ];

    router.post(
      "/artists",
      ...adminGuard,
      validate.body(createArtistSchema),
      controller.createArtist,
    );
    router.patch(
      "/artists/:id",
      ...adminGuard,
      validate.params(idParamsSchema),
      validate.body(updateArtistSchema),
      controller.updateArtist,
    );
    router.delete(
      "/artists/:id",
      ...adminGuard,
      validate.params(idParamsSchema),
      controller.deleteArtist,
    );

    router.post(
      "/albums",
      ...adminGuard,
      validate.body(createAlbumSchema),
      controller.createAlbum,
    );
    router.patch(
      "/albums/:id",
      ...adminGuard,
      validate.params(idParamsSchema),
      validate.body(updateAlbumSchema),
      controller.updateAlbum,
    );
    router.delete(
      "/albums/:id",
      ...adminGuard,
      validate.params(idParamsSchema),
      controller.deleteAlbum,
    );

    router.get(
      "/tracks",
      ...adminGuard,
      validate.query(adminTrackListQuerySchema),
      controller.listTracks,
    );
    router.get(
      "/tracks/:id",
      ...adminGuard,
      validate.params(idParamsSchema),
      controller.getTrack,
    );
    router.post(
      "/tracks",
      ...adminGuard,
      validate.body(createTrackSchema),
      controller.createTrack,
    );
    router.patch(
      "/tracks/:id",
      ...adminGuard,
      validate.params(idParamsSchema),
      validate.body(updateTrackSchema),
      controller.updateTrack,
    );
    router.patch(
      "/tracks/:id/status",
      ...adminGuard,
      validate.params(idParamsSchema),
      validate.body(updateTrackStatusSchema),
      controller.updateTrackStatus,
    );
    router.delete(
      "/tracks/:id",
      ...adminGuard,
      validate.params(idParamsSchema),
      controller.deleteTrack,
    );

    router.post(
      "/genres",
      ...adminGuard,
      validate.body(createGenreSchema),
      controller.createGenre,
    );
    router.patch(
      "/genres/:id",
      ...adminGuard,
      validate.params(idParamsSchema),
      validate.body(updateGenreSchema),
      controller.updateGenre,
    );
    router.delete(
      "/genres/:id",
      ...adminGuard,
      validate.params(idParamsSchema),
      controller.deleteGenre,
    );

    this.router = router;
  }
}
