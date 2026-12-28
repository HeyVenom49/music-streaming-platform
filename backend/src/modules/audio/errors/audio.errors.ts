import { AppError } from "../../../shared/errors/app-error.js";
import { ErrorCodes } from "../../../shared/errors/error-codes.js";

/**
 * Every audio-admin failure is a small `AppError` subclass so the service
 * throws typed errors without knowing about Express responses.
 */
export class AudioAssetConflictError extends AppError {
  constructor(message: string) {
    super(message, 409, ErrorCodes.CONFLICT);
    this.name = "AudioAssetConflictError";
  }
}

export class AudioAssetNotFoundError extends AppError {
  constructor() {
    super("Audio asset not found", 404, ErrorCodes.NOT_FOUND);
    this.name = "AudioAssetNotFoundError";
  }
}

export class AudioUploadValidationError extends AppError {
  constructor(message = "Request validation failed") {
    super(message, 400, ErrorCodes.VALIDATION_ERROR);
    this.name = "AudioUploadValidationError";
  }
}
