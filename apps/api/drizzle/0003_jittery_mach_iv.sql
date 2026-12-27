CREATE TABLE "git_pushes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"visitor_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"platform" text NOT NULL,
	"account" text NOT NULL,
	"repo_full_name" text NOT NULL,
	"repo_url" text NOT NULL,
	"branch" text NOT NULL,
	"commit_sha" text,
	"created_repo" boolean DEFAULT false NOT NULL,
	"status" text NOT NULL,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "generation_runs" ADD COLUMN "spec" jsonb;--> statement-breakpoint
ALTER TABLE "generation_runs" ADD COLUMN "plan" jsonb;--> statement-breakpoint
ALTER TABLE "generation_runs" ADD COLUMN "instruction" text;--> statement-breakpoint
ALTER TABLE "git_pushes" ADD CONSTRAINT "git_pushes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_pushes" ADD CONSTRAINT "git_pushes_visitor_id_visitors_id_fk" FOREIGN KEY ("visitor_id") REFERENCES "public"."visitors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "git_pushes_project_created_idx" ON "git_pushes" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "git_pushes_visitor_created_idx" ON "git_pushes" USING btree ("visitor_id","created_at");