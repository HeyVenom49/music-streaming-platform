import { randomUUID } from "node:crypto";

import { inArray } from "drizzle-orm";
import pino from "pino";
import request from "supertest";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { env, type Env } from "../../src/config/env.js";
import { createApp } from "../../src/container.js";
import { albums } from "../../src/database/schema/catalog/albums.schema.js";
import { artists } from "../../src/database/schema/catalog/artists.schema.js";
import { genres } from "../../src/database/schema/catalog/genres.schema.js";
import { trackArtists } from "../../src/database/schema/catalog/track-artists.schema.js";
import { trackGenres } from "../../src/database/schema/catalog/track-genres.schema.js";
import { tracks } from "../../src/database/schema/catalog/tracks.schema.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const ORIGIN = "http://localhost:5173";
const BASE = "/api/v1";

const baseEnv: Env = {
  ...env,
  NODE_ENV: "test",
  JWT_ACCESS_SECRET: "test-secret-that-is-at-least-32-characters-long",
  JWT_ISSUER: "test-issuer",
  JWT_AUDIENCE: "test-audience",
  CORS_ALLOWED_ORIGINS: [ORIGIN],
  TRUST_PROXY: 0,
  REDIS_URL: undefined,
  RATE_LIMIT_CATALOG_MAX: 100_000,
};

const app = createApp({
  db: testDb,
  logger: pino({ level: "silent" }),
  env: baseEnv,
  checkDatabase: async () => undefined,
}).express;

describe("Catalog read API (HTTP)", () => {
  const createdArtistIds: string[] = [];
  const createdAlbumIds: string[] = [];
  const createdTrackIds: string[] = [];
  const createdGenreIds: string[] = [];

  const suffix = () => randomUUID().replaceAll("-", "").slice(0, 12);

  async function insertArtist(name: string) {
    const [row] = await testDb
      .insert(artists)
      .values({ name, bio: "Bio", imageUrl: null })
      .returning();
    createdArtistIds.push(row.id);
    return row;
  }

  async function insertAlbum(title: string, primaryArtistId: string) {
    const [row] = await testDb
      .insert(albums)
      .values({
        title,
        primaryArtistId,
        releaseDate: "2025-05-01",
      })
      .returning();
    createdAlbumIds.push(row.id);
    return row;
  }

  async function insertTrack(options: {
    title: string;
    albumId?: string | null;
    discNumber?: number;
    trackNumber?: number | null;
    status: "draft" | "processing" | "published" | "unavailable";
  }) {
    const [row] = await testDb
      .insert(tracks)
      .values({
        title: options.title,
        albumId: options.albumId ?? null,
        durationMs: 210_000,
        discNumber: options.discNumber ?? 1,
        trackNumber: options.trackNumber ?? null,
        isExplicit: false,
        status: options.status,
      })
      .returning();
    createdTrackIds.push(row.id);
    return row;
  }

  async function insertGenre(name: string, slug: string) {
    const [row] = await testDb
      .insert(genres)
      .values({ name, slug, description: "Genre description" })
      .returning();
    createdGenreIds.push(row.id);
    return row;
  }

  afterEach(async () => {
    if (createdTrackIds.length > 0) {
      await testDb.delete(tracks).where(inArray(tracks.id, createdTrackIds));
      createdTrackIds.length = 0;
    }
    if (createdAlbumIds.length > 0) {
      await testDb.delete(albums).where(inArray(albums.id, createdAlbumIds));
      createdAlbumIds.length = 0;
    }
    if (createdArtistIds.length > 0) {
      await testDb.delete(artists).where(inArray(artists.id, createdArtistIds));
      createdArtistIds.length = 0;
    }
    if (createdGenreIds.length > 0) {
      await testDb.delete(genres).where(inArray(genres.id, createdGenreIds));
      createdGenreIds.length = 0;
    }
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  it("returns a published track with Cache-Control and omits status and timestamps", async () => {
    const id = suffix();
    const artist = await insertArtist(`cat-http-artist-${id}`);
    const album = await insertAlbum(`cat-http-album-${id}`, artist.id);
    const genre = await insertGenre(
      `cat-http-genre-${id}`,
      `cat-http-genre-${id}`,
    );
    const track = await insertTrack({
      title: `cat-http-pub-${id}`,
      albumId: album.id,
      trackNumber: 1,
      status: "published",
    });
    await testDb.insert(trackArtists).values({
      trackId: track.id,
      artistId: artist.id,
      role: "primary",
    });
    await testDb.insert(trackGenres).values({
      trackId: track.id,
      genreId: genre.id,
    });

    const response = await request(app).get(`${BASE}/tracks/${track.id}`);

    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("public, max-age=60");
    expect(response.body).toEqual({
      success: true,
      data: {
        id: track.id,
        title: track.title,
        durationMs: 210_000,
        discNumber: 1,
        trackNumber: 1,
        isExplicit: false,
        album: { id: album.id, title: album.title },
        artists: [{ id: artist.id, name: artist.name, role: "primary" }],
        genres: [{ id: genre.id, name: genre.name, slug: genre.slug }],
      },
    });
    expect(response.body.data).not.toHaveProperty("status");
    expect(response.body.data).not.toHaveProperty("createdAt");
  });

  it.each(["draft", "processing", "unavailable"] as const)(
    "returns 404 for a %s track without leaking its title",
    async (status) => {
      const secretTitle = `cat-http-secret-${status}-${suffix()}`;
      const track = await insertTrack({ title: secretTitle, status });

      const response = await request(app).get(`${BASE}/tracks/${track.id}`);

      expect(response.status).toBe(404);
      expect(response.body).toEqual({
        success: false,
        error: { code: "NOT_FOUND", message: "Track not found" },
      });
      expect(JSON.stringify(response.body)).not.toContain(secretTitle);
    },
  );

  it("omits unpublished tracks on album detail and keeps disc/track order", async () => {
    const id = suffix();
    const artist = await insertArtist(`cat-http-alb-artist-${id}`);
    const album = await insertAlbum(`cat-http-alb-${id}`, artist.id);
    const disc2 = await insertTrack({
      title: `cat-http-d2-${id}`,
      albumId: album.id,
      discNumber: 2,
      trackNumber: 1,
      status: "published",
    });
    const disc1Null = await insertTrack({
      title: `cat-http-d1null-${id}`,
      albumId: album.id,
      discNumber: 1,
      trackNumber: null,
      status: "published",
    });
    const disc1First = await insertTrack({
      title: `cat-http-d1t1-${id}`,
      albumId: album.id,
      discNumber: 1,
      trackNumber: 1,
      status: "published",
    });
    await insertTrack({
      title: `cat-http-hidden-draft-${id}`,
      albumId: album.id,
      discNumber: 1,
      trackNumber: 2,
      status: "draft",
    });

    const response = await request(app).get(`${BASE}/albums/${album.id}`);

    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("public, max-age=60");
    expect(response.body.data.tracks.map((t: { id: string }) => t.id)).toEqual([
      disc1First.id,
      disc1Null.id,
      disc2.id,
    ]);
  });

  it("returns null album and null trackNumber for a standalone track with no credits", async () => {
    const id = suffix();
    const track = await insertTrack({
      title: `cat-http-solo-${id}`,
      albumId: null,
      trackNumber: null,
      status: "published",
    });

    const response = await request(app).get(`${BASE}/tracks/${track.id}`);

    expect(response.status).toBe(200);
    expect(response.body.data.album).toBeNull();
    expect(response.body.data.trackNumber).toBeNull();
    expect(response.body.data.artists).toEqual([]);
    expect(response.body.data.genres).toEqual([]);
  });

  it.each([
    `${BASE}/artists?limit=0`,
    `${BASE}/artists?limit=51`,
    `${BASE}/artists?limit=abc`,
    `${BASE}/artists?limit=1&limit=2`,
    `${BASE}/artists?offset=10001`,
    `${BASE}/artists?offset=`,
    `${BASE}/artists?unknown=1`,
  ])("rejects invalid pagination query %s with 400", async (path) => {
    const response = await request(app).get(path);

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      error: { code: "VALIDATION_ERROR" },
    });
  });

  it("sets hasMore accurately at the page boundary", async () => {
    const id = suffix();
    const artist = await insertArtist(`cat-http-page-artist-${id}`);
    await insertAlbum(`cat-http-page-1-${id}`, artist.id);
    await insertAlbum(`cat-http-page-2-${id}`, artist.id);
    await insertAlbum(`cat-http-page-3-${id}`, artist.id);

    const first = await request(app).get(
      `${BASE}/albums?artistId=${artist.id}&limit=2&offset=0`,
    );
    expect(first.status).toBe(200);
    expect(first.body.data.items).toHaveLength(2);
    expect(first.body.data.limit).toBe(2);
    expect(first.body.data.offset).toBe(0);
    expect(first.body.data.hasMore).toBe(true);

    const last = await request(app).get(
      `${BASE}/albums?artistId=${artist.id}&limit=2&offset=2`,
    );
    expect(last.status).toBe(200);
    expect(last.body.data.items).toHaveLength(1);
    expect(last.body.data.hasMore).toBe(false);
  });

  it("returns 404 for unknown ids and 400 for malformed ids", async () => {
    const missing = await request(app).get(`${BASE}/artists/${randomUUID()}`);
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({
      success: false,
      error: { code: "NOT_FOUND", message: "Artist not found" },
    });

    const malformed = await request(app).get(`${BASE}/artists/not-a-uuid`);
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("returns an empty page for an unknown filter and 400 for multiple track filters", async () => {
    const empty = await request(app).get(
      `${BASE}/albums?artistId=${randomUUID()}`,
    );
    expect(empty.status).toBe(200);
    expect(empty.body.data).toEqual({
      items: [],
      limit: 20,
      offset: 0,
      hasMore: false,
    });

    const multi = await request(app).get(
      `${BASE}/tracks?albumId=${randomUUID()}&genre=rock`,
    );
    expect(multi.status).toBe(400);
    expect(multi.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("fetches genres by exact case-sensitive slug and lists all genres", async () => {
    const slug = `cat-http-rock-${suffix()}`;
    const genre = await insertGenre(`cat-http-Rock-${suffix()}`, slug);

    const list = await request(app).get(`${BASE}/genres`);
    expect(list.status).toBe(200);
    expect(list.headers["cache-control"]).toBe("public, max-age=60");
    expect(list.body.data).toEqual(
      expect.arrayContaining([
        {
          id: genre.id,
          name: genre.name,
          slug,
          description: "Genre description",
        },
      ]),
    );

    const found = await request(app).get(`${BASE}/genres/${slug}`);
    expect(found.status).toBe(200);
    expect(found.body.data.slug).toBe(slug);

    const wrongCase = await request(app).get(
      `${BASE}/genres/${slug.toUpperCase()}`,
    );
    expect(wrongCase.status).toBe(404);
    expect(wrongCase.body.error.code).toBe("NOT_FOUND");

    const missing = await request(app).get(
      `${BASE}/genres/missing-${suffix()}`,
    );
    expect(missing.status).toBe(404);
  });

  it("serves public track lists without auth and returns artists/albums with no published tracks", async () => {
    const id = suffix();
    const artist = await insertArtist(`cat-http-empty-artist-${id}`);
    const album = await insertAlbum(`cat-http-empty-album-${id}`, artist.id);

    const tracksRes = await request(app).get(`${BASE}/tracks`);
    expect(tracksRes.status).toBe(200);

    const artistRes = await request(app).get(`${BASE}/artists/${artist.id}`);
    expect(artistRes.status).toBe(200);
    expect(artistRes.body.data.id).toBe(artist.id);

    const albumRes = await request(app).get(`${BASE}/albums/${album.id}`);
    expect(albumRes.status).toBe(200);
    expect(albumRes.body.data.tracks).toEqual([]);
  });
});
