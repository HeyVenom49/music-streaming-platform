import type { AudioProbe } from "./audio-transcoder.js";

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  sample_rate?: string;
  channels?: number;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { duration?: string };
}

/** Reads ffprobe JSON. Human-readable logs are never parsed. */
export function parseFfprobeJson(stdout: string): AudioProbe {
  let parsed: FfprobeOutput;
  try {
    parsed = JSON.parse(stdout) as FfprobeOutput;
  } catch {
    throw new Error("ffprobe returned invalid JSON");
  }

  const audio = parsed.streams?.find((stream) => stream.codec_type === "audio");
  const durationSeconds = Number(parsed.format?.duration);
  const durationMs = Number.isFinite(durationSeconds)
    ? Math.round(durationSeconds * 1000)
    : 0;

  return {
    durationMs,
    codec: audio?.codec_name ?? "",
    sampleRateHz: Number(audio?.sample_rate) || 0,
    channels: audio?.channels ?? 0,
    hasAudio: Boolean(audio),
  };
}
