import path from "node:path";

import type { DetectedAudio } from "./types/audio-admin.types.js";

/**
 * Identifies WAV, FLAC, or MP3 from the first bytes of the file.
 * Client `Content-Type` is ignored because it is attacker-controlled.
 */
export function detectAudioType(header: Buffer): DetectedAudio | null {
  if (
    header.length >= 12 &&
    header.subarray(0, 4).toString("latin1") === "RIFF" &&
    header.subarray(8, 12).toString("latin1") === "WAVE"
  ) {
    return { mimeType: "audio/wav" };
  }

  if (
    header.length >= 4 &&
    header.subarray(0, 4).toString("latin1") === "fLaC"
  ) {
    return { mimeType: "audio/flac" };
  }

  if (
    header.length >= 3 &&
    header.subarray(0, 3).toString("latin1") === "ID3"
  ) {
    return { mimeType: "audio/mpeg" };
  }

  // MPEG frame sync: 11 bits set (0xFF followed by the top 3 bits of byte 1).
  if (header.length >= 2 && header[0] === 0xff && (header[1] & 0xe0) === 0xe0) {
    return { mimeType: "audio/mpeg" };
  }

  return null;
}

/**
 * Keeps a display name only. The stored path uses UUIDs, never this string.
 */
export function sanitizeSourceFileName(originalName: string): string {
  const base = path.win32
    .basename(originalName)
    .replace(/\p{Cc}/gu, "")
    .trim()
    .slice(0, 255);
  return base.length > 0 ? base : "upload";
}
