import type { RequestHandler } from "express";

import { InvalidSessionError } from "../modules/auth/errors/auth.errors.js";
import type { AuthSessionService } from "../modules/auth/services/auth-session.service.js";
import type { AuthTokenService } from "../modules/auth/services/auth-token.service.js";

const BEARER_PREFIX = "Bearer ";

/**
 * Protects routes. Two checks:
 * 1. The access token is valid (signature, expiry, issuer, audience).
 * 2. Its session is still active, so logout and "sign out other device"
 *    take effect immediately instead of after the token expires.
 */
export class Authenticate {
  constructor(
    private readonly tokens: AuthTokenService,
    private readonly sessions: AuthSessionService,
  ) {}

  public readonly handle: RequestHandler = async (req, _res, next) => {
    try {
      const header = req.headers.authorization;
      if (!header?.startsWith(BEARER_PREFIX)) {
        throw new InvalidSessionError();
      }

      const claims = await this.tokens.verifyAccessToken(
        header.slice(BEARER_PREFIX.length).trim(),
      );
      await this.sessions.getActiveSession(claims.sessionId);

      req.auth = { userId: claims.userId, sessionId: claims.sessionId };
      next();
    } catch (error) {
      next(error);
    }
  };
}
