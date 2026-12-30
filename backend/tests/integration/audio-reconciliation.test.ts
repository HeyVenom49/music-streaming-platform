import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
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
import { DrizzleAudioAdminRepository } from "../../src/modules/audio/repository/audio-admin.repository.js";
import { AudioReconciliationService } from "../../src/modules/audio/services/audio-reconciliation.service.js";
import type { AudioStorage } from "../../src/modules/audio/storage/audio-storage.js";
import { LocalAudioStorage } from "../../src/modules/audio/storage/local-audio-storage.js";
import type { InsertAudioAssetInput } from "../../src/modules/audio/types/audio-admin.types.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const repo = new DrizzleAudioAdminRepository(testDb);
const logger = pino({ level: "silent" });

describe("AudioReconciliationService", () => {
  const trackIds: string[] = [];
  let root: string;
  let storage: LocalAudioStorage;
  let service: AudioReconciliationService;

  async function insertTrack() {
    const [track] = await testDb
      .insert(tracks)
      .values({ title: `aud-rec-${randomUUID()}`, durationMs: 180_000 })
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

  async function insertAsset(
    trackId: string,
    options: {
      createdAt?: Date;
      status?: "uploaded" | "processing" | "ready" | "failed";
      withFile?: boolean;
    } = {},
  ) {
    const input = assetInput(trackId);
    const asset = await repo.insertUploaded(input);
    if (options.createdAt || options.status) {
      await testDb
        .update(audioAssets)
        .set({
          ...(options.createdAt ? { createdAt: options.createdAt } : {}),
          ...(options.status ? { status: options.status } : {}),
        })
        .where(eq(audioAssets.id, asset.id));
    }
    if (options.withFile) {
      await mkdir(path.dirname(storage.resolve(input.storageKey)), {
        recursive: true,
      });
      await writeFile(storage.resolve(input.storageKey), "audio-bytes");
    }
    return input;
  }

  async function writePermanent(storageKey: string, minutesAgo?: number) {
    const filePath = storage.resolve(storageKey);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, "orphan-bytes");
    if (minutesAgo !== undefined) await backdate(filePath, minutesAgo);
    return filePath;
  }

  async function writeTemp(minutesAgo?: number) {
    const filePath = path.join(storage.tempDir(), randomUUID());
    await writeFile(filePath, "temp-bytes");
    if (minutesAgo !== undefined) await backdate(filePath, minutesAgo);
    return filePath;
  }

  async function backdate(filePath: string, minutesAgo: number) {
    const when = new Date(Date.now() - minutesAgo * 60_000);
    await utimes(filePath, when, when);
  }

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
    root = await mkdtemp(path.join(os.tmpdir(), "sonara-audio-rec-"));
    storage = new LocalAudioStorage(root);
    service = new AudioReconciliationService(repo, storage, logger, {
      graceMinutes: 15,
      tempGraceMinutes: 60,
    });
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

  it("deletes a stale uploaded row whose file is missing", async () => {
    const input = await insertAsset(await insertTrack(), {
      createdAt: new Date(Date.now() - 16 * 60_000),
    });

    await service.run();

    expect(await repo.findByTrackAndId(input.trackId, input.id)).toBeNull();
  });

  it("leaves a fresh uploaded row whose file is missing", async () => {
    const input = await insertAsset(await insertTrack(), {
      createdAt: new Date(Date.now() - 5 * 60_000),
    });

    await service.run();

    expect(await repo.findByTrackAndId(input.trackId, input.id)).not.toBeNull();
  });

  it("leaves an uploaded row whose file exists", async () => {
    const input = await insertAsset(await insertTrack(), {
      createdAt: new Date(Date.now() - 16 * 60_000),
      withFile: true,
    });

    await service.run();

    expect(await repo.findByTrackAndId(input.trackId, input.id)).not.toBeNull();
    expect(existsSync(storage.resolve(input.storageKey))).toBe(true);
  });

  it.each(["processing", "ready", "failed"] as const)(
    "does not delete a %s row with a missing file",
    async (status) => {
      const input = await insertAsset(await insertTrack(), {
        createdAt: new Date(Date.now() - 16 * 60_000),
        status,
      });

      await service.run();

      expect(
        await repo.findByTrackAndId(input.trackId, input.id),
      ).not.toBeNull();
    },
  );

  it("deletes a stale permanent file with no DB row", async () => {
    const storageKey = `originals/${randomUUID()}/${randomUUID()}`;
    const filePath = await writePermanent(storageKey, 16);

    const result = await service.run();

    expect(result.permanentFilesRemoved).toBe(1);
    expect(existsSync(filePath)).toBe(false);
  });

  it("leaves a fresh permanent file with no DB row", async () => {
    const storageKey = `originals/${randomUUID()}/${randomUUID()}`;
    const filePath = await writePermanent(storageKey);

    const result = await service.run();

    expect(result.permanentFilesRemoved).toBe(0);
    expect(existsSync(filePath)).toBe(true);
  });

  it("deletes a stale temp file and leaves a fresh temp file", async () => {
    const stale = await writeTemp(61);
    const fresh = await writeTemp();

    const result = await service.run();

    expect(result.tempFilesRemoved).toBe(1);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });

  it("continues after one permanent delete fails", async () => {
    const storageKey = `originals/${randomUUID()}/${randomUUID()}`;
    await writePermanent(storageKey, 16);
    const staleTemp = await writeTemp(61);
    let failed = false;
    const failing = new AudioReconciliationService(
      repo,
      storageWith({
        delete: async (key) => {
          if (!failed) {
            failed = true;
            throw new Error("busy");
          }
          await storage.delete(key);
        },
      }),
      logger,
      { graceMinutes: 15, tempGraceMinutes: 60 },
    );

    const result = await failing.run();

    expect(result.tempFilesRemoved).toBe(1);
    expect(existsSync(staleTemp)).toBe(false);
  });

  it("deletes a stale orphan variant file", async () => {
    const storageKey = `variants/${randomUUID()}/mp3-192`;
    const filePath = await writePermanent(storageKey, 16);

    const result = await service.run();

    expect(result.permanentFilesRemoved).toBe(1);
    expect(existsSync(filePath)).toBe(false);
  });

  it("leaves a ready asset and its variant file", async () => {
    const input = await insertAsset(await insertTrack(), {
      createdAt: new Date(Date.now() - 16 * 60_000),
      status: "ready",
      withFile: true,
    });
    const variantKey = `variants/${input.id}/mp3-192`;
    const variantPath = await writePermanent(variantKey, 16);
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

    await service.run();

    expect(await repo.findByTrackAndId(input.trackId, input.id)).not.toBeNull();
    expect(existsSync(storage.resolve(input.storageKey))).toBe(true);
    expect(existsSync(variantPath)).toBe(true);
  });

  it("rejects invalid configuration", () => {
    expect(
      () =>
        new AudioReconciliationService(repo, storage, logger, {
          graceMinutes: 0,
          tempGraceMinutes: 60,
        }),
    ).toThrow("Invalid audio reconciliation configuration");
  });
});
