import {
  bigint,
  boolean,
  check,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { tracks } from "../catalog/tracks.schema.js";
import { sql } from "drizzle-orm";

export const audioAssetStatusEnum = pgEnum("audio_asset_status", [
  "uploaded",
  "processing",
  "ready",
  "failed",
]);

export const audioAssets = pgTable(
  "audio_assets",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    trackId: uuid("track_id")
      .notNull()
      .references(() => tracks.id, { onDelete: "restrict" }),

    sourceFileName: varchar("source_file_name", { length: 255 }).notNull(),

    mimeType: varchar("mime_type", { length: 100 }).notNull(),

    fileSizeBytes: bigint("file_size_bytes", { mode: "number" }).notNull(),

    checksumSha256: varchar("checksum_sha256", { length: 64 }).notNull(),

    storageProvider: varchar("storage_provider", { length: 40 }).notNull(),

    storageKey: text("storage_key").notNull(),

    status: audioAssetStatusEnum("status").notNull().default("uploaded"),

    isActive: boolean("is_active").notNull().default(false),

    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),

    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("audio_assets_track_id_idx").on(table.trackId),

    index("audio_assets_status_idx").on(table.status),

    uniqueIndex("audio_assets_storage_location_unique").on(
      table.storageProvider,
      table.storageKey,
    ),

    uniqueIndex("audio_assets_one_active_per_track")
      .on(table.trackId)
      .where(sql`${table.isActive} = true`),

    check("audio_assets_file_size_positive", sql`${table.fileSizeBytes} > 0`),

    check(
      "audio_assets_checksum_sha256_format",
      sql`${table.checksumSha256} ~ '^[a-fA-F0-9]{64}$'`,
    ),

    check(
      "audio_assets_active_must_be_ready",
      sql`${table.isActive} = false OR ${table.status} = 'ready'`,
    ),
  ],
);

export type AudioAsset = typeof audioAssets.$inferSelect;
export type NewAudioAsset = typeof audioAssets.$inferInsert;
