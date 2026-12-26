import { randomUUID } from "node:crypto";

import { inArray } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { albums } from "../../src/database/schema/catalog/albums.schema.js";
import { artists } from "../../src/database/schema/catalog/artists.schema.js";
import { tracks } from "../../src/database/schema/catalog/tracks.schema.js";
import {
  AlbumNotFoundError,
  ArtistNotFoundError,
  GenreNotFoundError,
  TrackNotFoundError,
} from "../../src/modules/catalog/errors/catalog.errors.js";
import { DrizzleCatalogRepository } from "../../src/modules/catalog/repository/catalog.repository.js";
import { CatalogService } from "../../src/modules/catalog/services/catalog.service.js";
import type {
  ArtistView,
  CatalogRepository,
} from "../../src/modules/catalog/types/catalog.types.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const service = new CatalogService(new DrizzleCatalogRepository(testDb));

describe("CatalogService", () => {
  const createdArtistIds: string[] = [];
  const createdAlbumIds: string[] = [];
  const createdTrackIds: string[] = [];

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
    status: "draft" | "processing" | "published" | "unavailable";
  }) {
    const [row] = await testDb
      .insert(tracks)
      .values({
        title: options.title,
        albumId: options.albumId ?? null,
        durationMs: 180_000,
        status: options.status,
      })
      .returning();
    createdTrackIds.push(row.id);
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
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  it("returns a published track and throws TrackNotFoundError for a draft without leaking its title", async () => {
    const id = suffix();
    const published = await insertTrack({
      title: `cat-svc-pub-${id}`,
      status: "published",
    });
    const draft = await insertTrack({
      title: "Hidden Draft Title",
      status: "draft",
    });

    const found = await service.getTrack(published.id);
    expect(found.id).toBe(published.id);
    expect(found.title).toBe(published.title);

    await expect(service.getTrack(draft.id)).rejects.toSatisfy(
      (error: unknown) => {
        expect(error).toBeInstanceOf(TrackNotFoundError);
        expect((error as Error).message).toBe("Track not found");
        expect((error as Error).message).not.toContain("Hidden Draft Title");
        return true;
      },
    );
  });

  it("returns only published tracks in album detail", async () => {
    const id = suffix();
    const artist = await insertArtist(`cat-svc-artist-${id}`);
    const album = await insertAlbum(`cat-svc-album-${id}`, artist.id);
    const published = await insertTrack({
      title: `cat-svc-alb-pub-${id}`,
      albumId: album.id,
      status: "published",
    });
    await insertTrack({
      title: `cat-svc-alb-draft-${id}`,
      albumId: album.id,
      status: "draft",
    });

    const detail = await service.getAlbum(album.id);
    expect(detail.id).toBe(album.id);
    expect(detail.tracks.map((track) => track.id)).toEqual([published.id]);
  });

  it("throws typed not-found errors for missing artists, albums, and genres", async () => {
    await expect(service.getArtist(randomUUID())).rejects.toBeInstanceOf(
      ArtistNotFoundError,
    );
    await expect(service.getAlbum(randomUUID())).rejects.toBeInstanceOf(
      AlbumNotFoundError,
    );
    await expect(
      service.getGenre(`missing-genre-${suffix()}`),
    ).rejects.toBeInstanceOf(GenreNotFoundError);
  });

  it("slices lookahead rows and sets hasMore accurately across pages", async () => {
    const id = suffix();
    const artist = await insertArtist(`cat-svc-page-artist-${id}`);
    await insertAlbum(`cat-svc-page-a-${id}`, artist.id);
    await insertAlbum(`cat-svc-page-b-${id}`, artist.id);
    await insertAlbum(`cat-svc-page-c-${id}`, artist.id);

    const firstPage = await service.listAlbums({
      limit: 2,
      offset: 0,
      artistId: artist.id,
    });
    expect(firstPage.items).toHaveLength(2);
    expect(firstPage.limit).toBe(2);
    expect(firstPage.offset).toBe(0);
    expect(firstPage.hasMore).toBe(true);

    const secondPage = await service.listAlbums({
      limit: 2,
      offset: 2,
      artistId: artist.id,
    });
    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.limit).toBe(2);
    expect(secondPage.offset).toBe(2);
    expect(secondPage.hasMore).toBe(false);
  });

  it("pages three artists with limit 2 using lookahead rows", async () => {
    const rows: ArtistView[] = [
      { id: "1", name: "A", bio: null, imageUrl: null },
      { id: "2", name: "B", bio: null, imageUrl: null },
      { id: "3", name: "C", bio: null, imageUrl: null },
    ];
    const fakeRepo = {
      listArtists: async ({ limit, offset }) =>
        rows.slice(offset, offset + limit + 1),
    } as CatalogRepository;
    const fakeService = new CatalogService(fakeRepo);

    const page1 = await fakeService.listArtists({ limit: 2, offset: 0 });
    expect(page1).toEqual({
      items: rows.slice(0, 2),
      limit: 2,
      offset: 0,
      hasMore: true,
    });

    const page2 = await fakeService.listArtists({ limit: 2, offset: 2 });
    expect(page2).toEqual({
      items: rows.slice(2),
      limit: 2,
      offset: 2,
      hasMore: false,
    });
  });

  it("never includes drafts in listTracks", async () => {
    const id = suffix();
    const artist = await insertArtist(`cat-svc-list-artist-${id}`);
    const album = await insertAlbum(`cat-svc-list-album-${id}`, artist.id);
    const published = await insertTrack({
      title: `cat-svc-list-pub-${id}`,
      albumId: album.id,
      status: "published",
    });
    await insertTrack({
      title: `cat-svc-list-draft-${id}`,
      albumId: album.id,
      status: "draft",
    });

    const page = await service.listTracks({
      limit: 20,
      offset: 0,
      albumId: album.id,
    });
    expect(page.items.map((track) => track.id)).toEqual([published.id]);
    expect(page.hasMore).toBe(false);
  });
});
