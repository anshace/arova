ALTER TABLE "eval_suites" ADD COLUMN "cadence" text;--> statement-breakpoint
ALTER TABLE "eval_suites" ADD COLUMN "next_run_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "eval_suites_due_index" ON "eval_suites" USING btree ("cadence","next_run_at");