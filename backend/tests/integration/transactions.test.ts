import { randomUUID } from "node:crypto";

import { afterAll, describe, expect, it } from "vitest";

import { eq } from "drizzle-orm";

import { testDb, closeTestDatabase } from "../setup/database.js";

import { artists } from "../../src/database/schema/catalog/artists.schema.js";
import { tracks } from "../../src/database/schema/catalog/tracks.schema.js";
import { trackArtists } from "../../src/database/schema/catalog/track-artists.schema.js";
import { albums } from "../../src/database/schema/catalog/albums.schema.js";

describe("Database transaction behaviour", () => {
  afterAll(async () => {
    await closeTestDatabase();
  });

  it("should rollback track creation when artist assignment fails", async () => {
    const suffix = randomUUID();

    const [artist] = await testDb
      .insert(artists)
      .values({
        name: `Transaction Artist ${suffix}`,
      })
      .returning();

    let createdTrackId: string | undefined;

    await expect(
      testDb.transaction(async (tx) => {
        const [track] = await tx
          .insert(tracks)
          .values({
            title: `Transaction Track ${suffix}`,
            durationMs: 180_000,
          })
          .returning();

        createdTrackId = track.id;

        // Deliberately invalid artist reference.
        await tx.insert(trackArtists).values({
          trackId: track.id,
          artistId: randomUUID(),
          role: "primary",
        });
      }),
    ).rejects.toThrow();

    const remainingTracks = await testDb
      .select()
      .from(tracks)
      .where(eq(tracks.id, createdTrackId!));

    expect(remainingTracks).toHaveLength(0);

    // The original artist should remain unaffected.
    const remainingArtists = await testDb
      .select()
      .from(artists)
      .where(eq(artists.id, artist.id));

    expect(remainingArtists).toHaveLength(1);

    await testDb.delete(artists).where(eq(artists.id, artist.id));
  });

  it("should commit all operations when the transaction succeeds", async () => {
    const suffix = randomUUID();

    const [artist] = await testDb
      .insert(artists)
      .values({
        name: `Successful Artist ${suffix}`,
      })
      .returning();

    const result = await testDb.transaction(async (tx) => {
      const [track] = await tx
        .insert(tracks)
        .values({
          title: `Successful Track ${suffix}`,
          durationMs: 200_000,
        })
        .returning();

      await tx.insert(trackArtists).values({
        trackId: track.id,
        artistId: artist.id,
        role: "primary",
      });

      return track;
    });

    const credits = await testDb
      .select()
      .from(trackArtists)
      .where(eq(trackArtists.trackId, result.id));

    expect(credits).toHaveLength(1);

    await testDb.delete(tracks).where(eq(tracks.id, result.id));
    await testDb.delete(artists).where(eq(artists.id, artist.id));
  });

  it("should prevent duplicate track numbers during concurrent inserts", async () => {
    const suffix = randomUUID();

    const [artist] = await testDb
      .insert(artists)
      .values({
        name: `Concurrent Artist ${suffix}`,
      })
      .returning();

    let albumId: string | undefined;

    try {
      const [album] = await testDb
        .insert(albums)
        .values({
          title: `Concurrent Album ${suffix}`,
          primaryArtistId: artist.id,
        })
        .returning();

      albumId = album.id;

      const results = await Promise.allSettled([
        testDb.insert(tracks).values({
          title: "Concurrent Track A",
          albumId: album.id,
          durationMs: 180_000,
          trackNumber: 1,
          discNumber: 1,
        }),

        testDb.insert(tracks).values({
          title: "Concurrent Track B",
          albumId: album.id,
          durationMs: 200_000,
          trackNumber: 1,
          discNumber: 1,
        }),
      ]);

      const fulfilled = results.filter(
        (result) => result.status === "fulfilled",
      );

      const rejected = results.filter((result) => result.status === "rejected");

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
    } finally {
      if (albumId) {
        await testDb.delete(tracks).where(eq(tracks.albumId, albumId));

        await testDb.delete(albums).where(eq(albums.id, albumId));
      }

      await testDb.delete(artists).where(eq(artists.id, artist.id));
    }
  });
});
