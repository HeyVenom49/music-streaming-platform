import { randomUUID } from "node:crypto";

import { eq, inArray, like } from "drizzle-orm";
import pino from "pino";
import request from "supertest";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { env, type Env } from "../../src/config/env.js";
import { createApp } from "../../src/container.js";
import {
  albums,
  artists,
  audioAssets,
  genres,
  tracks,
  users,
} from "../../src/database/schema/index.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "cat-adm-http-";
const PASSWORD = "Tr0ub4dor&3-lunar-orbit-77";
const ORIGIN = "http://localhost:5173";
const PUBLIC_BASE = "/api/v1";
const ADMIN_BASE = "/api/v1/admin";

const baseEnv: Env = {
  ...env,
  NODE_ENV: "test",
  JWT_ACCESS_SECRET: "test-secret-that-is-at-least-32-characters-long",
  JWT_ISSUER: "test-issuer",
  JWT_AUDIENCE: "test-audience",
  CORS_ALLOWED_ORIGINS: [ORIGIN],
  TRUST_PROXY: 0,
  REDIS_URL: undefined,
  RATE_LIMIT_REGISTER_IP_MAX: 100_000,
  RATE_LIMIT_LOGIN_IP_MAX: 100_000,
  RATE_LIMIT_LOGIN_ACCOUNT_MAX: 100_000,
  RATE_LIMIT_CATALOG_MAX: 100_000,
  RATE_LIMIT_ADMIN_CATALOG_MAX: 100_000,
};

const app = createApp({
  db: testDb,
  logger: pino({ level: "silent" }),
  env: baseEnv,
  checkDatabase: async () => undefined,
}).express;

describe("Catalog admin API (HTTP)", () => {
  const createdTrackIds: string[] = [];
  const createdAlbumIds: string[] = [];
  const createdArtistIds: string[] = [];
  const createdGenreIds: string[] = [];

  const suffix = () => randomUUID().replaceAll("-", "").slice(0, 12);

  async function registerUser(role: "listener" | "admin" = "listener") {
    const id = suffix();
    const res = await request(app)
      .post("/api/v1/auth/register")
      .send({
        email: `${EMAIL_PREFIX}${id}@example.com`,
        username: `adm_${id}`,
        displayName: "Catalog Admin Test",
        password: PASSWORD,
      });

    expect(res.status).toBe(201);
    const userId = res.body.data.user.id as string;
    const accessToken = res.body.data.accessToken as string;

    if (role === "admin") {
      await testDb
        .update(users)
        .set({ role: "admin" })
        .where(eq(users.id, userId));
    }

    return { userId, accessToken };
  }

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
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  it("rejects unauthenticated requests with 401 and listener requests with 403", async () => {
    const unauth = await request(app)
      .post(`${ADMIN_BASE}/artists`)
      .send({ name: "Unauthorized Artist" });
    expect(unauth.status).toBe(401);
    expect(unauth.headers["cache-control"]).toBe("no-store");

    const listener = await registerUser("listener");
    const forbidden = await request(app)
      .post(`${ADMIN_BASE}/artists`)
      .set("Authorization", `Bearer ${listener.accessToken}`)
      .send({ name: "Forbidden Artist" });
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers["cache-control"]).toBe("no-store");
    expect(forbidden.body).toEqual({
      success: false,
      error: {
        code: "FORBIDDEN",
        message: "You do not have access to this resource",
      },
    });
  });

  it("enforces immediate role demotion on the very next request with the same Bearer token", async () => {
    const admin = await registerUser("admin");
    const id = suffix();

    const allowed = await request(app)
      .post(`${ADMIN_BASE}/artists`)
      .set("Authorization", `Bearer ${admin.accessToken}`)
      .send({ name: `cat-adm-demote-${id}` });
    expect(allowed.status).toBe(201);
    expect(allowed.headers["cache-control"]).toBe("no-store");
    createdArtistIds.push(allowed.body.data.id as string);

    // Demote directly in PostgreSQL without touching the access token or session.
    await testDb
      .update(users)
      .set({ role: "listener" })
      .where(eq(users.id, admin.userId));

    const blocked = await request(app)
      .post(`${ADMIN_BASE}/artists`)
      .set("Authorization", `Bearer ${admin.accessToken}`)
      .send({ name: `cat-adm-demote-2-${id}` });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("FORBIDDEN");
  });

  it("manages the full catalog lifecycle and immediately reflects track visibility publicly", async () => {
    const admin = await registerUser("admin");
    const auth = `Bearer ${admin.accessToken}`;
    const id = suffix();

    // 1. Create artist, album, genre
    const artistRes = await request(app)
      .post(`${ADMIN_BASE}/artists`)
      .set("Authorization", auth)
      .send({ name: `cat-adm-artist-${id}`, bio: "Initial bio" });
    expect(artistRes.status).toBe(201);
    expect(artistRes.headers["cache-control"]).toBe("no-store");
    const artistId = artistRes.body.data.id as string;
    createdArtistIds.push(artistId);

    const albumRes = await request(app)
      .post(`${ADMIN_BASE}/albums`)
      .set("Authorization", auth)
      .send({
        title: `cat-adm-album-${id}`,
        albumType: "album",
        primaryArtistId: artistId,
        releaseDate: "2025-05-01",
      });
    expect(albumRes.status).toBe(201);
    const albumId = albumRes.body.data.id as string;
    createdAlbumIds.push(albumId);

    const genreRes = await request(app)
      .post(`${ADMIN_BASE}/genres`)
      .set("Authorization", auth)
      .send({ name: `Synth ${id}`, slug: `cat-adm-synth-${id}` });
    expect(genreRes.status).toBe(201);
    const genreId = genreRes.body.data.id as string;
    createdGenreIds.push(genreId);

    // 2. Create track -> starts draft, hidden publicly, visible on admin routes
    const trackRes = await request(app)
      .post(`${ADMIN_BASE}/tracks`)
      .set("Authorization", auth)
      .send({
        title: `cat-adm-track-${id}`,
        durationMs: 215_000,
        albumId,
        discNumber: 1,
        trackNumber: 1,
        artists: [{ artistId, role: "primary" }],
        genres: [genreId],
      });
    expect(trackRes.status).toBe(201);
    expect(trackRes.body.data.status).toBe("draft");
    const trackId = trackRes.body.data.id as string;
    createdTrackIds.push(trackId);

    const publicDraft = await request(app).get(
      `${PUBLIC_BASE}/tracks/${trackId}`,
    );
    expect(publicDraft.status).toBe(404);

    const adminDraft = await request(app)
      .get(`${ADMIN_BASE}/tracks/${trackId}`)
      .set("Authorization", auth);
    expect(adminDraft.status).toBe(200);
    expect(adminDraft.headers["cache-control"]).toBe("no-store");
    expect(adminDraft.body.data.status).toBe("draft");

    const adminDraftList = await request(app)
      .get(`${ADMIN_BASE}/tracks?albumId=${albumId}&status=draft`)
      .set("Authorization", auth);
    expect(adminDraftList.status).toBe(200);
    expect(
      adminDraftList.body.data.items.map((t: { id: string }) => t.id),
    ).toEqual([trackId]);

    const unpublished = await request(app)
      .patch(`${ADMIN_BASE}/tracks/${trackId}/status`)
      .set("Authorization", auth)
      .send({ status: "published" });
    expect(unpublished.status).toBe(409);
    expect(unpublished.body.error).toEqual({
      code: "CONFLICT",
      message: "Track has no ready audio asset",
    });

    await insertReadyAudio(trackId);

    // 3. Publish -> visible publicly
    const publishRes = await request(app)
      .patch(`${ADMIN_BASE}/tracks/${trackId}/status`)
      .set("Authorization", auth)
      .send({ status: "published" });
    expect(publishRes.status).toBe(200);
    expect(publishRes.body.data.status).toBe("published");

    const publicPublished = await request(app).get(
      `${PUBLIC_BASE}/tracks/${trackId}`,
    );
    expect(publicPublished.status).toBe(200);
    expect(publicPublished.body.data.id).toBe(trackId);

    // 4. Disallowed transition published -> processing returns 409
    const badTransition = await request(app)
      .patch(`${ADMIN_BASE}/tracks/${trackId}/status`)
      .set("Authorization", auth)
      .send({ status: "processing" });
    expect(badTransition.status).toBe(409);
    expect(badTransition.body.error.code).toBe("CONFLICT");

    // 5. Move to unavailable -> hidden publicly again
    const unavailableRes = await request(app)
      .patch(`${ADMIN_BASE}/tracks/${trackId}/status`)
      .set("Authorization", auth)
      .send({ status: "unavailable" });
    expect(unavailableRes.status).toBe(200);
    expect(unavailableRes.body.data.status).toBe("unavailable");

    const publicHiddenAgain = await request(app).get(
      `${PUBLIC_BASE}/tracks/${trackId}`,
    );
    expect(publicHiddenAgain.status).toBe(404);
  });

  it("validates PATCH payloads and rejects unsafe URLs, empty objects, and invalid calendar dates", async () => {
    const admin = await registerUser("admin");
    const auth = `Bearer ${admin.accessToken}`;
    const id = suffix();

    const artistRes = await request(app)
      .post(`${ADMIN_BASE}/artists`)
      .set("Authorization", auth)
      .send({ name: `cat-adm-patch-artist-${id}` });
    const artistId = artistRes.body.data.id as string;
    createdArtistIds.push(artistId);

    const updatedArtist = await request(app)
      .patch(`${ADMIN_BASE}/artists/${artistId}`)
      .set("Authorization", auth)
      .send({ bio: "Updated bio", imageUrl: "https://cdn.example.com/a.jpg" });
    expect(updatedArtist.status).toBe(200);
    expect(updatedArtist.body.data.bio).toBe("Updated bio");

    const emptyPatch = await request(app)
      .patch(`${ADMIN_BASE}/artists/${artistId}`)
      .set("Authorization", auth)
      .send({});
    expect(emptyPatch.status).toBe(400);
    expect(emptyPatch.body.error.code).toBe("VALIDATION_ERROR");

    const unsafeUrl = await request(app)
      .patch(`${ADMIN_BASE}/artists/${artistId}`)
      .set("Authorization", auth)
      .send({ imageUrl: "javascript:alert(1)" });
    expect(unsafeUrl.status).toBe(400);
    expect(unsafeUrl.body.error.code).toBe("VALIDATION_ERROR");

    const invalidDate = await request(app)
      .post(`${ADMIN_BASE}/albums`)
      .set("Authorization", auth)
      .send({
        title: `cat-adm-bad-date-${id}`,
        primaryArtistId: artistId,
        releaseDate: "2025-02-30",
      });
    expect(invalidDate.status).toBe(400);
    expect(invalidDate.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("returns 409 on unique and FK-restrict conflicts and 204 when deleting in reverse dependency order", async () => {
    const admin = await registerUser("admin");
    const auth = `Bearer ${admin.accessToken}`;
    const id = suffix();

    const artistRes = await request(app)
      .post(`${ADMIN_BASE}/artists`)
      .set("Authorization", auth)
      .send({ name: `cat-adm-conf-artist-${id}` });
    const artistId = artistRes.body.data.id as string;
    createdArtistIds.push(artistId);

    const albumRes = await request(app)
      .post(`${ADMIN_BASE}/albums`)
      .set("Authorization", auth)
      .send({ title: `cat-adm-conf-album-${id}`, primaryArtistId: artistId });
    const albumId = albumRes.body.data.id as string;
    createdAlbumIds.push(albumId);

    const genreSlug = `cat-adm-conf-genre-${id}`;
    const genreRes = await request(app)
      .post(`${ADMIN_BASE}/genres`)
      .set("Authorization", auth)
      .send({ name: `Conf Genre ${id}`, slug: genreSlug });
    const genreId = genreRes.body.data.id as string;
    createdGenreIds.push(genreId);

    // Duplicate genre slug -> 409
    const dupGenre = await request(app)
      .post(`${ADMIN_BASE}/genres`)
      .set("Authorization", auth)
      .send({ name: `Other ${id}`, slug: genreSlug });
    expect(dupGenre.status).toBe(409);
    expect(dupGenre.body.error.code).toBe("CONFLICT");

    // Duplicate track position on same album & disc -> 409
    const track1 = await request(app)
      .post(`${ADMIN_BASE}/tracks`)
      .set("Authorization", auth)
      .send({
        title: `cat-adm-conf-t1-${id}`,
        durationMs: 180_000,
        albumId,
        discNumber: 1,
        trackNumber: 1,
      });
    expect(track1.status).toBe(201);
    const trackId = track1.body.data.id as string;
    createdTrackIds.push(trackId);

    const dupTrack = await request(app)
      .post(`${ADMIN_BASE}/tracks`)
      .set("Authorization", auth)
      .send({
        title: `cat-adm-conf-t2-${id}`,
        durationMs: 180_000,
        albumId,
        discNumber: 1,
        trackNumber: 1,
      });
    expect(dupTrack.status).toBe(409);
    expect(dupTrack.body.error.code).toBe("CONFLICT");

    // Deleting referenced artist or album -> 409
    const delArtistBlocked = await request(app)
      .delete(`${ADMIN_BASE}/artists/${artistId}`)
      .set("Authorization", auth);
    expect(delArtistBlocked.status).toBe(409);
    expect(delArtistBlocked.body.error.code).toBe("CONFLICT");

    const delAlbumBlocked = await request(app)
      .delete(`${ADMIN_BASE}/albums/${albumId}`)
      .set("Authorization", auth);
    expect(delAlbumBlocked.status).toBe(409);
    expect(delAlbumBlocked.body.error.code).toBe("CONFLICT");

    // Deleting in reverse order succeeds with 204
    expect(
      (
        await request(app)
          .delete(`${ADMIN_BASE}/tracks/${trackId}`)
          .set("Authorization", auth)
      ).status,
    ).toBe(204);
    expect(
      (
        await request(app)
          .delete(`${ADMIN_BASE}/albums/${albumId}`)
          .set("Authorization", auth)
      ).status,
    ).toBe(204);
    expect(
      (
        await request(app)
          .delete(`${ADMIN_BASE}/artists/${artistId}`)
          .set("Authorization", auth)
      ).status,
    ).toBe(204);
    expect(
      (
        await request(app)
          .delete(`${ADMIN_BASE}/genres/${genreId}`)
          .set("Authorization", auth)
      ).status,
    ).toBe(204);

    createdTrackIds.length = 0;
    createdAlbumIds.length = 0;
    createdArtistIds.length = 0;
    createdGenreIds.length = 0;
  });

  it("allows PATCH in CORS preflight for admin routes", async () => {
    const preflight = await request(app)
      .options(`${ADMIN_BASE}/artists/${randomUUID()}`)
      .set("Origin", ORIGIN)
      .set("Access-Control-Request-Method", "PATCH");

    expect(preflight.status).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe(ORIGIN);
    expect(preflight.headers["access-control-allow-methods"]).toContain(
      "PATCH",
    );
  });
});
