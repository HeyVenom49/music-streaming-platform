import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DockerAudioTranscoder } from "../../src/modules/audio/transcode/docker-audio-transcoder.js";
import { mp3Header, tinyWav } from "../fixtures/audio.js";

const hasDocker =
  spawnSync("docker", ["version"], { stdio: "ignore" }).status === 0;

describe("DockerAudioTranscoder", () => {
  let root: string;
  let transcoder: DockerAudioTranscoder;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "sonara-docker-ffmpeg-"));
    transcoder = new DockerAudioTranscoder({
      dockerPath: "docker",
      image: "jrottenberg/ffmpeg:7.1-alpine",
      storageRoot: root,
      timeoutMs: 120_000,
    });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("rejects a path outside the storage root", async () => {
    await expect(transcoder.probe("/etc/passwd")).rejects.toThrow(
      "Invalid audio storage key",
    );
  });

  describe.skipIf(!hasDocker)("with Docker", () => {
    it("reports Docker as available", async () => {
      expect(await transcoder.binariesAvailable()).toBe(true);
    });

    it("probes and transcodes tinyWav", { timeout: 120_000 }, async () => {
      const inputPath = path.join(root, `${randomUUID()}.wav`);
      const outputPath = path.join(root, `${randomUUID()}.mp3`);
      // 8 samples is too short for libmp3lame to emit a probeable MP3.
      await writeFile(inputPath, tinyWav(8000));

      const probe = await transcoder.probe(inputPath);
      expect(probe.hasAudio).toBe(true);
      expect(probe.durationMs).toBeGreaterThan(0);
      expect(probe.channels).toBe(1);

      await transcoder.transcodeMp3(inputPath, outputPath, 1);
      expect(existsSync(outputPath)).toBe(true);

      const variant = await transcoder.probe(outputPath);
      expect(variant.hasAudio).toBe(true);
      expect(variant.durationMs).toBeGreaterThan(0);
    });

    it(
      "does not treat the mp3Header fixture as valid audio",
      {
        timeout: 120_000,
      },
      async () => {
        const inputPath = path.join(root, `${randomUUID()}.mp3`);
        await writeFile(inputPath, mp3Header());

        await expect(transcoder.probe(inputPath)).rejects.toThrow();
      },
    );
  });
});
