import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { eq, inArray, like } from "drizzle-orm";
import pino from "pino";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { env, type Env } from "../../src/config/env.js";
import { createApp } from "../../src/container.js";
import {
  audioAssets,
  audioVariants,
  tracks,
  users,
} from "../../src/database/schema/index.js";
import { flacHeader, mp3Header, tinyWav } from "../fixtures/audio.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "aud-http-";
const PASSWORD = "Tr0ub4dor&3-lunar-orbit-77";
const storageDir = mkdtempSync(path.join(os.tmpdir(), "sonara-audio-http-"));

const baseEnv: Env = {
  ...env,
  NODE_ENV: "test",
  JWT_ACCESS_SECRET: "test-secret-that-is-at-least-32-characters-long",
  JWT_ISSUER: "test-issuer",
  JWT_AUDIENCE: "test-audience",
  CORS_ALLOWED_ORIGINS: ["http://localhost:5173"],
  TRUST_PROXY: 0,
  REDIS_URL: undefined,
  RATE_LIMIT_REGISTER_IP_MAX: 100_000,
  RATE_LIMIT_ADMIN_CATALOG_MAX: 100_000,
  AUDIO_STORAGE_DIR: storageDir,
  AUDIO_UPLOAD_MAX_BYTES: 104_857_600,
};

const build = (overrides: Partial<Env> = {}) =>
  createApp({
    db: testDb,
    logger: pino({ level: "silent" }),
    env: { ...baseEnv, ...overrides },
    checkDatabase: async () => undefined,
  }).express;

const app = build();

async function register(role: "listener" | "admin") {
  const id = randomUUID().replaceAll("-", "").slice(0, 12);
  const res = await request(app)
    .post("/api/v1/auth/register")
    .send({
      email: `${EMAIL_PREFIX}${id}@example.com`,
      username: `aud_${id}`,
      displayName: "Audio Test",
      password: PASSWORD,
    });
  expect(res.status).toBe(201);
  await testDb
    .update(users)
    .set({ role })
    .where(eq(users.id, res.body.data.user.id as string));
  return `Bearer ${res.body.data.accessToken as string}`;
}

describe("Audio admin API (HTTP)", () => {
  const trackIds: string[] = [];
  let admin: string;
  let listener: string;

  const url = (trackId: string) => `/api/v1/admin/tracks/${trackId}/audio`;

  async function insertTrack() {
    const [track] = await testDb
      .insert(tracks)
      .values({ title: `aud-http-${randomUUID()}`, durationMs: 180_000 })
      .returning({ id: tracks.id });
    trackIds.push(track.id);
    return track.id;
  }

  const upload = (
    trackId: string,
    bytes: Buffer,
    filename = "master.wav",
    target = app,
  ) =>
    request(target)
      .post(url(trackId))
      .set("Authorization", admin)
      .attach("file", bytes, { filename, contentType: "audio/wav" });

  const tempFiles = async () => {
    const dir = path.join(storageDir, "tmp");
    return existsSync(dir) ? readdir(dir) : [];
  };

  beforeAll(async () => {
    admin = await register("admin");
    listener = await register("listener");
  });

  afterEach(async () => {
    if (trackIds.length === 0) return;
    await testDb
      .delete(audioAssets)
      .where(inArray(audioAssets.trackId, trackIds));
    await testDb.delete(tracks).where(inArray(tracks.id, trackIds));
    trackIds.length = 0;
  });

  afterAll(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
    await rm(storageDir, { recursive: true, force: true });
    await closeTestDatabase();
  });

  it("requires an admin session", async () => {
    const trackId = await insertTrack();

    const unauth = await request(app)
      .post(url(trackId))
      .attach("file", tinyWav(), "master.wav");
    expect(unauth.status).toBe(401);
    expect(unauth.headers["cache-control"]).toBe("no-store");

    for (const req of [
      request(app).post(url(trackId)),
      request(app).get(url(trackId)),
      request(app).delete(`${url(trackId)}/${randomUUID()}`),
    ]) {
      const res = await req.set("Authorization", listener);
      expect(res.status).toBe(403);
      expect(res.headers["cache-control"]).toBe("no-store");
    }
  });

  it("uploads, lists, blocks a duplicate, deletes, and uploads again", async () => {
    const trackId = await insertTrack();
    const wav = tinyWav();

    const created = await upload(trackId, wav);
    expect(created.status).toBe(201);
    expect(created.headers["cache-control"]).toBe("no-store");
    expect(created.body).toEqual({
      success: true,
      data: {
        id: expect.any(String),
        trackId,
        sourceFileName: "master.wav",
        mimeType: "audio/wav",
        fileSizeBytes: wav.length,
        checksumSha256: createHash("sha256").update(wav).digest("hex"),
        status: "uploaded",
        isActive: false,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      },
    });

    const assetId = created.body.data.id as string;
    const storedPath = path.join(storageDir, "originals", trackId, assetId);
    expect((await readFile(storedPath)).equals(wav)).toBe(true);

    const duplicate = await upload(trackId, wav);
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toEqual({
      code: "CONFLICT",
      message: "Track already has an audio asset",
    });

    const list = await request(app)
      .get(url(trackId))
      .set("Authorization", admin);
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([created.body.data]);

    const trackDelete = await request(app)
      .delete(`/api/v1/admin/tracks/${trackId}`)
      .set("Authorization", admin);
    expect(trackDelete.status).toBe(409);

    const removed = await request(app)
      .delete(`${url(trackId)}/${assetId}`)
      .set("Authorization", admin);
    expect(removed.status).toBe(204);
    expect(existsSync(storedPath)).toBe(false);

    const empty = await request(app)
      .get(url(trackId))
      .set("Authorization", admin);
    expect(empty.body.data).toEqual([]);

    expect((await upload(trackId, wav)).status).toBe(201);
    expect(await tempFiles()).toEqual([]);
  });

  it("refuses to delete the ready asset of a published track", async () => {
    const trackId = await insertTrack();
    const assetId = (await upload(trackId, tinyWav())).body.data.id as string;
    await testDb
      .update(audioAssets)
      .set({ status: "ready", isActive: true })
      .where(eq(audioAssets.id, assetId));
    await testDb
      .update(tracks)
      .set({ status: "published" })
      .where(eq(tracks.id, trackId));

    const res = await request(app)
      .delete(`${url(trackId)}/${assetId}`)
      .set("Authorization", admin);
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({
      code: "CONFLICT",
      message: "Unpublish the track before deleting its audio",
    });
  });

  it("deletes a ready asset after unpublish and removes original and variant files", async () => {
    const trackId = await insertTrack();
    const assetId = (await upload(trackId, tinyWav())).body.data.id as string;
    const originalPath = path.join(storageDir, "originals", trackId, assetId);
    const variantKey = `variants/${assetId}/mp3-192`;
    const variantPath = path.join(storageDir, variantKey);
    await testDb
      .update(audioAssets)
      .set({ status: "ready", isActive: true })
      .where(eq(audioAssets.id, assetId));
    await mkdir(path.dirname(variantPath), { recursive: true });
    await writeFile(variantPath, Buffer.alloc(32, 1));
    await testDb.insert(audioVariants).values({
      audioAssetId: assetId,
      format: "mp3",
      codec: "mp3",
      bitrateKbps: 192,
      sampleRateHz: 44_100,
      channels: 1,
      mimeType: "audio/mpeg",
      fileSizeBytes: 32,
      storageProvider: "local",
      storageKey: variantKey,
      status: "ready",
    });
    await testDb
      .update(tracks)
      .set({ status: "draft" })
      .where(eq(tracks.id, trackId));

    const removed = await request(app)
      .delete(`${url(trackId)}/${assetId}`)
      .set("Authorization", admin);
    expect(removed.status).toBe(204);
    expect(existsSync(originalPath)).toBe(false);
    expect(existsSync(variantPath)).toBe(false);
  });

  it.each([
    ["FLAC", flacHeader(), "audio/flac"],
    ["MP3", mp3Header(), "audio/mpeg"],
  ])("detects %s from its bytes", async (_label, bytes, mimeType) => {
    const res = await upload(await insertTrack(), bytes);
    expect(res.status).toBe(201);
    expect(res.body.data.mimeType).toBe(mimeType);
  });

  it("keeps only the basename of a traversal filename", async () => {
    const res = await upload(await insertTrack(), tinyWav(), "../../.env");
    expect(res.status).toBe(201);
    expect(res.body.data.sourceFileName).toBe(".env");
  });

  it("preserves non-ASCII filenames", async () => {
    const res = await upload(await insertTrack(), tinyWav(), "café.wav");
    expect(res.status).toBe(201);
    expect(res.body.data.sourceFileName).toBe("café.wav");
  });

  it("rejects invalid uploads with 400", async () => {
    const trackId = await insertTrack();
    const post = () =>
      request(app).post(url(trackId)).set("Authorization", admin);

    const responses = [
      await upload(trackId, Buffer.from("this is not audio"), "track.wav"),
      await upload(trackId, Buffer.alloc(0)),
      await post().attach("other", tinyWav(), "master.wav"),
      await post()
        .attach("file", tinyWav(), "a.wav")
        .attach("file", tinyWav(), "b.wav"),
      await post().field("file", "not-a-file"),
      await post().send({ file: "json" }),
      await post()
        .set("Content-Type", "multipart/form-data")
        .send("missing boundary"),
      await post()
        .set("Content-Type", "multipart/form-data; boundary=x")
        .send(
          '--x\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\n\r\nRIFF',
        ),
    ];

    for (const res of responses) {
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    }
    expect(await tempFiles()).toEqual([]);
  });

  it("returns 404 for missing records and 400 for malformed ids", async () => {
    const missing = await upload(randomUUID(), tinyWav());
    expect(missing.status).toBe(404);
    expect(missing.body.error.message).toBe("Track not found");

    const trackId = await insertTrack();
    const otherTrackId = await insertTrack();
    const assetId = (await upload(trackId, tinyWav())).body.data.id as string;

    const wrongTrack = await request(app)
      .delete(`${url(otherTrackId)}/${assetId}`)
      .set("Authorization", admin);
    expect(wrongTrack.status).toBe(404);
    expect(wrongTrack.body.error.message).toBe("Audio asset not found");

    const malformed = await request(app)
      .get(url("not-a-uuid"))
      .set("Authorization", admin);
    expect(malformed.status).toBe(400);
  });

  it("accepts a file at the size limit and rejects one byte over with 413", async () => {
    const wav = tinyWav();
    const limited = build({ AUDIO_UPLOAD_MAX_BYTES: wav.length });
    const trackId = await insertTrack();

    const tooLarge = await upload(
      trackId,
      Buffer.concat([wav, Buffer.alloc(1)]),
      "master.wav",
      limited,
    );
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body.error.code).toBe("PAYLOAD_TOO_LARGE");
    expect(await tempFiles()).toEqual([]);

    const atLimit = await upload(trackId, wav, "master.wav", limited);
    expect(atLimit.status).toBe(201);
  });
});
