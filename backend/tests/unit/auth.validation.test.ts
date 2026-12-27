import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { ErrorHandler } from "../../src/middleware/error-handler.js";
import { ValidateRequest } from "../../src/middleware/validate-request.js";
import {
  loginSchema,
  registerSchema,
  sessionIdParamsSchema,
} from "../../src/modules/auth/validators/auth.validation.js";

const validRegister = {
  email: "jane@example.com",
  username: "jane_doe",
  displayName: "Jane Doe",
  password: "a-long-enough-password",
};

describe("registerSchema", () => {
  it("accepts a valid body", () => {
    expect(registerSchema.parse(validRegister)).toEqual(validRegister);
  });

  it("trims and lowercases the email, trims names", () => {
    const parsed = registerSchema.parse({
      ...validRegister,
      email: "  Jane@Example.COM ",
      username: "  jane_doe ",
      displayName: "  Jane Doe  ",
    });
    expect(parsed).toMatchObject({
      email: "jane@example.com",
      username: "jane_doe",
      displayName: "Jane Doe",
    });
  });

  it("does not alter the password", () => {
    const password = "  spaces are kept  ";
    expect(registerSchema.parse({ ...validRegister, password }).password).toBe(
      password,
    );
  });

  it.each([
    ["missing email", { email: undefined }],
    ["malformed email", { email: "not-an-email" }],
    ["email over 255 chars", { email: `${"a".repeat(250)}@example.com` }],
    ["short username", { username: "ab" }],
    ["long username", { username: "a".repeat(31) }],
    ["username with spaces", { username: "jane doe" }],
    ["username with symbols", { username: "jane-doe!" }],
    ["empty display name", { displayName: "   " }],
    ["long display name", { displayName: "a".repeat(101) }],
    ["short password", { password: "short" }],
    ["long password", { password: "a".repeat(129) }],
    ["non-string password", { password: 123456789012 }],
  ])("rejects %s", (_name, override) => {
    expect(
      registerSchema.safeParse({ ...validRegister, ...override }).success,
    ).toBe(false);
  });

  it("rejects unknown keys", () => {
    expect(
      registerSchema.safeParse({ ...validRegister, isAdmin: true }).success,
    ).toBe(false);
  });

  it("rejects non-objects", () => {
    for (const body of [undefined, null, "text", 42, []]) {
      expect(registerSchema.safeParse(body).success).toBe(false);
    }
  });
});

describe("loginSchema", () => {
  it("accepts and normalises credentials", () => {
    expect(
      loginSchema.parse({ email: " Jane@Example.com ", password: "x" }),
    ).toEqual({ email: "jane@example.com", password: "x" });
  });

  it("does not enforce the minimum password length", () => {
    expect(
      loginSchema.safeParse({ email: "jane@example.com", password: "a" })
        .success,
    ).toBe(true);
  });

  it.each([
    ["empty password", { password: "" }],
    ["oversized password", { password: "a".repeat(129) }],
    ["bad email", { email: "nope" }],
  ])("rejects %s", (_name, override) => {
    expect(
      loginSchema.safeParse({
        email: "jane@example.com",
        password: "secret",
        ...override,
      }).success,
    ).toBe(false);
  });

  it("rejects unknown keys", () => {
    expect(
      loginSchema.safeParse({
        email: "jane@example.com",
        password: "secret",
        extra: 1,
      }).success,
    ).toBe(false);
  });
});

describe("sessionIdParamsSchema", () => {
  it("accepts a UUID", () => {
    const sessionId = "0b0f3c9e-6d1c-4a43-9a53-5a3a6a1a2f10";
    expect(sessionIdParamsSchema.parse({ sessionId })).toEqual({ sessionId });
  });

  it.each(["", "123", "not-a-uuid", "0b0f3c9e-6d1c-4a43-9a53"])(
    "rejects %j",
    (sessionId) => {
      expect(sessionIdParamsSchema.safeParse({ sessionId }).success).toBe(
        false,
      );
    },
  );
});

describe("ValidateRequest middleware", () => {
  const validate = new ValidateRequest();
  const errorHandler = new ErrorHandler();

  const app = express();
  app.use(express.json());
  app.post("/register", validate.body(registerSchema), (req, res) => {
    res.json({ received: req.body });
  });
  app.get(
    "/sessions/:sessionId",
    validate.params(sessionIdParamsSchema),
    (req, res) => {
      res.json({ sessionId: req.params.sessionId });
    },
  );
  const pageQuerySchema = z
    .object({
      limit: z.coerce.number().int().min(1).max(50).default(20),
    })
    .strict();
  app.get("/page", validate.query(pageQuerySchema), (_req, res) => {
    res.json(res.locals.query);
  });
  app.use(errorHandler.handle);

  it("passes the parsed (normalised) body to the handler", async () => {
    const response = await request(app)
      .post("/register")
      .send({ ...validRegister, email: " Jane@Example.com " });

    expect(response.status).toBe(200);
    expect(response.body.received.email).toBe("jane@example.com");
  });

  it("answers 400 with field details on an invalid body", async () => {
    const response = await request(app)
      .post("/register")
      .send({ ...validRegister, username: "x", password: "short" });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      error: { code: "VALIDATION_ERROR" },
    });
    const fields = response.body.error.details.map(
      (d: { field: string }) => d.field,
    );
    expect(fields).toEqual(expect.arrayContaining(["username", "password"]));
  });

  it("answers 400 when there is no body at all", async () => {
    const response = await request(app).post("/register");
    expect(response.status).toBe(400);
  });

  it("answers 400 for a malformed JSON body", async () => {
    const response = await request(app)
      .post("/register")
      .set("Content-Type", "application/json")
      .send("{not json");
    expect(response.status).toBe(400);
  });

  it("accepts a valid params object and rejects an invalid one", async () => {
    const ok = await request(app).get(
      "/sessions/0b0f3c9e-6d1c-4a43-9a53-5a3a6a1a2f10",
    );
    expect(ok.status).toBe(200);

    const bad = await request(app).get("/sessions/not-a-uuid");
    expect(bad.status).toBe(400);
    expect(bad.body.error.details[0].field).toBe("sessionId");
  });

  it("passes the parsed query, including defaults, to the handler", async () => {
    const response = await request(app).get("/page");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ limit: 20 });
  });

  it("coerces a query string integer", async () => {
    const response = await request(app).get("/page?limit=10");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ limit: 10 });
  });

  it.each(["/page?limit=0", "/page?limit=1&limit=2", "/page?extra=1"])(
    "answers 400 for %s",
    async (path) => {
      const response = await request(app).get(path);

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        success: false,
        error: { code: "VALIDATION_ERROR" },
      });
    },
  );
});
