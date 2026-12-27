import { z } from "zod";

const MAX_DURATION_MS = 86_400_000; // 24 hours
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Same digit-only query parser as public catalog lists. */
const queryInt = (min: number, max: number, fallback: number) =>
  z
    .string()
    .regex(/^\d+$/, "Expected a non-negative integer")
    .transform(Number)
    .pipe(z.number().int().min(min).max(max))
    .default(fallback);

/** Restricts image URLs to http/https to block `javascript:` and `data:` URIs. */
const httpUrl = z.url({ protocol: /^https?$/ }).max(2048);

/** Validates `YYYY-MM-DD` and rejects impossible dates like `2025-03-30`. */
function isValidCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const releaseDate = z
  .string()
  .refine(isValidCalendarDate, "Expected a valid YYYY-MM-DD calendar date");

const albumTypeSchema = z.enum(["album", "single", "ep", "compilation"]);

export const trackStatusSchema = z.enum([
  "draft",
  "processing",
  "published",
  "unavailable",
]);

const genreWriteSlug = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(
    SLUG_PATTERN,
    "Slug must use lowercase letters, digits, and single hyphens",
  );

const trackArtistCreditSchema = z
  .object({
    artistId: z.uuid(),
    role: z.enum(["primary", "featured"]),
  })
  .strict();

const trackArtistsSchema = z
  .array(trackArtistCreditSchema)
  .max(20)
  .superRefine((credits, ctx) => {
    const seen = new Set<string>();
    let primaryCount = 0;

    for (const [index, credit] of credits.entries()) {
      if (seen.has(credit.artistId)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "artistId"],
          message: "Duplicate artistId in track credits",
        });
      }
      seen.add(credit.artistId);

      if (credit.role === "primary") {
        primaryCount += 1;
      }
    }
    if (primaryCount > 1) {
      ctx.addIssue({
        code: "custom",
        message: "A track can have at most one primary artist",
      });
    }
  });

const trackGenresSchema = z
  .array(z.uuid())
  .max(10)
  .superRefine((ids, ctx) => {
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({
        code: "custom",
        message: "Duplicate genre id in track genres",
      });
    }
  });

/** Rejects empty PATCH bodies so handlers never run an empty SQL UPDATE. */
const hasAtLeastOneField = (value: Record<string, unknown>) =>
  Object.values(value).some((field) => field !== undefined);

const artistFields = {
  name: z.string().trim().min(1).max(150),
  bio: z.string().max(5000).nullable().optional(),
  imageUrl: httpUrl.nullable().optional(),
};

export const createArtistSchema = z.object(artistFields).strict();

export const updateArtistSchema = z
  .object({
    name: artistFields.name.optional(),
    bio: artistFields.bio,
    imageUrl: artistFields.imageUrl,
  })
  .strict()
  .refine(hasAtLeastOneField, "Provide at least one field to update");

export const createAlbumSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().max(5000).nullable().optional(),
    coverImageUrl: httpUrl.nullable().optional(),
    albumType: albumTypeSchema.default("album"),
    primaryArtistId: z.uuid(),
    releaseDate: releaseDate.nullable().optional(),
  })
  .strict();

export const updateAlbumSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(5000).nullable().optional(),
    coverImageUrl: httpUrl.nullable().optional(),
    albumType: albumTypeSchema.optional(),
    primaryArtistId: z.uuid().optional(),
    releaseDate: releaseDate.nullable().optional(),
  })
  .strict()
  .refine(hasAtLeastOneField, "Provide at least one field to update");

export const adminTrackListQuerySchema = z
  .object({
    limit: queryInt(1, 50, 20),
    offset: queryInt(0, 10_000, 0),
    status: trackStatusSchema.optional(),
    albumId: z.uuid().optional(),
    artistId: z.uuid().optional(),
    genre: z.string().min(1).max(120).optional(),
  })
  .strict()
  .superRefine((query, ctx) => {
    const filters = [query.albumId, query.artistId, query.genre].filter(
      (value) => value !== undefined,
    );
    if (filters.length > 1) {
      ctx.addIssue({
        code: "custom",
        message: "Use only one of albumId, artistId, or genre",
      });
    }
  });

/** Tracks always start as `draft`; `status` is intentionally rejected here. */
export const createTrackSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    durationMs: z.number().int().min(1).max(MAX_DURATION_MS),
    albumId: z.uuid().nullable().default(null),
    discNumber: z.number().int().min(1).max(999).default(1),
    trackNumber: z.number().int().min(1).max(9999).nullable().default(null),
    isExplicit: z.boolean().default(false),
    artists: trackArtistsSchema.default([]),
    genres: trackGenresSchema.default([]),
  })
  .strict();

export const updateTrackSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    durationMs: z.number().int().min(1).max(MAX_DURATION_MS).optional(),
    albumId: z.uuid().nullable().optional(),
    discNumber: z.number().int().min(1).max(999).optional(),
    trackNumber: z.number().int().min(1).max(9999).nullable().optional(),
    isExplicit: z.boolean().optional(),
    artists: trackArtistsSchema.optional(),
    genres: trackGenresSchema.optional(),
  })
  .strict()
  .refine(hasAtLeastOneField, "Provide at least one field to update");

export const updateTrackStatusSchema = z
  .object({
    status: trackStatusSchema,
  })
  .strict();

export const createGenreSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    slug: genreWriteSlug,
    description: z.string().max(1000).nullable().optional(),
  })
  .strict();

export const updateGenreSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    slug: genreWriteSlug.optional(),
    description: z.string().max(1000).nullable().optional(),
  })
  .strict()
  .refine(hasAtLeastOneField, "Provide at least one field to update");

export type CreateArtistBody = z.infer<typeof createArtistSchema>;
export type UpdateArtistBody = z.infer<typeof updateArtistSchema>;
export type CreateAlbumBody = z.infer<typeof createAlbumSchema>;
export type UpdateAlbumBody = z.infer<typeof updateAlbumSchema>;
export type AdminTrackListQueryInput = z.infer<
  typeof adminTrackListQuerySchema
>;
export type CreateTrackBody = z.infer<typeof createTrackSchema>;
export type UpdateTrackBody = z.infer<typeof updateTrackSchema>;
export type UpdateTrackStatusBody = z.infer<typeof updateTrackStatusSchema>;
export type CreateGenreBody = z.infer<typeof createGenreSchema>;
export type UpdateGenreBody = z.infer<typeof updateGenreSchema>;
