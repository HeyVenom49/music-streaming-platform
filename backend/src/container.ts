import path from "node:path";

import type { Logger } from "pino";

import { App } from "./app.js";
import type { Database } from "./config/database.js";
import type { Env } from "./config/env.js";
import { Authenticate } from "./middleware/authenticate.js";
import { ErrorHandler } from "./middleware/error-handler.js";
import { NotFoundHandler } from "./middleware/not-found.js";
import { TrustedOriginGuard } from "./middleware/trusted-origin.js";
import { ValidateRequest } from "./middleware/validate-request.js";
import { RequireRole } from "./middleware/require-role.js";
import { RefreshCookie } from "./modules/auth/utils/auth-cookie.js";
import { AuthController } from "./modules/auth/controllers/auth.controller.js";
import { HealthController } from "./modules/health/health.controller.js";
import { PasswordResetController } from "./modules/auth/controllers/password-reset.controller.js";
import { EmailVerificationController } from "./modules/auth/controllers/email-verification.controller.js";
import { CatalogController } from "./modules/catalog/controllers/catalog.controller.js";
import { CatalogAdminController } from "./modules/catalog/controllers/catalog-admin.controller.js";
import { AudioAdminController } from "./modules/audio/controllers/audio-admin.controller.js";
import { AuthRoutes } from "./modules/auth/routes/auth.routes.js";
import { CatalogRoutes } from "./modules/catalog/routes/catalog.routes.js";
import { CatalogAdminRoutes } from "./modules/catalog/routes/catalog-admin.routes.js";
import { AudioAdminRoutes } from "./modules/audio/routes/audio-admin.routes.js";
import { DrizzleAuthRepository } from "./modules/auth/repository/auth.repository.js";
import { DrizzleAuthSessionRepository } from "./modules/auth/repository/auth-session.repository.js";
import { DrizzleRefreshTokenRepository } from "./modules/auth/repository/refresh-token.repository.js";
import { DrizzleAuthCleanupRepository } from "./modules/auth/repository/auth-cleanup.repository.js";
import { DrizzlePasswordResetRepository } from "./modules/auth/repository/password-reset.repository.js";
import { DrizzleEmailVerificationRepository } from "./modules/auth/repository/email-verification.repository.js";
import { DrizzleCatalogRepository } from "./modules/catalog/repository/catalog.repository.js";
import { DrizzleCatalogAdminRepository } from "./modules/catalog/repository/catalog-admin.repository.js";
import { DrizzleAudioAdminRepository } from "./modules/audio/repository/audio-admin.repository.js";
import { DrizzleAudioProcessingRepository } from "./modules/audio/repository/audio-processing.repository.js";
import { AuthService } from "./modules/auth/services/auth.service.js";
import { AuthSessionService } from "./modules/auth/services/auth-session.service.js";
import { AuthTokenService } from "./modules/auth/services/auth-token.service.js";
import { PasswordService } from "./modules/auth/services/password.service.js";
import { PasswordStrengthService } from "./modules/auth/services/password-strength.service.js";
import { AuthCleanupService } from "./modules/auth/services/auth-cleanup.service.js";
import { PasswordResetService } from "./modules/auth/services/password-reset.service.js";
import { EmailVerificationService } from "./modules/auth/services/email-verification.service.js";
import { CatalogService } from "./modules/catalog/services/catalog.service.js";
import { CatalogAdminService } from "./modules/catalog/services/catalog-admin.service.js";
import { AudioAdminService } from "./modules/audio/services/audio-admin.service.js";
import { AudioReconciliationService } from "./modules/audio/services/audio-reconciliation.service.js";
import { AudioProcessingService } from "./modules/audio/services/audio-processing.service.js";
import { PeriodicJob } from "./shared/jobs/periodic-job.js";
import type { Redis } from "ioredis";
import { RateLimitGuard, byUser } from "./middleware/rate-limit.js";
import { RateLimiterFactory } from "./shared/rate-limit/rate-limiter.js";
import { createMailProvider } from "./shared/mail/mail-provider.js";
import { ProviderPasswordResetMailer } from "./shared/mail/password-reset-mailer.js";
import { ProviderEmailVerificationMailer } from "./shared/mail/email-verification-mailer.js";
import { LocalAudioStorage } from "./modules/audio/storage/local-audio-storage.js";
import { DockerAudioTranscoder } from "./modules/audio/transcode/docker-audio-transcoder.js";
import { FfmpegAudioTranscoder } from "./modules/audio/transcode/ffmpeg-audio-transcoder.js";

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

const FORGOT_ACCOUNT_WINDOW_SECONDS = 60 * MINUTE;
const RESET_WINDOW_SECONDS = 15 * MINUTE;

const AUTHENTICATED_WINDOW_SECONDS = MINUTE;

const VERIFY_EMAIL_WINDOW_SECONDS = 15 * MINUTE;
const RESEND_VERIFICATION_WINDOW_SECONDS = 60 * MINUTE;

const CATALOG_WINDOW_SECONDS = MINUTE;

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

  const loginAccountLimiter = limiters.create({
    name: "login-account",
    points: env.RATE_LIMIT_LOGIN_ACCOUNT_MAX,
    windowSeconds: LOGIN_WINDOW_SECONDS,
  });

  // Shared building blocks: both services below use the same instances.
  const users = new DrizzleAuthRepository(db);
  const refreshTokens = new DrizzleRefreshTokenRepository(db);
  const passwords = new PasswordService(new PasswordStrengthService(), {
    concurrency: env.PASSWORD_HASH_CONCURRENCY,
    maxQueue: env.PASSWORD_HASH_MAX_QUEUE,
  });
  if (env.NODE_ENV !== "test") {
    void passwords
      .warmUp()
      .catch((err: unknown) =>
        logger.warn({ err }, "Password hash warm-up failed"),
      );
  }

  const emailVerificationService = new EmailVerificationService({
    db,
    users,
    tokens: new DrizzleEmailVerificationRepository(db),
    mailer: new ProviderEmailVerificationMailer(
      createMailProvider(env, logger),
    ),
    logger,
    appUrl: env.APP_URL,
    tokenTtlMs: env.EMAIL_VERIFICATION_TTL_HOURS * 60 * 60 * 1000,
    resendLimiter: limiters.create({
      name: "resend-verification",
      points: env.RATE_LIMIT_RESEND_VERIFICATION_MAX,
      windowSeconds: RESEND_VERIFICATION_WINDOW_SECONDS,
    }),
  });

  const authService = new AuthService({
    db,
    users,
    refreshTokens,
    passwords,
    sessions,
    tokens,
    logger,
    refreshReuseGraceMs: env.REFRESH_REUSE_GRACE_SECONDS * 1000,
    loginAccountLimiter,
    emailVerification: emailVerificationService,
  });

  const passwordResetService = new PasswordResetService({
    db,
    users,
    resets: new DrizzlePasswordResetRepository(db),
    refreshTokens,
    sessions,
    passwords,
    mailer: new ProviderPasswordResetMailer(createMailProvider(env, logger)),
    logger,
    appUrl: env.APP_URL,
    tokenTtlMs: env.PASSWORD_RESET_TTL_MINUTES * 60_000,
    requestLimiter: limiters.create({
      name: "forgot-password-account",
      points: env.RATE_LIMIT_FORGOT_PASSWORD_ACCOUNT_MAX,
      windowSeconds: FORGOT_ACCOUNT_WINDOW_SECONDS,
    }),
    // Same instance as login uses: a reset clears the user's login lockout.
    loginAccountLimiter,
  });

  const validate = new ValidateRequest();

  const authenticate = new Authenticate(tokens, sessions);

  const authRoutes = new AuthRoutes(
    new AuthController(
      authService,
      new RefreshCookie(env.NODE_ENV === "production"),
    ),
    new PasswordResetController(passwordResetService),
    new EmailVerificationController(emailVerificationService),
    authenticate,
    new TrustedOriginGuard(env.CORS_ALLOWED_ORIGINS),
    validate,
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
      forgotPassword: new RateLimitGuard(
        limiters.create({
          name: "forgot-password-ip",
          points: env.RATE_LIMIT_FORGOT_PASSWORD_IP_MAX,
          windowSeconds: LOGIN_WINDOW_SECONDS,
        }),
      ),
      resetPassword: new RateLimitGuard(
        limiters.create({
          name: "reset-password-ip",
          points: env.RATE_LIMIT_RESET_PASSWORD_IP_MAX,
          windowSeconds: RESET_WINDOW_SECONDS,
        }),
      ),
      authenticated: new RateLimitGuard(
        limiters.create({
          name: "authenticated-user",
          points: env.RATE_LIMIT_AUTHENTICATED_MAX,
          windowSeconds: AUTHENTICATED_WINDOW_SECONDS,
        }),
        byUser,
      ),
      verifyEmail: new RateLimitGuard(
        limiters.create({
          name: "verify-email-ip",
          points: env.RATE_LIMIT_VERIFY_EMAIL_IP_MAX,
          windowSeconds: VERIFY_EMAIL_WINDOW_SECONDS,
        }),
      ),
    },
  );

  const catalogRoutes = new CatalogRoutes(
    new CatalogController(new CatalogService(new DrizzleCatalogRepository(db))),
    validate,
    new RateLimitGuard(
      limiters.create({
        name: "catalog-ip",
        points: env.RATE_LIMIT_CATALOG_MAX,
        windowSeconds: CATALOG_WINDOW_SECONDS,
      }),
    ),
  );

  const requireAdmin = new RequireRole(users);
  const adminCatalogRateLimit = new RateLimitGuard(
    limiters.create({
      name: "admin-catalog-user",
      points: env.RATE_LIMIT_ADMIN_CATALOG_MAX,
      windowSeconds: CATALOG_WINDOW_SECONDS,
    }),
    byUser,
  );

  const catalogAdminRoutes = new CatalogAdminRoutes(
    new CatalogAdminController(
      new CatalogAdminService(new DrizzleCatalogAdminRepository(db)),
    ),
    authenticate,
    requireAdmin,
    validate,
    adminCatalogRateLimit,
  );

  const audioStorage = new LocalAudioStorage(env.AUDIO_STORAGE_DIR);
  const audioAdminService = new AudioAdminService(
    new DrizzleAudioAdminRepository(db),
    audioStorage,
    logger,
  );
  const audioAdminRoutes = new AudioAdminRoutes(
    new AudioAdminController(audioAdminService),
    audioAdminService,
    audioStorage,
    env.AUDIO_UPLOAD_MAX_BYTES,
    authenticate,
    requireAdmin,
    validate,
    adminCatalogRateLimit,
  );

  return new App({
    logger,
    healthController: new HealthController(checkDatabase),
    authRoutes,
    catalogRoutes,
    catalogAdminRoutes,
    audioAdminRoutes,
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

  const audioStorage = new LocalAudioStorage(env.AUDIO_STORAGE_DIR);
  const audioReconciliation = new AudioReconciliationService(
    new DrizzleAudioAdminRepository(db),
    audioStorage,
    logger,
    {
      graceMinutes: env.AUDIO_RECONCILE_GRACE_MINUTES,
      tempGraceMinutes: env.AUDIO_RECONCILE_TEMP_GRACE_MINUTES,
    },
  );

  const timeoutMs = env.AUDIO_FFMPEG_TIMEOUT_SECONDS * 1000;
  const transcoder =
    env.AUDIO_FFMPEG_RUNNER === "docker"
      ? new DockerAudioTranscoder({
          dockerPath: "docker",
          image: env.AUDIO_FFMPEG_IMAGE,
          storageRoot: path.resolve(env.AUDIO_STORAGE_DIR),
          timeoutMs,
        })
      : new FfmpegAudioTranscoder({
          ffmpegPath: env.FFMPEG_PATH,
          ffprobePath: env.FFPROBE_PATH,
          timeoutMs,
        });

  const audioProcessing = new AudioProcessingService(
    new DrizzleAudioProcessingRepository(db),
    audioStorage,
    transcoder,
    logger,
    { staleMinutes: env.AUDIO_PROCESS_STALE_MINUTES },
  );
  return [
    new PeriodicJob(
      "auth-cleanup",
      env.AUTH_CLEANUP_INTERVAL_MINUTES * 60_000,
      () => authCleanup.run(),
      logger,
    ),
    new PeriodicJob(
      "audio-reconciliation",
      env.AUDIO_RECONCILE_INTERVAL_MINUTES * 60_000,
      () => audioReconciliation.run(),
      logger,
    ),
    new PeriodicJob(
      "audio-processing",
      env.AUDIO_PROCESS_INTERVAL_SECONDS * 1000,
      () => audioProcessing.run(),
      logger,
    ),
  ];
}
