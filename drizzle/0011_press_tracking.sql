CREATE TABLE "press_line_tracking" (
	"id" serial PRIMARY KEY NOT NULL,
	"programDate" varchar(10) NOT NULL,
	"sequence" integer NOT NULL,
	"actualStart" varchar(5),
	"pauseMinutes" integer DEFAULT 0 NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "press_rates" (
	"id" serial PRIMARY KEY NOT NULL,
	"article" varchar(64) NOT NULL,
	"ratePerHour" numeric(8, 2) NOT NULL,
	"updatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "press_line_tracking_line_unique" ON "press_line_tracking" USING btree ("programDate","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "press_rates_article_unique" ON "press_rates" USING btree ("article");