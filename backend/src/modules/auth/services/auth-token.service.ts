import { createHash, randomBytes } from "node:crypto";

import { jwtVerify, SignJWT } from "jose";

import { InvalidSessionError } from "../errors/auth.errors.js";
import type {
  AccessTokenClaims,
  AuthTokenServiceConfig,
  GeneratedRefreshToken,
  IssuedAccessToken,
} from "../types/auth.types.js";

const ACCESS_TOKEN_ALGORITHM = "HS256";
const MIN_SECRET_LENGTH = 32;
const REFRESH_TOKEN_BYTES = 32;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Creates and verifies tokens. Knows nothing about the database.
 *
 * - Access token: short-lived signed JWT, checked without a database call.
 * - Refresh token: random opaque string. Only its SHA-256 hash is stored, so a database leak does not expose usable tokens. A fast hash is correct here (unlike passwords) because the token has 256 bits of randomness.
 */
export class AuthTokenService {
  private readonly key: Uint8Array;

  constructor(private readonly config: AuthTokenServiceConfig) {
    if (
      config.accessSecret.length < MIN_SECRET_LENGTH ||
      !config.issuer ||
      !config.audience ||
      !Number.isInteger(config.accessTtlSeconds) ||
      config.accessTtlSeconds <= 0 ||
      !Number.isInteger(config.refreshTtlDays) ||
      config.refreshTtlDays <= 0
    ) {
      throw new Error("Invalid auth token configuration");
    }

    this.key = new TextEncoder().encode(config.accessSecret);
  }

  public async signAccessToken(
    claims: AccessTokenClaims,
  ): Promise<IssuedAccessToken> {
    const issuedAt = Math.floor(Date.now() / 1000);
    const expiresAtSeconds = issuedAt + this.config.accessTtlSeconds;

    const token = await new SignJWT({ sid: claims.sessionId })
      .setProtectedHeader({ alg: ACCESS_TOKEN_ALGORITHM })
      .setSubject(claims.userId)
      .setIssuer(this.config.issuer)
      .setAudience(this.config.audience)
      .setIssuedAt(issuedAt)
      .setExpirationTime(expiresAtSeconds)
      .sign(this.key);

    return { token, expiresAt: new Date(expiresAtSeconds * 1000) };
  }

  /**
   * @throws InvalidSessionError for any problem (bad signature, expired,
   * wrong issuer/audience/algorithm, missing claims).
   * One error for all cases so responses do not help an attacker.
   */
  public async verifyAccessToken(token: string): Promise<AccessTokenClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        // Pinning the algorithm blocks "alg: none" and key-confusion attacks.
        algorithms: [ACCESS_TOKEN_ALGORITHM],
        issuer: this.config.issuer,
        audience: this.config.audience,
        requiredClaims: ["sub", "sid", "exp"],
      });

      if (typeof payload.sub !== "string" || typeof payload.sid !== "string") {
        throw new Error("Malformed claims");
      }

      return { userId: payload.sub, sessionId: payload.sid };
    } catch {
      throw new InvalidSessionError();
    }
  }

  public generateRefreshToken(now: Date = new Date()): GeneratedRefreshToken {
    const token = randomBytes(REFRESH_TOKEN_BYTES).toString("base64url");

    return {
      token,
      tokenHash: this.hashRefreshToken(token),
      expiresAt: new Date(now.getTime() + this.config.refreshTtlDays * DAY_MS),
    };
  }

  /** Deterministic, so a presented token can be looked up by its hash. */
  public hashRefreshToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }
}
