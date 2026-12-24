import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";

import { testDb, closeTestDatabase } from "../setup/database.js";

import { artists } from "../../src/database/schema/catalog/artists.schema.js";
import { albums } from "../../src/database/schema/catalog/albums.schema.js";
import { tracks } from "../../src/database/schema/catalog/tracks.schema.js";
import { genres } from "../../src/database/schema/catalog/genres.schema.js";
import { trackArtists } from "../../src/database/schema/catalog/track-artists.schema.js";
import { trackGenres } from "../../src/database/schema/catalog/track-genres.schema.js";

describe("Music catalog database constraints", () => {
  let artistId: string;
  let albumId: string;
  let trackId: string;
  let genreId: string;

  const createdArtistIds: string[] = [];
  const createdAlbumIds: string[] = [];
  const createdTrackIds: string[] = [];
  const createdGenreIds: string[] = [];

  const suffix = () => randomUUID().replaceAll("-", "");

  async function createArtist(name = "Test Artist") {
    const [artist] = await testDb
      .insert(artists)
      .values({ name: `${name} ${suffix()}` })
      .returning();

    createdArtistIds.push(artist.id);
    return artist;
  }

  async function createAlbum(primaryArtistId: string) {
    const [album] = await testDb
      .insert(albums)
      .values({
        title: `Test Album ${suffix()}`,
        primaryArtistId,
      })
      .returning();

    createdAlbumIds.push(album.id);
    return album;
  }

  async function createTrack(
    options: {
      albumId?: string | null;
      trackNumber?: number | null;
      discNumber?: number;
      durationMs?: number;
    } = {},
  ) {
    const [track] = await testDb
      .insert(tracks)
      .values({
        title: `Test Track ${suffix()}`,
        albumId: options.albumId ?? null,
        durationMs: options.durationMs ?? 180_000,
        trackNumber: options.trackNumber ?? null,
        discNumber: options.discNumber ?? 1,
      })
      .returning();

    createdTrackIds.push(track.id);
    return track;
  }

  async function createGenre() {
    const value = suffix();

    const [genre] = await testDb
      .insert(genres)
      .values({
        name: `Test Genre ${value}`,
        slug: `test-genre-${value}`,
      })
      .returning();

    createdGenreIds.push(genre.id);
    return genre;
  }

  beforeEach(async () => {
    const artist = await createArtist();
    artistId = artist.id;

    const album = await createAlbum(artistId);
    albumId = album.id;

    const track = await createTrack({ albumId });
    trackId = track.id;

    const genre = await createGenre();
    genreId = genre.id;
  });

  afterEach(async () => {
    // Remove dependent records before their parents.
    if (createdTrackIds.length > 0) {
      await testDb.delete(tracks).where(
        // Each test run tracks its own fixtures.
        // IDs are collected below for cleanup.
        eq(tracks.id, createdTrackIds[0]),
      );

      for (const id of createdTrackIds.slice(1)) {
        await testDb.delete(tracks).where(eq(tracks.id, id));
      }
    }

    for (const id of createdAlbumIds) {
      await testDb.delete(albums).where(eq(albums.id, id));
    }

    for (const id of createdArtistIds) {
      await testDb.delete(artists).where(eq(artists.id, id));
    }

    for (const id of createdGenreIds) {
      await testDb.delete(genres).where(eq(genres.id, id));
    }

    createdTrackIds.length = 0;
    createdAlbumIds.length = 0;
    createdArtistIds.length = 0;
    createdGenreIds.length = 0;
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  it("should allow artists with the same name", async () => {
    const name = `Shared Artist ${suffix()}`;

    const first = await testDb.insert(artists).values({ name }).returning();

    createdArtistIds.push(first[0].id);

    const second = await testDb.insert(artists).values({ name }).returning();

    createdArtistIds.push(second[0].id);

    expect(first[0].id).not.toBe(second[0].id);
  });

  it("should reject an album with a nonexistent primary artist", async () => {
    await expect(
      testDb.insert(albums).values({
        title: "Invalid Album",
        primaryArtistId: randomUUID(),
      }),
    ).rejects.toThrow();
  });

  it("should reject tracks with non-positive duration", async () => {
    await expect(createTrack({ durationMs: 0 })).rejects.toThrow();

    await expect(createTrack({ durationMs: -100 })).rejects.toThrow();
  });

  it("should reject tracks with non-positive disc numbers", async () => {
    await expect(createTrack({ discNumber: 0 })).rejects.toThrow();
  });

  it("should reject tracks with non-positive track numbers", async () => {
    await expect(createTrack({ trackNumber: -1 })).rejects.toThrow();
  });

  it("should reject duplicate track numbers within the same album and disc", async () => {
    await createTrack({
      albumId,
      discNumber: 1,
      trackNumber: 1,
    });

    await expect(
      createTrack({
        albumId,
        discNumber: 1,
        trackNumber: 1,
      }),
    ).rejects.toThrow();
  });

  it("should allow the same track number on different discs", async () => {
    await createTrack({
      albumId,
      discNumber: 1,
      trackNumber: 1,
    });

    const second = await createTrack({
      albumId,
      discNumber: 2,
      trackNumber: 1,
    });

    expect(second.id).toBeDefined();
  });

  it("should allow singles without an album to reuse track numbers", async () => {
    const first = await createTrack({ trackNumber: 1 });
    const second = await createTrack({ trackNumber: 1 });

    expect(first.id).not.toBe(second.id);
  });

  it("should reject two primary artists for the same track", async () => {
    const secondArtist = await createArtist();

    await testDb.insert(trackArtists).values({
      trackId,
      artistId,
      role: "primary",
    });

    await expect(
      testDb.insert(trackArtists).values({
        trackId,
        artistId: secondArtist.id,
        role: "primary",
      }),
    ).rejects.toThrow();
  });

  it("should allow multiple featured artists", async () => {
    const firstFeatured = await createArtist();
    const secondFeatured = await createArtist();

    await testDb.insert(trackArtists).values([
      {
        trackId,
        artistId,
        role: "primary",
      },
      {
        trackId,
        artistId: firstFeatured.id,
        role: "featured",
      },
      {
        trackId,
        artistId: secondFeatured.id,
        role: "featured",
      },
    ]);

    const credits = await testDb
      .select()
      .from(trackArtists)
      .where(eq(trackArtists.trackId, trackId));

    expect(credits).toHaveLength(3);
  });

  it("should reject duplicate genre assignments for a track", async () => {
    await testDb.insert(trackGenres).values({
      trackId,
      genreId,
    });

    await expect(
      testDb.insert(trackGenres).values({
        trackId,
        genreId,
      }),
    ).rejects.toThrow();
  });

  it("should cascade genre deletion to track associations", async () => {
    await testDb.insert(trackGenres).values({
      trackId,
      genreId,
    });

    await testDb.delete(genres).where(eq(genres.id, genreId));

    createdGenreIds.splice(createdGenreIds.indexOf(genreId), 1);

    const associations = await testDb
      .select()
      .from(trackGenres)
      .where(eq(trackGenres.trackId, trackId));

    expect(associations).toHaveLength(0);
  });

  it("should prevent deleting an artist referenced by an album", async () => {
    await expect(
      testDb.delete(artists).where(eq(artists.id, artistId)),
    ).rejects.toThrow();
  });

  it("should prevent deleting an artist referenced by track credits", async () => {
    await testDb.insert(trackArtists).values({
      trackId,
      artistId,
      role: "primary",
    });

    await expect(
      testDb.delete(artists).where(eq(artists.id, artistId)),
    ).rejects.toThrow();
  });
});
