CREATE TABLE "production_month_targets" (
	"id" serial PRIMARY KEY NOT NULL,
	"month" varchar(7) NOT NULL,
	"targetTons" numeric(10, 2) NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "production_month_targets_month_unique" ON "production_month_targets" USING btree ("month");