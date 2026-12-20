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

import {
  type DeliveryPlanEnvironment,
  type DeliveryPlanError,
  type DeliveryPlanErrorCode,
  type PlanAccessOptions,
  cancelDeliveryPlan,
  confirmDeliveryPlan,
  deliverDispatch,
  planDelivery,
} from "@drfed/federation/delivery-plan";
import { countDestinationDeliveries } from "@drfed/models/delivery-plan";
import {
  actors,
  deliveryPlanStatusEnum,
  deliveryPlans,
  unresolvedTargetReasonEnum,
} from "@drfed/models/schema";
import { type Uuid, validateUuid } from "@drfed/models/uuid";
import { getLogger } from "@logtape/logtape";
import { decodeGlobalID } from "@pothos/plugin-relay";
import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { Actor } from "../actor.ts";
import builder, { type UserContext } from "../builder.ts";
import { collectionsOutsideInstance } from "../instance-resources.ts";
import {
  type Viewer,
  readableRevision,
  unreadableResources,
  unreadableRevisions,
  viewableInstance,
} from "../readable.ts";
import { Resource } from "../resource.ts";
import { ActivityDelivery, deliveryAccess } from "./entry.ts";

const PLAN_TYPENAME = "ActivityDeliveryPlan";
const ACTOR_TYPENAME = "Actor";
const COLLECTION_TYPENAME = "Collection";
const ACTIVITY_TYPENAMES = ["Resource", "Activity"] as const;

const logger = getLogger(["drfed", "graphql", "delivery-plan"]);

const senders = alias(actors, "plan_senders");
const dispatched = alias(deliveryPlans, "dispatched_plans");

// A plan and what is under it hold blind recipients, so they are read as
// delivery contents are: by members of the sending actor's instance.
const SENDER_SELECT = {
  columns: {},
  with: { instance: { columns: { localId: true } } },
} as const;

/**
 * Restricts to plans whose sending actor's instance the viewer may read.
 * @returns The condition on the actor ID.
 */
const viewableSender = (viewer: Viewer, actorId: SQLWrapper): SQL =>
  sql`exists (
    select 1 from ${actors} ${senders}
    where ${senders.id} = ${actorId}
      and ${viewableInstance(viewer, senders.instanceId)}
  )`;

/**
 * Restricts to dispatches whose plan the viewer may read.
 * @returns The condition on the plan ID.
 */
const viewableDispatch = (viewer: Viewer, planId: SQLWrapper): SQL =>
  sql`exists (
    select 1 from ${deliveryPlans} ${dispatched}
    where ${dispatched.id} = ${planId}
      and ${viewableSender(viewer, dispatched.actorId)}
  )`;

const PlanStatus = builder.enumType("ActivityDeliveryPlanStatus", {
  description: "Where a delivery plan stands.  It leaves `pending` only once.",
  values: {
    pending: { description: "It may be sent or canceled." },
    canceled: { description: "Its author canceled it." },
    superseded: { description: "A newer plan of the activity replaced it." },
    started: {
      description:
        "It was confirmed and its dispatch reserved, which does not mean " +
        "that delivery has begun; see `deliveryCounts` of `dispatch` for " +
        "its progress.",
    },
  } satisfies Record<
    (typeof deliveryPlanStatusEnum.enumValues)[number],
    object
  >,
});

const UnresolvedReason = builder.enumType("UnresolvedDeliveryTargetReason", {
  description: "Why a plan could not tell where to deliver for a target.",
  values: {
    fetch_failed: { description: "Fetching it failed." },
    access_denied: { description: "The server refused to show it." },
    not_found: { description: "There is no such resource." },
    unsupported_type: {
      description: "It is neither an actor nor a collection.",
    },
    no_inbox: { description: "It is an actor without a usable inbox." },
    limit_exceeded: {
      description: "Resolving it would exceed a limit of one plan.",
    },
    not_enumerable: {
      description:
        "It is a collection that does not list its members, or lists some " +
        "without an IRI.",
    },
  } satisfies Record<
    (typeof unresolvedTargetReasonEnum.enumValues)[number],
    object
  >,
});

const FailureCode = builder.enumType("ActivityDeliveryFailureCode", {
  description:
    "Why a delivery plan operation was refused.  Shared by every delivery " +
    "plan mutation, so a code may name a failure of another operation.",
  values: {
    invalid_request: {
      description: "A Relay ID is malformed or names another kind of node.",
    },
    activity_not_found: {
      description:
        "No stored activity has the ID, or the viewer may not read it.",
    },
    override_target_unavailable: {
      description:
        "A resource of the override is missing, not readable by the viewer, " +
        "or a collection that the sender's instance neither owns nor received.",
    },
    parameter_limit_exceeded: {
      description:
        "The override names more targets than the database driver can look " +
        "up at once, so planning stopped without storing a plan.",
    },
    unsendable_document: {
      description: "The activity's document cannot be read as an activity.",
    },
    actor_not_found: { description: "The sending actor does not exist." },
    actor_not_local: {
      description: "The sending actor is not an actor of a local instance.",
    },
    actor_deleted: { description: "The sending actor was deleted." },
    instance_expired: { description: "The actor's instance has expired." },
    not_instance_member: {
      description: "The viewer is not a member of the actor's instance.",
    },
    membership_pending: {
      description:
        "The viewer's membership of the actor's instance is not accepted yet.",
    },
    invalid_instance_host: {
      description: "The stored instance host cannot be parsed by this server.",
    },
    plan_not_found: {
      description: "No plan has the ID, or the viewer may not read it.",
    },
    not_plan_author: {
      description:
        "The viewer may read the plan but did not make it; only the account " +
        "that made it may send or cancel it.",
    },
    plan_canceled: { description: "The plan was canceled." },
    plan_superseded: {
      description: "A newer plan of the activity replaced this one.",
    },
    plan_started: {
      description: "The plan was already confirmed; see `dispatch`.",
    },
    already_dispatched: {
      description:
        "The activity already has a dispatch, of which it can have one; see " +
        "`dispatch`.",
    },
    idempotency_key_reused: {
      description: "The idempotency key was used for another plan.",
    },
    unresolved_targets: {
      description:
        "The plan has unresolved targets and `proceedWithResolvedSubset` is " +
        "false.",
    },
    concurrent_write: {
      description:
        "A concurrent request got in the way; the same request may be sent " +
        "again.",
    },
  } satisfies Record<DeliveryPlanErrorCode, object>,
});

builder.drizzleObject("deliveryPlanRecipients", {
  name: "ActivityDeliveryRecipient",
  description: "An actor a destination of a plan reaches.",
  fields: (t) => ({
    actorIri: t.expose("actorIri", { type: "URL" }),
    actor: t.field({
      type: Actor,
      nullable: true,
      description:
        "The actor DrFed has stored under `actorIri`, which may have been " +
        "stored after the plan was made.",
      select: { columns: { actorIri: true } },
      resolve: async (recipient, _, ctx) =>
        await ctx.db.query.actors.findFirst({
          where: { resource: { iri: recipient.actorIri } },
        }),
    }),
    addressedDirectly: t.exposeBoolean("addressedDirectly", {
      description: "Whether the plan named this actor by its IRI.",
    }),
    viaSharedInbox: t.exposeBoolean("viaSharedInbox", {
      description:
        "Whether the destination is the actor's shared inbox.  It is only " +
        "when the actor declares one and the sent document names the " +
        "actor, or the sender's followers collection that listed it, in " +
        "`to`, `cc`, or `audience`, since a server receiving at a shared " +
        "inbox finds the recipients there alone.",
    }),
    viaCollections: t.field({
      type: ["URL"],
      description:
        "The named collections it was reached through, in IRI order.",
      select: {
        with: { collections: { orderBy: { collectionIri: "asc" } } },
      },
      resolve: (recipient) =>
        recipient.collections.map(({ collectionIri }) => collectionIri),
    }),
  }),
});

builder.drizzleObject("deliveryPlanCollections", {
  name: "ResolvedDeliveryCollection",
  description: "A named collection a plan traversed to its end, empty or not.",
  fields: (t) => ({
    collectionIri: t.expose("collectionIri", { type: "URL" }),
    recipientCount: t.exposeInt("recipientCount"),
    itemCount: t.exposeInt("itemCount", {
      description:
        "The number of distinct item IRIs read from the collection's own " +
        "`items` and pages, counted before the sender and the Public " +
        "collection are dropped and before nested collections are expanded.  " +
        "Items that failed to resolve still count.  For a local collection, " +
        "the number of stored items read.",
    }),
    declaredTotalItems: t.exposeInt("declaredTotalItems", {
      nullable: true,
      description:
        "The `totalItems` reported by the collection document.  It can " +
        "differ from `itemCount` in either direction, as with a cached " +
        "counter or filtered or hidden members.  Null when the document " +
        "reported none or a value that is not a count from 0 to " +
        "2147483647, for local collections, and when the collection is a " +
        "`CollectionPage`, whose `totalItems` describes the collection it is " +
        "part of.",
    }),
  }),
});

builder.drizzleObject("deliveryPlanUnresolvedTargets", {
  name: "UnresolvedDeliveryTarget",
  description: "A target a plan could not resolve.",
  fields: (t) => ({
    iri: t.expose("iri", { type: "URL" }),
    reason: t.expose("reason", { type: UnresolvedReason }),
    addressedDirectly: t.exposeBoolean("addressedDirectly", {
      description: "Whether the plan named this target by its IRI.",
    }),
    viaCollections: t.field({
      type: ["URL"],
      description: "The named collections it was reached through.",
      select: { columns: { viaCollectionIris: true } },
      resolve: (target) => target.viaCollectionIris,
    }),
    statusCode: t.exposeInt("statusCode", {
      nullable: true,
      description: "The status of the failed fetch, if it was answered.",
    }),
    error: t.exposeString("error", { nullable: true }),
  }),
});

builder.drizzleNode("deliveryPlanDestinations", {
  name: "ActivityDeliveryDestination",
  description: "One inbox a plan delivers to.",
  select: {
    columns: { id: true },
    with: { plan: { columns: {}, with: { actor: SENDER_SELECT } } },
  },
  authScopes: (destination) =>
    deliveryAccess(destination.plan.actor.instance.localId),
  runScopesOnType: true,
  id: { column: (destination) => destination.id },
  fields: (t) => ({
    uuid: t.expose("id", { type: "UUID" }),
    inboxUrl: t.expose("inboxUrl", { type: "URL" }),
    recipients: t.relatedConnection(
      "recipients",
      {
        description: "The actors the inbox reaches, in IRI order.",
        query: { orderBy: { actorIri: "asc" } },
        totalCount: true,
      },
      { name: "ActivityDeliveryRecipientConnection" },
      { name: "ActivityDeliveryRecipientEdge" },
    ),
    delivery: t.field({
      type: ActivityDelivery,
      nullable: true,
      description:
        "The latest delivery to this destination, whose `status` is the " +
        "destination's.  Null before one is recorded.",
      select: (_, __, nestedSelection) => ({
        with: {
          deliveries: nestedSelection({
            orderBy: { created: "desc", id: "desc" },
            limit: 1,
          }),
        },
      }),
      resolve: (destination) => destination.deliveries[0],
    }),
    deliveries: t.relatedConnection(
      "deliveries",
      {
        description: "Deliveries to this destination, newest first.",
        query: { orderBy: { created: "desc", id: "desc" } },
      },
      { name: "DestinationDeliveryConnection" },
      { name: "DestinationDeliveryEdge" },
    ),
  }),
});

const OverrideRef = builder.objectRef<{
  readonly planId: Uuid;
  readonly includeFollowers: boolean;
}>("DeliveryDestinationOverride");
OverrideRef.implement({
  description: "The destinations a plan used instead of the addressing.",
  fields: (t) => ({
    targets: t.field({
      type: [Resource],
      description: "The actors and collections named.",
      resolve: async ({ planId }, _, ctx) =>
        (
          await ctx.db.query.deliveryPlanOverrides.findMany({
            where: { planId },
            orderBy: { resourceId: "asc" },
            with: { resource: true },
          })
        ).map(({ resource }) => resource),
    }),
    includeFollowers: t.exposeBoolean("includeFollowers"),
  }),
});

const PlanRef = builder.drizzleNode("deliveryPlans", {
  name: "ActivityDeliveryPlan",
  description:
    "Who a saved activity would be delivered to, as one account was shown " +
    "it.  Everything but `status` is a snapshot that never changes.  " +
    "Restricted to members of the sending actor's instance and " +
    "administrators.",
  select: { columns: { id: true }, with: { actor: SENDER_SELECT } },
  authScopes: (plan) => deliveryAccess(plan.actor.instance.localId),
  runScopesOnType: true,
  id: { column: (plan) => plan.id },
  fields: (t) => ({
    uuid: t.expose("id", { type: "UUID" }),
    activity: t.relation("activity"),
    revision: t.relation("revision", {
      nullable: true,
      description:
        "The revision a send delivers, whatever the current one.  Null when " +
        "the viewer may not read it.",
      query: (_, ctx) => ({
        where: { RAW: (table) => readableRevision(ctx, table.id) },
      }),
    }),
    actor: t.relation("actor", { description: "The sending actor." }),
    account: t.relation("account", {
      description: "The only account that may send or cancel the plan.",
    }),
    status: t.expose("status", { type: PlanStatus }),
    destinationOverride: t.field({
      type: OverrideRef,
      nullable: true,
      description: "Null when the plan followed the document's addressing.",
      select: {
        columns: { id: true, overridden: true, includeFollowers: true },
      },
      resolve: (plan) =>
        plan.overridden
          ? { planId: plan.id, includeFollowers: plan.includeFollowers }
          : null,
    }),
    destinations: t.relatedConnection(
      "destinations",
      {
        description:
          "The inboxes to deliver to, in URL order.  An actor is reached " +
          "through its shared inbox only when the sent document shows it " +
          "there; see `ActivityDeliveryRecipient.viaSharedInbox`.",
        query: { orderBy: { inboxUrl: "asc" } },
        totalCount: true,
      },
      { name: "ActivityDeliveryDestinationConnection" },
      { name: "ActivityDeliveryDestinationEdge" },
    ),
    resolvedCollections: t.relation("collections", {
      description: "The named collections traversed, in IRI order.",
      query: { orderBy: { collectionIri: "asc" } },
    }),
    unresolvedTargets: t.relatedConnection(
      "unresolvedTargets",
      {
        description:
          "Targets without a destination.  Sending with any needs " +
          "`proceedWithResolvedSubset`.",
        query: { orderBy: { iri: "asc" } },
        totalCount: true,
      },
      { name: "UnresolvedDeliveryTargetConnection" },
      { name: "UnresolvedDeliveryTargetEdge" },
    ),
    dispatch: t.relation("dispatch", {
      nullable: true,
      description: "The reservation, of a `started` plan only.",
    }),
    created: t.expose("created", { type: "DateTime" }),
    updated: t.expose("updated", { type: "DateTime" }),
  }),
});

const DeliveryCountsRef = builder.objectRef<
  Awaited<ReturnType<typeof countDestinationDeliveries>>
>("ActivityDispatchDeliveryCounts");
DeliveryCountsRef.implement({
  description:
    "The destinations of a dispatch by the status of their latest delivery.  " +
    "They add up to the number of destinations.",
  fields: (t) => ({
    reserved: t.exposeInt("reserved", {
      description:
        "No hand-over to the message queue is recorded: no delivery is " +
        "recorded, or the latest one is `queued` and its `enqueued` is " +
        "null.  Either the server stopped before enqueuing it, or it was " +
        "enqueued but writing `enqueued` failed; then the message is in the " +
        "queue, and the destination counts here until an attempt ends.",
    }),
    queued: t.exposeInt("queued", {
      description:
        "Handed to the message queue, where no attempt has ended yet: the " +
        "latest delivery is `queued` and its `enqueued` is set.",
    }),
    sent: t.exposeInt("sent"),
    failed: t.exposeInt("failed"),
    permanentlyFailed: t.exposeInt("permanentlyFailed"),
    abandoned: t.exposeInt("abandoned"),
  }),
});

const DispatchRef = builder.drizzleNode("activityDispatches", {
  name: "ActivityDispatch",
  description:
    "The one reservation to deliver an activity, made by sending a plan.",
  select: {
    columns: { id: true },
    with: { plan: { columns: {}, with: { actor: SENDER_SELECT } } },
  },
  authScopes: (dispatch) =>
    deliveryAccess(dispatch.plan.actor.instance.localId),
  runScopesOnType: true,
  id: { column: (dispatch) => dispatch.id },
  fields: (t) => ({
    uuid: t.expose("id", { type: "UUID" }),
    plan: t.relation("plan"),
    activity: t.relation("activity"),
    account: t.relation("account"),
    idempotencyKey: t.expose("idempotencyKey", { type: "UUID" }),
    proceededWithResolvedSubset: t.exposeBoolean("proceededWithResolvedSubset"),
    deliveryCounts: t.field({
      type: DeliveryCountsRef,
      select: { columns: { planId: true } },
      resolve: async (dispatch, _, ctx) =>
        await countDestinationDeliveries(ctx.db, dispatch.planId),
    }),
    created: t.expose("created", { type: "DateTime" }),
  }),
});

const FailureRef = builder.objectRef<DeliveryPlanError>(
  "ActivityDeliveryFailure",
);
FailureRef.implement({
  description: "Why a delivery plan operation changed nothing.",
  fields: (t) => ({
    code: t.expose("code", {
      type: FailureCode,
      description: "Use this for decisions rather than `message`.",
    }),
    message: t.exposeString("message", {
      description: "For people; it may change.",
    }),
    dispatch: t.drizzleField({
      type: "activityDispatches",
      nullable: true,
      description:
        "The existing dispatch, for `plan_started` and `already_dispatched`.  " +
        "Null when the viewer may not read it.",
      resolve: async (query, error, _, ctx) =>
        error.dispatchId == null
          ? null
          : await ctx.db.query.activityDispatches.findFirst(
              query({
                where: {
                  id: error.dispatchId,
                  RAW: (table) => viewableDispatch(ctx, table.planId),
                },
              }),
            ),
    }),
  }),
});

const isFailure = (value: object): value is DeliveryPlanError =>
  "code" in value;

const ActivityDeliveryPlanResult = builder.unionType(
  "ActivityDeliveryPlanResult",
  {
    types: [PlanRef, FailureRef],
    resolveType: (value) => (isFailure(value) ? FailureRef : PlanRef),
  },
);
const CancelActivityDeliveryPlanResult = builder.unionType(
  "CancelActivityDeliveryPlanResult",
  {
    types: [PlanRef, FailureRef],
    resolveType: (value) => (isFailure(value) ? FailureRef : PlanRef),
  },
);
const SendActivityResult = builder.unionType("SendActivityResult", {
  types: [DispatchRef, FailureRef],
  resolveType: (value) => (isFailure(value) ? FailureRef : DispatchRef),
});

const invalidRequest = (message: string): DeliveryPlanError => ({
  code: "invalid_request",
  message,
});

/**
 * Decodes the Relay ID of a node of one of the given types.
 * @returns The UUID, or null for a malformed ID or one of another type.
 */
function decodeUuid(id: string, ...typenames: readonly string[]): Uuid | null {
  try {
    const decoded = decodeGlobalID(id);
    return typenames.includes(decoded.typename) && validateUuid(decoded.id)
      ? decoded.id
      : null;
  } catch {
    return null;
  }
}

/** @returns The UUIDs, or null when any ID is not of the type. */
function decodeUuids(ids: readonly string[], typename: string): Uuid[] | null {
  const decoded = ids.map((id) => decodeUuid(id, typename));
  return decoded.every((id) => id != null) ? decoded : null;
}

function principalOf(ctx: UserContext): { readonly accountId: Uuid } {
  if (ctx.account == null) {
    throw new Error("You must be authenticated to send activities.");
  }
  return { accountId: ctx.account.id };
}

const environmentOf = (ctx: UserContext): DeliveryPlanEnvironment => ({
  db: ctx.db,
  federation: ctx.federation,
  rootOrigin: ctx.rootOrigin,
});

/**
 * Tells whether the viewer may read a plan, as the plan's node does, so that
 * sending or cancelling a plan the viewer may not read fails as for a plan
 * that does not exist.
 * @returns The options of sending and cancelling plans.
 */
const planAccessOf = (ctx: UserContext): PlanAccessOptions => ({
  readablePlan: async ({ id }) =>
    (await ctx.db.query.deliveryPlans.findFirst({
      columns: { id: true },
      where: { id, RAW: (table) => viewableSender(ctx, table.actorId) },
    })) != null,
});

/**
 * Finds the override targets that may not be delivery targets: resources the
 * viewer may not read, and collections outside the scope of the resource
 * lists of the sender's instance, which is where a client selects them.
 * Actors have no such list, so a stored actor the viewer may read is
 * available.
 * @returns The IDs that may not be targets.
 */
const unavailableTargets = async (
  ctx: UserContext,
  instanceId: Uuid,
  ids: readonly Uuid[],
): Promise<ReadonlySet<Uuid>> =>
  new Set([
    ...(await unreadableResources(ctx, ids)),
    ...(await collectionsOutsideInstance(ctx, instanceId, ids)),
  ]);

// The union resolvers read rows without the selections of their node types,
// which their access checks need.  The rows were just written or read, and
// nothing deletes them.
async function planNode(ctx: UserContext, id: Uuid) {
  const plan = await ctx.db.query.deliveryPlans.findFirst({
    where: { id },
    with: { actor: SENDER_SELECT },
  });
  if (plan == null) throw new Error(`Missing delivery plan ${id}.`);
  return plan;
}

async function dispatchNode(ctx: UserContext, id: Uuid) {
  const dispatch = await ctx.db.query.activityDispatches.findFirst({
    where: { id },
    with: { plan: { columns: {}, with: { actor: SENDER_SELECT } } },
  });
  if (dispatch == null) throw new Error(`Missing activity dispatch ${id}.`);
  return dispatch;
}

const DestinationOverrideInput = builder.inputType(
  "DeliveryDestinationOverrideInput",
  {
    description:
      "Destinations to use instead of the addressing, for one plan only.  " +
      "The document does not change.",
    fields: (t) => ({
      actorIds: t.idList({ required: true, defaultValue: [] }),
      includeFollowers: t.boolean({ required: true, defaultValue: false }),
      collectionIds: t.idList({ required: true, defaultValue: [] }),
    }),
  },
);

const PlanInput = builder.inputType("PlanActivityDeliveryInput", {
  fields: (t) => ({
    activityId: t.id({
      required: true,
      description:
        "The `Resource` or `Activity` to deliver.  Its `actor` is the sender.",
    }),
    destinationOverride: t.field({ type: DestinationOverrideInput }),
  }),
});

const SendInput = builder.inputType("SendActivityInput", {
  fields: (t) => ({
    planId: t.id({ required: true }),
    idempotencyKey: t.field({
      type: "UUID",
      required: true,
      description:
        "Chosen by the client; send the same one again to retry safely.",
    }),
    proceedWithResolvedSubset: t.boolean({
      required: true,
      defaultValue: false,
      description: "Send although the plan has unresolved targets.",
    }),
  }),
});

const CancelInput = builder.inputType("CancelActivityDeliveryPlanInput", {
  fields: (t) => ({ planId: t.id({ required: true }) }),
});

builder.mutationFields((t) => ({
  planActivityDelivery: t.field({
    type: ActivityDeliveryPlanResult,
    description:
      "Resolves who a saved activity would be delivered to, fetching remote " +
      "actors and collections.  Sends nothing.  Supersedes the activity's " +
      "pending plan, unless the viewer may no longer send as the actor " +
      "when it is stored.  A cancelled request does not stop planning; " +
      "only the server shutting down does, before the plan is stored.",
    authScopes: { authenticated: true },
    args: { input: t.arg({ type: PlanInput, required: true }) },
    resolve: async (_, { input }, ctx) => {
      const activityId = decodeUuid(input.activityId, ...ACTIVITY_TYPENAMES);
      if (activityId == null) {
        return invalidRequest("activityId is not the ID of an activity.");
      }
      const override = input.destinationOverride;
      const actorIds =
        override == null
          ? []
          : decodeUuids(override.actorIds.map(String), ACTOR_TYPENAME);
      const collectionIds =
        override == null
          ? []
          : decodeUuids(
              override.collectionIds.map(String),
              COLLECTION_TYPENAME,
            );
      if (actorIds == null || collectionIds == null) {
        return invalidRequest(
          "destinationOverride names something other than actors and " +
            "collections.",
        );
      }
      const outcome = await planDelivery(
        environmentOf(ctx),
        principalOf(ctx),
        {
          activityId,
          override:
            override == null
              ? null
              : {
                  actorIds,
                  collectionIds,
                  includeFollowers: override.includeFollowers,
                },
        },
        {
          unavailableTargets: (ids, sender) =>
            unavailableTargets(ctx, sender.instanceId, ids),
          unreadableRevisions: (ids) => unreadableRevisions(ctx, ids),
          signal: ctx.shutdownSignal,
        },
      );
      return outcome.ok ? await planNode(ctx, outcome.plan.id) : outcome.error;
    },
  }),
  sendActivity: t.field({
    type: SendActivityResult,
    description:
      "Adds the activity of a pending plan to the sender's outbox and " +
      "delivers it to the plan's destinations.  An activity is sent once.  " +
      "A retry with the same `idempotencyKey` returns the dispatch and " +
      "hands nothing over; the server tries to hand over what the first " +
      "request did not when it next starts, and logs a hand-over that " +
      "fails then, leaving it for the start after.",
    authScopes: { authenticated: true },
    args: { input: t.arg({ type: SendInput, required: true }) },
    resolve: async (_, { input }, ctx) => {
      const planId = decodeUuid(input.planId, PLAN_TYPENAME);
      if (planId == null) {
        return invalidRequest(`planId is not the ID of an ${PLAN_TYPENAME}.`);
      }
      const env = environmentOf(ctx);
      const outcome = await confirmDeliveryPlan(
        env,
        principalOf(ctx),
        {
          planId,
          idempotencyKey: input.idempotencyKey,
          proceedWithResolvedSubset: input.proceedWithResolvedSubset,
        },
        planAccessOf(ctx),
      );
      if (!outcome.ok) return outcome.error;
      if (outcome.reserved) {
        try {
          await deliverDispatch(env, outcome.dispatch.id);
        } catch (error) {
          // The reservation is committed; startup recovery tries to hand
          // over what was not.
          logger.error("Failed to deliver dispatch {dispatchId}: {error}", {
            dispatchId: outcome.dispatch.id,
            error,
          });
        }
      }
      return await dispatchNode(ctx, outcome.dispatch.id);
    },
  }),
  cancelActivityDeliveryPlan: t.field({
    type: CancelActivityDeliveryPlanResult,
    description: "Cancels a pending plan.",
    authScopes: { authenticated: true },
    args: { input: t.arg({ type: CancelInput, required: true }) },
    resolve: async (_, { input }, ctx) => {
      const planId = decodeUuid(input.planId, PLAN_TYPENAME);
      if (planId == null) {
        return invalidRequest(`planId is not the ID of an ${PLAN_TYPENAME}.`);
      }
      const outcome = await cancelDeliveryPlan(
        environmentOf(ctx),
        principalOf(ctx),
        planId,
        planAccessOf(ctx),
      );
      return outcome.ok ? await planNode(ctx, outcome.plan.id) : outcome.error;
    },
  }),
}));

builder.drizzleObjectField("resources", "deliveryPlans", (t) =>
  t.relatedConnection(
    "deliveryPlans",
    {
      description:
        "The plans of delivering this activity, newest first.  Empty unless " +
        "the viewer is a member of the sending actor's instance or an " +
        "administrator.",
      query: (_, ctx) => ({
        where: { RAW: (table) => viewableSender(ctx, table.actorId) },
        orderBy: { created: "desc", id: "desc" },
      }),
    },
    { name: "ActivityDeliveryPlanConnection" },
    { name: "ActivityDeliveryPlanEdge" },
  ),
);

builder.drizzleObjectField("resources", "dispatch", (t) =>
  t.relation("dispatch", {
    nullable: true,
    description:
      "The reservation to deliver this activity.  Null when it was never " +
      "sent, or the viewer may not read it.",
    query: (_, ctx) => ({
      where: { RAW: (table) => viewableDispatch(ctx, table.planId) },
    }),
  }),
);
