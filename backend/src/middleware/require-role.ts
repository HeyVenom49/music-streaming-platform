import type { RequestHandler } from "express";

import {
  ForbiddenError,
  InvalidSessionError,
} from "../modules/auth/errors/auth.errors.js";
import type {
  AuthRepository,
  UserRole,
} from "../modules/auth/types/auth.types.js";

/**
 * Authorizes routes that run after `Authenticate`.
 *
 * Looks up the user's current role in PostgreSQL rather than trusting a role
 * baked into the JWT, so demoting an admin takes effect immediately instead
 * of waiting for the access token to expire.
 */
export class RequireRole {
  constructor(private readonly users: Pick<AuthRepository, "findById">) {}

  public allow = (...roles: readonly UserRole[]): RequestHandler => {
    if (roles.length === 0) {
      throw new Error("RequireRole.allow requires at least one role");
    }

    const allowed = new Set<UserRole>(roles);

    return async (req, _res, next) => {
      try {
        if (!req.auth) {
          throw new InvalidSessionError();
        }

        const user = await this.users.findById(req.auth.userId);
        if (!user) {
          throw new InvalidSessionError();
        }

        if (!allowed.has(user.role)) {
          throw new ForbiddenError();
        }

        next();
      } catch (error) {
        next(error);
      }
    };
  };
}
