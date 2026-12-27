import { Router } from "express";

import type { RateLimitGuard } from "../../../middleware/rate-limit.js";
import type { ValidateRequest } from "../../../middleware/validate-request.js";
import type { CatalogController } from "../controllers/catalog.controller.js";
import {
  albumListQuerySchema,
  artistListQuerySchema,
  genreSlugParamsSchema,
  idParamsSchema,
  trackListQuerySchema,
} from "../validators/catalog.validation.js";

/**
 * Mounted at `/api/v1`. All routes are public read-only endpoints.
 *
 * The rate limiter is attached per route rather than via `router.use(...)`
 * so unknown `/api/v1/*` paths fall through to the 404 handler without
 * consuming catalog quota or interfering with other `/api/v1` modules.
 */
export class CatalogRoutes {
  public readonly router: Router;

  constructor(
    controller: CatalogController,
    validate: ValidateRequest,
    rateLimit: RateLimitGuard,
  ) {
    const router = Router();
    const limit = rateLimit.handle;

    router.get(
      "/artists",
      limit,
      validate.query(artistListQuerySchema),
      controller.listArtists,
    );
    router.get(
      "/artists/:id",
      limit,
      validate.params(idParamsSchema),
      controller.getArtist,
    );

    router.get(
      "/albums",
      limit,
      validate.query(albumListQuerySchema),
      controller.listAlbums,
    );
    router.get(
      "/albums/:id",
      limit,
      validate.params(idParamsSchema),
      controller.getAlbum,
    );

    router.get(
      "/tracks",
      limit,
      validate.query(trackListQuerySchema),
      controller.listTracks,
    );
    router.get(
      "/tracks/:id",
      limit,
      validate.params(idParamsSchema),
      controller.getTrack,
    );

    router.get("/genres", limit, controller.listGenres);
    router.get(
      "/genres/:slug",
      limit,
      validate.params(genreSlugParamsSchema),
      controller.getGenre,
    );

    this.router = router;
  }
}
