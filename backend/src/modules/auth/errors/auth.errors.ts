import { AppError } from "../../../shared/errors/app-error.js";
import { ErrorCodes } from "../../../shared/errors/error-codes.js";

/**
 * Every auth failure is a small `AppError` subclass. The HTTP status and error
 * code live here, so services just `throw new XError()` and callers can
 * check `instanceof`.
 */

/** Same message for unknown email and wrong password, so attackers can't tell which emails exists. */
export class InvalidCredentialsError extends AppError {
  constructor() {
    super("Invalid email or password", 401, ErrorCodes.INVALID_CREDENTIALS);
    this.name = "InvalidCredentialsError";
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Authentication required") {
    super(message, 401, ErrorCodes.UNAUTHORIZED);
    this.name = "UnauthorizedError";
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "You do not have access to this resource") {
    super(message, 403, ErrorCodes.FORBIDDEN);
    this.name = "ForbiddenError";
  }
}

export class InvalidSessionError extends AppError {
  constructor() {
    super("Session is invalid or expired", 401, ErrorCodes.INVALID_SESSION);
    this.name = "InvalidSessionError";
  }
}

export class SessionLimitReachedError extends AppError {
  constructor() {
    super(
      "Maximum active sessions reached. Sign out of another device first.",
      409,
      ErrorCodes.SESSION_LIMIT_REACHED,
    );
    this.name = "SessionLimitReachedError";
  }
}

export class RefreshTokenReusedError extends AppError {
  constructor() {
    super(
      "Refresh token reuse detected. The session has been revoked.",
      401,
      ErrorCodes.REFRESH_TOKEN_REUSED,
    );
    this.name = "RefreshTokenReusedError";
  }
}

export class EmailTakenError extends AppError {
  constructor() {
    super("Email is already registered", 409, ErrorCodes.EMAIL_ALREADY_EXISTS);
    this.name = "EmailTakenError";
  }
}

export class UsernameTakenError extends AppError {
  constructor() {
    super("Username is already taken", 409, ErrorCodes.USERNAME_ALREADY_EXISTS);
    this.name = "UsernameTakenError";
  }
}

export class PasswordPolicyError extends AppError {
  constructor(message: string) {
    super(message, 400, ErrorCodes.PASSWORD_POLICY_VIOLATION);
    this.name = "PasswordPolicyError";
  }
}

export class SessionNotFoundError extends AppError {
  constructor() {
    super("Session not found", 404, ErrorCodes.NOT_FOUND);
    this.name = "SessionNotFoundError";
  }
}

export class InvalidResetTokenError extends AppError {
  constructor() {
    super(
      "This reset link is invalid or has expired",
      400,
      ErrorCodes.INVALID_RESET_TOKEN,
    );
    this.name = "InvalidResetTokenError";
  }
}

export class InvalidVerificationTokenError extends AppError {
  constructor() {
    super(
      "This verification link is invalid or has expired",
      400,
      ErrorCodes.INVALID_VERIFICATION_TOKEN,
    );
    this.name = "InvalidVerificationTokenError";
  }
}
