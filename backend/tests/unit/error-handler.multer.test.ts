import express from "express";
import multer from "multer";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { ErrorHandler } from "../../src/middleware/error-handler.js";

function appThrowing(error: Error) {
  const app = express();
  app.get("/", () => {
    throw error;
  });
  app.use(new ErrorHandler().handle);
  return app;
}

describe("ErrorHandler multer errors", () => {
  it("maps an oversized file to 413", async () => {
    const res = await request(
      appThrowing(new multer.MulterError("LIMIT_FILE_SIZE", "file")),
    ).get("/");

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it.each(["LIMIT_UNEXPECTED_FILE", "LIMIT_FILE_COUNT", "LIMIT_FIELD_COUNT"])(
    "maps %s to 400",
    async (code) => {
      const error = new multer.MulterError(
        code as multer.MulterError["code"],
        "file",
      );
      const res = await request(appThrowing(error)).get("/");

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    },
  );
});
