ALTER TABLE "published_sites" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "published_sites" CASCADE;--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_slug_unique";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "slug";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "published_version";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "published_at";