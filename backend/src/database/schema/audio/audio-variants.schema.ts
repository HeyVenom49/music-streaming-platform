import {
  bigint,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { audioAssets } from "./audio-assets.schema.js";
import { sql } from "drizzle-orm";

export const audioVariantStatusEnum = pgEnum("audio_variant_status", [
  "processing",
  "ready",
  "failed",
]);

export const audioVariants = pgTable(
  "audio_variants",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    audioAssetId: uuid("audio_asset_id")
      .notNull()
      .references(() => audioAssets.id, { onDelete: "cascade" }),

    format: varchar("format", { length: 20 }).notNull(),

    codec: varchar("codec", { length: 30 }).notNull(),

    bitrateKbps: integer("bit_rate_kbps").notNull(),

    sampleRateHz: integer("sample_rate_hz"),

    channels: integer("channels").notNull().default(2),

    mimeType: varchar("mime_type", { length: 100 }).notNull(),

    fileSizeBytes: bigint("file_size_bytes", { mode: "number" }).notNull(),

    storageProvider: varchar("storage_provider", { length: 40 }).notNull(),

    storageKey: text("storage_key").notNull(),

    status: audioVariantStatusEnum("status").notNull().default("processing"),

    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),

    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("audio_variants_asset_id_idx").on(table.audioAssetId),

    index("audio_variants_status_idx").on(table.status),

    uniqueIndex("audio_variants_asset_format_codec_bitrate_unique").on(
      table.audioAssetId,
      table.format,
      table.codec,
      table.bitrateKbps,
    ),

    uniqueIndex("audio_variants_storage_location_unique").on(
      table.storageProvider,
      table.storageKey,
    ),

    check("audio_variants_bitrate_positive", sql`${table.bitrateKbps} > 0`),

    check("audio_variants_file_size_positive", sql`${table.fileSizeBytes} > 0`),

    check(
      "audio_variants_sample_rate_positive",
      sql`${table.sampleRateHz} IS NULL OR ${table.sampleRateHz} > 0`,
    ),

    check("audio_variants_channels_positive", sql`${table.channels} > 0`),
  ],
);

export type AudioVariant = typeof audioVariants.$inferSelect;
export type NewAudioVariant = typeof audioVariants.$inferInsert;
