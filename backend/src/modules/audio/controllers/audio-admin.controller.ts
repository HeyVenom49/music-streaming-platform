import type { RequestHandler } from "express";

import { AudioUploadValidationError } from "../errors/audio.errors.js";
import type { AudioAdminService } from "../services/audio-admin.service.js";

/**
 * HTTP adapter for AudioAdminService. Auth, role checks, params validation,
 * and multer run on the routes; Express 5 forwards rejected promises to the
 * error handler.
 */
export class AudioAdminController {
  constructor(private readonly audioAdmin: AudioAdminService) {}

  /** Multer already wrote the temp file. A missing `file` field is a 400. */
  public readonly upload: RequestHandler = async (req, res) => {
    const file = req.file;
    if (!file) {
      throw new AudioUploadValidationError(
        "Upload a single audio file in the `file` field",
      );
    }

    const asset = await this.audioAdmin.upload(String(req.params.id), {
      path: file.path,
      originalname: file.originalname,
      size: file.size,
    });
    res.status(201).json({ success: true, data: asset });
  };

  public readonly list: RequestHandler = async (req, res) => {
    const assets = await this.audioAdmin.list(String(req.params.id));
    res.status(200).json({ success: true, data: assets });
  };

  public readonly remove: RequestHandler = async (req, res) => {
    await this.audioAdmin.delete(
      String(req.params.id),
      String(req.params.assetId),
    );
    res.status(204).send();
  };
}
