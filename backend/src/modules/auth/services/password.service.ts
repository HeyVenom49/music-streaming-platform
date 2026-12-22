import argon2 from "argon2";

import type { PasswordStrengthService } from "./password-strength.service.js";
import { AppError } from "../../../shared/errors/app-error.js";
import { ErrorCodes } from "../../../shared/errors/error-codes.js";
import { PasswordPolicyError } from "../errors/auth.errors.js";

export const MIN_PASSWORD_LENGTH = 12;
/** Upper bound stops huge inputs from being fed to the (slow) hash function. */
export const MAX_PASSWORD_LENGTH = 128;

/** OWASP-recommended argon2id paramemters: 19 MiB memory, 2 iterations. */
const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

/**
 * Hashes and verifies passwords with argon2id. The salt is generated per
 * hash and stored inside the hash string.
 */
export class PasswordService {
  /** Created lazily; used to make login take the same time for unknown emails. */
  private dummyHash: Promise<string> | null = null;

  constructor(private readonly strength: PasswordStrengthService) {}

  /**
   * Enforces the password policy, then hashes.
   * @throws PasswordPolicyError if the password is too short, too long or too weak.
   */
  public async hash(
    password: string,
    userInputs: string[] = [],
  ): Promise<string> {
    this.assertPolicy(password, userInputs);
    return argon2.hash(password, ARGON2_OPTIONS);
  }

  /**
   * Hashes without the policy check. Only for re-hashing a password that was
   * already accepted, e.g. upgrading argon2 parameters at login.
   */
  public async rehash(password: string): Promise<string> {
    return argon2.hash(password, ARGON2_OPTIONS);
  }

  /**
   * @returns false for a wrong password
   * @throws a non-operational AppError (HTTP 500) if the stored hash is corrupt.
   */
  public async verify(
    passwordHash: string,
    password: string,
  ): Promise<boolean> {
    try {
      return await argon2.verify(passwordHash, password);
    } catch (error) {
      throw new AppError(
        "Password verification failed",
        500,
        ErrorCodes.INTERNAL_SERVER_ERROR,
        false,
      );
    }
  }

  /**
   * Runs a full argon2 verification against a throwaway hash. Called when the
   * email does not exist, so the response takes as long as real login;
   * otherwise attackers could find registered emails by measuring timing.
   */
  public async verifyDummy(password: string): Promise<void> {
    this.dummyHash ??= argon2.hash(
      "timing-equalisation-placeholder",
      ARGON2_OPTIONS,
    );
    await argon2.verify(await this.dummyHash, password).catch(() => false);
  }

  /** True if the hash used older parameters and should be upgraded at next login. */
  public needsRehash(passwordHash: string): boolean {
    try {
      return argon2.needsRehash(passwordHash, ARGON2_OPTIONS);
    } catch {
      throw new AppError(
        "Invalid password hash",
        500,
        ErrorCodes.INTERNAL_SERVER_ERROR,
        false,
      );
    }
  }

  private assertPolicy(password: string, userInputs: string[]): void {
    if (
      password.length < MIN_PASSWORD_LENGTH ||
      password.length > MAX_PASSWORD_LENGTH
    ) {
      throw new PasswordPolicyError(
        `Password must contain ${MIN_PASSWORD_LENGTH}-${MAX_PASSWORD_LENGTH} characters`,
      );
    }

    if (!this.strength.isStrong(password, userInputs)) {
      throw new PasswordPolicyError("Password is too weak");
    }
  }
}
