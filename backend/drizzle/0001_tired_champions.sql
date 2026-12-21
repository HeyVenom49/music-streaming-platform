CREATE TYPE "public"."album_type" AS ENUM('album', 'single', 'ep', 'compilation');--> statement-breakpoint
CREATE TYPE "public"."track_status" AS ENUM('draft', 'processing', 'published', 'unavailable');--> statement-breakpoint
CREATE TYPE "public"."track_artist_role" AS ENUM('primary', 'featured');--> statement-breakpoint
CREATE TYPE "public"."audio_asset_status" AS ENUM('uploaded', 'processing', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."audio_variant_status" AS ENUM('processing', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "user_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"device_name" varchar(150),
	"user_agent" varchar(500),
	"ip_address" varchar(45),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_active_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "refresh_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"token_hash" varchar(255) NOT NULL,
	"token_family_id" uuid NOT NULL,
	"replaced_by_token_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "artists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(150) NOT NULL,
	"bio" text,
	"image_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "albums" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" varchar(200) NOT NULL,
	"description" text,
	"cover_image_url" text,
	"album_type" "album_type" DEFAULT 'album' NOT NULL,
	"primary_artist_id" uuid NOT NULL,
	"release_date" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tracks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"album_id" uuid,
	"title" varchar(200) NOT NULL,
	"duration_ms" integer NOT NULL,
	"track_number" integer,
	"disc_number" integer DEFAULT 1 NOT NULL,
	"is_explicit" boolean DEFAULT false NOT NULL,
	"status" "track_status" DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tracks_duration_positive" CHECK ("tracks"."duration_ms" > 0),
	CONSTRAINT "tracks_disc_number_positive" CHECK ("tracks"."disc_number" > 0),
	CONSTRAINT "tracks_track_number_positive" CHECK ("tracks"."track_number" IS NULL OR "tracks"."track_number" > 0)
);
--> statement-breakpoint
CREATE TABLE "genres" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(100) NOT NULL,
	"slug" varchar(120) NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "track_artists" (
	"track_id" uuid NOT NULL,
	"artist_id" uuid NOT NULL,
	"role" "track_artist_role" DEFAULT 'primary' NOT NULL,
	CONSTRAINT "track_artists_track_id_artist_id_pk" PRIMARY KEY("track_id","artist_id")
);
--> statement-breakpoint
CREATE TABLE "track_genres" (
	"track_id" uuid NOT NULL,
	"genre_id" uuid NOT NULL,
	CONSTRAINT "track_genres_track_id_genre_id_pk" PRIMARY KEY("track_id","genre_id")
);
--> statement-breakpoint
CREATE TABLE "audio_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"track_id" uuid NOT NULL,
	"source_file_name" varchar(255) NOT NULL,
	"mime_type" varchar(100) NOT NULL,
	"file_size_bytes" bigint NOT NULL,
	"checksum_sha256" varchar(64) NOT NULL,
	"storage_provider" varchar(40) NOT NULL,
	"storage_key" text NOT NULL,
	"status" "audio_asset_status" DEFAULT 'uploaded' NOT NULL,
	"is_active" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audio_assets_file_size_positive" CHECK ("audio_assets"."file_size_bytes" > 0),
	CONSTRAINT "audio_assets_checksum_sha256_format" CHECK ("audio_assets"."checksum_sha256" ~ '^[a-fA-F0-9]{64}$'),
	CONSTRAINT "audio_assets_active_must_be_ready" CHECK ("audio_assets"."is_active" = false OR "audio_assets"."status" = 'ready')
);
--> statement-breakpoint
CREATE TABLE "audio_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"audio_asset_id" uuid NOT NULL,
	"format" varchar(20) NOT NULL,
	"codec" varchar(30) NOT NULL,
	"bit_rate_kbps" integer NOT NULL,
	"sample_rate_hz" integer,
	"channels" integer DEFAULT 2 NOT NULL,
	"mime_type" varchar(100) NOT NULL,
	"file_size_bytes" bigint NOT NULL,
	"storage_provider" varchar(40) NOT NULL,
	"storage_key" text NOT NULL,
	"status" "audio_variant_status" DEFAULT 'processing' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audio_variants_bitrate_positive" CHECK ("audio_variants"."bit_rate_kbps" > 0),
	CONSTRAINT "audio_variants_file_size_positive" CHECK ("audio_variants"."file_size_bytes" > 0),
	CONSTRAINT "audio_variants_sample_rate_positive" CHECK ("audio_variants"."sample_rate_hz" IS NULL OR "audio_variants"."sample_rate_hz" > 0),
	CONSTRAINT "audio_variants_channels_positive" CHECK ("audio_variants"."channels" > 0)
);
--> statement-breakpoint
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_session_id_user_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."user_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_replaced_by_token_id_refresh_tokens_id_fk" FOREIGN KEY ("replaced_by_token_id") REFERENCES "public"."refresh_tokens"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "albums" ADD CONSTRAINT "albums_primary_artist_id_artists_id_fk" FOREIGN KEY ("primary_artist_id") REFERENCES "public"."artists"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracks" ADD CONSTRAINT "tracks_album_id_albums_id_fk" FOREIGN KEY ("album_id") REFERENCES "public"."albums"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_artists" ADD CONSTRAINT "track_artists_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_artists" ADD CONSTRAINT "track_artists_artist_id_artists_id_fk" FOREIGN KEY ("artist_id") REFERENCES "public"."artists"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_genres" ADD CONSTRAINT "track_genres_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "track_genres" ADD CONSTRAINT "track_genres_genre_id_genres_id_fk" FOREIGN KEY ("genre_id") REFERENCES "public"."genres"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audio_assets" ADD CONSTRAINT "audio_assets_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audio_variants" ADD CONSTRAINT "audio_variants_audio_asset_id_audio_assets_id_fk" FOREIGN KEY ("audio_asset_id") REFERENCES "public"."audio_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_session_user_id_idx" ON "user_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "user_session_expires_at_idx" ON "user_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "refresh_tokens_token_hash_unique" ON "refresh_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "refresh_tokens_session_id_idx" ON "refresh_tokens" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "refresh_tokens_family_id_idx" ON "refresh_tokens" USING btree ("token_family_id");--> statement-breakpoint
CREATE INDEX "refresh_tokens_expires_at_idx" ON "refresh_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "artists_name_idx" ON "artists" USING btree ("name");--> statement-breakpoint
CREATE INDEX "albums_primary_artist_id_idx" ON "albums" USING btree ("primary_artist_id");--> statement-breakpoint
CREATE INDEX "tracks_album_id_idx" ON "tracks" USING btree ("album_id");--> statement-breakpoint
CREATE INDEX "tracks_status_idx" ON "tracks" USING btree ("status");--> statement-breakpoint
CREATE INDEX "tracks_title_idx" ON "tracks" USING btree ("title");--> statement-breakpoint
CREATE UNIQUE INDEX "tracks_album_disc_track_unique" ON "tracks" USING btree ("album_id","disc_number","track_number") WHERE "tracks"."album_id" IS NOT NULL AND "tracks"."track_number" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "genres_slug_unique" ON "genres" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "track_artists_artist_id_idx" ON "track_artists" USING btree ("artist_id");--> statement-breakpoint
CREATE UNIQUE INDEX "track_artists_one_primary_per_track" ON "track_artists" USING btree ("track_id") WHERE "track_artists"."role" = 'primary';--> statement-breakpoint
CREATE INDEX "track_genres_genre_id_idx" ON "track_genres" USING btree ("genre_id");--> statement-breakpoint
CREATE INDEX "audio_assets_track_id_idx" ON "audio_assets" USING btree ("track_id");--> statement-breakpoint
CREATE INDEX "audio_assets_status_idx" ON "audio_assets" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "audio_assets_storage_location_unique" ON "audio_assets" USING btree ("storage_provider","storage_key");--> statement-breakpoint
CREATE UNIQUE INDEX "audio_assets_one_active_per_track" ON "audio_assets" USING btree ("track_id") WHERE "audio_assets"."is_active" = true;--> statement-breakpoint
CREATE INDEX "audio_variants_asset_id_idx" ON "audio_variants" USING btree ("audio_asset_id");--> statement-breakpoint
CREATE INDEX "audio_variants_status_idx" ON "audio_variants" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "audio_variants_asset_format_codec_bitrate_unique" ON "audio_variants" USING btree ("audio_asset_id","format","codec","bit_rate_kbps");--> statement-breakpoint
CREATE UNIQUE INDEX "audio_variants_storage_location_unique" ON "audio_variants" USING btree ("storage_provider","storage_key");