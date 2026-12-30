import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import path from "node:path";

import type { Logger } from "pino";

import type { AudioStorage } from "../storage/audio-storage.js";
import type {
  AudioProbe,
  AudioTranscoder,
} from "../transcode/audio-transcoder.js";
import type {
  AudioProcessingRepository,
  ClaimedAudioAsset,
} from "../types/audio-processing.types.js";

const MINUTE_MS = 60_000;
const MAX_DURATION_MS = 86_400_000;
const VARIANT_FORMAT = "mp3";
const VARIANT_BITRATE = 192;

export interface AudioProcessingConfig {
  staleMinutes: number;
}

function variantStorageKey(assetId: string): string {
  return `variants/${assetId}/${VARIANT_FORMAT}-${VARIANT_BITRATE}`;
}

function isValidOriginal(probe: AudioProbe): boolean {
  return (
    probe.hasAudio &&
    probe.durationMs > 0 &&
    probe.durationMs <= MAX_DURATION_MS
  );
}

function isValidVariant(probe: AudioProbe): boolean {
  return probe.hasAudio && probe.durationMs > 0 && probe.channels >= 1;
}

/** Claims one uploaded asset, writes one MP3 variant, and marks it ready. */
export class AudioProcessingService {
  private readonly staleMs: number;

  constructor(
    private readonly repository: AudioProcessingRepository,
    private readonly storage: AudioStorage,
    private readonly transcoder: AudioTranscoder,
    private readonly logger: Logger,
    config: AudioProcessingConfig,
  ) {
    if (!Number.isInteger(config.staleMinutes) || config.staleMinutes < 1) {
      throw new Error("Invalid audio processing configuration");
    }

    this.staleMs = config.staleMinutes * MINUTE_MS;
  }

  public async run(now: Date = new Date()): Promise<void> {
    if (!(await this.transcoder.binariesAvailable())) {
      this.logger.warn(
        "Audio processing skipped; ffmpeg or ffprobe is unavailable",
      );
      return;
    }

    await this.resetStale(now);

    const claimed = await this.repository.claimNextUploaded();
    if (!claimed) return;

    await this.processClaimed(claimed);
  }

  private async resetStale(now: Date): Promise<void> {
    const stale = await this.repository.listStaleProcessing(
      new Date(now.getTime() - this.staleMs),
    );

    for (const asset of stale) {
      try {
        const keys = new Set(
          await this.repository.listVariantStorageKeys(asset.id),
        );
        keys.add(variantStorageKey(asset.id));
        for (const storageKey of keys) {
          await this.storage.delete(storageKey);
        }

        await this.repository.resetStaleProcessing(asset.id);
      } catch {
        this.logger.error(
          { assetId: asset.id },
          "Failed to reset stale audio processing",
        );
      }
    }
  }

  private async processClaimed(claimed: ClaimedAudioAsset): Promise<void> {
    const variantKey = variantStorageKey(claimed.id);
    let tempPath: string | null = null;

    try {
      if (!(await this.storage.exists(claimed.storageKey))) {
        await this.fail(claimed.id, variantKey, tempPath);
        return;
      }

      const originalPath = this.storage.resolve(claimed.storageKey);
      const original = await this.transcoder.probe(originalPath);
      if (!isValidOriginal(original)) {
        await this.fail(claimed.id, variantKey, tempPath);
        return;
      }

      tempPath = path.join(this.storage.tempDir(), `${randomUUID()}.mp3`);
      const channels: 1 | 2 = original.channels >= 2 ? 2 : 1;
      await this.transcoder.transcodeMp3(originalPath, tempPath, channels);

      await this.storage.save(tempPath, variantKey);
      tempPath = null;

      const variantPath = this.storage.resolve(variantKey);
      const variant = await this.transcoder.probe(variantPath);
      const info = await stat(variantPath);
      if (
        !isValidVariant(variant) ||
        variant.sampleRateHz < 1 ||
        info.size < 1
      ) {
        await this.fail(claimed.id, variantKey, tempPath);
        return;
      }

      await this.repository.completeReady({
        assetId: claimed.id,
        trackId: claimed.trackId,
        durationMs: Math.max(1, Math.round(original.durationMs)),
        variant: {
          sampleRateHz: variant.sampleRateHz,
          channels: variant.channels,
          fileSizeBytes: info.size,
          storageKey: variantKey,
        },
      });
    } catch {
      await this.fail(claimed.id, variantKey, tempPath);
    }
  }

  private async fail(
    assetId: string,
    variantKey: string,
    tempPath: string | null,
  ): Promise<void> {
    if (tempPath) {
      try {
        await this.storage.deleteTempFile(tempPath);
      } catch {
        this.logger.error({ assetId }, "Failed to delete temp audio file");
      }
    }

    try {
      await this.storage.delete(variantKey);
    } catch {
      this.logger.error({ assetId }, "Failed to delete variant audio file");
    }

    await this.repository.markFailed(assetId);
    this.logger.error({ assetId }, "Audio processing failed");
  }
}
