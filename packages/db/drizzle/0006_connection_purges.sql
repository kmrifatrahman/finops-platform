CREATE TABLE "connection_purges" (
	"connection_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"purged_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "connection_purges_pending_idx" ON "connection_purges" USING btree ("deleted_at") WHERE purged_at is null;