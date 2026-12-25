import { Router } from "express";

import type { Authenticate } from "../../../middleware/authenticate.js";
import type { TrustedOriginGuard } from "../../../middleware/trusted-origin.js";
import type { ValidateRequest } from "../../../middleware/validate-request.js";
import type { AuthController } from "../controllers/auth.controller.js";
import {
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  sessionIdParamsSchema,
  verifyEmailSchema,
} from "../validators/auth.validation.js";
import type { RateLimitGuard } from "../../../middleware/rate-limit.js";
import type { PasswordResetController } from "../controllers/password-reset.controller.js";
import type { EmailVerificationController } from "../controllers/email-verification.controller.js";

export interface AuthRateLimits {
  login: RateLimitGuard;
  register: RateLimitGuard;
  refresh: RateLimitGuard;
  forgotPassword: RateLimitGuard;
  resetPassword: RateLimitGuard;
  authenticated: RateLimitGuard;
  verifyEmail: RateLimitGuard;
}

/** Mounted at /api/v1/auth (the refresh cookie's path depends on it). */
export class AuthRoutes {
  public readonly router: Router;

  constructor(
    controller: AuthController,
    passwordReset: PasswordResetController,
    emailVerification: EmailVerificationController,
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
    router.post(
      "/forgot-password",
      limits.forgotPassword.handle,
      validate.body(forgotPasswordSchema),
      passwordReset.forgotPassword,
    );
    router.post(
      "/reset-password",
      limits.resetPassword.handle,
      validate.body(resetPasswordSchema),
      passwordReset.resetPassword,
    );
    router.post(
      "/verify-email",
      limits.verifyEmail.handle,
      validate.body(verifyEmailSchema),
      emailVerification.verifyEmail,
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

    // Bearer-authenticated. The rate limit runs after authenticate: it is
    // counted per user, so only valid tokens use up allowance.
    const bearer = [authenticate.handle, limits.authenticated.handle];

    router.post(
      "/resend-verification",
      ...bearer,
      emailVerification.resendVerification,
    );
    router.post("/logout", ...bearer, controller.logout);
    router.post("/logout-all", ...bearer, controller.logoutAll);
    router.get("/me", ...bearer, controller.me);
    router.get("/sessions", ...bearer, controller.listSessions);
    router.delete(
      "/sessions/:sessionId",
      ...bearer,
      validate.params(sessionIdParamsSchema),
      controller.revokeSession,
    );

    this.router = router;
  }
}
