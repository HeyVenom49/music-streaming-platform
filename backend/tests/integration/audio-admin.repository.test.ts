import { randomUUID } from "node:crypto";

import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import {
  audioAssets,
  audioVariants,
  tracks,
} from "../../src/database/schema/index.js";
import { AudioAssetConflictError } from "../../src/modules/audio/errors/audio.errors.js";
import { DrizzleAudioAdminRepository } from "../../src/modules/audio/repository/audio-admin.repository.js";
import type { InsertAudioAssetInput } from "../../src/modules/audio/types/audio-admin.types.js";
import { TrackNotFoundError } from "../../src/modules/catalog/errors/catalog.errors.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const repo = new DrizzleAudioAdminRepository(testDb);

describe("DrizzleAudioAdminRepository", () => {
  const trackIds: string[] = [];

  async function insertTrack() {
    const [track] = await testDb
      .insert(tracks)
      .values({ title: `aud-repo-${randomUUID()}`, durationMs: 180_000 })
      .returning({ id: tracks.id });
    trackIds.push(track.id);
    return track.id;
  }

  function assetInput(trackId: string): InsertAudioAssetInput {
    const id = randomUUID();
    return {
      id,
      trackId,
      sourceFileName: "master.wav",
      mimeType: "audio/wav",
      fileSizeBytes: 1024,
      checksumSha256: "a".repeat(64),
      storageProvider: "local",
      storageKey: `originals/${trackId}/${id}`,
    };
  }

  afterEach(async () => {
    if (trackIds.length === 0) return;
    await testDb
      .delete(audioAssets)
      .where(inArray(audioAssets.trackId, trackIds));
    await testDb.delete(tracks).where(inArray(tracks.id, trackIds));
    trackIds.length = 0;
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  it("reports whether a track exists", async () => {
    expect(await repo.trackExists(randomUUID())).toBe(false);
    expect(await repo.trackExists(await insertTrack())).toBe(true);
  });

  it("inserts an uploaded asset without exposing its storage key", async () => {
    const input = assetInput(await insertTrack());
    const asset = await repo.insertUploaded(input);

    expect(asset).toMatchObject({
      id: input.id,
      trackId: input.trackId,
      sourceFileName: "master.wav",
      mimeType: "audio/wav",
      fileSizeBytes: 1024,
      checksumSha256: input.checksumSha256,
      status: "uploaded",
      isActive: false,
    });
    expect(asset.createdAt).toBeInstanceOf(Date);
    expect(asset).not.toHaveProperty("storageKey");
    expect(asset).not.toHaveProperty("storageProvider");
  });

  it("lists a track's assets newest first", async () => {
    const trackId = await insertTrack();
    const older = await repo.insertUploaded(assetInput(trackId));
    await testDb
      .update(audioAssets)
      .set({ status: "failed", createdAt: new Date("2025-01-01") })
      .where(eq(audioAssets.id, older.id));
    const newer = await repo.insertUploaded(assetInput(trackId));

    const list = await repo.listByTrackId(trackId);
    expect(list.map((asset) => asset.id)).toEqual([newer.id, older.id]);
    expect(list[0]).not.toHaveProperty("storageKey");
  });

  it.each(["uploaded", "processing", "ready"] as const)(
    "treats a %s asset as blocking",
    async (status) => {
      const trackId = await insertTrack();
      expect(await repo.hasBlockingAsset(trackId)).toBe(false);

      const asset = await repo.insertUploaded(assetInput(trackId));
      await testDb
        .update(audioAssets)
        .set({ status })
        .where(eq(audioAssets.id, asset.id));

      expect(await repo.hasBlockingAsset(trackId)).toBe(true);
      await expect(
        repo.insertUploaded(assetInput(trackId)),
      ).rejects.toBeInstanceOf(AudioAssetConflictError);
    },
  );

  it("does not treat a failed asset as blocking", async () => {
    const trackId = await insertTrack();
    const asset = await repo.insertUploaded(assetInput(trackId));
    await testDb
      .update(audioAssets)
      .set({ status: "failed" })
      .where(eq(audioAssets.id, asset.id));

    expect(await repo.hasBlockingAsset(trackId)).toBe(false);
  });

  it("lets only one of two concurrent inserts succeed", async () => {
    const trackId = await insertTrack();
    const results = await Promise.allSettled([
      repo.insertUploaded(assetInput(trackId)),
      repo.insertUploaded(assetInput(trackId)),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected");
    expect(rejected?.reason).toBeInstanceOf(AudioAssetConflictError);
  });

  it("rejects an insert for a missing track", async () => {
    await expect(
      repo.insertUploaded(assetInput(randomUUID())),
    ).rejects.toBeInstanceOf(TrackNotFoundError);
  });

  it("finds an asset only under its own track", async () => {
    const input = assetInput(await insertTrack());
    await repo.insertUploaded(input);
    const otherTrackId = await insertTrack();

    const found = await repo.findByTrackAndId(input.trackId, input.id);
    expect(found?.storageKey).toBe(input.storageKey);
    expect(found?.status).toBe("uploaded");
    expect(await repo.findByTrackAndId(otherTrackId, input.id)).toBeNull();
  });

  it("deletes an asset once", async () => {
    const asset = await repo.insertUploaded(assetInput(await insertTrack()));

    expect(await repo.deleteById(asset.id)).toBe(true);
    expect(await repo.deleteById(asset.id)).toBe(false);
  });

  it("lists uploaded assets created before the cutoff", async () => {
    const trackId = await insertTrack();
    const staleInput = assetInput(trackId);
    const stale = await repo.insertUploaded(staleInput);
    await testDb
      .update(audioAssets)
      .set({ createdAt: new Date("2020-01-01T00:00:00.000Z") })
      .where(eq(audioAssets.id, stale.id));

    const otherTrack = await insertTrack();
    const fresh = await repo.insertUploaded(assetInput(otherTrack));

    const processingTrack = await insertTrack();
    const processingInput = assetInput(processingTrack);
    const processing = await repo.insertUploaded(processingInput);
    await testDb
      .update(audioAssets)
      .set({
        status: "processing",
        createdAt: new Date("2020-01-01T00:00:00.000Z"),
      })
      .where(eq(audioAssets.id, processing.id));

    const listed = await repo.listStaleUploaded(
      new Date("2021-01-01T00:00:00.000Z"),
    );
    const ours = listed.filter((row) =>
      [stale.id, fresh.id, processing.id].includes(row.id),
    );
    expect(ours).toEqual([{ id: stale.id, storageKey: staleInput.storageKey }]);
  });

  it("lists every storage key", async () => {
    const input = assetInput(await insertTrack());
    await repo.insertUploaded(input);
    expect(await repo.listStorageKeys()).toContain(input.storageKey);
  });

  it("lists variant storage keys with asset keys", async () => {
    const input = assetInput(await insertTrack());
    await repo.insertUploaded(input);
    const variantKey = `variants/${input.id}/mp3-192`;
    await testDb.insert(audioVariants).values({
      audioAssetId: input.id,
      format: "mp3",
      codec: "mp3",
      bitrateKbps: 192,
      sampleRateHz: 44_100,
      channels: 1,
      mimeType: "audio/mpeg",
      fileSizeBytes: 2048,
      storageProvider: "local",
      storageKey: variantKey,
      status: "ready",
    });

    const keys = await repo.listStorageKeys();
    expect(keys).toContain(input.storageKey);
    expect(keys).toContain(variantKey);
  });
});
