import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { brotliCompressSync, gzipSync } from "node:zlib";

import type { Express } from "express";
import pino from "pino";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";

import { env, type Env } from "../../src/config/env.js";
import { createApp } from "../../src/container.js";
import { closeTestDatabase, testDb } from "../setup/database.js";

const LOGIN = "/api/v1/auth/login";

const baseEnv: Env = {
  ...env,
  NODE_ENV: "test",
  JWT_ACCESS_SECRET: "test-secret-that-is-at-least-32-characters-long",
  JWT_ISSUER: "test-issuer",
  JWT_AUDIENCE: "test-audience",
  CORS_ALLOWED_ORIGINS: ["http://localhost:5173"],
  TRUST_PROXY: 0,
  REDIS_URL: undefined,
  RATE_LIMIT_LOGIN_IP_MAX: 100_000,
  RATE_LIMIT_LOGIN_ACCOUNT_MAX: 100_000,
};

type LogLine = Record<string, unknown>;

/** Builds an app whose log lines are collected instead of printed. */
function buildWithLogs() {
  const lines: LogLine[] = [];
  const logger = pino(
    { level: "info" },
    { write: (line: string) => void lines.push(JSON.parse(line)) },
  );
  const app = createApp({
    db: testDb,
    logger,
    env: baseEnv,
    checkDatabase: async () => undefined,
  }).express;
  return { app, lines };
}

const loggedStatus = (lines: LogLine[], status: number) =>
  lines.some(
    (l) =>
      (l["res"] as { statusCode?: number } | undefined)?.statusCode === status,
  );

/**
 * Sends raw bytes. supertest re-encodes Buffers sent with a JSON content
 * type, which would corrupt a pre-compressed body.
 */
function postRaw(
  app: Express,
  headers: Record<string, string>,
  body: Buffer,
): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const server = createServer(app).listen(0, () => {
      const { port } = server.address() as AddressInfo;
      const req = httpRequest(
        {
          port,
          method: "POST",
          path: LOGIN,
          headers: { ...headers, "Content-Length": body.length },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            server.close();
            const text = Buffer.concat(chunks).toString("utf8");
            resolve({
              status: res.statusCode ?? 0,
              json: text ? JSON.parse(text) : null,
            });
          });
        },
      );
      req.on("error", (error) => {
        server.close();
        reject(error);
      });
      req.end(body);
    });
  });
}

const credentials = JSON.stringify({
  email: "nobody-compressed@example.com",
  password: "some-password-123",
});

describe("Body parser failures", () => {
  afterAll(async () => {
    await closeTestDatabase();
  });

  it("answers an unsupported Content-Encoding with 415", async () => {
    const { app } = buildWithLogs();

    const response = await request(app)
      .post(LOGIN)
      .set("Content-Type", "application/json")
      .set("Content-Encoding", "foo")
      .send("{}");

    expect(response.status).toBe(415);
    expect(response.body).toEqual({
      success: false,
      error: {
        code: "UNSUPPORTED_MEDIA_TYPE",
        message: "Unsupported media type",
      },
    });
  });

  it.each(["gzip", "deflate", "br"])(
    "answers a corrupt %s body with 400, not 500",
    async (encoding) => {
      const { app } = buildWithLogs();

      const response = await request(app)
        .post(LOGIN)
        .set("Content-Type", "application/json")
        .set("Content-Encoding", encoding)
        .send("{}"); // plain text where compressed data is promised

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    },
  );

  it("never answers an unsupported charset with a 5xx", async () => {
    const { app } = buildWithLogs();

    const response = await request(app)
      .post(LOGIN)
      .set("Content-Type", "application/json; charset=utf-32")
      .send("{}");

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });

  it("still answers malformed JSON with 400", async () => {
    const { app } = buildWithLogs();

    const response = await request(app)
      .post(LOGIN)
      .set("Content-Type", "application/json")
      .send("{bad");

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
  });

  it.each([
    ["gzip", gzipSync(credentials)],
    ["br", brotliCompressSync(credentials)],
  ])("still accepts a valid %s body", async (encoding, payload) => {
    const { app } = buildWithLogs();

    const response = await postRaw(
      app,
      { "Content-Type": "application/json", "Content-Encoding": encoding },
      payload,
    );

    // Decompressed, parsed and validated: it reached login and failed there.
    expect(response.status).toBe(401);
    expect(response.json.error.code).toBe("INVALID_CREDENTIALS");
  });

  describe("logging", () => {
    it("logs requests rejected by the body parser, with a request id", async () => {
      const { app, lines } = buildWithLogs();

      await request(app)
        .post(LOGIN)
        .set("Content-Type", "application/json")
        .send("{bad")
        .expect(400);

      const entry = lines.find((l) => l["res"] !== undefined);
      expect(entry).toBeDefined();
      expect(entry?.["res"]).toEqual({ statusCode: 400 });
      expect(entry?.["req"]).toMatchObject({ method: "POST", url: LOGIN });
      expect(entry?.["req"]).toMatchObject({ id: expect.anything() });
    });

    it("logs oversized bodies too", async () => {
      const { app, lines } = buildWithLogs();

      await request(app)
        .post(LOGIN)
        .set("Content-Type", "application/json")
        .send(JSON.stringify({ padding: "x".repeat(20_000) }))
        .expect(413);

      expect(loggedStatus(lines, 413)).toBe(true);
    });

    it("logs a rejected unsupported encoding", async () => {
      const { app, lines } = buildWithLogs();

      await request(app)
        .post(LOGIN)
        .set("Content-Type", "application/json")
        .set("Content-Encoding", "foo")
        .send("{}")
        .expect(415);

      expect(loggedStatus(lines, 415)).toBe(true);
    });

    it("does not report a client error as an unhandled application error", async () => {
      const { app, lines } = buildWithLogs();

      await request(app)
        .post(LOGIN)
        .set("Content-Type", "application/json")
        .set("Content-Encoding", "gzip")
        .send("{}")
        .expect(400);

      expect(
        lines.some((l) => l["msg"] === "Unhandled application error"),
      ).toBe(false);
    });
  });
});
