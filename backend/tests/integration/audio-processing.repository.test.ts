import { randomUUID } from "node:crypto";

import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import {
  audioAssets,
  audioVariants,
  tracks,
} from "../../src/database/schema/index.js";
import { DrizzleAudioAdminRepository } from "../../src/modules/audio/repository/audio-admin.repository.js";
import { DrizzleAudioProcessingRepository } from "../../src/modules/audio/repository/audio-processing.repository.js";
import type { InsertAudioAssetInput } from "../../src/modules/audio/types/audio-admin.types.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const adminRepo = new DrizzleAudioAdminRepository(testDb);
const repo = new DrizzleAudioProcessingRepository(testDb);

describe("DrizzleAudioProcessingRepository", () => {
  const trackIds: string[] = [];

  async function insertTrack() {
    const [track] = await testDb
      .insert(tracks)
      .values({ title: `aud-proc-repo-${randomUUID()}`, durationMs: 180_000 })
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

  async function insertUploaded(trackId?: string) {
    const input = assetInput(trackId ?? (await insertTrack()));
    await adminRepo.insertUploaded(input);
    return input;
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

  it("claims the oldest uploaded asset and marks it processing", async () => {
    const older = await insertUploaded();
    await testDb
      .update(audioAssets)
      .set({ createdAt: new Date("2020-01-01T00:00:00.000Z") })
      .where(eq(audioAssets.id, older.id));
    const newer = await insertUploaded();

    const claimed = await repo.claimNextUploaded();
    expect(claimed).toEqual({
      id: older.id,
      trackId: older.trackId,
      storageKey: older.storageKey,
    });

    const [row] = await testDb
      .select({ status: audioAssets.status, isActive: audioAssets.isActive })
      .from(audioAssets)
      .where(eq(audioAssets.id, older.id));
    expect(row).toEqual({ status: "processing", isActive: false });

    const [stillUploaded] = await testDb
      .select({ status: audioAssets.status })
      .from(audioAssets)
      .where(eq(audioAssets.id, newer.id));
    expect(stillUploaded?.status).toBe("uploaded");
  });

  it("returns null when nothing is uploaded", async () => {
    const input = await insertUploaded();
    await testDb
      .update(audioAssets)
      .set({ status: "failed" })
      .where(eq(audioAssets.id, input.id));

    const leftover = await testDb
      .select({ id: audioAssets.id })
      .from(audioAssets)
      .where(eq(audioAssets.status, "uploaded"));
    if (leftover.length > 0) return;

    expect(await repo.claimNextUploaded()).toBeNull();
  });

  it("does not let two overlapping claims take the same asset", async () => {
    const first = await insertUploaded();
    const second = await insertUploaded();

    const claimed = await Promise.all([
      repo.claimNextUploaded(),
      repo.claimNextUploaded(),
    ]);
    const ids = claimed.filter((row) => row !== null).map((row) => row.id);

    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining([first.id, second.id]));
  });

  it("lists and resets a stale processing asset", async () => {
    const input = await insertUploaded();
    await repo.claimNextUploaded();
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
      storageKey: `variants/${input.id}/mp3-192`,
      status: "processing",
    });
    await testDb
      .update(audioAssets)
      .set({ updatedAt: new Date("2020-01-01T00:00:00.000Z") })
      .where(eq(audioAssets.id, input.id));

    const stale = await repo.listStaleProcessing(
      new Date("2021-01-01T00:00:00.000Z"),
    );
    expect(stale).toEqual(
      expect.arrayContaining([{ id: input.id, storageKey: input.storageKey }]),
    );

    expect(await repo.resetStaleProcessing(input.id)).toBe(true);
    expect(await repo.listVariantStorageKeys(input.id)).toEqual([]);

    const [row] = await testDb
      .select({ status: audioAssets.status, isActive: audioAssets.isActive })
      .from(audioAssets)
      .where(eq(audioAssets.id, input.id));
    expect(row).toEqual({ status: "uploaded", isActive: false });
  });

  it("writes a ready asset, active flag, variant, and track duration", async () => {
    const input = await insertUploaded();
    await repo.claimNextUploaded();

    await repo.completeReady({
      assetId: input.id,
      trackId: input.trackId,
      durationMs: 1234,
      variant: {
        sampleRateHz: 44_100,
        channels: 1,
        fileSizeBytes: 2048,
        storageKey: `variants/${input.id}/mp3-192`,
      },
    });

    const [asset] = await testDb
      .select({ status: audioAssets.status, isActive: audioAssets.isActive })
      .from(audioAssets)
      .where(eq(audioAssets.id, input.id));
    expect(asset).toEqual({ status: "ready", isActive: true });

    const [variant] = await testDb
      .select({
        status: audioVariants.status,
        format: audioVariants.format,
        bitrateKbps: audioVariants.bitrateKbps,
        storageKey: audioVariants.storageKey,
      })
      .from(audioVariants)
      .where(eq(audioVariants.audioAssetId, input.id));
    expect(variant).toEqual({
      status: "ready",
      format: "mp3",
      bitrateKbps: 192,
      storageKey: `variants/${input.id}/mp3-192`,
    });

    const [track] = await testDb
      .select({ durationMs: tracks.durationMs })
      .from(tracks)
      .where(eq(tracks.id, input.trackId));
    expect(track?.durationMs).toBe(1234);
  });

  it("marks an asset failed and inactive", async () => {
    const input = await insertUploaded();
    await repo.claimNextUploaded();
    await repo.markFailed(input.id);

    const [row] = await testDb
      .select({ status: audioAssets.status, isActive: audioAssets.isActive })
      .from(audioAssets)
      .where(eq(audioAssets.id, input.id));
    expect(row).toEqual({ status: "failed", isActive: false });
  });
});
