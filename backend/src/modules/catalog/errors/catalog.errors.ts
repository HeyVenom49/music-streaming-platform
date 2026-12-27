import { AppError } from "../../../shared/errors/app-error.js";
import { ErrorCodes } from "../../../shared/errors/error-codes.js";

/**
 * Every catalog failure is a small `AppError` subclass so the service throws
 * typed errors without knowing about Express responses.
 */
export class ArtistNotFoundError extends AppError {
  constructor() {
    super("Artist not found", 404, ErrorCodes.NOT_FOUND);
    this.name = "ArtistNotFoundError";
  }
}

export class AlbumNotFoundError extends AppError {
  constructor() {
    super("Album not found", 404, ErrorCodes.NOT_FOUND);
    this.name = "AlbumNotFoundError";
  }
}

/**
 * Used for both missing tracks and unpublished (`draft`, `processing`,
 * `unavailable`) tracks so hidden rows cannot be distinguished from absent ones.
 */
export class TrackNotFoundError extends AppError {
  constructor() {
    super("Track not found", 404, ErrorCodes.NOT_FOUND);
    this.name = "TrackNotFoundError";
  }
}

export class GenreNotFoundError extends AppError {
  constructor() {
    super("Genre not found", 404, ErrorCodes.NOT_FOUND);
    this.name = "GenreNotFoundError";
  }
}

/**
 * Used when a write violates a domain or database rule: duplicate slug,
 * duplicate album track position, invalid status transition, or deleting
 * a row still referenced by child records.
 */
export class CatalogConflictError extends AppError {
  constructor(message: string) {
    super(message, 409, ErrorCodes.CONFLICT);
    this.name = "CatalogConflictError";
  }
}
