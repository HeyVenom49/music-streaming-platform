import cookieParser from "cookie-parser";
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { ErrorHandler } from "../../src/middleware/error-handler.js";
import { TrustedOriginGuard } from "../../src/middleware/trusted-origin.js";
import {
  REFRESH_COOKIE_NAME,
  RefreshCookie,
} from "../../src/modules/auth/utils/auth-cookie.js";

const ALLOWED = "http://localhost:5173";

describe("TrustedOriginGuard", () => {
  const guard = new TrustedOriginGuard([ALLOWED, "https://app.example.com"]);
  const app = express();
  app.post("/refresh", guard.handle, (_req, res) => {
    res.json({ ok: true });
  });
  app.use(new ErrorHandler().handle);

  it.each([ALLOWED, "https://app.example.com"])(
    "lets the allowed origin %s through",
    async (origin) => {
      const response = await request(app)
        .post("/refresh")
        .set("Origin", origin);
      expect(response.status).toBe(200);
    },
  );

  it.each([
    ["a different site", "https://evil.example.com"],
    ["a look-alike suffix", `${ALLOWED}.evil.com`],
    ["a look-alike prefix", "http://evil.com/http://localhost:5173"],
    ["a trailing slash", `${ALLOWED}/`],
    ["a different port", "http://localhost:5174"],
    ["a different scheme", "https://localhost:5173"],
    ['the literal "null" origin', "null"],
  ])("rejects %s with 403", async (_name, origin) => {
    const response = await request(app).post("/refresh").set("Origin", origin);

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      success: false,
      error: { code: "FORBIDDEN" },
    });
  });

  it("rejects a request without an Origin header", async () => {
    const response = await request(app).post("/refresh");
    expect(response.status).toBe(403);
  });

  it("is not fooled by a Referer header", async () => {
    const response = await request(app)
      .post("/refresh")
      .set("Referer", `${ALLOWED}/page`);
    expect(response.status).toBe(403);
  });
});

describe("RefreshCookie", () => {
  const expiresAt = new Date("2027-01-01T00:00:00.000Z");

  function buildApp(isProduction: boolean, withParser = true) {
    const cookie = new RefreshCookie(isProduction);
    const app = express();
    if (withParser) app.use(cookieParser());
    app.get("/set", (_req, res) => {
      cookie.set(res, "token-value", expiresAt);
      res.json({ ok: true });
    });
    app.get("/clear", (_req, res) => {
      cookie.clear(res);
      res.json({ ok: true });
    });
    app.get("/read", (req, res) => {
      res.json({ value: cookie.read(req) });
    });
    return app;
  }

  const setCookieOf = async (isProduction: boolean, path: string) => {
    const response = await request(buildApp(isProduction)).get(path);
    return response.get("Set-Cookie") ?? [];
  };

  describe("set", () => {
    it("sets a hardened cookie", async () => {
      const [header] = await setCookieOf(true, "/set");

      expect(header).toContain(`${REFRESH_COOKIE_NAME}=token-value`);
      expect(header).toContain("HttpOnly");
      expect(header).toContain("Secure");
      expect(header).toContain("SameSite=Strict");
      expect(header).toContain("Path=/api/v1/auth");
      expect(header).toContain(`Expires=${expiresAt.toUTCString()}`);
    });

    it("omits Secure outside production so plain-HTTP dev works", async () => {
      const [header] = await setCookieOf(false, "/set");

      expect(header).not.toContain("Secure");
      expect(header).toContain("HttpOnly");
      expect(header).toContain("SameSite=Strict");
    });

    it("sets exactly one cookie", async () => {
      await expect(setCookieOf(true, "/set")).resolves.toHaveLength(1);
    });
  });

  describe("clear", () => {
    it("expires the cookie using the same scope it was set with", async () => {
      const [header] = await setCookieOf(true, "/clear");

      expect(header).toContain(`${REFRESH_COOKIE_NAME}=;`);
      expect(header).toContain("Path=/api/v1/auth");
      expect(header).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
      expect(header).toContain("HttpOnly");
      expect(header).toContain("SameSite=Strict");
      expect(header).toContain("Secure");
    });
  });

  describe("read", () => {
    const readValue = async (cookieHeader?: string, withParser = true) => {
      const req = request(buildApp(false, withParser)).get("/read");
      if (cookieHeader !== undefined) req.set("Cookie", cookieHeader);
      return (await req).body.value;
    };

    it("returns the cookie value", async () => {
      await expect(readValue(`${REFRESH_COOKIE_NAME}=abc123`)).resolves.toBe(
        "abc123",
      );
    });

    it("finds it among other cookies", async () => {
      await expect(
        readValue(`a=1; ${REFRESH_COOKIE_NAME}=abc123; b=2`),
      ).resolves.toBe("abc123");
    });

    it("returns null when absent, empty or unrelated", async () => {
      await expect(readValue()).resolves.toBeNull();
      await expect(readValue(`${REFRESH_COOKIE_NAME}=`)).resolves.toBeNull();
      await expect(readValue("other=1")).resolves.toBeNull();
    });

    it("returns null instead of crashing without cookie-parser", async () => {
      await expect(
        readValue(`${REFRESH_COOKIE_NAME}=abc`, false),
      ).resolves.toBeNull();
    });
  });
});
