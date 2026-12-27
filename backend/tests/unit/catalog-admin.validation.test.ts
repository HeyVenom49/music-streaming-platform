import { describe, expect, it } from "vitest";

import {
  adminTrackListQuerySchema,
  createAlbumSchema,
  createArtistSchema,
  createGenreSchema,
  createTrackSchema,
  updateAlbumSchema,
  updateArtistSchema,
  updateGenreSchema,
  updateTrackSchema,
  updateTrackStatusSchema,
} from "../../src/modules/catalog/validators/catalog-admin.validation.js";

const ARTIST_1 = "0b0f3c9e-6d1c-4a43-9a53-5a3a6a1a2f10";
const ARTIST_2 = "1c1f3c9e-6d1c-4a43-9a53-5a3a6a1a2f11";
const ALBUM_1 = "2d2f3c9e-6d1c-4a43-9a53-5a3a6a1a2f12";
const GENRE_1 = "3e3f3c9e-6d1c-4a43-9a53-5a3a6a1a2f13";

describe("createArtistSchema & updateArtistSchema", () => {
  it("accepts valid artist fields and trims name", () => {
    expect(
      createArtistSchema.parse({
        name: "  Daft Punk  ",
        bio: "French duo",
        imageUrl: "https://cdn.example.com/daft.jpg",
      }),
    ).toEqual({
      name: "Daft Punk",
      bio: "French duo",
      imageUrl: "https://cdn.example.com/daft.jpg",
    });
  });

  it.each([
    ["empty name", { name: "   " }],
    ["javascript URL", { name: "A", imageUrl: "javascript:alert(1)" }],
    ["data URL", { name: "A", imageUrl: "data:image/png;base64,abc" }],
    ["unknown key", { name: "A", extra: true }],
  ])("rejects %s", (_label, body) => {
    expect(createArtistSchema.safeParse(body).success).toBe(false);
  });

  it("rejects an empty PATCH body and accepts clearing nullable fields", () => {
    expect(updateArtistSchema.safeParse({}).success).toBe(false);
    expect(updateArtistSchema.parse({ bio: null, imageUrl: null })).toEqual({
      bio: null,
      imageUrl: null,
    });
  });
});

describe("createAlbumSchema & updateAlbumSchema", () => {
  it("defaults albumType and validates real calendar dates", () => {
    expect(
      createAlbumSchema.parse({
        title: "Discovery",
        primaryArtistId: ARTIST_1,
        releaseDate: "2001-03-12",
      }),
    ).toEqual({
      title: "Discovery",
      primaryArtistId: ARTIST_1,
      albumType: "album",
      releaseDate: "2001-03-12",
    });
  });

  it.each(["2025-02-30", "2025-13-01", "2025-00-10", "not-a-date"])(
    "rejects invalid releaseDate %j",
    (releaseDate) => {
      expect(
        createAlbumSchema.safeParse({
          title: "Album",
          primaryArtistId: ARTIST_1,
          releaseDate,
        }).success,
      ).toBe(false);
    },
  );

  it("rejects an empty album PATCH body", () => {
    expect(updateAlbumSchema.safeParse({}).success).toBe(false);
  });
});

describe("createTrackSchema, updateTrackSchema & updateTrackStatusSchema", () => {
  it("applies defaults and accepts valid artists and genres", () => {
    expect(
      createTrackSchema.parse({
        title: "One More Time",
        durationMs: 320_000,
        artists: [
          { artistId: ARTIST_1, role: "primary" },
          { artistId: ARTIST_2, role: "featured" },
        ],
        genres: [GENRE_1],
      }),
    ).toEqual({
      title: "One More Time",
      durationMs: 320_000,
      albumId: null,
      discNumber: 1,
      trackNumber: null,
      isExplicit: false,
      artists: [
        { artistId: ARTIST_1, role: "primary" },
        { artistId: ARTIST_2, role: "featured" },
      ],
      genres: [GENRE_1],
    });
  });

  it.each([
    ["status on create", { title: "T", durationMs: 1000, status: "published" }],
    ["non-positive duration", { title: "T", durationMs: 0 }],
    [
      "duplicate artistId",
      {
        title: "T",
        durationMs: 1000,
        artists: [
          { artistId: ARTIST_1, role: "primary" },
          { artistId: ARTIST_1, role: "featured" },
        ],
      },
    ],
    [
      "two primary artists",
      {
        title: "T",
        durationMs: 1000,
        artists: [
          { artistId: ARTIST_1, role: "primary" },
          { artistId: ARTIST_2, role: "primary" },
        ],
      },
    ],
    [
      "duplicate genreId",
      { title: "T", durationMs: 1000, genres: [GENRE_1, GENRE_1] },
    ],
  ])("rejects %s", (_label, body) => {
    expect(createTrackSchema.safeParse(body).success).toBe(false);
  });

  it("rejects empty track PATCH and status on metadata PATCH", () => {
    expect(updateTrackSchema.safeParse({}).success).toBe(false);
    expect(updateTrackSchema.safeParse({ status: "published" }).success).toBe(
      false,
    );
    expect(updateTrackSchema.parse({ artists: [], genres: [] })).toEqual({
      artists: [],
      genres: [],
    });
  });

  it("validates track status transitions payload", () => {
    expect(updateTrackStatusSchema.parse({ status: "published" })).toEqual({
      status: "published",
    });
    expect(
      updateTrackStatusSchema.safeParse({ status: "archived" }).success,
    ).toBe(false);
  });
});

describe("adminTrackListQuerySchema", () => {
  it("accepts status combined with one filter and rejects two filters", () => {
    expect(
      adminTrackListQuerySchema.parse({ status: "draft", albumId: ALBUM_1 }),
    ).toEqual({
      limit: 20,
      offset: 0,
      status: "draft",
      albumId: ALBUM_1,
    });

    expect(
      adminTrackListQuerySchema.safeParse({
        status: "draft",
        albumId: ALBUM_1,
        genre: "rock",
      }).success,
    ).toBe(false);
  });
});

describe("createGenreSchema & updateGenreSchema", () => {
  it("accepts lowercase kebab-case slugs", () => {
    expect(
      createGenreSchema.parse({ name: "Indie Rock", slug: "indie-rock" }),
    ).toEqual({ name: "Indie Rock", slug: "indie-rock" });
  });

  it.each(["Indie Rock", "-rock", "rock-", "rock--pop", ""])(
    "rejects invalid slug %j",
    (slug) => {
      expect(createGenreSchema.safeParse({ name: "Rock", slug }).success).toBe(
        false,
      );
    },
  );

  it("rejects an empty genre PATCH body and names over 100 chars", () => {
    expect(updateGenreSchema.safeParse({}).success).toBe(false);
    expect(updateGenreSchema.safeParse({ name: "a".repeat(101) }).success).toBe(
      false,
    );
  });
});
