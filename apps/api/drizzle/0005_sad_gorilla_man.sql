CREATE TABLE "app_sandboxes" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"visitor_id" uuid NOT NULL,
	"container_name" text NOT NULL,
	"port" integer NOT NULL,
	"schema_name" text NOT NULL,
	"status" text DEFAULT 'stopped' NOT NULL,
	"version_no" integer,
	"admin_password_enc" text NOT NULL,
	"session_secret_enc" text NOT NULL,
	"last_error" text,
	"last_access_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_sandboxes" ADD CONSTRAINT "app_sandboxes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_sandboxes" ADD CONSTRAINT "app_sandboxes_visitor_id_visitors_id_fk" FOREIGN KEY ("visitor_id") REFERENCES "public"."visitors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "app_sandboxes_port_uq" ON "app_sandboxes" USING btree ("port");--> statement-breakpoint
CREATE INDEX "app_sandboxes_status_idx" ON "app_sandboxes" USING btree ("status");