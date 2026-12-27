import { randomUUID } from "node:crypto";

import { eq, inArray, like } from "drizzle-orm";
import pino from "pino";
import request from "supertest";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { env, type Env } from "../../src/config/env.js";
import { createApp } from "../../src/container.js";
import { artists, users } from "../../src/database/schema/index.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const EMAIL_PREFIX = "cat-adm-rl-";
const PASSWORD = "Tr0ub4dor&3-lunar-orbit-77";
const ORIGIN = "http://localhost:5173";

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
  RATE_LIMIT_ADMIN_CATALOG_MAX: 2,
};

describe("Catalog admin rate limiting (HTTP)", () => {
  const createdArtistIds: string[] = [];

  afterEach(async () => {
    if (createdArtistIds.length > 0) {
      await testDb.delete(artists).where(inArray(artists.id, createdArtistIds));
      createdArtistIds.length = 0;
    }
    await testDb.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`));
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  it("rate-limits admin requests per user and does not let listener 403s consume admin quota", async () => {
    const app = createApp({
      db: testDb,
      logger: pino({ level: "silent" }),
      env: baseEnv,
      checkDatabase: async () => undefined,
    }).express;

    const register = async (role: "listener" | "admin") => {
      const id = randomUUID().replaceAll("-", "").slice(0, 12);
      const res = await request(app)
        .post("/api/v1/auth/register")
        .send({
          email: `${EMAIL_PREFIX}${id}@example.com`,
          username: `rl_${id}`,
          displayName: "Rate Limit Test",
          password: PASSWORD,
        });
      expect(res.status).toBe(201);
      if (role === "admin") {
        await testDb
          .update(users)
          .set({ role: "admin" })
          .where(eq(users.id, res.body.data.user.id as string));
      }
      return res.body.data.accessToken as string;
    };

    const listenerToken = await register("listener");
    const adminToken = await register("admin");

    // Three listener 403s run before rateLimit and must not consume admin quota.
    for (let i = 0; i < 3; i++) {
      const res = await request(app)
        .get("/api/v1/admin/tracks")
        .set("Authorization", `Bearer ${listenerToken}`);
      expect(res.status).toBe(403);
    }

    const first = await request(app)
      .get("/api/v1/admin/tracks")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(first.status).toBe(200);

    const second = await request(app)
      .post("/api/v1/admin/artists")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ name: `cat-adm-rl-artist-${randomUUID().slice(0, 8)}` });
    expect(second.status).toBe(201);
    createdArtistIds.push(second.body.data.id as string);

    const blocked = await request(app)
      .get("/api/v1/admin/tracks")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({
      success: false,
      error: { code: "RATE_LIMITED" },
    });
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
  });
});
