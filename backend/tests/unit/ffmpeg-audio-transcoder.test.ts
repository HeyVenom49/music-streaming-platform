import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FfmpegAudioTranscoder } from "../../src/modules/audio/transcode/ffmpeg-audio-transcoder.js";
import { parseFfprobeJson } from "../../src/modules/audio/transcode/parse-ffprobe.js";
import { mp3Header, tinyWav } from "../fixtures/audio.js";

const hasNativeFfprobe =
  spawnSync("ffprobe", ["-version"], { stdio: "ignore" }).status === 0;

describe("parseFfprobeJson", () => {
  it("reads duration and the first audio stream", () => {
    expect(
      parseFfprobeJson(
        JSON.stringify({
          streams: [
            { codec_type: "video", codec_name: "h264" },
            {
              codec_type: "audio",
              codec_name: "pcm_s16le",
              sample_rate: "8000",
              channels: 1,
            },
          ],
          format: { duration: "0.001" },
        }),
      ),
    ).toEqual({
      durationMs: 1,
      codec: "pcm_s16le",
      sampleRateHz: 8000,
      channels: 1,
      hasAudio: true,
    });
  });

  it("rejects invalid JSON", () => {
    expect(() => parseFfprobeJson("not-json")).toThrow(
      "ffprobe returned invalid JSON",
    );
  });
});

describe("FfmpegAudioTranscoder", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "sonara-ffmpeg-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("reports binaries missing", async () => {
    const transcoder = new FfmpegAudioTranscoder({
      ffmpegPath: path.join(root, "missing-ffmpeg"),
      ffprobePath: path.join(root, "missing-ffprobe"),
      timeoutMs: 5_000,
    });

    expect(await transcoder.binariesAvailable()).toBe(false);
  });

  describe.skipIf(!hasNativeFfprobe)("with host ffmpeg", () => {
    const transcoder = new FfmpegAudioTranscoder({
      ffmpegPath: "ffmpeg",
      ffprobePath: "ffprobe",
      timeoutMs: 30_000,
    });

    it("probes and transcodes tinyWav", async () => {
      const inputPath = path.join(root, `${randomUUID()}.wav`);
      const outputPath = path.join(root, `${randomUUID()}.mp3`);
      // 8 samples is too short for libmp3lame to emit a probeable MP3.
      await writeFile(inputPath, tinyWav(8000));

      const probe = await transcoder.probe(inputPath);
      expect(probe.hasAudio).toBe(true);
      expect(probe.durationMs).toBeGreaterThan(0);
      expect(probe.channels).toBe(1);

      await transcoder.transcodeMp3(inputPath, outputPath, 1);
      const variant = await transcoder.probe(outputPath);
      expect(variant.hasAudio).toBe(true);
      expect(variant.durationMs).toBeGreaterThan(0);
    });

    it("does not treat the mp3Header fixture as valid audio", async () => {
      const inputPath = path.join(root, `${randomUUID()}.mp3`);
      await writeFile(inputPath, mp3Header());

      await expect(transcoder.probe(inputPath)).rejects.toThrow();
    });
  });
});
