CREATE TYPE "public"."user_role" AS ENUM('listener', 'admin');--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "role" "user_role" DEFAULT 'listener' NOT NULL;