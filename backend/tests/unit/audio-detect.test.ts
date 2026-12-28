import { describe, expect, it } from "vitest";

import {
  detectAudioType,
  sanitizeSourceFileName,
} from "../../src/modules/audio/detect-audio-type.js";

describe("detectAudioType", () => {
  it("detects WAV from RIFF....WAVE magic bytes", () => {
    const header = Buffer.alloc(12);
    header.write("RIFF", 0);
    header.write("WAVE", 8);
    expect(detectAudioType(header)).toEqual({ mimeType: "audio/wav" });
  });

  it("detects FLAC from fLaC magic bytes", () => {
    expect(detectAudioType(Buffer.from("fLaCxxxx"))).toEqual({
      mimeType: "audio/flac",
    });
  });

  it("detects MP3 from an ID3 header", () => {
    expect(detectAudioType(Buffer.from("ID3xxxxx"))).toEqual({
      mimeType: "audio/mpeg",
    });
  });

  it("detects MP3 from an MPEG frame sync", () => {
    expect(detectAudioType(Buffer.from([0xff, 0xfb, 0x90, 0x00]))).toEqual({
      mimeType: "audio/mpeg",
    });
  });

  it("returns null for unrecognized bytes", () => {
    expect(detectAudioType(Buffer.from("not-audio"))).toBeNull();
  });

  it("rejects headers whose bytes only match after dropping the high bit", () => {
    expect(detectAudioType(Buffer.from([0xc9, 0x44, 0x33]))).toBeNull();
  });
});

describe("sanitizeSourceFileName", () => {
  it("keeps only the basename so path segments cannot survive", () => {
    expect(sanitizeSourceFileName("../../.env")).toBe(".env");
  });

  it("strips Windows path segments and control characters", () => {
    expect(sanitizeSourceFileName("..\\..\\master\u0000.wav")).toBe(
      "master.wav",
    );
  });

  it("trims surrounding whitespace", () => {
    expect(sanitizeSourceFileName("  master.wav  ")).toBe("master.wav");
  });

  it("falls back to upload when the name is empty after sanitize", () => {
    expect(sanitizeSourceFileName("   ")).toBe("upload");
  });

  it("truncates names longer than 255 characters", () => {
    const longName = `${"a".repeat(300)}.wav`;
    expect(sanitizeSourceFileName(longName)).toBe(longName.slice(0, 255));
  });
});
