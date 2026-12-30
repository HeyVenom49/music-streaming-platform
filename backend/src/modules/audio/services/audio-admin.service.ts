import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { rm } from "node:fs/promises";

import type { Logger } from "pino";

import { TrackNotFoundError } from "../../catalog/errors/catalog.errors.js";
import {
  detectAudioType,
  sanitizeSourceFileName,
} from "../detect-audio-type.js";
import {
  AudioAssetConflictError,
  AudioAssetNotFoundError,
  AudioUploadValidationError,
} from "../errors/audio.errors.js";
import type { AudioStorage } from "../storage/audio-storage.js";
import type {
  AudioAdminRepository,
  AudioAssetView,
} from "../types/audio-admin.types.js";

const STORAGE_PROVIDER = "local";
/** WAV needs the most bytes to identify: `RIFF` plus `WAVE` at offset 8. */
const HEADER_BYTES = 12;

export interface UploadedAudioFile {
  path: string;
  originalname: string;
  size: number;
}

/** Admin source-audio uploads, listing, and removal. */
export class AudioAdminService {
  constructor(
    private readonly repository: AudioAdminRepository,
    private readonly storage: AudioStorage,
    private readonly logger: Logger,
  ) {}

  public async assertCanUpload(trackId: string): Promise<void> {
    await this.assertTrackExists(trackId);

    if (await this.repository.hasBlockingAsset(trackId)) {
      throw new AudioAssetConflictError("Track already has an audio asset");
    }
  }

  public async upload(
    trackId: string,
    file: UploadedAudioFile,
  ): Promise<AudioAssetView> {
    try {
      await this.assertCanUpload(trackId);

      const { header, size, checksumSha256 } = await this.inspect(file.path);
      if (size === 0) {
        throw new AudioUploadValidationError("Audio file is empty");
      }

      const detected = detectAudioType(header);
      if (!detected) {
        throw new AudioUploadValidationError(
          "Unsupported audio file. Upload a WAV, FLAC, or MP3 file",
        );
      }

      const id = randomUUID();
      // UUIDs are case-insensitive in PostgreSQL, so normalize the path.
      const storageKey = `originals/${trackId.toLowerCase()}/${id}`;

      // Save first so a crash cannot leave a blocking row with no file.
      await this.storage.save(file.path, storageKey);

      try {
        return await this.repository.insertUploaded({
          id,
          trackId,
          sourceFileName: sanitizeSourceFileName(file.originalname),
          mimeType: detected.mimeType,
          fileSizeBytes: size,
          checksumSha256,
          storageProvider: STORAGE_PROVIDER,
          storageKey,
        });
      } catch (error) {
        // Never keep a row whose file was not stored.
        await this.repository.deleteById(id);
        await this.removeStoredFile(id, storageKey);
        throw error;
      }
    } finally {
      // After a successful move the temp path is already gone.
      await rm(file.path, { force: true }).catch((err: unknown) =>
        this.logger.error({ err }, "Failed to delete temp audio file"),
      );
    }
  }

  public async list(trackId: string): Promise<AudioAssetView[]> {
    await this.assertTrackExists(trackId);
    return this.repository.listByTrackId(trackId);
  }

  public async delete(trackId: string, assetId: string): Promise<void> {
    await this.assertTrackExists(trackId);

    const result = await this.repository.deleteAssetForTrack(trackId, assetId);
    if (result.kind === "missing") {
      throw new AudioAssetNotFoundError();
    }
    if (result.kind === "processing") {
      throw new AudioAssetConflictError("Audio asset is processing");
    }
    if (result.kind === "published-ready") {
      throw new AudioAssetConflictError(
        "Unpublish the track before deleting its audio",
      );
    }

    for (const storageKey of result.storageKeys) {
      await this.removeStoredFile(assetId, storageKey);
    }
  }

  private async assertTrackExists(trackId: string): Promise<void> {
    if (!(await this.repository.trackExists(trackId))) {
      throw new TrackNotFoundError();
    }
  }

  /** Reads the file once as a stream, so large uploads stay out of memory. */
  private async inspect(filePath: string) {
    const hash = createHash("sha256");
    let header = Buffer.alloc(0);
    let size = 0;

    const stream = createReadStream(filePath) as AsyncIterable<Buffer>;
    for await (const chunk of stream) {
      if (header.length < HEADER_BYTES) {
        header = Buffer.concat([
          header,
          chunk.subarray(0, HEADER_BYTES - header.length),
        ]);
      }
      size += chunk.length;
      hash.update(chunk);
    }

    return { header, size, checksumSha256: hash.digest("hex") };
  }

  private async removeStoredFile(
    assetId: string,
    storageKey: string,
  ): Promise<void> {
    try {
      await this.storage.delete(storageKey);
    } catch (err) {
      this.logger.error({ err, assetId }, "Failed to delete stored audio file");
    }
  }
}
