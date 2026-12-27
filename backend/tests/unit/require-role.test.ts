import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { ErrorHandler } from "../../src/middleware/error-handler.js";
import { RequireRole } from "../../src/middleware/require-role.js";
import type {
  AuthenticatedUser,
  UserRole,
} from "../../src/modules/auth/types/auth.types.js";

function makeUser(role: UserRole): AuthenticatedUser {
  return {
    id: "user-1",
    email: "admin@example.com",
    username: "admin",
    displayName: "Admin",
    role,
    emailVerified: true,
  };
}

describe("RequireRole middleware", () => {
  it("throws when configured with no roles", () => {
    const guard = new RequireRole({ findById: async () => null });
    expect(() => guard.allow()).toThrow();
  });

  it("returns 401 when req.auth is missing", async () => {
    const guard = new RequireRole({ findById: async () => makeUser("admin") });
    const app = express();
    app.get("/admin", guard.allow("admin"), (_req, res) => {
      res.json({ ok: true });
    });
    app.use(new ErrorHandler().handle);

    const response = await request(app).get("/admin");
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("INVALID_SESSION");
  });

  it("returns 401 when the user row no longer exists", async () => {
    const guard = new RequireRole({ findById: async () => null });
    const app = express();
    app.use((req, _res, next) => {
      req.auth = { userId: "user-1", sessionId: "session-1" };
      next();
    });
    app.get("/admin", guard.allow("admin"), (_req, res) => {
      res.json({ ok: true });
    });
    app.use(new ErrorHandler().handle);

    const response = await request(app).get("/admin");
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("INVALID_SESSION");
  });

  it("returns 403 for a listener and 200 for an admin, enforcing demotion immediately", async () => {
    let currentRole: UserRole = "listener";
    const guard = new RequireRole({
      findById: async () => makeUser(currentRole),
    });

    const app = express();
    app.use((req, _res, next) => {
      req.auth = { userId: "user-1", sessionId: "session-1" };
      next();
    });
    app.get("/admin", guard.allow("admin"), (_req, res) => {
      res.json({ ok: true });
    });
    app.use(new ErrorHandler().handle);

    const denied = await request(app).get("/admin");
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe("FORBIDDEN");

    currentRole = "admin";
    const allowed = await request(app).get("/admin");
    expect(allowed.status).toBe(200);
    expect(allowed.body).toEqual({ ok: true });

    // Demoting the user takes effect on the very next request.
    currentRole = "listener";
    const demoted = await request(app).get("/admin");
    expect(demoted.status).toBe(403);
    expect(demoted.body.error.code).toBe("FORBIDDEN");
  });
});
