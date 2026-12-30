import { randomUUID } from "node:crypto";

import { inArray } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import {
  albums,
  artists,
  audioAssets,
  genres,
  tracks,
} from "../../src/database/schema/index.js";
import {
  AlbumNotFoundError,
  ArtistNotFoundError,
  CatalogConflictError,
  GenreNotFoundError,
  TrackNotFoundError,
} from "../../src/modules/catalog/errors/catalog.errors.js";
import { DrizzleCatalogAdminRepository } from "../../src/modules/catalog/repository/catalog-admin.repository.js";
import { CatalogAdminService } from "../../src/modules/catalog/services/catalog-admin.service.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const service = new CatalogAdminService(
  new DrizzleCatalogAdminRepository(testDb),
);

describe("CatalogAdminService", () => {
  const createdTrackIds: string[] = [];
  const createdAlbumIds: string[] = [];
  const createdArtistIds: string[] = [];
  const createdGenreIds: string[] = [];

  const suffix = () => randomUUID().replaceAll("-", "").slice(0, 12);

  async function insertReadyAudio(trackId: string) {
    const id = randomUUID();
    await testDb.insert(audioAssets).values({
      id,
      trackId,
      sourceFileName: "master.wav",
      mimeType: "audio/wav",
      fileSizeBytes: 1024,
      checksumSha256: "a".repeat(64),
      storageProvider: "local",
      storageKey: `originals/${trackId}/${id}`,
      status: "ready",
      isActive: true,
    });
  }

  afterEach(async () => {
    if (createdTrackIds.length > 0) {
      await testDb
        .delete(audioAssets)
        .where(inArray(audioAssets.trackId, createdTrackIds));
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

  it("throws typed not-found errors when updating, fetching, or deleting missing records", async () => {
    const missingId = randomUUID();

    await expect(
      service.updateArtist(missingId, { name: "Missing" }),
    ).rejects.toBeInstanceOf(ArtistNotFoundError);
    await expect(service.deleteArtist(missingId)).rejects.toBeInstanceOf(
      ArtistNotFoundError,
    );

    await expect(
      service.updateAlbum(missingId, { title: "Missing" }),
    ).rejects.toBeInstanceOf(AlbumNotFoundError);
    await expect(service.deleteAlbum(missingId)).rejects.toBeInstanceOf(
      AlbumNotFoundError,
    );

    await expect(service.getTrack(missingId)).rejects.toBeInstanceOf(
      TrackNotFoundError,
    );
    await expect(
      service.updateTrack(missingId, { title: "Missing" }),
    ).rejects.toBeInstanceOf(TrackNotFoundError);
    await expect(
      service.updateTrackStatus(missingId, "published"),
    ).rejects.toBeInstanceOf(TrackNotFoundError);
    await expect(service.deleteTrack(missingId)).rejects.toBeInstanceOf(
      TrackNotFoundError,
    );

    await expect(
      service.updateGenre(missingId, { name: "Missing" }),
    ).rejects.toBeInstanceOf(GenreNotFoundError);
    await expect(service.deleteGenre(missingId)).rejects.toBeInstanceOf(
      GenreNotFoundError,
    );
  });

  it("enforces track status transitions and treats same-status updates as idempotent", async () => {
    const id = suffix();
    const artist = await service.createArtist({
      name: `cat-adm-svc-artist-${id}`,
    });
    createdArtistIds.push(artist.id);

    const track = await service.createTrack({
      title: `cat-adm-svc-track-${id}`,
      durationMs: 210_000,
      albumId: null,
      discNumber: 1,
      trackNumber: null,
      isExplicit: false,
      artists: [{ artistId: artist.id, role: "primary" }],
      genres: [],
    });
    createdTrackIds.push(track.id);
    expect(track.status).toBe("draft");

    // draft -> processing -> published
    const processing = await service.updateTrackStatus(track.id, "processing");
    expect(processing.status).toBe("processing");

    await insertReadyAudio(track.id);
    const published = await service.updateTrackStatus(track.id, "published");
    expect(published.status).toBe("published");

    // Idempotent same-status no-op
    const sameStatus = await service.updateTrackStatus(track.id, "published");
    expect(sameStatus.status).toBe("published");

    // Disallowed: published -> processing
    await expect(
      service.updateTrackStatus(track.id, "processing"),
    ).rejects.toBeInstanceOf(CatalogConflictError);

    // published -> unavailable -> disallowed processing -> published -> draft -> published
    const unavailable = await service.updateTrackStatus(
      track.id,
      "unavailable",
    );
    expect(unavailable.status).toBe("unavailable");

    await expect(
      service.updateTrackStatus(track.id, "processing"),
    ).rejects.toBeInstanceOf(CatalogConflictError);

    const republished = await service.updateTrackStatus(track.id, "published");
    expect(republished.status).toBe("published");

    const revertedToDraft = await service.updateTrackStatus(track.id, "draft");
    expect(revertedToDraft.status).toBe("draft");

    const directPublish = await service.updateTrackStatus(
      track.id,
      "published",
    );
    expect(directPublish.status).toBe("published");
  });

  it("refuses to publish a track with no ready audio", async () => {
    const id = suffix();
    const track = await service.createTrack({
      title: `cat-adm-svc-no-audio-${id}`,
      durationMs: 180_000,
      albumId: null,
      discNumber: 1,
      trackNumber: null,
      isExplicit: false,
      artists: [],
      genres: [],
    });
    createdTrackIds.push(track.id);

    await expect(
      service.updateTrackStatus(track.id, "published"),
    ).rejects.toMatchObject({
      message: "Track has no ready audio asset",
    });
    await expect(
      service.updateTrackStatus(track.id, "published"),
    ).rejects.toBeInstanceOf(CatalogConflictError);
  });

  it("lists tracks across all statuses with limit + 1 lookahead pagination", async () => {
    const id = suffix();
    const artist = await service.createArtist({
      name: `cat-adm-svc-page-artist-${id}`,
    });
    createdArtistIds.push(artist.id);
    const album = await service.createAlbum({
      title: `cat-adm-svc-page-album-${id}`,
      albumType: "album",
      primaryArtistId: artist.id,
    });
    createdAlbumIds.push(album.id);

    const t1 = await service.createTrack({
      title: `cat-adm-svc-a-${id}`,
      durationMs: 120_000,
      albumId: album.id,
      discNumber: 1,
      trackNumber: 1,
      isExplicit: false,
      artists: [],
      genres: [],
    });
    const t2 = await service.createTrack({
      title: `cat-adm-svc-b-${id}`,
      durationMs: 130_000,
      albumId: album.id,
      discNumber: 1,
      trackNumber: 2,
      isExplicit: false,
      artists: [],
      genres: [],
    });
    const t3 = await service.createTrack({
      title: `cat-adm-svc-c-${id}`,
      durationMs: 140_000,
      albumId: album.id,
      discNumber: 1,
      trackNumber: 3,
      isExplicit: false,
      artists: [],
      genres: [],
    });
    createdTrackIds.push(t1.id, t2.id, t3.id);

    await insertReadyAudio(t2.id);
    await service.updateTrackStatus(t2.id, "published");

    const page1 = await service.listTracks({
      limit: 2,
      offset: 0,
      albumId: album.id,
    });
    expect(page1.items.map((t) => [t.id, t.status])).toEqual([
      [t1.id, "draft"],
      [t2.id, "published"],
    ]);
    expect(page1.limit).toBe(2);
    expect(page1.offset).toBe(0);
    expect(page1.hasMore).toBe(true);

    const page2 = await service.listTracks({
      limit: 2,
      offset: 2,
      albumId: album.id,
    });
    expect(page2.items.map((t) => [t.id, t.status])).toEqual([
      [t3.id, "draft"],
    ]);
    expect(page2.hasMore).toBe(false);

    const publishedOnly = await service.listTracks({
      limit: 10,
      offset: 0,
      albumId: album.id,
      status: "published",
    });
    expect(publishedOnly.items.map((t) => t.id)).toEqual([t2.id]);
    expect(publishedOnly.hasMore).toBe(false);
  });

  it("supports full CRUD round-trips for artists, albums, genres, and tracks", async () => {
    const id = suffix();
    const artist = await service.createArtist({
      name: `cat-adm-svc-crud-artist-${id}`,
    });
    createdArtistIds.push(artist.id);
    const updatedArtist = await service.updateArtist(artist.id, {
      bio: "Updated bio",
    });
    expect(updatedArtist.bio).toBe("Updated bio");

    const album = await service.createAlbum({
      title: `cat-adm-svc-crud-album-${id}`,
      albumType: "single",
      primaryArtistId: artist.id,
    });
    createdAlbumIds.push(album.id);
    const updatedAlbum = await service.updateAlbum(album.id, {
      title: `cat-adm-svc-crud-album-v2-${id}`,
    });
    expect(updatedAlbum.title).toBe(`cat-adm-svc-crud-album-v2-${id}`);

    const genre = await service.createGenre({
      name: `Crud Genre ${id}`,
      slug: `cat-adm-svc-crud-${id}`,
    });
    createdGenreIds.push(genre.id);
    const updatedGenre = await service.updateGenre(genre.id, {
      description: "Ambient",
    });
    expect(updatedGenre.description).toBe("Ambient");

    const track = await service.createTrack({
      title: `cat-adm-svc-crud-track-${id}`,
      durationMs: 180_000,
      albumId: album.id,
      discNumber: 1,
      trackNumber: 1,
      isExplicit: false,
      artists: [{ artistId: artist.id, role: "primary" }],
      genres: [genre.id],
    });
    createdTrackIds.push(track.id);

    const fetched = await service.getTrack(track.id);
    expect(fetched.id).toBe(track.id);

    const updatedTrack = await service.updateTrack(track.id, {
      isExplicit: true,
    });
    expect(updatedTrack.isExplicit).toBe(true);

    await service.deleteTrack(track.id);
    await service.deleteAlbum(album.id);
    await service.deleteArtist(artist.id);
    await service.deleteGenre(genre.id);

    createdTrackIds.length = 0;
    createdAlbumIds.length = 0;
    createdArtistIds.length = 0;
    createdGenreIds.length = 0;
  });
});
