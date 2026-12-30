import { randomUUID } from "node:crypto";

import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { audioAssets } from "../../src/database/schema/audio/audio-assets.schema.js";
import { albums } from "../../src/database/schema/catalog/albums.schema.js";
import { artists } from "../../src/database/schema/catalog/artists.schema.js";
import { genres } from "../../src/database/schema/catalog/genres.schema.js";
import { tracks } from "../../src/database/schema/catalog/tracks.schema.js";
import {
  AlbumNotFoundError,
  ArtistNotFoundError,
  CatalogConflictError,
  GenreNotFoundError,
} from "../../src/modules/catalog/errors/catalog.errors.js";
import { DrizzleCatalogAdminRepository } from "../../src/modules/catalog/repository/catalog-admin.repository.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const repo = new DrizzleCatalogAdminRepository(testDb);

describe("DrizzleCatalogAdminRepository", () => {
  const createdAudioAssetIds: string[] = [];
  const createdTrackIds: string[] = [];
  const createdAlbumIds: string[] = [];
  const createdArtistIds: string[] = [];
  const createdGenreIds: string[] = [];

  const suffix = () => randomUUID().replaceAll("-", "").slice(0, 12);

  async function insertReadyAudio(trackId: string) {
    const [asset] = await testDb
      .insert(audioAssets)
      .values({
        trackId,
        sourceFileName: "master.wav",
        mimeType: "audio/wav",
        fileSizeBytes: 1024,
        checksumSha256: "a".repeat(64),
        storageProvider: "local",
        storageKey: `cat-adm-repo-ready/${trackId}/${randomUUID()}`,
        status: "ready",
        isActive: true,
      })
      .returning({ id: audioAssets.id });
    createdAudioAssetIds.push(asset.id);
  }

  afterEach(async () => {
    if (createdAudioAssetIds.length > 0) {
      await testDb
        .delete(audioAssets)
        .where(inArray(audioAssets.id, createdAudioAssetIds));
      createdAudioAssetIds.length = 0;
    }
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

  it("creates, updates, clears nullable fields, and deletes artists", async () => {
    const id = suffix();
    const created = await repo.createArtist({
      name: `cat-adm-repo-art-${id}`,
      bio: "Initial bio",
      imageUrl: "https://cdn.example.com/a.jpg",
    });
    createdArtistIds.push(created.id);

    expect(created).toEqual({
      id: expect.any(String),
      name: `cat-adm-repo-art-${id}`,
      bio: "Initial bio",
      imageUrl: "https://cdn.example.com/a.jpg",
    });

    const updated = await repo.updateArtist(created.id, { bio: null });
    expect(updated?.bio).toBeNull();
    expect(updated?.name).toBe(created.name);

    await expect(
      repo.updateArtist(randomUUID(), { name: "Nobody" }),
    ).resolves.toBeNull();
    await expect(repo.deleteArtist(created.id)).resolves.toBe(true);
    await expect(repo.deleteArtist(created.id)).resolves.toBe(false);
  });

  it("rejects deleting an artist referenced by an album with CatalogConflictError", async () => {
    const id = suffix();
    const artist = await repo.createArtist({ name: `cat-adm-repo-ref-${id}` });
    createdArtistIds.push(artist.id);
    const album = await repo.createAlbum({
      title: `cat-adm-repo-alb-${id}`,
      albumType: "album",
      primaryArtistId: artist.id,
    });
    createdAlbumIds.push(album.id);

    await expect(repo.deleteArtist(artist.id)).rejects.toBeInstanceOf(
      CatalogConflictError,
    );
  });

  it("maps missing primaryArtistId on album create/update to ArtistNotFoundError and blocks album delete with tracks", async () => {
    const id = suffix();
    await expect(
      repo.createAlbum({
        title: `cat-adm-repo-orphan-${id}`,
        albumType: "single",
        primaryArtistId: randomUUID(),
      }),
    ).rejects.toBeInstanceOf(ArtistNotFoundError);

    const artist = await repo.createArtist({ name: `cat-adm-repo-a-${id}` });
    createdArtistIds.push(artist.id);
    const album = await repo.createAlbum({
      title: `cat-adm-repo-b-${id}`,
      albumType: "ep",
      primaryArtistId: artist.id,
      releaseDate: "2025-05-01",
    });
    createdAlbumIds.push(album.id);

    await expect(
      repo.updateAlbum(album.id, { primaryArtistId: randomUUID() }),
    ).rejects.toBeInstanceOf(ArtistNotFoundError);

    const track = await repo.createTrack({
      title: `cat-adm-repo-t-${id}`,
      durationMs: 180_000,
      albumId: album.id,
      discNumber: 1,
      trackNumber: 1,
      isExplicit: false,
      artists: [],
      genres: [],
    });
    createdTrackIds.push(track.id);

    await expect(repo.deleteAlbum(album.id)).rejects.toBeInstanceOf(
      CatalogConflictError,
    );
  });

  it("creates, updates, enforces unique slug, and deletes genres", async () => {
    const id = suffix();
    const slug = `cat-adm-repo-${id}`;
    const g1 = await repo.createGenre({
      name: `Genre ${id}`,
      slug,
      description: "Desc",
    });
    createdGenreIds.push(g1.id);

    await expect(
      repo.createGenre({ name: "Other", slug }),
    ).rejects.toBeInstanceOf(CatalogConflictError);

    const g2 = await repo.createGenre({
      name: `Genre2 ${id}`,
      slug: `${slug}-2`,
    });
    createdGenreIds.push(g2.id);

    await expect(repo.updateGenre(g2.id, { slug })).rejects.toBeInstanceOf(
      CatalogConflictError,
    );

    await expect(repo.deleteGenre(g2.id)).resolves.toBe(true);
    await expect(repo.deleteGenre(g2.id)).resolves.toBe(false);
  });

  it("creates tracks atomically as draft, enforces unique album positions, and rolls back on missing links", async () => {
    const id = suffix();
    const primary = await repo.createArtist({ name: `cat-adm-repo-p-${id}` });
    const featured = await repo.createArtist({ name: `cat-adm-repo-f-${id}` });
    createdArtistIds.push(primary.id, featured.id);
    const album = await repo.createAlbum({
      title: `cat-adm-repo-talb-${id}`,
      albumType: "album",
      primaryArtistId: primary.id,
    });
    createdAlbumIds.push(album.id);
    const genre = await repo.createGenre({
      name: `Rock ${id}`,
      slug: `rock-${id}`,
    });
    createdGenreIds.push(genre.id);

    const track = await repo.createTrack({
      title: `cat-adm-repo-track-${id}`,
      durationMs: 200_000,
      albumId: album.id,
      discNumber: 1,
      trackNumber: 1,
      isExplicit: true,
      artists: [
        { artistId: featured.id, role: "featured" },
        { artistId: primary.id, role: "primary" },
      ],
      genres: [genre.id],
    });
    createdTrackIds.push(track.id);

    expect(track.status).toBe("draft");
    expect(track.artists).toEqual([
      { id: primary.id, name: primary.name, role: "primary" },
      { id: featured.id, name: featured.name, role: "featured" },
    ]);
    expect(track.genres).toEqual([
      { id: genre.id, name: genre.name, slug: genre.slug },
    ]);

    // Duplicate (albumId, discNumber, trackNumber) -> 409
    await expect(
      repo.createTrack({
        title: `cat-adm-repo-dup-${id}`,
        durationMs: 180_000,
        albumId: album.id,
        discNumber: 1,
        trackNumber: 1,
        isExplicit: false,
        artists: [],
        genres: [],
      }),
    ).rejects.toBeInstanceOf(CatalogConflictError);

    // Unknown albumId -> AlbumNotFoundError
    await expect(
      repo.createTrack({
        title: `cat-adm-repo-bad-alb-${id}`,
        durationMs: 180_000,
        albumId: randomUUID(),
        discNumber: 1,
        trackNumber: null,
        isExplicit: false,
        artists: [],
        genres: [],
      }),
    ).rejects.toBeInstanceOf(AlbumNotFoundError);

    // Unknown artistId rolls back the track row completely
    const orphanTitle = `cat-adm-repo-rollback-art-${id}`;
    await expect(
      repo.createTrack({
        title: orphanTitle,
        durationMs: 180_000,
        albumId: null,
        discNumber: 1,
        trackNumber: null,
        isExplicit: false,
        artists: [
          { artistId: primary.id, role: "primary" },
          { artistId: randomUUID(), role: "featured" },
        ],
        genres: [],
      }),
    ).rejects.toBeInstanceOf(ArtistNotFoundError);

    const leaked = await testDb
      .select({ id: tracks.id })
      .from(tracks)
      .where(eq(tracks.title, orphanTitle));
    expect(leaked).toEqual([]);

    // Unknown genreId rolls back the track row completely
    const orphanGenreTitle = `cat-adm-repo-rollback-gen-${id}`;
    await expect(
      repo.createTrack({
        title: orphanGenreTitle,
        durationMs: 180_000,
        albumId: null,
        discNumber: 1,
        trackNumber: null,
        isExplicit: false,
        artists: [],
        genres: [randomUUID()],
      }),
    ).rejects.toBeInstanceOf(GenreNotFoundError);

    const leakedGenre = await testDb
      .select({ id: tracks.id })
      .from(tracks)
      .where(eq(tracks.title, orphanGenreTitle));
    expect(leakedGenre).toEqual([]);
  });

  it("replaces track credits/genres atomically on update, lists all statuses, and blocks delete with audio_assets", async () => {
    const id = suffix();
    const a1 = await repo.createArtist({ name: `cat-adm-repo-u1-${id}` });
    const a2 = await repo.createArtist({ name: `cat-adm-repo-u2-${id}` });
    createdArtistIds.push(a1.id, a2.id);
    const album = await repo.createAlbum({
      title: `cat-adm-repo-ualb-${id}`,
      albumType: "album",
      primaryArtistId: a1.id,
    });
    createdAlbumIds.push(album.id);

    const track = await repo.createTrack({
      title: `cat-adm-repo-ut-${id}`,
      durationMs: 150_000,
      albumId: album.id,
      discNumber: 1,
      trackNumber: 1,
      isExplicit: false,
      artists: [{ artistId: a1.id, role: "primary" }],
      genres: [],
    });
    createdTrackIds.push(track.id);

    // Failed replace leaves original credits intact
    await expect(
      repo.updateTrack(track.id, {
        artists: [{ artistId: randomUUID(), role: "primary" }],
      }),
    ).rejects.toBeInstanceOf(ArtistNotFoundError);

    const intact = await repo.findTrackById(track.id);
    expect(intact?.artists.map((a) => a.id)).toEqual([a1.id]);

    // Successful replace swaps credits; omitting genres keeps genres untouched
    const updated = await repo.updateTrack(track.id, {
      artists: [{ artistId: a2.id, role: "primary" }],
    });
    expect(updated?.artists.map((a) => a.id)).toEqual([a2.id]);

    await expect(repo.updateTrackStatus(track.id, "published")).rejects.toThrow(
      "Track has no ready audio asset",
    );

    await insertReadyAudio(track.id);
    const published = await repo.updateTrackStatus(track.id, "published");
    expect(published?.status).toBe("published");
    await expect(
      repo.updateTrackStatus(track.id, "published"),
    ).resolves.toMatchObject({ status: "published" });

    const draftOnAlbum = await repo.createTrack({
      title: `cat-adm-repo-ut-draft-${id}`,
      durationMs: 150_000,
      albumId: album.id,
      discNumber: 1,
      trackNumber: 2,
      isExplicit: false,
      artists: [],
      genres: [],
    });
    createdTrackIds.push(draftOnAlbum.id);

    const allOnAlbum = await repo.listTracks({
      limit: 1,
      offset: 0,
      albumId: album.id,
    });
    // limit + 1 lookahead returns both draft and published tracks
    expect(allOnAlbum).toHaveLength(2);

    const draftsOnly = await repo.listTracks({
      limit: 20,
      offset: 0,
      albumId: album.id,
      status: "draft",
    });
    expect(draftsOnly.map((t) => t.id)).toEqual([draftOnAlbum.id]);

    // Audio asset restricts track deletion -> 409
    const [asset] = await testDb
      .insert(audioAssets)
      .values({
        trackId: track.id,
        sourceFileName: "song.flac",
        mimeType: "audio/flac",
        fileSizeBytes: 1024,
        checksumSha256: "a".repeat(64),
        storageProvider: "local",
        storageKey: `cat-adm-repo/${id}/song.flac`,
      })
      .returning();
    createdAudioAssetIds.push(asset.id);

    await expect(repo.deleteTrack(track.id)).rejects.toBeInstanceOf(
      CatalogConflictError,
    );
  });
});
