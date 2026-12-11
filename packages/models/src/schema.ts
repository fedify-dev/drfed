// DrFed: A web-based platform for developing and debugging ActivityPub apps
// Copyright (C) 2026 DrFed team
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

import type { webcrypto } from "node:crypto";

import { desc, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  bytea,
  char,
  check,
  customType,
  foreignKey,
  index,
  integer,
  json,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

import type { PublicJwk } from "./key.ts";
import type { Uuid } from "./uuid.ts";

/** A timestamptz column preserving PostgreSQL's microsecond precision. */
const instant = customType<{ data: Temporal.Instant; driverData: string }>({
  dataType: () => "timestamp with time zone",
  fromDriver: (value) => Temporal.Instant.from(value),
  toDriver(value: Temporal.Instant | string) {
    // Pothos composite cursors decode timestamps as strings.
    if (typeof value === "string") return value;
    if (value instanceof Temporal.Instant) return value.toString();
    throw new TypeError(
      "Expected a Temporal.Instant or a cursor timestamp string.",
    );
  },
});

const currentTimestamp = sql`CURRENT_TIMESTAMP`;

/**
 * The database table to represent accounts.
 */
export const accounts = pgTable(
  "accounts",
  {
    id: uuid().$type<Uuid>().primaryKey(),
    email: varchar({ length: 255 }).notNull().unique(),
    name: varchar({ length: 100 }).notNull(),
    maxInstances: integer("max_instances").notNull().default(10),
    admin: boolean().notNull().default(false),
    created: instant().notNull().default(currentTimestamp),
  },
  (table) => [
    check(
      "accounts_email_check",
      sql`${table.email} ~ '^[^@]+@[^@]+\\.[^@]+$'`,
    ),
    check("accounts_max_instances_check", sql`${table.maxInstances} >= 0`),
    check("accounts_name_check", sql`trim(both from ${table.name}) <> ''`),
  ],
);

export type Account = typeof accounts.$inferSelect;
export type NewAccount = typeof accounts.$inferInsert;

/**
 * The database table to represent instances.
 */
export const instances = pgTable("instances", {
  id: uuid().$type<Uuid>().primaryKey(),
  localId: uuid("local_id")
    .$type<Uuid>()
    .references(() => localInstances.id, {
      onDelete: "cascade",
    }),
  created: instant().notNull().default(currentTimestamp),
  // The authority an instance is federated under, which is what Fedify's
  // `Context.host` reports and therefore what dispatchers look instances up
  // by.  That is a DNS name, at most 253 octets, plus a `:port` suffix of up
  // to 6 more characters when the deployment is not on the scheme's default
  // port.  Both locally composed `<slug>.<root domain>` names and remote
  // hosts discovered from the fediverse live here.
  host: varchar({ length: 259 }).notNull().unique(),
  nodeInfoUrl: text("node_info_url"),
  software: text(),
  softwareVersion: text("software_version"),
});

export type Instance = typeof instances.$inferSelect;
export type NewInstance = typeof instances.$inferInsert;

export const localInstances = pgTable(
  "local_instances",
  {
    id: uuid().$type<Uuid>().primaryKey(),
    slug: varchar({ length: 63 }).notNull().unique(),
    expires: instant().notNull(),
    maxActors: integer("max_actors").notNull().default(10),
  },
  (table) => [
    // Keep this in agreement with `isValidSlug()` in ./slug.ts.  A slug
    // becomes the leftmost label of the instance's host name, so it has to be
    // a valid DNS label: no leading or trailing hyphen, and none of RFC 5891's
    // reserved LDH labels except the `xn--` prefix of an A-label, which stays
    // allowed so that instances can carry internationalized domain names.
    check(
      "local_instances_slug_check",
      sql`${table.slug} ~ '^[a-z0-9][a-z0-9-]{2,61}[a-z0-9]$'
        AND (${table.slug} !~ '^..--' OR ${table.slug} ~ '^xn--')`,
    ),
    check("instances_max_actors_check", sql`${table.maxActors} > 0`),
  ],
);

export type LocalInstance = typeof localInstances.$inferSelect;
export type NewLocalInstance = typeof localInstances.$inferInsert;

/**
 * The association table between instances and its member accounts.
 * Note that it also contains the just invited members, which are not yet
 * accepted.  The `accepted` field is `NULL` for those members.
 */
export const instanceMembers = pgTable(
  "instance_members",
  {
    accountId: uuid("account_id")
      .$type<Uuid>()
      .notNull()
      .references(() => accounts.id),
    instanceId: uuid("instance_id")
      .$type<Uuid>()
      .notNull()
      .references(() => instances.id),
    admin: boolean().notNull().default(false),
    accepted: instant(),
    created: instant().notNull().default(currentTimestamp),
  },
  (table) => [
    primaryKey({ columns: [table.instanceId, table.accountId] }),
    index()
      .on(table.accountId)
      .where(sql`${table.accepted} IS NOT NULL`),
    index()
      .on(table.instanceId)
      .where(sql`${table.accepted} IS NOT NULL`),
  ],
);

export type InstanceMember = typeof instanceMembers.$inferSelect;
export type NewInstanceMember = typeof instanceMembers.$inferInsert;

/** The length of an email login verification code. */
export const LOGIN_CHALLENGE_CODE_LENGTH = 6;

/**
 * Email login challenges identified by a public UUID and verified by a
 * plaintext code. Each challenge expires after 15 minutes and is single-use.
 */
export const loginChallenges = pgTable("login_challenges", {
  id: uuid().$type<Uuid>().primaryKey(),
  accountId: uuid("account_id")
    .$type<Uuid>()
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  code: char({ length: LOGIN_CHALLENGE_CODE_LENGTH }).notNull(),
  created: instant().notNull().default(currentTimestamp),
  expires: instant()
    .notNull()
    .default(sql`CURRENT_TIMESTAMP + INTERVAL '15 minutes'`),
  consumed: instant(),
});

export type LoginChallenge = typeof loginChallenges.$inferSelect;
export type NewLoginChallenge = typeof loginChallenges.$inferInsert;

/**
 * Authenticated sessions. The `id` field is used to revoke a session, and
 * the `tokenHash` is the hash of the bearer access token.
 */
export const sessions = pgTable("sessions", {
  id: uuid().$type<Uuid>().primaryKey(),
  accountId: uuid("account_id")
    .$type<Uuid>()
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
  created: instant().notNull().default(currentTimestamp),
  expires: instant()
    .notNull()
    .default(sql`CURRENT_TIMESTAMP + INTERVAL '1 month'`),
});

export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;

export const actorTypeEnum = pgEnum("actor_type", [
  "Application",
  "Group",
  "Organization",
  "Person",
  "Service",
]);

export type ActorType = (typeof actorTypeEnum.enumValues)[number];

export const resourceKindEnum = pgEnum("resource_kind", [
  "actor",
  "object",
  "activity",
  "collection",
  "unknown",
]);

/**
 * Canonical IRI registry. Retained revisions keep their resource identity
 * even after a current typed row is deleted. Other references may also
 * intentionally restrict physical removal of the resource.
 */
export const resources = pgTable("resources", {
  id: uuid().$type<Uuid>().primaryKey(),
  iri: text().notNull().unique(),
  kind: resourceKindEnum().notNull(),
  created: instant().notNull().default(currentTimestamp),
});
export type Resource = typeof resources.$inferSelect;

export const actors = pgTable(
  "actors",
  {
    id: uuid()
      .$type<Uuid>()
      .primaryKey()
      .references(() => resources.id, { onDelete: "cascade" }),
    localId: uuid("local_id")
      .$type<Uuid>()
      .unique()
      .references(() => localActors.id, { onDelete: "cascade" }),
    type: actorTypeEnum().notNull(),
    /**
     * A local actor's handle username; a remote actor's `preferredUsername`
     * as received, which ActivityPub neither requires nor makes unique.
     */
    username: text(),
    instanceId: uuid("instance_id")
      .$type<Uuid>()
      .notNull()
      .references(() => instances.id, { onDelete: "cascade" }),
    document: json(),
    inboxUrl: text("inbox_url").notNull(),
    /**
     * The IRI of the followers collection a remote actor declares, as
     * received.  It is never fetched, so it is no `collections` row: what the
     * collection is and holds is unknown.
     */
    followersUrl: text("followers_url"),
    profileUrl: text("profile_url"),
    avatarUrl: text("avatar_url"),
    headerUrl: text("header_url"),
    name: text(),
    bioHtml: text("bio_html"),
    automaticallyApprovesFollowers: boolean("automatically_approves_followers")
      .notNull()
      .default(false),
    fieldHtmls: jsonb("field_htmls")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    emojis: jsonb().$type<Record<string, string>>().notNull().default({}),
    tags: jsonb().$type<Record<string, string>>().notNull().default({}),
    sensitive: boolean().notNull().default(false),
    // Moderation sanction state, denormalized from flag_action records
    // (which remain the audit source of truth):
    // - Not sanctioned: suspended IS NULL
    // - Temporary suspension: suspended = start, suspendedUntil = end
    // - Permanent suspension (ban) for local actors, or permanent federation
    //   block for remote actors: suspended set, suspendedUntil IS NULL
    // Whether a sanction is *currently* active is always determined by
    // comparing against the current time (lazy expiry; no cron):
    // Temporal.Instant.compare(suspended, now) <= 0 AND (suspendedUntil IS NULL OR Temporal.Instant.compare(suspendedUntil, now) > 0).
    suspended: instant(),
    suspendedUntil: instant("suspended_until"),
    successorId: uuid("successor_id")
      .$type<Uuid>()
      .references((): AnyPgColumn => actors.id, {
        onDelete: "set null",
      }),
    aliases: text()
      .array()
      .notNull()
      .default(sql`(ARRAY[]::text[])`),
    followingCount: integer("following_count").notNull().default(0),
    followersCount: integer("followers_count").notNull().default(0),
    updated: instant()
      .notNull()
      .default(currentTimestamp)
      .$onUpdate(() => currentTimestamp),
    published: instant(),
    created: instant().notNull().default(currentTimestamp),
    // When implementing actor deletion, add activities.deleted and set it
    // together with objects.deleted in the same transaction.
    // FIXME: https://github.com/fedify-dev/drfed/issues/89
    deleted: instant(),
  },
  (t) => [
    uniqueIndex("username_key")
      .on(t.username, t.instanceId)
      .where(sql`${t.localId} IS NOT NULL`),
    check(
      "actors_username_check",
      sql`${t.localId} IS NULL OR ${t.username} NOT LIKE '%@%'`,
    ),
    check(
      "actors_local_username_check",
      sql`${t.localId} IS NULL OR ${t.username} IS NOT NULL`,
    ),
    check(
      "actors_suspended_check",
      sql`
        ${t.suspendedUntil} IS NULL OR (
          ${t.suspended} IS NOT NULL AND
          ${t.suspendedUntil} > ${t.suspended}
        )
      `,
    ),
    index("actor_instance_index").on(t.instanceId),
  ],
);

export type Actor = typeof actors.$inferSelect;
export type NewActor = typeof actors.$inferInsert;

export const localActors = pgTable("local_actors", {
  id: uuid().$type<Uuid>().primaryKey(),
  avatar: text(),
  header: text(),
});

export type LocalActor = typeof localActors.$inferSelect;
export type NewLocalActor = typeof localActors.$inferInsert;

/** Signing algorithms available to local actors. */
export const localActorKeyTypeEnum = pgEnum("local_actor_key_type", [
  "RSASSA-PKCS1-v1_5",
  "Ed25519",
]);
export type LocalActorKeyType =
  (typeof localActorKeyTypeEnum.enumValues)[number];
/** Private signing material; never expose this table through GraphQL. */
export const localActorKeys = pgTable(
  "local_actor_keys",
  {
    localActorId: uuid("local_actor_id")
      .$type<Uuid>()
      .notNull()
      .references(() => localActors.id, { onDelete: "cascade" }),
    type: localActorKeyTypeEnum().notNull(),
    publicKey: jsonb("public_key").$type<PublicJwk>().notNull(),
    privateKey: jsonb("private_key").$type<webcrypto.JsonWebKey>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.localActorId, table.type] }),
    check(
      "local_actor_keys_public_key_check",
      sql`jsonb_typeof(${table.publicKey}) = 'object' AND NOT (${table.publicKey} ?| array['d','p','q','dp','dq','qi','oth','k'])`,
    ),
  ],
);
export type LocalActorKey = typeof localActorKeys.$inferSelect;
export type NewLocalActorKey = typeof localActorKeys.$inferInsert;

export const objectTypeEnum = pgEnum("object_type", ["Article", "Note"]);
export type ObjectType = (typeof objectTypeEnum.enumValues)[number];
/** ActivityPub objects authored by actors. */
export const objects = pgTable(
  "objects",
  {
    id: uuid()
      .$type<Uuid>()
      .primaryKey()
      .references(() => resources.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id")
      .$type<Uuid>()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    /**
     * The activity that carried the stored snapshot.  Who may read a remote
     * object follows it, not the activities that refer to the object later
     * with another version of it.
     */
    activityId: uuid("activity_id")
      .$type<Uuid>()
      .references(() => resources.id, { onDelete: "set null" }),
    /**
     * Whether `document` was fetched from the object's IRI rather than taken
     * from the activity that carried it, which then proves nothing of it.
     */
    fetched: boolean().notNull().default(false),
    type: objectTypeEnum().notNull(),
    document: json(),
    url: text(),
    name: text(),
    summary: text(),
    contentHtml: text("content_html").notNull(),
    language: varchar({ length: 35 }),
    sensitive: boolean().notNull().default(false),
    published: instant().notNull().default(currentTimestamp),
    updated: instant()
      .notNull()
      .default(currentTimestamp)
      .$onUpdate(() => currentTimestamp),
    created: instant().notNull().default(currentTimestamp),
    deleted: instant(),
  },
  (t) => [
    check(
      "objects_content_html_check",
      sql`trim(both from ${t.contentHtml}) <> ''`,
    ),
    unique("objects_activity_id_key").on(t.activityId),
    index("object_actor_published_index").on(
      t.actorId,
      desc(t.published),
      desc(t.id),
    ),
  ],
);
export type ActivityPubObject = typeof objects.$inferSelect;
export type NewActivityPubObject = typeof objects.$inferInsert;

export const collectionTypeEnum = pgEnum("collection_type", [
  "Collection",
  "OrderedCollection",
]);
export const collectionRoleEnum = pgEnum("collection_role", [
  "followers",
  "following",
  "featured",
  "outbox",
]);
export type CollectionRole = (typeof collectionRoleEnum.enumValues)[number];
export const collections = pgTable("collections", {
  id: uuid()
    .$type<Uuid>()
    .primaryKey()
    .references(() => resources.id, { onDelete: "cascade" }),
  type: collectionTypeEnum().notNull(),
  /**
   * Lifecycle owner of a locally managed collection. Physical deletion of
   * the owner cascades to the collection and all references. Soft deletion
   * hides the collection and every actor's reference to it from GraphQL.
   */
  ownerActorId: uuid("owner_actor_id")
    .$type<Uuid>()
    .references(() => actors.id, { onDelete: "cascade" }),
  totalItems: integer("total_items"),
  document: json(),
  updated: instant()
    .notNull()
    .default(currentTimestamp)
    .$onUpdate(() => currentTimestamp),
});
export type Collection = typeof collections.$inferSelect;

/** Actor-declared collection roles; a collection may be shared across roles or actors. */
export const actorCollectionReferences = pgTable(
  "actor_collection_references",
  {
    actorId: uuid("actor_id")
      .$type<Uuid>()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    role: collectionRoleEnum().notNull(),
    collectionId: uuid("collection_id")
      .$type<Uuid>()
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.actorId, t.role] }),
    index("actor_collection_reference_collection_index").on(t.collectionId),
  ],
);

export const collectionItems = pgTable(
  "collection_items",
  {
    collectionId: uuid("collection_id")
      .$type<Uuid>()
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .$type<Uuid>()
      .notNull()
      .references(() => resources.id, { onDelete: "cascade" }),
    position: integer(),
    observed: instant().notNull().default(currentTimestamp),
  },
  (t) => [
    primaryKey({ columns: [t.collectionId, t.itemId] }),
    index("collection_item_position_index").on(t.collectionId, t.position),
  ],
);

export const activityTypeEnum = pgEnum("activity_type", ["Create"]);
export const activities = pgTable(
  "activities",
  {
    id: uuid()
      .$type<Uuid>()
      .primaryKey()
      .references(() => resources.id, { onDelete: "cascade" }),
    type: activityTypeEnum().notNull(),
    actorId: uuid("actor_id")
      .$type<Uuid>()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    objectId: uuid("object_id")
      .$type<Uuid>()
      .references(() => resources.id, { onDelete: "set null" }),
    published: instant().notNull(),
    document: json(),
    created: instant().notNull().default(currentTimestamp),
  },
  (t) => [
    index("activity_actor_published_index").on(
      t.actorId,
      desc(t.published),
      desc(t.id),
    ),
    index("activity_object_published_index").on(t.objectId, t.published, t.id),
  ],
);
export type StoredActivity = typeof activities.$inferSelect;

export const addressingPropertyEnum = pgEnum("addressing_property", [
  "to",
  "cc",
  "bto",
  "bcc",
  "audience",
]);
export type AddressingProperty =
  (typeof addressingPropertyEnum.enumValues)[number];
export const addressing = pgTable(
  "addressing",
  {
    id: uuid().$type<Uuid>().primaryKey(),
    sourceId: uuid("source_id")
      .$type<Uuid>()
      .notNull()
      .references(() => resources.id, { onDelete: "cascade" }),
    property: addressingPropertyEnum().notNull(),
    position: integer().notNull(),
    targetId: uuid("target_id")
      .$type<Uuid>()
      .notNull()
      .references(() => resources.id, { onDelete: "restrict" }),
  },
  (t) => [
    unique("addressing_source_property_position_key").on(
      t.sourceId,
      t.property,
      t.position,
    ),
    index("addressing_target_property_index").on(t.targetId, t.property),
  ],
);
export type Addressing = typeof addressing.$inferSelect;

/** Direction of an observed delivery. */
export const activityDeliveryDirectionEnum = pgEnum(
  "activity_delivery_direction",
  ["inbound", "outbound"],
);

/**
 * Inbound: `received` (2xx, listener ran), `acknowledged` (2xx, listener did
 * not run), `unverified`, `rejected` (refused although verified); a request
 * whose handling threw is one of the last two, without a status code.  Outbound:
 * `queued` (no attempt ended yet), `sent`, `failed` (the latest attempt
 * failed; a queued delivery may be retried), `permanently_failed`,
 * `abandoned` (the retry policy ran out).
 */
export const activityDeliveryStatusEnum = pgEnum("activity_delivery_status", [
  "received",
  "acknowledged",
  "unverified",
  "rejected",
  "queued",
  "sent",
  "failed",
  "permanently_failed",
  "abandoned",
]);

/** The mechanism that authenticated an inbound activity. */
export const activityDeliveryVerificationMechanismEnum = pgEnum(
  "activity_delivery_verification_mechanism",
  ["http_signature", "ld_signature", "object_integrity_proof"],
);

/**
 * What Fedify reported of an inbound verification; `unattempted` when it
 * answered before verifying, and `unobserved` when recording failed.
 */
export const activityDeliveryVerificationResultEnum = pgEnum(
  "activity_delivery_verification_result",
  [
    "verified",
    "invalid_signature",
    "key_fetch_error",
    "no_signature",
    "unattempted",
    "unobserved",
  ],
);

/** Logical public keys, identified by their exact IRI. */
export const keys = pgTable("keys", {
  id: uuid().$type<Uuid>().primaryKey(),
  iri: text().notNull().unique(),
  created: instant().notNull().default(currentTimestamp),
});

/** Immutable key material, independently retained from Fedify's KV cache. */
export const keyVersions = pgTable(
  "key_versions",
  {
    id: uuid().$type<Uuid>().primaryKey(),
    keyId: uuid("key_id")
      .$type<Uuid>()
      .notNull()
      .references(() => keys.id, { onDelete: "restrict" }),
    publicKey: jsonb("public_key").$type<PublicJwk>().notNull(),
    fingerprint: text().notNull(),
    /** DrFed observation time, not remote rotation time or evidence of continuous use. */
    firstSeen: instant("first_seen").notNull(),
    /** DrFed observation time, not remote rotation time or evidence of continuous use. */
    lastSeen: instant("last_seen").notNull(),
  },
  (table) => [
    unique("key_versions_key_id_fingerprint_unique").on(
      table.keyId,
      table.fingerprint,
    ),
    check(
      "key_versions_seen_check",
      sql`${table.lastSeen} >= ${table.firstSeen}`,
    ),
    check(
      "key_versions_public_key_check",
      sql`NOT (${table.publicKey} ?| array['d','p','q','dp','dq','qi','oth','k'])`,
    ),
    index("key_version_key_first_seen_index").on(
      table.keyId,
      table.firstSeen,
      table.id,
    ),
  ],
);

/** Delivery observations; payloads may contain unverified, private remote input. */
export const activityDeliveries = pgTable(
  "activity_deliveries",
  {
    id: uuid().$type<Uuid>().primaryKey(),
    instanceId: uuid("instance_id")
      .$type<Uuid>()
      .notNull()
      .references(() => instances.id, { onDelete: "cascade" }),
    /** The owner of the inbox the request arrived at, or the sending actor. */
    actorId: uuid("actor_id")
      .$type<Uuid>()
      .references(() => actors.id, { onDelete: "set null" }),
    direction: activityDeliveryDirectionEnum().notNull(),
    status: activityDeliveryStatusEnum().notNull(),
    verificationMechanism: activityDeliveryVerificationMechanismEnum(
      "verification_mechanism",
    ),
    verificationResult: activityDeliveryVerificationResultEnum(
      "verification_result",
    ),
    type: text(),
    types: text()
      .array()
      .notNull()
      .default(sql`'{}'`),
    activityIri: text("activity_iri"),
    /**
     * The stored activity `activityIri` names: for an inbound delivery, only
     * one Fedify verified and accepted.  The database enforces the latter;
     * `linkInboundActivity()` matches the IRI.
     */
    activityId: uuid("activity_id")
      .$type<Uuid>()
      .references(() => activities.id, { onDelete: "set null" }),
    /**
     * Whether an inbound delivery carried the stored activity as it is, not
     * only its IRI.  `linkInboundActivity()` decides it, and only such a
     * delivery opens the activity to its instance.
     */
    carriedSnapshot: boolean("carried_snapshot").notNull().default(false),
    /**
     * The object an inbound delivery's inbox listener fetched from its IRI,
     * when it had to.
     */
    fetchedObject: jsonb("fetched_object").$type<unknown>(),
    /**
     * Whether an inbound delivery carried the object stored with its activity
     * as it is: the activity carried it, or the delivery fetched it as stored.
     * `linkInboundActivity()` decides it, and only such a delivery opens the
     * object to its instance.
     */
    carriedObjectSnapshot: boolean("carried_object_snapshot")
      .notNull()
      .default(false),
    objectType: text("object_type"),
    objectIri: text("object_iri"),
    signedKeyIri: text("signed_key_iri"),
    /** A referenced version does not imply successful verification. */
    verificationKeyId: uuid("verification_key_id")
      .$type<Uuid>()
      .references(() => keyVersions.id, { onDelete: "restrict" }),
    /** Inbound, only the first `actor`; the rest are in `payload`. */
    remoteActorIri: text("remote_actor_iri"),
    remoteHost: text("remote_host"),
    inboxUrl: text("inbox_url").notNull(),
    requestUrl: text("request_url"),
    /** Names are lowercase; original order and case are not kept. */
    headers: jsonb().$type<readonly (readonly [string, string])[]>(),
    body: bytea(),
    statusCode: integer("status_code"),
    responseBody: text("response_body"),
    error: text(),
    payload: jsonb().$type<unknown>(),
    recipientIris: text("recipient_iris")
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** Inbound, when the request arrived; outbound, when delivery started. */
    created: instant().notNull().default(currentTimestamp),
    /** Inbound, when DrFed answered; outbound, the latest status change. */
    completed: instant(),
    /**
     * The planned destination an outbound delivery carries out.  A
     * destination's status is that of its latest delivery.
     */
    planDestinationId: uuid("plan_destination_id").$type<Uuid>(),
    /** Outbound: when the delivery was handed to the message queue. */
    enqueued: instant(),
  },
  (table) => [
    foreignKey({
      name: "activity_deliveries_plan_destination_fkey",
      columns: [table.planDestinationId],
      foreignColumns: [deliveryPlanDestinations.id],
    }).onDelete("set null"),
    check(
      "activity_deliveries_plan_destination_check",
      sql`${table.planDestinationId} IS NULL OR ${table.direction} = 'outbound'`,
    ),
    check(
      "activity_deliveries_enqueued_check",
      sql`${table.enqueued} IS NULL OR ${table.direction} = 'outbound'`,
    ),
    index("activity_delivery_destination_created_index").on(
      table.planDestinationId,
      desc(table.created),
      desc(table.id),
    ),
    check(
      "activity_deliveries_direction_status_check",
      sql`(${table.direction} = 'inbound' AND ${table.status} IN ('received', 'acknowledged', 'unverified', 'rejected')) OR (${table.direction} = 'outbound' AND ${table.status} IN ('queued', 'sent', 'failed', 'permanently_failed', 'abandoned'))`,
    ),
    check(
      "activity_deliveries_completed_check",
      sql`(${table.completed} IS NULL) = (${table.status} = 'queued')`,
    ),
    check(
      "activity_deliveries_status_code_check",
      sql`${table.statusCode} IS NULL OR ${table.statusCode} BETWEEN 100 AND 599`,
    ),
    check(
      "activity_deliveries_outbound_key_check",
      sql`${table.direction} <> 'outbound' OR ${table.verificationKeyId} IS NULL`,
    ),
    check(
      "activity_deliveries_verification_result_check",
      sql`(${table.direction} = 'inbound') = (${table.verificationResult} IS NOT NULL)`,
    ),
    check(
      "activity_deliveries_verification_mechanism_check",
      sql`${table.verificationMechanism} IS NULL OR (${table.direction} = 'inbound' AND ${table.verificationResult} NOT IN ('unattempted', 'unobserved'))`,
    ),
    check(
      "activity_deliveries_body_check",
      sql`(${table.direction} = 'inbound') = (${table.body} IS NOT NULL)`,
    ),
    check(
      "activity_deliveries_activity_check",
      sql`${table.activityId} IS NULL OR ${table.direction} = 'outbound' OR (${table.verificationResult} = 'verified' AND ${table.status} IN ('received', 'acknowledged'))`,
    ),
    index("activity_delivery_instance_created_index").on(
      table.instanceId,
      desc(table.created),
      desc(table.id),
    ),
    index("activity_delivery_actor_index").on(table.actorId),
    index("activity_delivery_activity_created_index").on(
      table.activityId,
      desc(table.created),
      desc(table.id),
    ),
    index("activity_delivery_verification_key_index").on(
      table.verificationKeyId,
    ),
    index("activity_delivery_outbound_index")
      .on(table.activityIri, table.inboxUrl)
      .where(sql`${table.direction} = 'outbound'`),
  ],
);

/** Each ended attempt of an outbound delivery. */
export const activityDeliveryAttempts = pgTable(
  "activity_delivery_attempts",
  {
    id: uuid().$type<Uuid>().primaryKey(),
    deliveryId: uuid("delivery_id")
      .$type<Uuid>()
      .notNull()
      .references(() => activityDeliveries.id, { onDelete: "cascade" }),
    succeeded: boolean().notNull(),
    statusCode: integer("status_code"),
    responseBody: text("response_body"),
    error: text(),
    /** When the attempt ended. */
    created: instant().notNull().default(currentTimestamp),
  },
  (table) => [
    check(
      "activity_delivery_attempts_status_code_check",
      sql`${table.statusCode} IS NULL OR ${table.statusCode} BETWEEN 100 AND 599`,
    ),
    check(
      "activity_delivery_attempts_error_check",
      sql`${table.succeeded} = (${table.error} IS NULL)`,
    ),
    index("activity_delivery_attempt_delivery_index").on(
      table.deliveryId,
      table.created,
      table.id,
    ),
  ],
);

/**
 * The local actors a delivery concerns, one row per delivery and actor; each
 * must be a local actor of the delivery's instance, which the record functions
 * check.
 */
export const activityDeliveryActors = pgTable(
  "activity_delivery_actors",
  {
    deliveryId: uuid("delivery_id")
      .$type<Uuid>()
      .notNull()
      .references(() => activityDeliveries.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id")
      .$type<Uuid>()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    inboxOwner: boolean("inbox_owner").notNull().default(false),
    /** Addressed directly or through a collection. */
    addressed: boolean().notNull().default(false),
    /** Addressed by its own IRI; collections are in a row each. */
    addressedDirectly: boolean("addressed_directly").notNull().default(false),
    sender: boolean().notNull().default(false),
    /** The delivery's `created`, which an actor's deliveries are ordered by. */
    created: instant().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.deliveryId, table.actorId] }),
    check(
      "activity_delivery_actors_role_check",
      sql`${table.inboxOwner} OR ${table.addressed} OR ${table.sender}`,
    ),
    check(
      "activity_delivery_actors_addressed_directly_check",
      sql`NOT ${table.addressedDirectly} OR ${table.addressed}`,
    ),
    index("activity_delivery_actor_created_index").on(
      table.actorId,
      desc(table.created),
      desc(table.deliveryId),
    ),
  ],
);

/** Each addressed collection a delivery reached a local actor through. */
export const activityDeliveryActorCollections = pgTable(
  "activity_delivery_actor_collections",
  {
    deliveryId: uuid("delivery_id").$type<Uuid>().notNull(),
    actorId: uuid("actor_id").$type<Uuid>().notNull(),
    collectionIri: text("collection_iri").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.deliveryId, table.actorId, table.collectionIri],
    }),
    foreignKey({
      name: "activity_delivery_actor_collections_link_fkey",
      columns: [table.deliveryId, table.actorId],
      foreignColumns: [
        activityDeliveryActors.deliveryId,
        activityDeliveryActors.actorId,
      ],
    }).onDelete("cascade"),
  ],
);
export type Key = typeof keys.$inferSelect;
export type KeyVersion = typeof keyVersions.$inferSelect;
export type ActivityDelivery = typeof activityDeliveries.$inferSelect;
export type NewActivityDelivery = typeof activityDeliveries.$inferInsert;
export type ActivityDeliveryAttempt =
  typeof activityDeliveryAttempts.$inferSelect;
export type ActivityDeliveryActor = typeof activityDeliveryActors.$inferSelect;
export type NewActivityDeliveryActor =
  typeof activityDeliveryActors.$inferInsert;
export type ActivityDeliveryActorCollection =
  typeof activityDeliveryActorCollections.$inferSelect;
export type ActivityDeliveryDirection =
  (typeof activityDeliveryDirectionEnum.enumValues)[number];
export type ActivityDeliveryStatus =
  (typeof activityDeliveryStatusEnum.enumValues)[number];
export type ActivityDeliveryVerificationMechanism =
  (typeof activityDeliveryVerificationMechanismEnum.enumValues)[number];
export type ActivityDeliveryVerificationResult =
  (typeof activityDeliveryVerificationResultEnum.enumValues)[number];

export const resourceRevisionKindEnum = pgEnum("resource_revision_kind", [
  "snapshot",
  "unavailable",
  "whiteout",
]);
export const resourceRevisionCaptureEnum = pgEnum("resource_revision_capture", [
  "local",
  "received",
  "embedded",
  "fetched",
]);
export const resourceRevisionProjectionEnum = pgEnum(
  "resource_revision_projection",
  ["partial", "complete"],
);

/** Immutable parsed documents, independently of current typed rows. */
export const resourceRevisions = pgTable(
  "resource_revisions",
  {
    id: uuid().$type<Uuid>().primaryKey().defaultRandom(),
    resourceId: uuid("resource_id")
      .$type<Uuid>()
      .notNull()
      .references(() => resources.id, { onDelete: "restrict" }),
    sequence: integer().notNull(),
    kind: resourceRevisionKindEnum().notNull(),
    capture: resourceRevisionCaptureEnum().notNull(),
    backfilled: boolean().notNull().default(false),
    document: json(),
    formerTypes: text("former_types").array(),
    deleted: instant(),
    projection: resourceRevisionProjectionEnum().notNull().default("partial"),
    created: instant().notNull().default(currentTimestamp),
  },
  (t) => [
    unique("resource_revisions_resource_sequence_key").on(
      t.resourceId,
      t.sequence,
    ),
    unique("resource_revisions_resource_id_key").on(t.resourceId, t.id),
    check("resource_revisions_sequence_check", sql`${t.sequence} > 0`),
    check(
      "resource_revisions_document_check",
      sql`(${t.kind} = 'snapshot' AND ${t.document} IS NOT NULL)
        OR (${t.kind} IN ('unavailable', 'whiteout') AND ${t.document} IS NULL)`,
    ),
    check(
      "resource_revisions_deletion_check",
      sql`(${t.kind} = 'whiteout' AND ${t.deleted} IS NOT NULL AND ${t.formerTypes} IS NOT NULL)
        OR (${t.kind} <> 'whiteout' AND ${t.deleted} IS NULL AND ${t.formerTypes} IS NULL)`,
    ),
  ],
);

/** The current revision of one canonical resource. */
export const resourceHeads = pgTable(
  "resource_heads",
  {
    resourceId: uuid("resource_id")
      .$type<Uuid>()
      .primaryKey()
      .references(() => resources.id, { onDelete: "restrict" }),
    revisionId: uuid("revision_id").$type<Uuid>().notNull(),
  },
  (t) => [
    foreignKey({
      name: "resource_heads_resource_revision_fkey",
      columns: [t.resourceId, t.revisionId],
      foreignColumns: [resourceRevisions.resourceId, resourceRevisions.id],
    }).onDelete("restrict"),
  ],
);

/** Root addressing occurrences, including blind recipients and duplicates. */
export const revisionAddressing = pgTable(
  "revision_addressing",
  {
    revisionId: uuid("revision_id")
      .$type<Uuid>()
      .notNull()
      .references(() => resourceRevisions.id, { onDelete: "restrict" }),
    property: addressingPropertyEnum().notNull(),
    position: integer().notNull(),
    iri: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.revisionId, t.property, t.position] }),
    check("revision_addressing_position_check", sql`${t.position} >= 0`),
    index("revision_addressing_iri_property_index").on(t.iri, t.property),
  ],
);

export const revisionRelationRepresentationEnum = pgEnum(
  "revision_relation_representation",
  ["reference", "embedded", "link"],
);
/** Caller-supplied relation occurrences; the saved JSON remains authoritative. */
export const revisionRelations = pgTable(
  "revision_relations",
  {
    revisionId: uuid("revision_id")
      .$type<Uuid>()
      .notNull()
      .references(() => resourceRevisions.id, { onDelete: "restrict" }),
    occurrence: integer().notNull(),
    property: text().notNull(),
    path: json().$type<readonly (string | number)[]>(),
    representation: revisionRelationRepresentationEnum().notNull(),
    targetIri: text("target_iri"),
  },
  (t) => [
    primaryKey({ columns: [t.revisionId, t.occurrence] }),
    check("revision_relations_occurrence_check", sql`${t.occurrence} >= 0`),
    check(
      "revision_relations_path_check",
      sql`${t.path} IS NULL OR json_typeof(${t.path}) = 'array'`,
    ),
    check(
      "revision_relations_reference_check",
      sql`${t.representation} <> 'reference' OR ${t.targetIri} IS NOT NULL`,
    ),
    index("revision_relations_property_target_index").on(
      t.property,
      t.targetIri,
      t.revisionId,
    ),
  ],
);

export const revisionEmbeddingRelationEnum = pgEnum(
  "revision_embedding_relation",
  ["snapshot", "derived"],
);
/**
 * Where an embedded document of a revision came from, recorded when the
 * revision was saved: the revision of another resource whose contents it
 * keeps, apart from the context it inherits, or from which it was derived.
 * An embedded document without a row has an unknown source.  Rows are part
 * of the immutable history of their revision.
 */
export const revisionEmbeddings = pgTable(
  "revision_embeddings",
  {
    revisionId: uuid("revision_id")
      .$type<Uuid>()
      .notNull()
      .references(() => resourceRevisions.id, { onDelete: "restrict" }),
    path: jsonb().$type<readonly (string | number)[]>().notNull(),
    sourceRevisionId: uuid("source_revision_id").$type<Uuid>().notNull(),
    relation: revisionEmbeddingRelationEnum().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.revisionId, t.path] }),
    foreignKey({
      name: "revision_embeddings_source_revision_fkey",
      columns: [t.sourceRevisionId],
      foreignColumns: [resourceRevisions.id],
    }).onDelete("restrict"),
    check(
      "revision_embeddings_path_check",
      sql`jsonb_typeof(${t.path}) = 'array' AND jsonb_array_length(${t.path}) > 0`,
    ),
    check(
      "revision_embeddings_source_check",
      sql`${t.sourceRevisionId} <> ${t.revisionId}`,
    ),
    index("revision_embeddings_source_index").on(t.sourceRevisionId),
  ],
);

export const revisionExpansionOutcomeEnum = pgEnum(
  "revision_expansion_outcome",
  ["expanded", "failed", "no_document"],
);
/**
 * The JSON-LD expanded form of a revision's document, written with the
 * revision.  Unlike the other revision projections, rows are derived data: an
 * incorrect expansion is a bug, fixed by recomputing the rows of the affected
 * revisions, so the table has no immutability guard.  A revision without a row
 * has not been expanded yet.  An object embedded in a received activity is
 * expanded from that activity's document, recorded as `sourceRevisionId`.
 *
 * Unlike revision documents, expanded documents are `jsonb` so that they can
 * be indexed and queried with containment.  Being derived, they are stored
 * normalized: U+0000 and unpaired surrogates in strings and keys become
 * U+FFFD, and negative zero becomes zero.  The stored document holds the exact
 * values.
 */
export const revisionExpansions = pgTable(
  "revision_expansions",
  {
    revisionId: uuid("revision_id")
      .$type<Uuid>()
      .primaryKey()
      .references(() => resourceRevisions.id, { onDelete: "restrict" }),
    outcome: revisionExpansionOutcomeEnum().notNull(),
    document: jsonb().$type<readonly unknown[]>(),
    droppedTerms: text("dropped_terms").array(),
    undefinedTerms: text("undefined_terms").array(),
    failure: text(),
    sourceRevisionId: uuid("source_revision_id").$type<Uuid>(),
  },
  (t) => [
    foreignKey({
      name: "revision_expansions_source_revision_fkey",
      columns: [t.sourceRevisionId],
      foreignColumns: [resourceRevisions.id],
    }).onDelete("restrict"),
    check(
      "revision_expansions_outcome_check",
      sql`(${t.outcome} = 'expanded'
          AND ${t.document} IS NOT NULL
          AND ${t.droppedTerms} IS NOT NULL
          AND ${t.undefinedTerms} IS NOT NULL
          AND ${t.failure} IS NULL)
        OR (${t.outcome} = 'failed'
          AND ${t.document} IS NULL
          AND ${t.droppedTerms} IS NULL
          AND ${t.undefinedTerms} IS NULL
          AND ${t.failure} IS NOT NULL)
        OR (${t.outcome} = 'no_document'
          AND ${t.document} IS NULL
          AND ${t.droppedTerms} IS NULL
          AND ${t.undefinedTerms} IS NULL
          AND ${t.failure} IS NULL
          AND ${t.sourceRevisionId} IS NULL)`,
    ),
    check(
      "revision_expansions_source_check",
      sql`${t.sourceRevisionId} <> ${t.revisionId}`,
    ),
    index("revision_expansions_source_index").on(t.sourceRevisionId),
  ],
);

export const revisionReceiptRoleEnum = pgEnum("revision_receipt_role", [
  "activity",
  "object",
]);
/** Mutable index of delivery evidence, not part of immutable document history. */
export const revisionReceipts = pgTable(
  "revision_receipts",
  {
    deliveryId: uuid("delivery_id")
      .$type<Uuid>()
      .notNull()
      .references(() => activityDeliveries.id, { onDelete: "cascade" }),
    revisionId: uuid("revision_id")
      .$type<Uuid>()
      .notNull()
      .references(() => resourceRevisions.id, { onDelete: "restrict" }),
    role: revisionReceiptRoleEnum().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.deliveryId, t.revisionId, t.role] }),
    index("revision_receipts_revision_index").on(t.revisionId),
  ],
);

export const deliveryPlanStatusEnum = pgEnum("delivery_plan_status", [
  "pending",
  "canceled",
  "superseded",
  "started",
]);
export type DeliveryPlanStatus =
  (typeof deliveryPlanStatusEnum.enumValues)[number];

/**
 * Why a plan could not resolve a target.  `not_enumerable` is a collection
 * that does not list its members, or lists some without an IRI.
 */
export const unresolvedTargetReasonEnum = pgEnum("unresolved_target_reason", [
  "fetch_failed",
  "access_denied",
  "not_found",
  "unsupported_type",
  "no_inbox",
  "limit_exceeded",
  "not_enumerable",
]);
export type UnresolvedTargetReason =
  (typeof unresolvedTargetReasonEnum.enumValues)[number];

/**
 * Who a saved activity would be delivered to, as one account was shown it.
 * Everything under a plan is a snapshot that never changes afterwards.
 */
export const deliveryPlans = pgTable(
  "delivery_plans",
  {
    id: uuid().$type<Uuid>().primaryKey(),
    activityId: uuid("activity_id")
      .$type<Uuid>()
      .notNull()
      .references(() => resources.id, { onDelete: "restrict" }),
    /** The revision shown, which a send delivers whatever the current one. */
    revisionId: uuid("revision_id").$type<Uuid>().notNull(),
    /** The sending local actor. */
    actorId: uuid("actor_id")
      .$type<Uuid>()
      .notNull()
      .references(() => actors.id, { onDelete: "restrict" }),
    // When implementing account deletion, check whether this reference should
    // still refuse it, and add tests for it.
    /** The only account that may confirm or cancel the plan. */
    accountId: uuid("account_id")
      .$type<Uuid>()
      .notNull()
      .references(() => accounts.id),
    /** Tells an empty override from no override. */
    overridden: boolean().notNull(),
    includeFollowers: boolean("include_followers").notNull().default(false),
    status: deliveryPlanStatusEnum().notNull().default("pending"),
    created: instant().notNull().default(currentTimestamp),
    updated: instant()
      .notNull()
      .default(currentTimestamp)
      .$onUpdate(() => currentTimestamp),
  },
  (t) => [
    unique("delivery_plans_dispatch_key").on(t.id, t.activityId, t.accountId),
    foreignKey({
      name: "delivery_plans_revision_fkey",
      columns: [t.activityId, t.revisionId],
      foreignColumns: [resourceRevisions.resourceId, resourceRevisions.id],
    }).onDelete("restrict"),
    uniqueIndex("delivery_plans_pending_key")
      .on(t.activityId)
      .where(sql`${t.status} = 'pending'`),
    check(
      "delivery_plans_override_check",
      sql`${t.overridden} OR NOT ${t.includeFollowers}`,
    ),
    index("delivery_plans_activity_created_index").on(
      t.activityId,
      t.created,
      t.id,
    ),
  ],
);

/** The actors and collections an override named. */
export const deliveryPlanOverrides = pgTable(
  "delivery_plan_overrides",
  {
    planId: uuid("plan_id")
      .$type<Uuid>()
      .notNull()
      .references(() => deliveryPlans.id, { onDelete: "cascade" }),
    resourceId: uuid("resource_id")
      .$type<Uuid>()
      .notNull()
      .references(() => resources.id, { onDelete: "restrict" }),
  },
  (t) => [primaryKey({ columns: [t.planId, t.resourceId] })],
);

/** One inbox a plan delivers to. */
export const deliveryPlanDestinations = pgTable(
  "delivery_plan_destinations",
  {
    id: uuid().$type<Uuid>().primaryKey(),
    planId: uuid("plan_id")
      .$type<Uuid>()
      .notNull()
      .references(() => deliveryPlans.id, { onDelete: "cascade" }),
    inboxUrl: text("inbox_url").notNull(),
  },
  (t) => [
    unique("delivery_plan_destinations_inbox_key").on(t.planId, t.inboxUrl),
    unique("delivery_plan_destinations_plan_id_key").on(t.planId, t.id),
  ],
);

/** One actor a destination reaches. */
export const deliveryPlanRecipients = pgTable(
  "delivery_plan_recipients",
  {
    planId: uuid("plan_id").$type<Uuid>().notNull(),
    destinationId: uuid("destination_id").$type<Uuid>().notNull(),
    actorIri: text("actor_iri").notNull(),
    addressedDirectly: boolean("addressed_directly").notNull(),
    viaSharedInbox: boolean("via_shared_inbox").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.destinationId, t.actorIri] }),
    unique("delivery_plan_recipients_actor_key").on(t.planId, t.actorIri),
    foreignKey({
      name: "delivery_plan_recipients_destination_fkey",
      columns: [t.planId, t.destinationId],
      foreignColumns: [
        deliveryPlanDestinations.planId,
        deliveryPlanDestinations.id,
      ],
    }).onDelete("cascade"),
  ],
);

/** The named collections a recipient was reached through. */
export const deliveryPlanRecipientCollections = pgTable(
  "delivery_plan_recipient_collections",
  {
    destinationId: uuid("destination_id").$type<Uuid>().notNull(),
    actorIri: text("actor_iri").notNull(),
    collectionIri: text("collection_iri").notNull(),
  },
  (t) => [
    primaryKey({
      name: "delivery_plan_recipient_collections_pkey",
      columns: [t.destinationId, t.actorIri, t.collectionIri],
    }),
    foreignKey({
      name: "delivery_plan_recipient_collections_recipient_fkey",
      columns: [t.destinationId, t.actorIri],
      foreignColumns: [
        deliveryPlanRecipients.destinationId,
        deliveryPlanRecipients.actorIri,
      ],
    }).onDelete("cascade"),
  ],
);

/** A named collection traversed to its end, empty or not. */
export const deliveryPlanCollections = pgTable(
  "delivery_plan_collections",
  {
    planId: uuid("plan_id")
      .$type<Uuid>()
      .notNull()
      .references(() => deliveryPlans.id, { onDelete: "cascade" }),
    collectionIri: text("collection_iri").notNull(),
    recipientCount: integer("recipient_count").notNull(),
    /**
     * The number of distinct item IRIs read from the collection's own `items`
     * and pages, counted before the sender and the Public collection are
     * dropped and before nested collections are expanded.  Items that failed
     * to resolve still count.  For a local collection, the number of stored
     * items read.
     */
    itemCount: integer("item_count").notNull(),
    /**
     * The `totalItems` the collection document declared.  Null when it
     * declared none or declared a value that is not a count from 0 to
     * 2147483647, for a local collection, and when the target is a
     * `CollectionPage`, whose `totalItems` describes the collection it is
     * part of.  It can differ from `itemCount` in either direction, as with
     * a cached counter or filtered or hidden members.
     */
    declaredTotalItems: integer("declared_total_items"),
  },
  (t) => [
    primaryKey({ columns: [t.planId, t.collectionIri] }),
    check(
      "delivery_plan_collections_count_check",
      sql`${t.recipientCount} >= 0`,
    ),
    check(
      "delivery_plan_collections_item_count_check",
      sql`${t.itemCount} >= 0`,
    ),
    check(
      "delivery_plan_collections_declared_total_items_check",
      sql`${t.declaredTotalItems} IS NULL OR ${t.declaredTotalItems} >= 0`,
    ),
  ],
);

/** A target a plan could not resolve. */
export const deliveryPlanUnresolvedTargets = pgTable(
  "delivery_plan_unresolved_targets",
  {
    planId: uuid("plan_id")
      .$type<Uuid>()
      .notNull()
      .references(() => deliveryPlans.id, { onDelete: "cascade" }),
    iri: text().notNull(),
    reason: unresolvedTargetReasonEnum().notNull(),
    addressedDirectly: boolean("addressed_directly").notNull(),
    viaCollectionIris: text("via_collection_iris")
      .array()
      .notNull()
      .default(sql`'{}'`),
    statusCode: integer("status_code"),
    error: text(),
  },
  (t) => [
    primaryKey({ columns: [t.planId, t.iri] }),
    check(
      "delivery_plan_unresolved_targets_status_code_check",
      sql`${t.statusCode} IS NULL OR ${t.statusCode} BETWEEN 100 AND 599`,
    ),
  ],
);

/**
 * A confirmed plan, whose delivery is reserved.  It exists before any request
 * is made.
 */
export const activityDispatches = pgTable(
  "activity_dispatches",
  {
    id: uuid().$type<Uuid>().primaryKey(),
    planId: uuid("plan_id").$type<Uuid>().notNull().unique(),
    activityId: uuid("activity_id")
      .$type<Uuid>()
      .notNull()
      .unique()
      .references(() => resources.id, { onDelete: "restrict" }),
    // When implementing account deletion, check whether this reference should
    // still refuse it, and add tests for it.
    accountId: uuid("account_id")
      .$type<Uuid>()
      .notNull()
      .references(() => accounts.id),
    idempotencyKey: uuid("idempotency_key").$type<Uuid>().notNull(),
    proceededWithResolvedSubset: boolean(
      "proceeded_with_resolved_subset",
    ).notNull(),
    created: instant().notNull().default(currentTimestamp),
  },
  (t) => [
    unique("activity_dispatches_idempotency_key").on(
      t.accountId,
      t.idempotencyKey,
    ),
    foreignKey({
      name: "activity_dispatches_plan_fkey",
      columns: [t.planId, t.activityId, t.accountId],
      foreignColumns: [
        deliveryPlans.id,
        deliveryPlans.activityId,
        deliveryPlans.accountId,
      ],
    }).onDelete("restrict"),
  ],
);

export type DeliveryPlan = typeof deliveryPlans.$inferSelect;
export type DeliveryPlanDestination =
  typeof deliveryPlanDestinations.$inferSelect;
export type DeliveryPlanRecipient = typeof deliveryPlanRecipients.$inferSelect;
export type DeliveryPlanCollection =
  typeof deliveryPlanCollections.$inferSelect;
export type DeliveryPlanUnresolvedTarget =
  typeof deliveryPlanUnresolvedTargets.$inferSelect;
export type ActivityDispatch = typeof activityDispatches.$inferSelect;

export type ResourceRevision = typeof resourceRevisions.$inferSelect;
export type NewResourceRevision = typeof resourceRevisions.$inferInsert;
export type ResourceHead = typeof resourceHeads.$inferSelect;
export type RevisionAddressing = typeof revisionAddressing.$inferSelect;
export type RevisionRelation = typeof revisionRelations.$inferSelect;
export type RevisionReceipt = typeof revisionReceipts.$inferSelect;
export type RevisionEmbedding = typeof revisionEmbeddings.$inferSelect;
export type RevisionExpansion = typeof revisionExpansions.$inferSelect;
export type NewRevisionExpansion = typeof revisionExpansions.$inferInsert;
