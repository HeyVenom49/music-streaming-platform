import { and, asc, eq, lt } from "drizzle-orm";

import type { Database } from "../../../config/database.js";
import {
  audioAssets,
  audioVariants,
  tracks,
} from "../../../database/schema/index.js";
import type {
  AudioProcessingRepository,
  ClaimedAudioAsset,
  CompleteReadyInput,
  StaleProcessingAsset,
} from "../types/audio-processing.types.js";

const STORAGE_PROVIDER = "local";

/** Claims uploads and records processing success or failure. */
export class DrizzleAudioProcessingRepository implements AudioProcessingRepository {
  constructor(private readonly db: Database) {}

  public async listStaleProcessing(
    updatedBefore: Date,
  ): Promise<StaleProcessingAsset[]> {
    return this.db
      .select({
        id: audioAssets.id,
        storageKey: audioAssets.storageKey,
      })
      .from(audioAssets)
      .where(
        and(
          eq(audioAssets.status, "processing"),
          lt(audioAssets.updatedAt, updatedBefore),
        ),
      );
  }

  public async resetStaleProcessing(assetId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [asset] = await tx
        .select({ id: audioAssets.id, status: audioAssets.status })
        .from(audioAssets)
        .where(eq(audioAssets.id, assetId))
        .for("update");

      if (!asset || asset.status !== "processing") return false;

      await tx
        .delete(audioVariants)
        .where(eq(audioVariants.audioAssetId, assetId));
      await tx
        .update(audioAssets)
        .set({ status: "uploaded", isActive: false })
        .where(eq(audioAssets.id, assetId));

      return true;
    });
  }

  public async claimNextUploaded(): Promise<ClaimedAudioAsset | null> {
    return this.db.transaction(async (tx) => {
      const [asset] = await tx
        .select({
          id: audioAssets.id,
          trackId: audioAssets.trackId,
          storageKey: audioAssets.storageKey,
        })
        .from(audioAssets)
        .where(eq(audioAssets.status, "uploaded"))
        .orderBy(asc(audioAssets.createdAt), asc(audioAssets.id))
        .limit(1)
        .for("update", { skipLocked: true });

      if (!asset) return null;

      await tx
        .update(audioAssets)
        .set({ status: "processing", isActive: false })
        .where(eq(audioAssets.id, asset.id));

      return asset;
    });
  }

  public async markFailed(assetId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .delete(audioVariants)
        .where(eq(audioVariants.audioAssetId, assetId));
      await tx
        .update(audioAssets)
        .set({ status: "failed", isActive: false })
        .where(eq(audioAssets.id, assetId));
    });
  }

  public async completeReady(input: CompleteReadyInput): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.insert(audioVariants).values({
        audioAssetId: input.assetId,
        format: "mp3",
        codec: "mp3",
        bitrateKbps: 192,
        sampleRateHz: input.variant.sampleRateHz,
        channels: input.variant.channels,
        mimeType: "audio/mpeg",
        fileSizeBytes: input.variant.fileSizeBytes,
        storageProvider: STORAGE_PROVIDER,
        storageKey: input.variant.storageKey,
        status: "ready",
      });

      await tx
        .update(audioAssets)
        .set({ status: "ready", isActive: true })
        .where(eq(audioAssets.id, input.assetId));

      await tx
        .update(tracks)
        .set({ durationMs: input.durationMs })
        .where(eq(tracks.id, input.trackId));
    });
  }

  public async listVariantStorageKeys(assetId: string): Promise<string[]> {
    const rows = await this.db
      .select({ storageKey: audioVariants.storageKey })
      .from(audioVariants)
      .where(eq(audioVariants.audioAssetId, assetId));

    return rows.map((row) => row.storageKey);
  }
}
