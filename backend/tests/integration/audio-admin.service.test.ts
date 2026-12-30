import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { eq, inArray } from "drizzle-orm";
import pino from "pino";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  audioAssets,
  audioVariants,
  tracks,
} from "../../src/database/schema/index.js";
import {
  AudioAssetConflictError,
  AudioAssetNotFoundError,
  AudioUploadValidationError,
} from "../../src/modules/audio/errors/audio.errors.js";
import { DrizzleAudioAdminRepository } from "../../src/modules/audio/repository/audio-admin.repository.js";
import { AudioAdminService } from "../../src/modules/audio/services/audio-admin.service.js";
import type { AudioStorage } from "../../src/modules/audio/storage/audio-storage.js";
import { LocalAudioStorage } from "../../src/modules/audio/storage/local-audio-storage.js";
import { TrackNotFoundError } from "../../src/modules/catalog/errors/catalog.errors.js";
import { tinyWav } from "../fixtures/audio.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const repo = new DrizzleAudioAdminRepository(testDb);
const logger = pino({ level: "silent" });

describe("AudioAdminService", () => {
  const trackIds: string[] = [];
  let root: string;
  let storage: LocalAudioStorage;
  let service: AudioAdminService;

  async function insertTrack() {
    const [track] = await testDb
      .insert(tracks)
      .values({ title: `aud-svc-${randomUUID()}`, durationMs: 180_000 })
      .returning({ id: tracks.id });
    trackIds.push(track.id);
    return track.id;
  }

  async function tempUpload(bytes: Buffer, originalname = "master.wav") {
    const filePath = path.join(storage.tempDir(), randomUUID());
    await writeFile(filePath, bytes);
    return { path: filePath, originalname, size: bytes.length };
  }

  async function setStatus(assetId: string, status: "failed" | "processing") {
    await testDb
      .update(audioAssets)
      .set({ status })
      .where(eq(audioAssets.id, assetId));
  }

  async function markReady(assetId: string) {
    await testDb
      .update(audioAssets)
      .set({ status: "ready", isActive: true })
      .where(eq(audioAssets.id, assetId));
  }

  async function setTrackStatus(
    trackId: string,
    status: "draft" | "published",
  ) {
    await testDb.update(tracks).set({ status }).where(eq(tracks.id, trackId));
  }

  async function storeVariant(assetId: string) {
    const storageKey = `variants/${assetId}/mp3-192`;
    const filePath = storage.resolve(storageKey);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, Buffer.alloc(32, 1));
    await testDb.insert(audioVariants).values({
      audioAssetId: assetId,
      format: "mp3",
      codec: "mp3",
      bitrateKbps: 192,
      sampleRateHz: 44_100,
      channels: 1,
      mimeType: "audio/mpeg",
      fileSizeBytes: 32,
      storageProvider: "local",
      storageKey,
      status: "ready",
    });
    return storageKey;
  }

  const keyOf = (trackId: string, assetId: string) =>
    `originals/${trackId}/${assetId}`;

  const tempFiles = () => readdir(storage.tempDir());

  function storageWith(overrides: Partial<AudioStorage>): AudioStorage {
    return {
      save: (temp, key) => storage.save(temp, key),
      delete: (key) => storage.delete(key),
      resolve: (key) => storage.resolve(key),
      tempDir: () => storage.tempDir(),
      exists: (key) => storage.exists(key),
      listPermanentKeys: () => storage.listPermanentKeys(),
      mtimeMs: (key) => storage.mtimeMs(key),
      listTempFiles: () => storage.listTempFiles(),
      deleteTempFile: (tempPath) => storage.deleteTempFile(tempPath),
      ...overrides,
    };
  }

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "sonara-audio-svc-"));
    storage = new LocalAudioStorage(root);
    service = new AudioAdminService(repo, storage, logger);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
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

  it("stores a WAV upload and records its checksum", async () => {
    const trackId = await insertTrack();
    const wav = tinyWav();

    const asset = await service.upload(
      trackId,
      await tempUpload(wav, "../../master.wav"),
    );

    expect(asset).toMatchObject({
      trackId,
      sourceFileName: "master.wav",
      mimeType: "audio/wav",
      fileSizeBytes: wav.length,
      checksumSha256: createHash("sha256").update(wav).digest("hex"),
      status: "uploaded",
      isActive: false,
    });
    const stored = await readFile(storage.resolve(keyOf(trackId, asset.id)));
    expect(stored.equals(wav)).toBe(true);
    expect(await tempFiles()).toEqual([]);
  });

  it("rejects a second upload and removes its temp file", async () => {
    const trackId = await insertTrack();
    await service.upload(trackId, await tempUpload(tinyWav()));

    await expect(service.assertCanUpload(trackId)).rejects.toThrow(
      "Track already has an audio asset",
    );
    await expect(
      service.upload(trackId, await tempUpload(tinyWav())),
    ).rejects.toBeInstanceOf(AudioAssetConflictError);
    expect(await tempFiles()).toEqual([]);
  });

  it("allows a new upload when the only asset failed", async () => {
    const trackId = await insertTrack();
    const first = await service.upload(trackId, await tempUpload(tinyWav()));
    await setStatus(first.id, "failed");

    const second = await service.upload(trackId, await tempUpload(tinyWav()));
    expect(second.status).toBe("uploaded");
  });

  it.each([
    ["non-audio bytes", Buffer.from("definitely not audio")],
    ["an empty file", Buffer.alloc(0)],
  ])("rejects %s and leaves nothing behind", async (_label, bytes) => {
    const trackId = await insertTrack();

    await expect(
      service.upload(trackId, await tempUpload(bytes)),
    ).rejects.toBeInstanceOf(AudioUploadValidationError);

    expect(await repo.listByTrackId(trackId)).toEqual([]);
    expect(await tempFiles()).toEqual([]);
    expect(existsSync(path.join(root, "originals"))).toBe(false);
  });

  it("rolls back the asset row when storage fails", async () => {
    const trackId = await insertTrack();
    const failing = new AudioAdminService(
      repo,
      storageWith({
        save: async () => {
          throw new Error("disk full");
        },
      }),
      logger,
    );

    await expect(
      failing.upload(trackId, await tempUpload(tinyWav())),
    ).rejects.toThrow("disk full");

    expect(await repo.listByTrackId(trackId)).toEqual([]);
    expect(await tempFiles()).toEqual([]);
  });

  it("deletes the stored file when insert fails after save", async () => {
    const trackId = await insertTrack();
    const failingRepo = {
      trackExists: (id: string) => repo.trackExists(id),
      hasBlockingAsset: (id: string) => repo.hasBlockingAsset(id),
      insertUploaded: async () => {
        throw new Error("insert failed");
      },
      listByTrackId: (id: string) => repo.listByTrackId(id),
      findByTrackAndId: (track: string, assetId: string) =>
        repo.findByTrackAndId(track, assetId),
      deleteAssetForTrack: (id: string, assetId: string) =>
        repo.deleteAssetForTrack(id, assetId),
      deleteById: (id: string) => repo.deleteById(id),
      listStaleUploaded: (createdBefore: Date) =>
        repo.listStaleUploaded(createdBefore),
      listStorageKeys: () => repo.listStorageKeys(),
    };
    const failing = new AudioAdminService(failingRepo, storage, logger);

    await expect(
      failing.upload(trackId, await tempUpload(tinyWav())),
    ).rejects.toThrow("insert failed");

    expect(await repo.listByTrackId(trackId)).toEqual([]);
    expect(await storage.listPermanentKeys()).toEqual([]);
  });

  it("lets only one of two overlapping uploads keep a file", async () => {
    const trackId = await insertTrack();
    const results = await Promise.allSettled([
      service.upload(trackId, await tempUpload(tinyWav())),
      service.upload(trackId, await tempUpload(tinyWav())),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(
      rejected[0]?.status === "rejected" && rejected[0].reason,
    ).toBeInstanceOf(AudioAssetConflictError);

    const kept =
      fulfilled[0]?.status === "fulfilled" ? fulfilled[0].value : null;
    expect(await repo.listByTrackId(trackId)).toHaveLength(1);
    const originals = path.join(root, "originals", trackId.toLowerCase());
    const names = existsSync(originals) ? await readdir(originals) : [];
    expect(names).toEqual([kept!.id]);
  });

  it("lists assets and rejects a missing track", async () => {
    await expect(service.list(randomUUID())).rejects.toBeInstanceOf(
      TrackNotFoundError,
    );
    await expect(service.assertCanUpload(randomUUID())).rejects.toBeInstanceOf(
      TrackNotFoundError,
    );

    const trackId = await insertTrack();
    expect(await service.list(trackId)).toEqual([]);

    const asset = await service.upload(trackId, await tempUpload(tinyWav()));
    expect((await service.list(trackId)).map((a) => a.id)).toEqual([asset.id]);
  });

  it("deletes the asset row and its file", async () => {
    const trackId = await insertTrack();
    const asset = await service.upload(trackId, await tempUpload(tinyWav()));

    await service.delete(trackId, asset.id);

    expect(await service.list(trackId)).toEqual([]);
    expect(existsSync(storage.resolve(keyOf(trackId, asset.id)))).toBe(false);
  });

  it("does not delete an asset that belongs to another track", async () => {
    const trackId = await insertTrack();
    const otherTrackId = await insertTrack();
    const asset = await service.upload(trackId, await tempUpload(tinyWav()));

    await expect(service.delete(otherTrackId, asset.id)).rejects.toBeInstanceOf(
      AudioAssetNotFoundError,
    );
    await expect(service.delete(randomUUID(), asset.id)).rejects.toBeInstanceOf(
      TrackNotFoundError,
    );
    expect(await service.list(trackId)).toHaveLength(1);
  });

  it("refuses to delete the ready asset of a published track", async () => {
    const trackId = await insertTrack();
    const asset = await service.upload(trackId, await tempUpload(tinyWav()));
    await markReady(asset.id);
    await setTrackStatus(trackId, "published");

    await expect(service.delete(trackId, asset.id)).rejects.toThrow(
      "Unpublish the track before deleting its audio",
    );
    expect(await service.list(trackId)).toHaveLength(1);
  });

  it("deletes a ready asset after unpublish and removes original and variant files", async () => {
    const trackId = await insertTrack();
    const asset = await service.upload(trackId, await tempUpload(tinyWav()));
    await markReady(asset.id);
    await setTrackStatus(trackId, "published");
    const variantKey = await storeVariant(asset.id);
    await setTrackStatus(trackId, "draft");

    await service.delete(trackId, asset.id);

    expect(await service.list(trackId)).toEqual([]);
    expect(existsSync(storage.resolve(keyOf(trackId, asset.id)))).toBe(false);
    expect(existsSync(storage.resolve(variantKey))).toBe(false);
  });

  it("refuses to delete a processing asset", async () => {
    const trackId = await insertTrack();
    const asset = await service.upload(trackId, await tempUpload(tinyWav()));
    await setStatus(asset.id, "processing");

    await expect(service.delete(trackId, asset.id)).rejects.toThrow(
      "Audio asset is processing",
    );
  });

  it("still succeeds when removing the stored file fails", async () => {
    const trackId = await insertTrack();
    const asset = await service.upload(trackId, await tempUpload(tinyWav()));
    const failing = new AudioAdminService(
      repo,
      storageWith({
        delete: async () => {
          throw new Error("permission denied");
        },
      }),
      logger,
    );

    await expect(failing.delete(trackId, asset.id)).resolves.toBeUndefined();
    expect(await service.list(trackId)).toEqual([]);
  });

  it("leaves the track status unchanged", async () => {
    const trackId = await insertTrack();
    const statusOf = async () => {
      const [track] = await testDb
        .select({ status: tracks.status })
        .from(tracks)
        .where(eq(tracks.id, trackId));
      return track.status;
    };

    const asset = await service.upload(trackId, await tempUpload(tinyWav()));
    expect(await statusOf()).toBe("draft");
    await service.list(trackId);
    expect(await statusOf()).toBe("draft");
    await service.delete(trackId, asset.id);
    expect(await statusOf()).toBe("draft");
  });
});
