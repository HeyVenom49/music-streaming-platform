import { randomUUID } from "node:crypto";

import { type RequestHandler, Router } from "express";
import multer from "multer";

import type { Authenticate } from "../../../middleware/authenticate.js";
import type { RateLimitGuard } from "../../../middleware/rate-limit.js";
import type { RequireRole } from "../../../middleware/require-role.js";
import type { ValidateRequest } from "../../../middleware/validate-request.js";
import type { AudioAdminController } from "../controllers/audio-admin.controller.js";
import type { AudioAdminService } from "../services/audio-admin.service.js";
import type { AudioStorage } from "../storage/audio-storage.js";
import {
  audioAssetParamsSchema,
  audioTrackParamsSchema,
} from "../validators/audio-admin.validation.js";

/**
 * Mounted at `/api/v1/admin`. Every route requires a valid session, a live
 * `admin` role check, and a per-admin rate-limit token before validation runs.
 */
export class AudioAdminRoutes {
  public readonly router: Router;

  constructor(
    controller: AudioAdminController,
    service: AudioAdminService,
    storage: AudioStorage,
    maxUploadBytes: number,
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

    // Stream the upload to disk. Never keep the original filename as a path.
    const upload = multer({
      storage: multer.diskStorage({
        destination: (_req, _file, cb) => {
          cb(null, storage.tempDir());
        },
        filename: (_req, _file, cb) => {
          cb(null, randomUUID());
        },
      }),
      limits: { fileSize: maxUploadBytes, files: 1 },
      defParamCharset: "utf8",
    });

    // Reject a missing track or a blocking asset before reading a large body.
    const rejectIfCannotUpload: RequestHandler = async (req, _res, next) => {
      await service.assertCanUpload(String(req.params.id));
      next();
    };

    router.post(
      "/tracks/:id/audio",
      ...adminGuard,
      validate.params(audioTrackParamsSchema),
      rejectIfCannotUpload,
      upload.single("file"),
      controller.upload,
    );
    router.get(
      "/tracks/:id/audio",
      ...adminGuard,
      validate.params(audioTrackParamsSchema),
      controller.list,
    );
    router.delete(
      "/tracks/:id/audio/:assetId",
      ...adminGuard,
      validate.params(audioAssetParamsSchema),
      controller.remove,
    );

    this.router = router;
  }
}
