import { mkdir } from "node:fs/promises";
import path from "node:path";

import type { AudioProbe, AudioTranscoder } from "./audio-transcoder.js";
import { parseFfprobeJson } from "./parse-ffprobe.js";
import { commandSucceeds, runCommand } from "./run-command.js";

const CONTAINER_ROOT = "/audio";

/** Runs ffprobe/ffmpeg in Docker so the host does not need those binaries. */
export class DockerAudioTranscoder implements AudioTranscoder {
  private readonly storageRoot: string;

  constructor(
    private readonly options: {
      dockerPath: string;
      image: string;
      storageRoot: string;
      timeoutMs: number;
    },
  ) {
    this.storageRoot = path.resolve(options.storageRoot);
  }

  public async binariesAvailable(): Promise<boolean> {
    return commandSucceeds(
      this.options.dockerPath,
      ["version"],
      this.options.timeoutMs,
    );
  }

  public async probe(filePath: string): Promise<AudioProbe> {
    const stdout = await this.run("ffprobe", [
      "-v",
      "error",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      this.toContainerPath(filePath),
    ]);
    return parseFfprobeJson(stdout);
  }

  public async transcodeMp3(
    inputPath: string,
    outputPath: string,
    channels: 1 | 2,
  ): Promise<void> {
    await mkdir(path.dirname(path.resolve(outputPath)), { recursive: true });
    await this.run("ffmpeg", [
      "-nostdin",
      "-y",
      "-i",
      this.toContainerPath(inputPath),
      "-vn",
      "-ac",
      String(channels),
      "-ar",
      "44100",
      "-b:a",
      "192k",
      "-codec:a",
      "libmp3lame",
      this.toContainerPath(outputPath),
    ]);
  }

  private toContainerPath(filePath: string): string {
    const resolved = path.resolve(filePath);
    const relative = path.relative(this.storageRoot, resolved);
    if (
      relative.startsWith("..") ||
      path.isAbsolute(relative) ||
      relative.length === 0
    ) {
      throw new Error("Invalid audio storage key");
    }
    return `${CONTAINER_ROOT}/${relative.split(path.sep).join("/")}`;
  }

  private run(
    entrypoint: "ffmpeg" | "ffprobe",
    args: string[],
  ): Promise<string> {
    return runCommand(
      this.options.dockerPath,
      [
        "run",
        "--rm",
        "-v",
        `${this.storageRoot}:${CONTAINER_ROOT}`,
        "--entrypoint",
        entrypoint,
        this.options.image,
        ...args,
      ],
      this.options.timeoutMs,
    );
  }
}
