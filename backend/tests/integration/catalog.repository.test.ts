import { randomUUID } from "node:crypto";

import { inArray } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { albums } from "../../src/database/schema/catalog/albums.schema.js";
import { artists } from "../../src/database/schema/catalog/artists.schema.js";
import { genres } from "../../src/database/schema/catalog/genres.schema.js";
import { trackArtists } from "../../src/database/schema/catalog/track-artists.schema.js";
import { trackGenres } from "../../src/database/schema/catalog/track-genres.schema.js";
import { tracks } from "../../src/database/schema/catalog/tracks.schema.js";
import { DrizzleCatalogRepository } from "../../src/modules/catalog/repository/catalog.repository.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const repo = new DrizzleCatalogRepository(testDb);

describe("DrizzleCatalogRepository", () => {
  const createdArtistIds: string[] = [];
  const createdAlbumIds: string[] = [];
  const createdTrackIds: string[] = [];
  const createdGenreIds: string[] = [];

  const suffix = () => randomUUID().replaceAll("-", "").slice(0, 12);

  async function insertArtist(name: string) {
    const [row] = await testDb
      .insert(artists)
      .values({ name, bio: null, imageUrl: null })
      .returning();
    createdArtistIds.push(row.id);
    return row;
  }

  async function insertAlbum(title: string, primaryArtistId: string) {
    const [row] = await testDb
      .insert(albums)
      .values({ title, primaryArtistId })
      .returning();
    createdAlbumIds.push(row.id);
    return row;
  }

  async function insertTrack(options: {
    title: string;
    albumId?: string | null;
    durationMs?: number;
    discNumber?: number;
    trackNumber?: number | null;
    isExplicit?: boolean;
    status?: "draft" | "processing" | "published" | "unavailable";
  }) {
    const [row] = await testDb
      .insert(tracks)
      .values({
        title: options.title,
        albumId: options.albumId ?? null,
        durationMs: options.durationMs ?? 180_000,
        discNumber: options.discNumber ?? 1,
        trackNumber: options.trackNumber ?? null,
        isExplicit: options.isExplicit ?? false,
        status: options.status ?? "published",
      })
      .returning();
    createdTrackIds.push(row.id);
    return row;
  }

  async function insertGenre(name: string, slug: string) {
    const [row] = await testDb
      .insert(genres)
      .values({ name, slug, description: null })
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

  it("orders artists with the same name by id and fetches limit + 1 rows", async () => {
    const sharedName = `0000-cat-repo-same-${suffix()}`;
    const first = await insertArtist(sharedName);
    const second = await insertArtist(sharedName);
    const expectedIds = [first.id, second.id].sort();

    const all = await repo.listArtists({ limit: 50, offset: 0 });
    const matched = all.filter((artist) => artist.name === sharedName);
    expect(matched.map((artist) => artist.id)).toEqual(expectedIds);

    const lookahead = await repo.listArtists({ limit: 1, offset: 0 });
    expect(lookahead).toHaveLength(2);
  });

  it("returns null for an unknown artist id", async () => {
    await expect(repo.findArtistById(randomUUID())).resolves.toBeNull();
  });

  it("filters albums by primaryArtistId only, ignoring featured credits", async () => {
    const id = suffix();
    const primary = await insertArtist(`cat-repo-primary-${id}`);
    const other = await insertArtist(`cat-repo-other-${id}`);

    const ownAlbum = await insertAlbum(`cat-repo-own-${id}`, primary.id);
    const otherAlbum = await insertAlbum(`cat-repo-other-alb-${id}`, other.id);
    const featuredTrack = await insertTrack({
      title: `cat-repo-feat-${id}`,
      albumId: otherAlbum.id,
      status: "published",
    });

    await testDb.insert(trackArtists).values([
      { trackId: featuredTrack.id, artistId: other.id, role: "primary" },
      { trackId: featuredTrack.id, artistId: primary.id, role: "featured" },
    ]);

    const rows = await repo.listAlbums({
      limit: 20,
      offset: 0,
      artistId: primary.id,
    });

    expect(rows.map((album) => album.id)).toEqual([ownAlbum.id]);
    expect(rows[0].primaryArtist).toEqual({
      id: primary.id,
      name: primary.name,
    });
  });

  it("returns a published track and hides draft, processing, and unavailable tracks", async () => {
    const id = suffix();
    const published = await insertTrack({
      title: `cat-repo-pub-${id}`,
      status: "published",
    });
    const draft = await insertTrack({
      title: `cat-repo-draft-${id}`,
      status: "draft",
    });
    const processing = await insertTrack({
      title: `cat-repo-proc-${id}`,
      status: "processing",
    });
    const unavailable = await insertTrack({
      title: `cat-repo-unavail-${id}`,
      status: "unavailable",
    });

    const found = await repo.findPublishedTrackById(published.id);
    expect(found).toEqual({
      id: published.id,
      title: published.title,
      durationMs: 180_000,
      discNumber: 1,
      trackNumber: null,
      isExplicit: false,
      album: null,
      artists: [],
      genres: [],
    });

    await expect(repo.findPublishedTrackById(draft.id)).resolves.toBeNull();
    await expect(
      repo.findPublishedTrackById(processing.id),
    ).resolves.toBeNull();
    await expect(
      repo.findPublishedTrackById(unavailable.id),
    ).resolves.toBeNull();
  });

  it("orders track artists primary-first and track genres by name", async () => {
    const id = suffix();
    const zPrimary = await insertArtist(`cat-repo-z-primary-${id}`);
    const bFeatured = await insertArtist(`cat-repo-b-feat-${id}`);
    const aFeatured = await insertArtist(`cat-repo-a-feat-${id}`);
    const rock = await insertGenre(
      `cat-repo-rock-${id}`,
      `cat-repo-rock-${id}`,
    );
    const ambient = await insertGenre(
      `cat-repo-ambient-${id}`,
      `cat-repo-ambient-${id}`,
    );

    const track = await insertTrack({
      title: `cat-repo-credits-${id}`,
      status: "published",
    });

    await testDb.insert(trackArtists).values([
      { trackId: track.id, artistId: bFeatured.id, role: "featured" },
      { trackId: track.id, artistId: zPrimary.id, role: "primary" },
      { trackId: track.id, artistId: aFeatured.id, role: "featured" },
    ]);
    await testDb.insert(trackGenres).values([
      { trackId: track.id, genreId: rock.id },
      { trackId: track.id, genreId: ambient.id },
    ]);

    const found = await repo.findPublishedTrackById(track.id);
    expect(found?.artists).toEqual([
      { id: zPrimary.id, name: zPrimary.name, role: "primary" },
      { id: aFeatured.id, name: aFeatured.name, role: "featured" },
      { id: bFeatured.id, name: bFeatured.name, role: "featured" },
    ]);
    expect(found?.genres).toEqual([
      { id: ambient.id, name: ambient.name, slug: ambient.slug },
      { id: rock.id, name: rock.name, slug: rock.slug },
    ]);
  });

  it("omits drafts from album tracks and orders by disc, track number nulls last, title", async () => {
    const id = suffix();
    const artist = await insertArtist(`cat-repo-alb-artist-${id}`);
    const album = await insertAlbum(`cat-repo-album-${id}`, artist.id);

    const disc2 = await insertTrack({
      title: `cat-repo-d2t1-${id}`,
      albumId: album.id,
      discNumber: 2,
      trackNumber: 1,
      status: "published",
    });
    const disc1Null = await insertTrack({
      title: `cat-repo-d1null-${id}`,
      albumId: album.id,
      discNumber: 1,
      trackNumber: null,
      status: "published",
    });
    const disc1Track2 = await insertTrack({
      title: `cat-repo-d1t2-${id}`,
      albumId: album.id,
      discNumber: 1,
      trackNumber: 2,
      status: "published",
    });
    const disc1Track1 = await insertTrack({
      title: `cat-repo-d1t1-${id}`,
      albumId: album.id,
      discNumber: 1,
      trackNumber: 1,
      status: "published",
    });
    await insertTrack({
      title: `cat-repo-draft-on-album-${id}`,
      albumId: album.id,
      discNumber: 1,
      trackNumber: 3,
      status: "draft",
    });

    const albumTracks = await repo.listPublishedAlbumTracks(album.id);
    expect(albumTracks.map((track) => track.id)).toEqual([
      disc1Track1.id,
      disc1Track2.id,
      disc1Null.id,
      disc2.id,
    ]);
  });

  it("matches genre slugs case-sensitively and filters published tracks", async () => {
    const id = suffix();
    const slug = `rock-${id}`;
    const genre = await insertGenre(`cat-repo-genre-${id}`, slug);
    const artist = await insertArtist(`cat-repo-track-artist-${id}`);

    const track = await insertTrack({
      title: `cat-repo-by-genre-${id}`,
      status: "published",
    });
    await insertTrack({
      title: `cat-repo-hidden-${id}`,
      status: "draft",
    });

    await testDb.insert(trackGenres).values({
      trackId: track.id,
      genreId: genre.id,
    });
    await testDb.insert(trackArtists).values({
      trackId: track.id,
      artistId: artist.id,
      role: "featured",
    });

    await expect(repo.findGenreBySlug(slug)).resolves.toEqual({
      id: genre.id,
      name: genre.name,
      slug,
      description: null,
    });
    await expect(repo.findGenreBySlug(slug.toUpperCase())).resolves.toBeNull();

    const byGenre = await repo.listPublishedTracks({
      limit: 20,
      offset: 0,
      genre: slug,
    });
    expect(byGenre.map((item) => item.id)).toEqual([track.id]);

    const byArtist = await repo.listPublishedTracks({
      limit: 20,
      offset: 0,
      artistId: artist.id,
    });
    expect(byArtist.map((item) => item.id)).toEqual([track.id]);

    const unknownAlbum = await repo.listPublishedTracks({
      limit: 20,
      offset: 0,
      albumId: randomUUID(),
    });
    expect(unknownAlbum).toEqual([]);
  });
});
