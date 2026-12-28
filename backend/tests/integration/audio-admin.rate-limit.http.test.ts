import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { eq, like } from "drizzle-orm";
import pino from "pino";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";

import { env, type Env } from "../../src/config/env.js";
import { createApp } from "../../src/container.js";
import { tracks, users } from "../../src/database/schema/index.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "aud-rl-";

describe("Audio admin rate limiting (HTTP)", () => {
  afterAll(async () => {
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
    await closeTestDatabase();
  });

  it("shares the per-admin limit and ignores listener 403s", async () => {
    const storageDir = await mkdtemp(path.join(os.tmpdir(), "sonara-aud-rl-"));
    const [track] = await testDb
      .insert(tracks)
      .values({ title: `aud-rl-${randomUUID()}`, durationMs: 180_000 })
      .returning({ id: tracks.id });

    try {
      const testEnv: Env = {
        ...env,
        NODE_ENV: "test",
        JWT_ACCESS_SECRET: "test-secret-that-is-at-least-32-characters-long",
        JWT_ISSUER: "test-issuer",
        JWT_AUDIENCE: "test-audience",
        CORS_ALLOWED_ORIGINS: ["http://localhost:5173"],
        TRUST_PROXY: 0,
        REDIS_URL: undefined,
        RATE_LIMIT_REGISTER_IP_MAX: 100_000,
        RATE_LIMIT_ADMIN_CATALOG_MAX: 2,
        AUDIO_STORAGE_DIR: storageDir,
      };
      const app = createApp({
        db: testDb,
        logger: pino({ level: "silent" }),
        env: testEnv,
        checkDatabase: async () => undefined,
      }).express;

      const register = async (role: "listener" | "admin") => {
        const id = randomUUID().replaceAll("-", "").slice(0, 12);
        const res = await request(app)
          .post("/api/v1/auth/register")
          .send({
            email: `${EMAIL_PREFIX}${id}@example.com`,
            username: `arl_${id}`,
            displayName: "Audio Rate Limit",
            password: "Tr0ub4dor&3-lunar-orbit-77",
          });
        expect(res.status).toBe(201);
        await testDb
          .update(users)
          .set({ role })
          .where(eq(users.id, res.body.data.user.id as string));
        return `Bearer ${res.body.data.accessToken as string}`;
      };

      const listener = await register("listener");
      const admin = await register("admin");
      const url = `/api/v1/admin/tracks/${track.id}/audio`;
      const get = (target: string, auth: string) =>
        request(app).get(target).set("Authorization", auth);

      for (let i = 0; i < 3; i++) {
        expect((await get(url, listener)).status).toBe(403);
      }

      expect((await get(url, admin)).status).toBe(200);
      expect((await get("/api/v1/admin/tracks", admin)).status).toBe(200);

      const blocked = await get(url, admin);
      expect(blocked.status).toBe(429);
      expect(blocked.body.error.code).toBe("RATE_LIMITED");
      expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    } finally {
      await testDb.delete(tracks).where(eq(tracks.id, track.id));
      await rm(storageDir, { recursive: true, force: true });
    }
  });
});
