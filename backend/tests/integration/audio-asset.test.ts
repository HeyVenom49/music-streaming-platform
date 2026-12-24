import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { testDb, testPool, closeTestDatabase } from "../setup/database.js";

import { artists } from "../../src/database/schema/catalog/artists.schema.js";
import { albums } from "../../src/database/schema/catalog/albums.schema.js";
import { tracks } from "../../src/database/schema/catalog/tracks.schema.js";
import { audioAssets } from "../../src/database/schema/audio/audio-assets.schema.js";
import { audioVariants } from "../../src/database/schema/audio/audio-variants.schema.js";

describe("Audio assets database constraints", () => {
  let trackId: string;

  beforeAll(async () => {
    const [artist] = await testDb
      .insert(artists)
      .values({ name: "Test Artist" })
      .returning();

    const [album] = await testDb
      .insert(albums)
      .values({
        title: "Test Album",
        primaryArtistId: artist.id,
      })
      .returning();

    const [track] = await testDb
      .insert(tracks)
      .values({
        title: "Test Track",
        albumId: album.id,
        durationMs: 180000,
      })
      .returning();

    trackId = track.id;
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  it("should create an audio asset for a track", async () => {
    const [asset] = await testDb
      .insert(audioAssets)
      .values({
        trackId,
        sourceFileName: "original.wav",
        mimeType: "audio/wav",
        fileSizeBytes: 10_000_000,
        checksumSha256: "a".repeat(64),
        storageProvider: "cloudflare_r2",
        storageKey: `test/${crypto.randomUUID()}/original.wav`,
        status: "ready",
        isActive: true,
      })
      .returning();

    expect(asset.id).toBeDefined();
    expect(asset.trackId).toBe(trackId);
    expect(asset.isActive).toBe(true);
  });

  it("should reject an active asset that is not ready", async () => {
    await expect(
      testDb.insert(audioAssets).values({
        trackId,
        sourceFileName: "processing.wav",
        mimeType: "audio/wav",
        fileSizeBytes: 10_000,
        checksumSha256: "b".repeat(64),
        storageProvider: "cloudflare_r2",
        storageKey: `test/${crypto.randomUUID()}/processing.wav`,
        status: "processing",
        isActive: true,
      }),
    ).rejects.toThrow();
  });

  it("should reject two active assets for the same track", async () => {
    await expect(
      testDb.insert(audioAssets).values({
        trackId,
        sourceFileName: "second.wav",
        mimeType: "audio/wav",
        fileSizeBytes: 10_000,
        checksumSha256: "c".repeat(64),
        storageProvider: "cloudflare_r2",
        storageKey: `test/${crypto.randomUUID()}/second.wav`,
        status: "ready",
        isActive: true,
      }),
    ).rejects.toThrow();
  });

  it("should reject an asset with an invalid checksum", async () => {
    await expect(
      testDb.insert(audioAssets).values({
        trackId,
        sourceFileName: "invalid.wav",
        mimeType: "audio/wav",
        fileSizeBytes: 10_000,
        checksumSha256: "invalid",
        storageProvider: "cloudflare_r2",
        storageKey: `test/${crypto.randomUUID()}/invalid.wav`,
        status: "uploaded",
      }),
    ).rejects.toThrow();
  });

  it("should reject a variant with a non-positive bitrate", async () => {
    const [asset] = await testDb
      .select()
      .from(audioAssets)
      .where(eq(audioAssets.trackId, trackId))
      .limit(1);

    await expect(
      testDb.insert(audioVariants).values({
        audioAssetId: asset.id,
        format: "aac",
        codec: "aac",
        bitrateKbps: 0,
        channels: 2,
        mimeType: "audio/aac",
        fileSizeBytes: 1000,
        storageProvider: "cloudflare_r2",
        storageKey: `test/${crypto.randomUUID()}/invalid.aac`,
      }),
    ).rejects.toThrow();
  });
});
