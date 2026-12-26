import { z } from "zod";

/**
 * Query values arrive as strings; require digits before checking bounds.
 * This stops `""` from coercing to `0` on `offset`, and rejects repeated
 * keys like `?limit=1&limit=2` (which Express parses as string arrays).
 */
const queryInt = (min: number, max: number, fallback: number) =>
  z
    .string()
    .regex(/^\d+$/, "Expected a non-negative integer")
    .transform(Number)
    .pipe(z.number().int().min(min).max(max))
    .default(fallback);

const pageQuery = {
  limit: queryInt(1, 50, 20),
  // Cap offset so clients cannot ask Postgres to skip an unbounded row count.
  offset: queryInt(0, 10_000, 0),
};

// Matches the `genres.slug` column width; lookup is exact and case-sensitive.
const slug = z.string().min(1).max(120);

/** `.strict()` rejects unknown keys instead of silently ignoring them. */
export const idParamsSchema = z.object({ id: z.uuid() }).strict();

export const genreSlugParamsSchema = z.object({ slug }).strict();

export const artistListQuerySchema = z.object(pageQuery).strict();

export const albumListQuerySchema = z
  .object({
    ...pageQuery,
    artistId: z.uuid().optional(),
  })
  .strict();

export const trackListQuerySchema = z
  .object({
    ...pageQuery,
    albumId: z.uuid().optional(),
    artistId: z.uuid().optional(),
    genre: slug.optional(),
  })
  .strict()
  .superRefine((query, ctx) => {
    // Keep the first version of the track query simple: one filter at a time.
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

export type ArtistListQueryInput = z.infer<typeof artistListQuerySchema>;
export type AlbumListQueryInput = z.infer<typeof albumListQuerySchema>;
export type TrackListQueryInput = z.infer<typeof trackListQuerySchema>;
