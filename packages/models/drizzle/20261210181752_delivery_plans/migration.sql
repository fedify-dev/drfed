CREATE TYPE "delivery_plan_status" AS ENUM('pending', 'canceled', 'superseded', 'started');--> statement-breakpoint
CREATE TYPE "unresolved_target_reason" AS ENUM('fetch_failed', 'access_denied', 'not_found', 'unsupported_type', 'no_inbox', 'limit_exceeded', 'not_enumerable');--> statement-breakpoint
CREATE TABLE "activity_dispatches" (
	"id" uuid PRIMARY KEY,
	"plan_id" uuid NOT NULL UNIQUE,
	"activity_id" uuid NOT NULL UNIQUE,
	"account_id" uuid NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"proceeded_with_resolved_subset" boolean NOT NULL,
	"created" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "activity_dispatches_idempotency_key" UNIQUE("account_id","idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "delivery_plan_collections" (
	"plan_id" uuid,
	"collection_iri" text,
	"recipient_count" integer NOT NULL,
	"item_count" integer NOT NULL,
	"declared_total_items" integer,
	CONSTRAINT "delivery_plan_collections_pkey" PRIMARY KEY("plan_id","collection_iri"),
	CONSTRAINT "delivery_plan_collections_count_check" CHECK ("recipient_count" >= 0),
	CONSTRAINT "delivery_plan_collections_item_count_check" CHECK ("item_count" >= 0),
	CONSTRAINT "delivery_plan_collections_declared_total_items_check" CHECK ("declared_total_items" IS NULL OR "declared_total_items" >= 0)
);
--> statement-breakpoint
CREATE TABLE "delivery_plan_destinations" (
	"id" uuid PRIMARY KEY,
	"plan_id" uuid NOT NULL,
	"inbox_url" text NOT NULL,
	CONSTRAINT "delivery_plan_destinations_inbox_key" UNIQUE("plan_id","inbox_url"),
	CONSTRAINT "delivery_plan_destinations_plan_id_key" UNIQUE("plan_id","id")
);
--> statement-breakpoint
CREATE TABLE "delivery_plan_overrides" (
	"plan_id" uuid,
	"resource_id" uuid,
	CONSTRAINT "delivery_plan_overrides_pkey" PRIMARY KEY("plan_id","resource_id")
);
--> statement-breakpoint
CREATE TABLE "delivery_plan_recipient_collections" (
	"destination_id" uuid,
	"actor_iri" text,
	"collection_iri" text,
	CONSTRAINT "delivery_plan_recipient_collections_pkey" PRIMARY KEY("destination_id","actor_iri","collection_iri")
);
--> statement-breakpoint
CREATE TABLE "delivery_plan_recipients" (
	"plan_id" uuid NOT NULL,
	"destination_id" uuid,
	"actor_iri" text,
	"addressed_directly" boolean NOT NULL,
	"via_shared_inbox" boolean NOT NULL,
	CONSTRAINT "delivery_plan_recipients_pkey" PRIMARY KEY("destination_id","actor_iri"),
	CONSTRAINT "delivery_plan_recipients_actor_key" UNIQUE("plan_id","actor_iri")
);
--> statement-breakpoint
CREATE TABLE "delivery_plan_unresolved_targets" (
	"plan_id" uuid,
	"iri" text,
	"reason" "unresolved_target_reason" NOT NULL,
	"addressed_directly" boolean NOT NULL,
	"via_collection_iris" text[] DEFAULT '{}'::text[] NOT NULL,
	"status_code" integer,
	"error" text,
	CONSTRAINT "delivery_plan_unresolved_targets_pkey" PRIMARY KEY("plan_id","iri"),
	CONSTRAINT "delivery_plan_unresolved_targets_status_code_check" CHECK ("status_code" IS NULL OR "status_code" BETWEEN 100 AND 599)
);
--> statement-breakpoint
CREATE TABLE "delivery_plans" (
	"id" uuid PRIMARY KEY,
	"activity_id" uuid NOT NULL,
	"revision_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"overridden" boolean NOT NULL,
	"include_followers" boolean DEFAULT false NOT NULL,
	"status" "delivery_plan_status" DEFAULT 'pending'::"delivery_plan_status" NOT NULL,
	"created" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "delivery_plans_dispatch_key" UNIQUE("id","activity_id","account_id"),
	CONSTRAINT "delivery_plans_override_check" CHECK ("overridden" OR NOT "include_followers")
);
--> statement-breakpoint
ALTER TABLE "activity_deliveries" ADD COLUMN "plan_destination_id" uuid;--> statement-breakpoint
ALTER TABLE "activity_deliveries" ADD COLUMN "enqueued" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "activity_delivery_destination_created_index" ON "activity_deliveries" ("plan_destination_id","created" desc,"id" desc);--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_plans_pending_key" ON "delivery_plans" ("activity_id") WHERE "status" = 'pending';--> statement-breakpoint
CREATE INDEX "delivery_plans_activity_created_index" ON "delivery_plans" ("activity_id","created","id");--> statement-breakpoint
ALTER TABLE "activity_deliveries" ADD CONSTRAINT "activity_deliveries_plan_destination_fkey" FOREIGN KEY ("plan_destination_id") REFERENCES "delivery_plan_destinations"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "activity_dispatches" ADD CONSTRAINT "activity_dispatches_activity_id_resources_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "resources"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "activity_dispatches" ADD CONSTRAINT "activity_dispatches_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id");--> statement-breakpoint
ALTER TABLE "activity_dispatches" ADD CONSTRAINT "activity_dispatches_plan_fkey" FOREIGN KEY ("plan_id","activity_id","account_id") REFERENCES "delivery_plans"("id","activity_id","account_id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "delivery_plan_collections" ADD CONSTRAINT "delivery_plan_collections_plan_id_delivery_plans_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "delivery_plans"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "delivery_plan_destinations" ADD CONSTRAINT "delivery_plan_destinations_plan_id_delivery_plans_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "delivery_plans"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "delivery_plan_overrides" ADD CONSTRAINT "delivery_plan_overrides_plan_id_delivery_plans_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "delivery_plans"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "delivery_plan_overrides" ADD CONSTRAINT "delivery_plan_overrides_resource_id_resources_id_fkey" FOREIGN KEY ("resource_id") REFERENCES "resources"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "delivery_plan_recipient_collections" ADD CONSTRAINT "delivery_plan_recipient_collections_recipient_fkey" FOREIGN KEY ("destination_id","actor_iri") REFERENCES "delivery_plan_recipients"("destination_id","actor_iri") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "delivery_plan_recipients" ADD CONSTRAINT "delivery_plan_recipients_destination_fkey" FOREIGN KEY ("plan_id","destination_id") REFERENCES "delivery_plan_destinations"("plan_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "delivery_plan_unresolved_targets" ADD CONSTRAINT "delivery_plan_unresolved_targets_plan_id_delivery_plans_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "delivery_plans"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "delivery_plans" ADD CONSTRAINT "delivery_plans_activity_id_resources_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "resources"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "delivery_plans" ADD CONSTRAINT "delivery_plans_actor_id_actors_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "actors"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "delivery_plans" ADD CONSTRAINT "delivery_plans_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id");--> statement-breakpoint
ALTER TABLE "delivery_plans" ADD CONSTRAINT "delivery_plans_revision_fkey" FOREIGN KEY ("activity_id","revision_id") REFERENCES "resource_revisions"("resource_id","id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "activity_deliveries" ADD CONSTRAINT "activity_deliveries_plan_destination_check" CHECK ("plan_destination_id" IS NULL OR "direction" = 'outbound');--> statement-breakpoint
ALTER TABLE "activity_deliveries" ADD CONSTRAINT "activity_deliveries_enqueued_check" CHECK ("enqueued" IS NULL OR "direction" = 'outbound');