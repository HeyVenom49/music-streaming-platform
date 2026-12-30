import type { AudioProbe, AudioTranscoder } from "./audio-transcoder.js";
import { parseFfprobeJson } from "./parse-ffprobe.js";
import { commandSucceeds, runCommand } from "./run-command.js";

/** Runs host ffprobe/ffmpeg. Used in CI and the production image. */
export class FfmpegAudioTranscoder implements AudioTranscoder {
  constructor(
    private readonly options: {
      ffmpegPath: string;
      ffprobePath: string;
      timeoutMs: number;
    },
  ) {}

  public async binariesAvailable(): Promise<boolean> {
    const ffprobeOk = await commandSucceeds(
      this.options.ffprobePath,
      ["-version"],
      this.options.timeoutMs,
    );
    const ffmpegOk = await commandSucceeds(
      this.options.ffmpegPath,
      ["-version"],
      this.options.timeoutMs,
    );
    return ffprobeOk && ffmpegOk;
  }

  public async probe(filePath: string): Promise<AudioProbe> {
    const stdout = await runCommand(
      this.options.ffprobePath,
      [
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        filePath,
      ],
      this.options.timeoutMs,
    );
    return parseFfprobeJson(stdout);
  }

  public async transcodeMp3(
    inputPath: string,
    outputPath: string,
    channels: 1 | 2,
  ): Promise<void> {
    await runCommand(
      this.options.ffmpegPath,
      [
        "-nostdin",
        "-y",
        "-i",
        inputPath,
        "-vn",
        "-ac",
        String(channels),
        "-ar",
        "44100",
        "-b:a",
        "192k",
        "-codec:a",
        "libmp3lame",
        outputPath,
      ],
      this.options.timeoutMs,
    );
  }
}
