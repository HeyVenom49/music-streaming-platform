import type { Logger } from "pino";

import { App } from "./app.js";
import type { Database } from "./config/database.js";
import type { Env } from "./config/env.js";
import { Authenticate } from "./middleware/authenticate.js";
import { ErrorHandler } from "./middleware/error-handler.js";
import { NotFoundHandler } from "./middleware/not-found.js";
import { TrustedOriginGuard } from "./middleware/trusted-origin.js";
import { ValidateRequest } from "./middleware/validate-request.js";
import { RefreshCookie } from "./modules/auth/utils/auth-cookie.js";
import { AuthController } from "./modules/auth/controllers/auth.controller.js";
import { AuthRoutes } from "./modules/auth/routes/auth.routes.js";
import { DrizzleAuthRepository } from "./modules/auth/repository/auth.repository.js";
import { DrizzleAuthSessionRepository } from "./modules/auth/repository/auth-session.repository.js";
import { DrizzleRefreshTokenRepository } from "./modules/auth/repository/refresh-token.repository.js";
import { DrizzleAuthCleanupRepository } from "./modules/auth/repository/auth-cleanup.repository.js";
import { AuthService } from "./modules/auth/services/auth.service.js";
import { AuthSessionService } from "./modules/auth/services/auth-session.service.js";
import { AuthTokenService } from "./modules/auth/services/auth-token.service.js";
import { PasswordService } from "./modules/auth/services/password.service.js";
import { PasswordStrengthService } from "./modules/auth/services/password-strength.service.js";
import { AuthCleanupService } from "./modules/auth/services/auth-cleanup.service.js";
import { HealthController } from "./modules/health/health.controller.js";
import { PeriodicJob } from "./shared/jobs/periodic-job.js";
import type { Redis } from "ioredis";
import { RateLimitGuard } from "./middleware/rate-limit.js";
import { RateLimiterFactory } from "./shared/rate-limit/rate-limiter.js";

export interface ContainerDependencies {
  db: Database;
  logger: Logger;
  env: Env;
  checkDatabase: () => Promise<void>;
  redis?: Redis | null;
}

export interface JobDependencies {
  db: Database;
  logger: Logger;
  env: Env;
}

const MINUTE = 60;
const LOGIN_WINDOW_SECONDS = 15 * MINUTE;
const REFRESH_WINDOW_SECONDS = 15 * MINUTE;
const REGISTER_WINDOW_SECONDS = 60 * MINUTE;

/**
 * Composition root: the one place where concrete classes are created and
 * connected. Used by server.ts and by the end-to-end tests.
 */
export function createApp({
  db,
  logger,
  env,
  checkDatabase,
  redis = null,
}: ContainerDependencies): App {
  const sessions = new AuthSessionService(
    new DrizzleAuthSessionRepository(db),
    {
      maxActiveSessions: env.SESSION_MAX_ACTIVE,
      absoluteExpirationDays: env.SESSION_ABSOLUTE_TTL_DAYS,
      inactivityExpirationDays: env.SESSION_INACTIVITY_TTL_DAYS,
    },
  );

  const tokens = new AuthTokenService({
    accessSecret: env.JWT_ACCESS_SECRET,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    accessTtlSeconds: env.JWT_ACCESS_TTL_SECONDS,
    refreshTtlDays: env.REFRESH_TOKEN_TTL_DAYS,
  });

  const limiters = new RateLimiterFactory(redis, logger);

  const authService = new AuthService({
    db,
    users: new DrizzleAuthRepository(db),
    refreshTokens: new DrizzleRefreshTokenRepository(db),
    passwords: new PasswordService(new PasswordStrengthService()),
    sessions,
    tokens,
    logger,
    refreshReuseGraceMs: env.REFRESH_REUSE_GRACE_SECONDS * 1000,
    loginAccountLimiter: limiters.create({
      name: "login-account",
      points: env.RATE_LIMIT_LOGIN_ACCOUNT_MAX,
      windowSeconds: LOGIN_WINDOW_SECONDS,
    }),
  });

  const authRoutes = new AuthRoutes(
    new AuthController(
      authService,
      new RefreshCookie(env.NODE_ENV === "production"),
    ),
    new Authenticate(tokens, sessions),
    new TrustedOriginGuard(env.CORS_ALLOWED_ORIGINS),
    new ValidateRequest(),
    {
      login: new RateLimitGuard(
        limiters.create({
          name: "login-ip",
          points: env.RATE_LIMIT_LOGIN_IP_MAX,
          windowSeconds: LOGIN_WINDOW_SECONDS,
        }),
      ),
      register: new RateLimitGuard(
        limiters.create({
          name: "register-ip",
          points: env.RATE_LIMIT_REGISTER_IP_MAX,
          windowSeconds: REGISTER_WINDOW_SECONDS,
        }),
      ),
      refresh: new RateLimitGuard(
        limiters.create({
          name: "refresh-ip",
          points: env.RATE_LIMIT_REFRESH_IP_MAX,
          windowSeconds: REFRESH_WINDOW_SECONDS,
        }),
      ),
    },
  );

  return new App({
    logger,
    healthController: new HealthController(checkDatabase),
    authRoutes,
    notFoundHandler: new NotFoundHandler(),
    errorHandler: new ErrorHandler(),
    corsAllowedOrigins: env.CORS_ALLOWED_ORIGINS,
    trustProxy: env.TRUST_PROXY,
  });
}

/** Background jobs; started and stopped by the server, not the app. */
export function createJobs({
  db,
  logger,
  env,
}: JobDependencies): PeriodicJob[] {
  const authCleanup = new AuthCleanupService(
    new DrizzleAuthCleanupRepository(db),
    logger,
    { retentionDays: env.AUTH_CLEANUP_RETENTION_DAYS },
  );

  return [
    new PeriodicJob(
      "auth-cleanup",
      env.AUTH_CLEANUP_INTERVAL_MINUTES * 60_000,
      () => authCleanup.run(),
      logger,
    ),
  ];
}
