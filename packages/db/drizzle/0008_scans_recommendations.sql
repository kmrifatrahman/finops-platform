CREATE TYPE "public"."recommendation_level" AS ENUM('low', 'medium', 'high');--> statement-breakpoint
CREATE TYPE "public"."recommendation_severity" AS ENUM('critical', 'high', 'medium', 'low');--> statement-breakpoint
CREATE TYPE "public"."recommendation_status" AS ENUM('open', 'accepted', 'snoozed', 'dismissed', 'implemented', 'resolved');--> statement-breakpoint
CREATE TYPE "public"."well_architected_pillar" AS ENUM('cost', 'security', 'reliability', 'performance', 'operations', 'sustainability');--> statement-breakpoint
CREATE TABLE "recommendations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"key" text NOT NULL,
	"rule_id" text NOT NULL,
	"pillar" "well_architected_pillar" NOT NULL,
	"severity" "recommendation_severity" NOT NULL,
	"effort" "recommendation_level" NOT NULL,
	"risk" "recommendation_level" NOT NULL,
	"confidence" "recommendation_level" NOT NULL,
	"title" text NOT NULL,
	"why" text NOT NULL,
	"check_applied" text NOT NULL,
	"steps" jsonb NOT NULL,
	"command" text,
	"monthly_saving" numeric(18, 2),
	"currency" text,
	"resource_count" integer NOT NULL,
	"resources" jsonb NOT NULL,
	"status" "recommendation_status" DEFAULT 'open' NOT NULL,
	"status_note" text,
	"status_changed_by" uuid,
	"status_changed_at" timestamp with time zone,
	"snoozed_until" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scan_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"trigger" "ingestion_trigger" NOT NULL,
	"source" "ingestion_source",
	"status" "ingestion_status" DEFAULT 'queued' NOT NULL,
	"resources_scanned" integer DEFAULT 0 NOT NULL,
	"regions_scanned" integer DEFAULT 0 NOT NULL,
	"checks_run" integer DEFAULT 0 NOT NULL,
	"gaps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"requested_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_connection_id_cloud_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."cloud_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_runs" ADD CONSTRAINT "scan_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_runs" ADD CONSTRAINT "scan_runs_connection_id_cloud_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."cloud_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recommendations_connection_key_uq" ON "recommendations" USING btree ("connection_id","key");--> statement-breakpoint
CREATE INDEX "recommendations_tenant_idx" ON "recommendations" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "scan_runs_connection_idx" ON "scan_runs" USING btree ("connection_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "scan_runs_one_active_uq" ON "scan_runs" USING btree ("connection_id") WHERE status in ('queued', 'running');