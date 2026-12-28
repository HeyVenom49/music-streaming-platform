import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  audioAssetParamsSchema,
  audioTrackParamsSchema,
} from "../../src/modules/audio/validators/audio-admin.validation.js";

describe("audio admin params validation", () => {
  const id = randomUUID();
  const assetId = randomUUID();

  it("accepts valid UUIDs", () => {
    expect(audioTrackParamsSchema.safeParse({ id }).success).toBe(true);
    expect(audioAssetParamsSchema.safeParse({ id, assetId }).success).toBe(
      true,
    );
  });

  it("rejects malformed ids", () => {
    expect(audioTrackParamsSchema.safeParse({ id: "../x" }).success).toBe(
      false,
    );
    expect(
      audioAssetParamsSchema.safeParse({ id: "nope", assetId }).success,
    ).toBe(false);
    expect(
      audioAssetParamsSchema.safeParse({ id, assetId: "nope" }).success,
    ).toBe(false);
  });

  it("rejects unknown keys", () => {
    expect(audioTrackParamsSchema.safeParse({ id, assetId }).success).toBe(
      false,
    );
    expect(
      audioAssetParamsSchema.safeParse({ id, assetId, extra: "x" }).success,
    ).toBe(false);
  });
});
