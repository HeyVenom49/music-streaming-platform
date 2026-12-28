import type { Logger } from "pino";

import type { AudioStorage } from "../storage/audio-storage.js";
import type { AudioAdminRepository } from "../types/audio-admin.types.js";

const MINUTE_MS = 60_000;

export interface AudioReconciliationConfig {
  graceMinutes: number;
  tempGraceMinutes: number;
}

export interface AudioReconciliationResult {
  rowsRemoved: number;
  permanentFilesRemoved: number;
  tempFilesRemoved: number;
}

type ReconciliationRepository = Pick<
  AudioAdminRepository,
  "listStaleUploaded" | "listStorageKeys" | "deleteById"
>;

/**
 * Removes leftover upload state: stale `uploaded` rows with no file,
 * permanent files with no row, and old temp files.
 */
export class AudioReconciliationService {
  private readonly graceMs: number;
  private readonly tempGraceMs: number;

  constructor(
    private readonly repository: ReconciliationRepository,
    private readonly storage: AudioStorage,
    private readonly logger: Logger,
    config: AudioReconciliationConfig,
  ) {
    if (
      !Number.isInteger(config.graceMinutes) ||
      config.graceMinutes < 1 ||
      !Number.isInteger(config.tempGraceMinutes) ||
      config.tempGraceMinutes < 1
    ) {
      throw new Error("Invalid audio reconciliation configuration");
    }

    this.graceMs = config.graceMinutes * MINUTE_MS;
    this.tempGraceMs = config.tempGraceMinutes * MINUTE_MS;
  }

  public async run(now: Date = new Date()): Promise<AudioReconciliationResult> {
    const permanentCutoff = now.getTime() - this.graceMs;
    const tempCutoff = now.getTime() - this.tempGraceMs;

    const rowsRemoved = await this.removeStaleUploadedRows(
      new Date(permanentCutoff),
    );
    const permanentFilesRemoved =
      await this.removeOrphanPermanentFiles(permanentCutoff);
    const tempFilesRemoved = await this.removeStaleTempFiles(tempCutoff);

    if (rowsRemoved > 0 || permanentFilesRemoved > 0 || tempFilesRemoved > 0) {
      this.logger.info(
        { rowsRemoved, permanentFilesRemoved, tempFilesRemoved },
        "Audio reconciliation removed stale files",
      );
    }

    return { rowsRemoved, permanentFilesRemoved, tempFilesRemoved };
  }

  private async removeStaleUploadedRows(createdBefore: Date): Promise<number> {
    const stale = await this.repository.listStaleUploaded(createdBefore);
    let removed = 0;

    for (const asset of stale) {
      try {
        if (await this.storage.exists(asset.storageKey)) continue;
        if (await this.repository.deleteById(asset.id)) removed += 1;
      } catch (err) {
        this.logger.error(
          { err, assetId: asset.id },
          "Failed to reconcile stale audio asset",
        );
      }
    }

    return removed;
  }

  private async removeOrphanPermanentFiles(cutoffMs: number): Promise<number> {
    const known = new Set(await this.repository.listStorageKeys());
    const keys = await this.storage.listPermanentKeys();
    let removed = 0;

    for (const storageKey of keys) {
      try {
        if (known.has(storageKey)) continue;
        const mtimeMs = await this.storage.mtimeMs(storageKey);
        if (mtimeMs === null || mtimeMs > cutoffMs) continue;
        await this.storage.delete(storageKey);
        removed += 1;
      } catch (err) {
        this.logger.error({ err }, "Failed to delete orphan audio file");
      }
    }

    return removed;
  }

  private async removeStaleTempFiles(cutoffMs: number): Promise<number> {
    const files = await this.storage.listTempFiles();
    let removed = 0;

    for (const file of files) {
      try {
        if (file.mtimeMs > cutoffMs) continue;
        await this.storage.deleteTempFile(file.path);
        removed += 1;
      } catch (err) {
        this.logger.error({ err }, "Failed to delete stale temp audio file");
      }
    }

    return removed;
  }
}
