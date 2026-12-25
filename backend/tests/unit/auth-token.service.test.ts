import { SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InvalidSessionError } from "../../src/modules/auth/errors/auth.errors.js";
import { AuthTokenService } from "../../src/modules/auth/services/auth-token.service.js";
import type { AuthTokenServiceConfig } from "../../src/modules/auth/types/auth.types.js";

const SECRET = "test-secret-that-is-at-least-32-characters-long";
const DAY = 24 * 60 * 60 * 1000;
const START = new Date("2026-01-01T00:00:00.000Z");

const config: AuthTokenServiceConfig = {
  accessSecret: SECRET,
  issuer: "test-issuer",
  audience: "test-audience",
  accessTtlSeconds: 900,
  refreshTtlDays: 30,
};

const claims = { userId: "user-1", sessionId: "session-1" };
const encode = (s: string) => new TextEncoder().encode(s);
const b64url = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** Builds a token with full control, for attack/edge cases. */
function forge(
  options: {
    secret?: string;
    alg?: string;
    issuer?: string;
    audience?: string;
    payload?: Record<string, unknown>;
    subject?: string | null;
    expiresIn?: string;
  } = {},
): Promise<string> {
  const jwt = new SignJWT({ sid: "session-1", ...options.payload })
    .setProtectedHeader({ alg: options.alg ?? "HS256" })
    .setIssuer(options.issuer ?? config.issuer)
    .setAudience(options.audience ?? config.audience)
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? "15m");

  if (options.subject !== null) jwt.setSubject(options.subject ?? "user-1");
  return jwt.sign(encode(options.secret ?? SECRET));
}

describe("AuthTokenService", () => {
  let service: AuthTokenService;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    service = new AuthTokenService(config);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("constructor", () => {
    it.each([
      ["short secret", { accessSecret: "too-short" }],
      ["empty issuer", { issuer: "" }],
      ["empty audience", { audience: "" }],
      ["zero access ttl", { accessTtlSeconds: 0 }],
      ["fractional access ttl", { accessTtlSeconds: 1.5 }],
      ["zero refresh ttl", { refreshTtlDays: 0 }],
    ])("rejects %s", (_name, override) => {
      expect(() => new AuthTokenService({ ...config, ...override })).toThrow(
        "Invalid auth token configuration",
      );
    });
  });

  describe("access token", () => {
    it("round-trips the claims", async () => {
      const { token } = await service.signAccessToken(claims);
      await expect(service.verifyAccessToken(token)).resolves.toEqual(claims);
    });

    it("reports an expiry equal to the configured ttl", async () => {
      const { expiresAt } = await service.signAccessToken(claims);
      expect(expiresAt.getTime()).toBe(START.getTime() + 900_000);
    });

    it("is accepted just before expiry and rejected at expiry", async () => {
      const { token } = await service.signAccessToken(claims);

      vi.setSystemTime(START.getTime() + 899_000);
      await expect(service.verifyAccessToken(token)).resolves.toBeDefined();

      vi.setSystemTime(START.getTime() + 900_000);
      await expect(service.verifyAccessToken(token)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
    });

    it("rejects a payload altered after signing", async () => {
      const { token } = await service.signAccessToken(claims);
      const [header, , signature] = token.split(".");
      const forgedPayload = b64url({
        sub: "admin",
        sid: "session-1",
        iss: config.issuer,
        aud: config.audience,
        exp: Math.floor(START.getTime() / 1000) + 900,
      });

      await expect(
        service.verifyAccessToken(`${header}.${forgedPayload}.${signature}`),
      ).rejects.toBeInstanceOf(InvalidSessionError);
    });

    it("rejects a token signed with another secret", async () => {
      const token = await forge({
        secret: "another-secret-that-is-at-least-32-characters",
      });
      await expect(service.verifyAccessToken(token)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
    });

    it("rejects a different issuer", async () => {
      const token = await forge({ issuer: "someone-else" });
      await expect(service.verifyAccessToken(token)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
    });

    it("rejects a different audience", async () => {
      const token = await forge({ audience: "someone-else" });
      await expect(service.verifyAccessToken(token)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
    });

    it("rejects another signing algorithm (HS512)", async () => {
      const token = await forge({ alg: "HS512" });
      await expect(service.verifyAccessToken(token)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
    });

    it('rejects an unsigned token ("alg: none")', async () => {
      const token = `${b64url({ alg: "none", typ: "JWT" })}.${b64url({
        sub: "user-1",
        sid: "session-1",
        iss: config.issuer,
        aud: config.audience,
        exp: Math.floor(START.getTime() / 1000) + 900,
      })}.`;

      await expect(service.verifyAccessToken(token)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
    });

    it("rejects a token without a session id", async () => {
      const token = await forge({ payload: { sid: undefined } });
      await expect(service.verifyAccessToken(token)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
    });

    it("rejects a token without a subject", async () => {
      const token = await forge({ subject: null });
      await expect(service.verifyAccessToken(token)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
    });

    it("rejects a session id that is not a string", async () => {
      const token = await forge({ payload: { sid: 123 } });
      await expect(service.verifyAccessToken(token)).rejects.toBeInstanceOf(
        InvalidSessionError,
      );
    });

    it.each(["", "not-a-jwt", "a.b.c", "....", " "])(
      "rejects garbage input %j",
      async (garbage) => {
        await expect(service.verifyAccessToken(garbage)).rejects.toBeInstanceOf(
          InvalidSessionError,
        );
      },
    );
  });

  describe("refresh token", () => {
    it("is a 43-character base64url string (256 bits)", () => {
      const { token } = service.generateRefreshToken();
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it("is unique on every call", () => {
      const tokens = new Set(
        Array.from({ length: 200 }, () => service.generateRefreshToken().token),
      );
      expect(tokens.size).toBe(200);
    });

    it("returns a SHA-256 hex hash that differs from the token", () => {
      const { token, tokenHash } = service.generateRefreshToken();
      expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(tokenHash).not.toContain(token);
    });

    it("hashes deterministically so lookups work", () => {
      const { token, tokenHash } = service.generateRefreshToken();
      expect(service.hashRefreshToken(token)).toBe(tokenHash);
      expect(service.hashRefreshToken(`${token}x`)).not.toBe(tokenHash);
    });

    it("matches a known SHA-256 vector", () => {
      expect(service.hashRefreshToken("abc")).toBe(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      );
    });

    it("expires after the configured number of days", () => {
      const { expiresAt } = service.generateRefreshToken(START);
      expect(expiresAt.getTime()).toBe(START.getTime() + 30 * DAY);
    });
  });
});
