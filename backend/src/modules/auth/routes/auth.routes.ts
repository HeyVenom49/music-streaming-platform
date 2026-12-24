import { Router } from "express";

import type { Authenticate } from "../../../middleware/authenticate.js";
import type { TrustedOriginGuard } from "../../../middleware/trusted-origin.js";
import type { ValidateRequest } from "../../../middleware/validate-request.js";
import type { AuthController } from "../controllers/auth.controller.js";
import {
  loginSchema,
  registerSchema,
  sessionIdParamsSchema,
} from "../validators/auth.validation.js";
import type { RateLimitGuard } from "../../../middleware/rate-limit.js";

export interface AuthRateLimits {
  login: RateLimitGuard;
  register: RateLimitGuard;
  refresh: RateLimitGuard;
}

/** Mounted at /api/v1/auth (the refresh cookie's path depends on it). */
export class AuthRoutes {
  public readonly router: Router;

  constructor(
    controller: AuthController,
    authenticate: Authenticate,
    trustedOrigin: TrustedOriginGuard,
    validate: ValidateRequest,
    limits: AuthRateLimits,
  ) {
    const router = Router();

    // Public
    router.post(
      "/register",
      limits.register.handle,
      validate.body(registerSchema),
      controller.register,
    );
    router.post(
      "/login",
      limits.login.handle,
      validate.body(loginSchema),
      controller.login,
    );

    // Cookie-authenticated: needs the CSRF origin check.
    // Origin check first: forged cross-site requests must not use up the
    // victim's allowance
    router.post(
      "/refresh",
      trustedOrigin.handle,
      limits.refresh.handle,
      controller.refresh,
    );

    // Bearer-authenticated
    router.post("/logout", authenticate.handle, controller.logout);
    router.post("/logout-all", authenticate.handle, controller.logoutAll);
    router.get("/me", authenticate.handle, controller.me);
    router.get("/sessions", authenticate.handle, controller.listSessions);
    router.delete(
      "/sessions/:sessionId",
      authenticate.handle,
      validate.params(sessionIdParamsSchema),
      controller.revokeSession,
    );

    this.router = router;
  }
}
