import { and, desc, eq, inArray, lt } from "drizzle-orm";

import type { Database, DbClient } from "../../../config/database.js";
import {
  audioAssets,
  audioVariants,
  tracks,
} from "../../../database/schema/index.js";
import { TrackNotFoundError } from "../../catalog/errors/catalog.errors.js";
import { AudioAssetConflictError } from "../errors/audio.errors.js";
import type {
  AudioAdminRepository,
  AudioAssetStatus,
  AudioAssetView,
  DeleteAssetResult,
  InsertAudioAssetInput,
  StaleUploadedAsset,
  StoredAudioAsset,
} from "../types/audio-admin.types.js";

/** A `failed` asset does not stop an admin from uploading again. */
const BLOCK_STATUSES: AudioAssetStatus[] = ["uploaded", "processing", "ready"];

const audioAssetColumns = {
  id: audioAssets.id,
  trackId: audioAssets.trackId,
  sourceFileName: audioAssets.sourceFileName,
  mimeType: audioAssets.mimeType,
  fileSizeBytes: audioAssets.fileSizeBytes,
  checksumSha256: audioAssets.checksumSha256,
  status: audioAssets.status,
  isActive: audioAssets.isActive,
  createdAt: audioAssets.createdAt,
  updatedAt: audioAssets.updatedAt,
};

export class DrizzleAudioAdminRepository implements AudioAdminRepository {
  constructor(private readonly db: Database) {}

  public async trackExists(trackId: string): Promise<boolean> {
    const [track] = await this.db
      .select({ id: tracks.id })
      .from(tracks)
      .where(eq(tracks.id, trackId))
      .limit(1);

    return Boolean(track);
  }

  public async hasBlockingAsset(trackId: string): Promise<boolean> {
    return this.findBlockingAsset(this.db, trackId);
  }

  public async insertUploaded(
    input: InsertAudioAssetInput,
  ): Promise<AudioAssetView> {
    return this.db.transaction(async (tx) => {
      // Locking the track row makes concurrent uploads for it take turns,
      // so only one can pass the blocking-asset check
      const [track] = await tx
        .select({ id: tracks.id })
        .from(tracks)
        .where(eq(tracks.id, input.trackId))
        .for("update");

      if (!track) {
        throw new TrackNotFoundError();
      }

      if (await this.findBlockingAsset(tx, input.trackId)) {
        throw new AudioAssetConflictError("Track already has an audio asset");
      }

      const [asset] = await tx
        .insert(audioAssets)
        .values({
          ...input,
          status: "uploaded",
          isActive: false,
        })
        .returning(audioAssetColumns);

      return asset;
    });
  }

  public async listByTrackId(trackId: string): Promise<AudioAssetView[]> {
    return this.db
      .select(audioAssetColumns)
      .from(audioAssets)
      .where(eq(audioAssets.trackId, trackId))
      .orderBy(desc(audioAssets.createdAt), desc(audioAssets.id));
  }

  public async findByTrackAndId(
    trackId: string,
    assetId: string,
  ): Promise<StoredAudioAsset | null> {
    const [asset] = await this.db
      .select({ ...audioAssetColumns, storageKey: audioAssets.storageKey })
      .from(audioAssets)
      .where(and(eq(audioAssets.trackId, trackId), eq(audioAssets.id, assetId)))
      .limit(1);

    return asset ?? null;
  }

  public async deleteById(assetId: string): Promise<boolean> {
    const [deleted] = await this.db
      .delete(audioAssets)
      .where(eq(audioAssets.id, assetId))
      .returning({ id: audioAssets.id });

    return Boolean(deleted);
  }

  public async deleteAssetForTrack(
    trackId: string,
    assetId: string,
  ): Promise<DeleteAssetResult> {
    return this.db.transaction(async (tx) => {
      const [track] = await tx
        .select({ id: tracks.id, status: tracks.status })
        .from(tracks)
        .where(eq(tracks.id, trackId))
        .for("update");

      if (!track) return { kind: "missing" };

      const [asset] = await tx
        .select({
          id: audioAssets.id,
          status: audioAssets.status,
          isActive: audioAssetColumns.isActive,
          storageKey: audioAssets.storageKey,
        })
        .from(audioAssets)
        .where(
          and(eq(audioAssets.trackId, trackId), eq(audioAssets.id, assetId)),
        )
        .limit(1);

      if (!asset) return { kind: "missing" };
      if (asset.status === "processing") return { kind: "processing" };
      if (
        track.status === "published" &&
        asset.isActive &&
        asset.status === "ready"
      ) {
        return { kind: "published-ready" };
      }

      const variantRows = await tx
        .select({ storageKey: audioVariants.storageKey })
        .from(audioVariants)
        .where(eq(audioVariants.audioAssetId, assetId));

      await tx.delete(audioAssets).where(eq(audioAssets.id, assetId));

      return {
        kind: "deleted",
        storageKeys: [
          asset.storageKey,
          ...variantRows.map((row) => row.storageKey),
        ],
      };
    });
  }

  public async listStaleUploaded(
    createBefore: Date,
  ): Promise<StaleUploadedAsset[]> {
    return this.db
      .select({
        id: audioAssets.id,
        storageKey: audioAssets.storageKey,
      })
      .from(audioAssets)
      .where(
        and(
          eq(audioAssets.status, "uploaded"),
          lt(audioAssets.createdAt, createBefore),
        ),
      );
  }

  public async listStorageKeys(): Promise<string[]> {
    const assetRows = await this.db
      .select({ storageKey: audioAssets.storageKey })
      .from(audioAssets);
    const variantRows = await this.db
      .select({ storageKey: audioVariants.storageKey })
      .from(audioVariants);

    return [
      ...assetRows.map((row) => row.storageKey),
      ...variantRows.map((row) => row.storageKey),
    ];
  }

  private async findBlockingAsset(
    client: DbClient,
    trackId: string,
  ): Promise<boolean> {
    const [asset] = await client
      .select({ id: audioAssets.id })
      .from(audioAssets)
      .where(
        and(
          eq(audioAssets.trackId, trackId),
          inArray(audioAssetColumns.status, BLOCK_STATUSES),
        ),
      )
      .limit(1);

    return Boolean(asset);
  }
}
