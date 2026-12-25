import { describe, expect, it } from "vitest";

import { AppError } from "../../src/shared/errors/app-error.js";
import { PasswordService } from "../../src/modules/auth/services/password.service.js";
import { PasswordStrengthService } from "../../src/modules/auth/services/password-strength.service.js";

const STRONG = "Tr0ub4dor&3-lunar-orbit-77";

const build = (concurrency: number, maxQueue: number) =>
  new PasswordService(new PasswordStrengthService(), { concurrency, maxQueue });

/** Resolves to the AppError a promise rejects with, or fails the test. */
async function rejection(promise: Promise<unknown>): Promise<AppError> {
  // A promise that resolves leaves `error` undefined, which fails the check.
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(AppError);
  return error as AppError;
}

describe("PasswordService capacity", () => {
  it("still hashes and verifies correctly under a tight cap", async () => {
    const service = build(1, 50);
    const hash = await service.hash(STRONG);

    const results = await Promise.all(
      Array.from({ length: 6 }, () => service.verify(hash, STRONG)),
    );

    expect(results).toEqual(Array(6).fill(true));
    await expect(service.verify(hash, "wrong-password-123")).resolves.toBe(
      false,
    );
  });

  it("works with default options", async () => {
    const service = new PasswordService(new PasswordStrengthService());
    const hash = await service.hash(STRONG);

    await expect(service.verify(hash, STRONG)).resolves.toBe(true);
  });

  describe("when overloaded", () => {
    it("answers verify with a 503 instead of queueing without bound", async () => {
      const service = build(1, 0);
      const hash = await service.hash(STRONG);

      const busy = service.verify(hash, STRONG); // takes the only slot
      const refused = await rejection(service.verify(hash, STRONG));

      expect(refused.statusCode).toBe(503);
      expect(refused.code).toBe("SERVICE_UNAVAILABLE");
      expect(refused.isOperational).toBe(true);
      await expect(busy).resolves.toBe(true);
    });

    it("answers hash and rehash with a 503 too", async () => {
      const service = build(1, 0);

      const busy = service.rehash(STRONG);
      const hashRefused = await rejection(service.hash(STRONG));
      const rehashRefused = await rejection(service.rehash(STRONG));

      expect(hashRefused.statusCode).toBe(503);
      expect(rehashRefused.statusCode).toBe(503);
      await busy;
    });

    it("answers the unknown-email path with a 503 as well", async () => {
      const service = build(1, 0);
      await service.warmUp();

      const busy = service.rehash(STRONG);
      const refused = await rejection(service.verifyDummy(STRONG));

      expect(refused.statusCode).toBe(503);
      await busy;
    });

    it("recovers once the load passes", async () => {
      const service = build(1, 0);
      const hash = await service.hash(STRONG);

      const busy = service.verify(hash, STRONG);
      await rejection(service.verify(hash, STRONG));
      await busy;

      await expect(service.verify(hash, STRONG)).resolves.toBe(true);
    });

    it("does not report a refusal as a corrupt hash", async () => {
      const service = build(1, 0);
      const hash = await service.hash(STRONG);

      const busy = service.verify(hash, STRONG);
      const refused = await rejection(service.verify(hash, STRONG));

      expect(refused.message).not.toContain("verification failed");
      expect(refused.statusCode).not.toBe(500);
      await busy;
    });
  });

  describe("stored hash problems", () => {
    it("still reports a corrupt stored hash as a non-operational 500", async () => {
      const service = build(2, 10);

      const error = await rejection(service.verify("not-a-hash", STRONG));

      expect(error.statusCode).toBe(500);
      expect(error.isOperational).toBe(false);
    });
  });

  describe("timing-equalisation hash", () => {
    it("is not cached when the first attempt is refused", async () => {
      const service = build(1, 0);

      // The only slot is taken, so preparing the dummy hash is refused.
      const busy = service.rehash(STRONG);
      const refused = await rejection(service.verifyDummy(STRONG));
      expect(refused.statusCode).toBe(503);
      await busy;

      // With the slot free again, the unknown-email path must work.
      await expect(service.verifyDummy(STRONG)).resolves.toBeUndefined();
    });

    it("can be prepared ahead of time", async () => {
      const service = build(1, 0);

      await expect(service.warmUp()).resolves.toBeUndefined();
      await expect(service.verifyDummy(STRONG)).resolves.toBeUndefined();
    });

    it("is created once and shared", async () => {
      const service = build(2, 10);

      await Promise.all([
        service.verifyDummy("one-password-123"),
        service.verifyDummy("two-password-123"),
        service.warmUp(),
      ]);
      await expect(service.verifyDummy("three-password-1")).resolves.toBe(
        undefined,
      );
    });
  });
});
