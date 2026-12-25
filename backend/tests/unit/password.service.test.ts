import argon2 from "argon2";
import { beforeAll, describe, expect, it } from "vitest";

import { PasswordPolicyError } from "../../src/modules/auth/errors/auth.errors.js";
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  PasswordService,
} from "../../src/modules/auth/services/password.service.js";
import { PasswordStrengthService } from "../../src/modules/auth/services/password-strength.service.js";
import { AppError } from "../../src/shared/errors/app-error.js";

const STRONG = "correct horse battery staple";

describe("PasswordService", () => {
  const service = new PasswordService(new PasswordStrengthService());

  describe("password policy", () => {
    it("rejects passwords shorter than the minimum", async () => {
      await expect(
        service.hash("a".repeat(MIN_PASSWORD_LENGTH - 1)),
      ).rejects.toBeInstanceOf(PasswordPolicyError);
    });

    it("rejects passwords longer than the maximum", async () => {
      await expect(
        service.hash(`${STRONG} `.repeat(10).slice(0, MAX_PASSWORD_LENGTH + 1)),
      ).rejects.toBeInstanceOf(PasswordPolicyError);
    });

    it("rejects long but common passwords", async () => {
      await expect(service.hash("password123456")).rejects.toThrow(
        "Password is too weak",
      );
    });

    it("rejects passwords built from the user's own details", async () => {
      await expect(
        service.hash("johnsmith1234", ["johnsmith", "john@example.com"]),
      ).rejects.toBeInstanceOf(PasswordPolicyError);
    });

    it("accepts a strong passphrase", async () => {
      await expect(service.hash(STRONG)).resolves.toMatch(/^\$argon2id\$/);
    });

    it("reports policy failures as 400 operational errors", async () => {
      const error = await service.hash("short").catch((e: unknown) => e);

      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({
        statusCode: 400,
        code: "PASSWORD_POLICY_VIOLATION",
        isOperational: true,
      });
    });
  });

  describe("hash and verify", () => {
    it("verifies the correct password", async () => {
      const hash = await service.hash(STRONG);
      await expect(service.verify(hash, STRONG)).resolves.toBe(true);
    });

    it("returns false for a wrong password", async () => {
      const hash = await service.hash(STRONG);
      await expect(service.verify(hash, `${STRONG}!`)).resolves.toBe(false);
    });

    it("uses a unique salt per hash", async () => {
      const [a, b] = await Promise.all([
        service.hash(STRONG),
        service.hash(STRONG),
      ]);
      expect(a).not.toBe(b);
    });

    it("throws a non-operational 500 for a corrupt stored hash", async () => {
      const error = await service
        .verify("not-a-hash", STRONG)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ statusCode: 500, isOperational: false });
    });
  });

  describe("rehash", () => {
    it("hashes without applying the policy", async () => {
      const hash = await service.rehash("weak");
      await expect(service.verify(hash, "weak")).resolves.toBe(true);
    });
  });

  describe("needsRehash", () => {
    it("is false for a hash made with current parameters", async () => {
      const hash = await service.hash(STRONG);
      expect(service.needsRehash(hash)).toBe(false);
    });

    it("is true for a hash made with weaker parameters", async () => {
      const weak = await argon2.hash(STRONG, {
        type: argon2.argon2id,
        memoryCost: 4_096,
        timeCost: 1,
        parallelism: 1,
      });
      expect(service.needsRehash(weak)).toBe(true);
    });

    it("throws a non-operational 500 for a corrupt hash", () => {
      let thrown: unknown;
      try {
        service.needsRehash("not-a-hash");
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(AppError);
      expect(thrown).toMatchObject({ statusCode: 500, isOperational: false });
    });
  });

  describe("verifyDummy (login timing equalisation)", () => {
    beforeAll(async () => {
      await service.verifyDummy(STRONG); // creates the lazy dummy hash
    });

    it("resolves without returning a result", async () => {
      await expect(service.verifyDummy(STRONG)).resolves.toBeUndefined();
    });

    it("takes about as long as a real verification", async () => {
      const hash = await service.hash(STRONG);

      const time = async (fn: () => Promise<unknown>): Promise<number> => {
        const start = performance.now();
        await fn();
        return performance.now() - start;
      };

      const real = await time(() => service.verify(hash, "wrong password"));
      const dummy = await time(() => service.verifyDummy("wrong password"));

      expect(dummy).toBeGreaterThan(real * 0.3);
      expect(dummy).toBeLessThan(real * 3);
    });
  });
});
