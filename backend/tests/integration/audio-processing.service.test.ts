import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
import { DrizzleAudioProcessingRepository } from "../../src/modules/audio/repository/audio-processing.repository.js";
import { AudioProcessingService } from "../../src/modules/audio/services/audio-processing.service.js";
import { LocalAudioStorage } from "../../src/modules/audio/storage/local-audio-storage.js";
import type {
  AudioProbe,
  AudioTranscoder,
} from "../../src/modules/audio/transcode/audio-transcoder.js";
import { DockerAudioTranscoder } from "../../src/modules/audio/transcode/docker-audio-transcoder.js";
import { FfmpegAudioTranscoder } from "../../src/modules/audio/transcode/ffmpeg-audio-transcoder.js";
import type { InsertAudioAssetInput } from "../../src/modules/audio/types/audio-admin.types.js";
import { tinyWav } from "../fixtures/audio.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const adminRepo = new DrizzleAudioAdminRepository(testDb);
const processingRepo = new DrizzleAudioProcessingRepository(testDb);
const logger = pino({ level: "silent" });

const hasNativeFfmpeg =
  spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0 &&
  spawnSync("ffprobe", ["-version"], { stdio: "ignore" }).status === 0;
const hasDocker =
  spawnSync("docker", ["version"], { stdio: "ignore" }).status === 0;

const ORIGINAL_PROBE: AudioProbe = {
  durationMs: 1234,
  codec: "pcm_s16le",
  sampleRateHz: 8000,
  channels: 1,
  hasAudio: true,
};

const VARIANT_PROBE: AudioProbe = {
  durationMs: 1200,
  codec: "mp3",
  sampleRateHz: 44_100,
  channels: 1,
  hasAudio: true,
};

class FakeTranscoder implements AudioTranscoder {
  available = true;
  original: AudioProbe = { ...ORIGINAL_PROBE };
  variant: AudioProbe = { ...VARIANT_PROBE };
  failProbe = false;

  public async binariesAvailable(): Promise<boolean> {
    return this.available;
  }

  public async probe(filePath: string): Promise<AudioProbe> {
    if (this.failProbe) throw new Error("undecodable");
    return filePath.includes(`${path.sep}variants${path.sep}`)
      ? this.variant
      : this.original;
  }

  public async transcodeMp3(
    _inputPath: string,
    outputPath: string,
    _channels: 1 | 2,
  ): Promise<void> {
    await mkdir(path.dirname(outputPath), { recursive: true });
    await writeFile(outputPath, Buffer.alloc(256, 1));
  }
}

describe("AudioProcessingService", () => {
  const trackIds: string[] = [];
  let root: string;
  let storage: LocalAudioStorage;
  let transcoder: FakeTranscoder;
  let service: AudioProcessingService;

  async function insertTrack() {
    const [track] = await testDb
      .insert(tracks)
      .values({ title: `aud-proc-svc-${randomUUID()}`, durationMs: 180_000 })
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

  async function storeOriginal(storageKey: string, bytes = tinyWav()) {
    const filePath = storage.resolve(storageKey);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, bytes);
  }

  async function statusOf(assetId: string) {
    const [row] = await testDb
      .select({
        status: audioAssets.status,
        isActive: audioAssets.isActive,
      })
      .from(audioAssets)
      .where(eq(audioAssets.id, assetId));
    return row;
  }

  async function runUntilSettled(assetId: string) {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await service.run();
      const row = await statusOf(assetId);
      if (row && row.status !== "uploaded" && row.status !== "processing") {
        return row;
      }
    }
    throw new Error("asset was not processed");
  }

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "sonara-audio-proc-"));
    storage = new LocalAudioStorage(root);
    transcoder = new FakeTranscoder();
    service = new AudioProcessingService(
      processingRepo,
      storage,
      transcoder,
      logger,
      { staleMinutes: 15 },
    );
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

  it("rejects invalid configuration", () => {
    expect(
      () =>
        new AudioProcessingService(
          processingRepo,
          storage,
          transcoder,
          logger,
          { staleMinutes: 0 },
        ),
    ).toThrow("Invalid audio processing configuration");
  });

  it("leaves uploaded assets untouched when binaries are unavailable", async () => {
    const input = await insertUploaded();
    await storeOriginal(input.storageKey);
    transcoder.available = false;

    await service.run();

    expect(await statusOf(input.id)).toEqual({
      status: "uploaded",
      isActive: false,
    });
  });

  it("marks a probed upload ready with one mp3 variant and updates duration", async () => {
    const input = await insertUploaded();
    await storeOriginal(input.storageKey);

    const row = await runUntilSettled(input.id);
    expect(row).toEqual({ status: "ready", isActive: true });

    const variants = await testDb
      .select({
        format: audioVariants.format,
        codec: audioVariants.codec,
        bitrateKbps: audioVariants.bitrateKbps,
        mimeType: audioVariants.mimeType,
        sampleRateHz: audioVariants.sampleRateHz,
        channels: audioVariants.channels,
        storageKey: audioVariants.storageKey,
        status: audioVariants.status,
      })
      .from(audioVariants)
      .where(eq(audioVariants.audioAssetId, input.id));
    expect(variants).toEqual([
      {
        format: "mp3",
        codec: "mp3",
        bitrateKbps: 192,
        mimeType: "audio/mpeg",
        sampleRateHz: 44_100,
        channels: 1,
        storageKey: `variants/${input.id}/mp3-192`,
        status: "ready",
      },
    ]);
    expect(await storage.exists(`variants/${input.id}/mp3-192`)).toBe(true);

    const [track] = await testDb
      .select({ durationMs: tracks.durationMs })
      .from(tracks)
      .where(eq(tracks.id, input.trackId));
    expect(track?.durationMs).toBe(1234);
  });

  it("marks an undecodable probe failed and allows a new upload", async () => {
    const input = await insertUploaded();
    await storeOriginal(input.storageKey);
    transcoder.failProbe = true;

    expect(await runUntilSettled(input.id)).toEqual({
      status: "failed",
      isActive: false,
    });
    expect(await storage.exists(`variants/${input.id}/mp3-192`)).toBe(false);

    const replacement = await insertUploaded(input.trackId);
    expect(replacement.trackId).toBe(input.trackId);
  });

  it("marks a missing original failed", async () => {
    const input = await insertUploaded();

    expect(await runUntilSettled(input.id)).toEqual({
      status: "failed",
      isActive: false,
    });
  });

  it("resets stale processing and claims it again", async () => {
    const input = await insertUploaded();
    await storeOriginal(input.storageKey);
    const variantKey = `variants/${input.id}/mp3-192`;
    await storeOriginal(variantKey, Buffer.alloc(32, 1));
    await testDb.insert(audioVariants).values({
      audioAssetId: input.id,
      format: "mp3",
      codec: "mp3",
      bitrateKbps: 192,
      sampleRateHz: 44_100,
      channels: 1,
      mimeType: "audio/mpeg",
      fileSizeBytes: 32,
      storageProvider: "local",
      storageKey: variantKey,
      status: "processing",
    });
    await testDb
      .update(audioAssets)
      .set({
        status: "processing",
        isActive: false,
        updatedAt: new Date("2020-01-01T00:00:00.000Z"),
      })
      .where(eq(audioAssets.id, input.id));

    const row = await runUntilSettled(input.id);
    expect(row).toEqual({ status: "ready", isActive: true });
    expect(await storage.exists(variantKey)).toBe(true);
  });
});

describe.skipIf(!hasNativeFfmpeg && !hasDocker)(
  "AudioProcessingService with real ffmpeg",
  () => {
    const trackIds: string[] = [];
    let root: string;
    let storage: LocalAudioStorage;
    let service: AudioProcessingService;

    async function insertTrack() {
      const [track] = await testDb
        .insert(tracks)
        .values({ title: `aud-proc-real-${randomUUID()}`, durationMs: 180_000 })
        .returning({ id: tracks.id });
      trackIds.push(track.id);
      return track.id;
    }

    beforeEach(async () => {
      root = await mkdtemp(path.join(os.tmpdir(), "sonara-audio-proc-real-"));
      storage = new LocalAudioStorage(root);
      const transcoder = hasNativeFfmpeg
        ? new FfmpegAudioTranscoder({
            ffmpegPath: "ffmpeg",
            ffprobePath: "ffprobe",
            timeoutMs: 120_000,
          })
        : new DockerAudioTranscoder({
            dockerPath: "docker",
            image: "jrottenberg/ffmpeg:7.1-alpine",
            storageRoot: root,
            timeoutMs: 120_000,
          });
      service = new AudioProcessingService(
        processingRepo,
        storage,
        transcoder,
        logger,
        { staleMinutes: 15 },
      );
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

    it(
      "transcodes tinyWav with real ffmpeg",
      { timeout: 180_000 },
      async () => {
        const trackId = await insertTrack();
        const id = randomUUID();
        const storageKey = `originals/${trackId}/${id}`;
        await adminRepo.insertUploaded({
          id,
          trackId,
          sourceFileName: "master.wav",
          mimeType: "audio/wav",
          fileSizeBytes: 1024,
          checksumSha256: "a".repeat(64),
          storageProvider: "local",
          storageKey,
        });
        const originalPath = storage.resolve(storageKey);
        await mkdir(path.dirname(originalPath), { recursive: true });
        await writeFile(originalPath, tinyWav(8000));

        let row: { status: string; isActive: boolean } | undefined;
        for (let attempt = 0; attempt < 10; attempt += 1) {
          await service.run();
          const [current] = await testDb
            .select({
              status: audioAssets.status,
              isActive: audioAssets.isActive,
            })
            .from(audioAssets)
            .where(eq(audioAssets.id, id));
          if (
            current &&
            current.status !== "uploaded" &&
            current.status !== "processing"
          ) {
            row = current;
            break;
          }
        }
        expect(row).toEqual({ status: "ready", isActive: true });
        expect(await storage.exists(`variants/${id}/mp3-192`)).toBe(true);
      },
    );
  },
);

afterAll(async () => {
  await closeTestDatabase();
});
