ALTER TABLE "reports" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "approved_by" text;--> statement-breakpoint
CREATE INDEX "report_media_derived_key_idx" ON "report_media" USING btree ("derived_key");--> statement-breakpoint
CREATE INDEX "reports_urgent_idx" ON "reports" USING btree ("urgent");