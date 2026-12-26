import { describe, expect, it } from "vitest";

import {
  albumListQuerySchema,
  artistListQuerySchema,
  genreSlugParamsSchema,
  idParamsSchema,
  trackListQuerySchema,
} from "../../src/modules/catalog/validators/catalog.validation.js";

const ARTIST_ID = "0b0f3c9e-6d1c-4a43-9a53-5a3a6a1a2f10";
const ALBUM_ID = "1c1f3c9e-6d1c-4a43-9a53-5a3a6a1a2f11";

describe("artistListQuerySchema", () => {
  it("defaults an empty query", () => {
    expect(artistListQuerySchema.parse({})).toEqual({ limit: 20, offset: 0 });
  });

  it("accepts the maximum limit and offset", () => {
    expect(
      artistListQuerySchema.parse({ limit: "50", offset: "10000" }),
    ).toEqual({ limit: 50, offset: 10_000 });
  });

  it.each([
    { limit: "0" },
    { limit: "51" },
    { limit: "1.5" },
    { offset: "10001" },
    { extra: "1" },
  ])("rejects %j", (query) => {
    expect(artistListQuerySchema.safeParse(query).success).toBe(false);
  });
});

describe("albumListQuerySchema", () => {
  it("accepts a UUID artist filter", () => {
    expect(albumListQuerySchema.parse({ artistId: ARTIST_ID })).toEqual({
      limit: 20,
      offset: 0,
      artistId: ARTIST_ID,
    });
  });

  it("rejects a non-UUID artist filter", () => {
    expect(
      albumListQuerySchema.safeParse({ artistId: "not-a-uuid" }).success,
    ).toBe(false);
  });
});

describe("trackListQuerySchema", () => {
  it("accepts a single genre filter", () => {
    expect(trackListQuerySchema.parse({ genre: "rock" })).toEqual({
      limit: 20,
      offset: 0,
      genre: "rock",
    });
  });

  it("rejects more than one filter", () => {
    expect(
      trackListQuerySchema.safeParse({ albumId: ALBUM_ID, genre: "rock" })
        .success,
    ).toBe(false);
  });
});

describe("idParamsSchema", () => {
  it("accepts a UUID", () => {
    expect(idParamsSchema.parse({ id: ARTIST_ID })).toEqual({ id: ARTIST_ID });
  });

  it("rejects a malformed id", () => {
    expect(idParamsSchema.safeParse({ id: "not-a-uuid" }).success).toBe(false);
  });
});

describe("genreSlugParamsSchema", () => {
  it("accepts a slug", () => {
    expect(genreSlugParamsSchema.parse({ slug: "rock" })).toEqual({
      slug: "rock",
    });
  });

  it.each(["", "a".repeat(121)])("rejects %j", (slug) => {
    expect(genreSlugParamsSchema.safeParse({ slug }).success).toBe(false);
  });
});
