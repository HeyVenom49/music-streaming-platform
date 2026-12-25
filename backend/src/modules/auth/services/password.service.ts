import argon2 from "argon2";

import {
  Semaphore,
  SemaphoreQueueFullError,
} from "../../../shared/concurrency/semaphore.js";
import { AppError } from "../../../shared/errors/app-error.js";
import { ErrorCodes } from "../../../shared/errors/error-codes.js";
import { PasswordPolicyError } from "../errors/auth.errors.js";
import type { PasswordStrengthService } from "./password-strength.service.js";

export const MIN_PASSWORD_LENGTH = 12;
/** Upper bound stops huge inputs from being fed to the (slow) hash function. */
export const MAX_PASSWORD_LENGTH = 128;

const DEFAULT_CONCURRENCY = 2;
const DEFAULT_MAX_QUEUE = 50;

/** OWASP-recommended argon2id parameters: 19 MiB memory, 2 iterations. */
const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export interface PasswordServiceOptions {
  /** Hashes or verifications running at once (each uses ~19 MiB and a thread). */
  concurrency?: number;
  /** Calls allowed to wait for a slot; beyond that they get a 503. */
  maxQueue?: number;
}

/**
 * Hashes and verifies passwords with argon2id. The salt is generated per
 * hash and stored inside the hash string.
 */
export class PasswordService {
  /** Created lazily; used to make login take the same time for unknown emails. */
  private dummyHash: Promise<string> | null = null;
  private readonly slots: Semaphore;

  constructor(
    private readonly strength: PasswordStrengthService,
    options: PasswordServiceOptions = {},
  ) {
    this.slots = new Semaphore(
      options.concurrency ?? DEFAULT_CONCURRENCY,
      options.maxQueue ?? DEFAULT_MAX_QUEUE,
    );
  }

  /**
   * Enforces the password policy, then hashes.
   * @throws PasswordPolicyError if the password is too short, too long or too weak.
   */
  public async hash(
    password: string,
    userInputs: string[] = [],
  ): Promise<string> {
    this.assertPolicy(password, userInputs);
    return this.limited(() => argon2.hash(password, ARGON2_OPTIONS));
  }

  /**
   * Hashes without the policy check. Only for re-hashing a password that was
   * already accepted, e.g. upgrading argon2 parameters at login.
   */
  public async rehash(password: string): Promise<string> {
    return this.limited(() => argon2.hash(password, ARGON2_OPTIONS));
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
      return await this.limited(() => argon2.verify(passwordHash, password));
    } catch (error) {
      if (error instanceof AppError) throw error; // busy (503)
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
    const dummy = await this.getDummyHash();
    await this.limited(() => argon2.verify(dummy, password)).catch(
      (error: unknown) => {
        if (error instanceof AppError) throw error;
      },
    );
  }

  /**
   * Prepares the throwaway hash ahead of time, so the first unknown-email
   * login is not slower than later ones.
   */
  public async warmUp(): Promise<void> {
    await this.getDummyHash();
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

  /** A failed attempt is not cached, so one hiccup cannot break logins forever. */
  private getDummyHash(): Promise<string> {
    this.dummyHash ??= this.limited(() =>
      argon2.hash("timing-equalisation-placeholder", ARGON2_OPTIONS),
    ).catch((error: unknown) => {
      this.dummyHash = null;
      throw error;
    });
    return this.dummyHash;
  }

  /** Runs `task` in a slot; a full waiting line becomes a 503. */
  private async limited<T>(task: () => Promise<T>): Promise<T> {
    try {
      return await this.slots.run(task);
    } catch (error) {
      if (error instanceof SemaphoreQueueFullError) {
        throw new AppError(
          "The server is busy. Please try again shortly.",
          503,
          ErrorCodes.SERVICE_UNAVAILABLE,
        );
      }
      throw error;
    }
  }
}
