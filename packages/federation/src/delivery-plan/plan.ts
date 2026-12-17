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

import { exceedsParameterLimit } from "@drfed/models/db";
import {
  type NewDeliveryPlanEntry,
  closeDeliveryPlan,
  findDeliveryPlan,
  findDispatchByActivity,
  insertDeliveryPlan,
} from "@drfed/models/delivery-plan";
import { loadCurrentResourceRevision } from "@drfed/models/resource-revision";
import { type Uuid, areUuidsEqual, validateUuid } from "@drfed/models/uuid";
import { Activity } from "@fedify/vocab";
import { getLogger } from "@logtape/logtape";

import { type WritingActor, findWritingActor } from "../local-write/actor.ts";
import {
  type JsonObject,
  type WritePrincipal,
  isLocalWriteError,
} from "../local-write/types.ts";
import { parseVocab, publicDocument } from "../serving/document.ts";
import { groupDestinations, mergeUnresolved } from "./destinations.ts";
import {
  actorError,
  authorError,
  isDeadlock,
  planError,
  statusError,
  violates,
} from "./errors.ts";
import { withExtensionProperties } from "./extensions.ts";
import { resolveTargets } from "./resolve.ts";
import {
  documentAudience,
  documentTargets,
  overrideTargets,
} from "./targets.ts";
import type {
  DeliveryPlanEnvironment,
  DeliveryPlanError,
  PlanAccessOptions,
  PlanOptions,
  PlanOutcome,
  PlanRequest,
} from "./types.ts";

const logger = getLogger(["drfed", "federation", "delivery-plan"]);

const failed = (error: DeliveryPlanError): PlanOutcome => ({
  ok: false,
  error,
});

/**
 * Builds the activity a revision's document is sent as: the document without
 * its blind recipients, carrying its extension properties.  See
 * {@link withExtensionProperties} for what is still left out.
 * @returns The activity, or null when it cannot be sent.
 */
export async function toSendableActivity(
  env: DeliveryPlanEnvironment,
  origin: URL,
  document: unknown,
): Promise<Activity | null> {
  const served = publicDocument(document as JsonObject);
  if (served == null) return null;
  try {
    const ctx = env.federation.createContext(origin, undefined);
    const activity = await parseVocab(ctx, served);
    return activity instanceof Activity &&
      activity.id != null &&
      activity.actorId != null
      ? await withExtensionProperties(activity, served)
      : null;
  } catch (error) {
    // Nothing is dereferenced here, so whatever fails is about the document.
    logger.debug("Could not read an activity to send: {error}", { error });
    return null;
  }
}

type Override = NonNullable<PlanRequest["override"]>;

interface OverrideTargets {
  readonly iris: readonly string[];
  readonly includeFollowers: boolean;
}

/**
 * Spells a UUID in lowercase, as the database gives it, and leaves anything
 * else as it is, for validation to refuse.
 * @param id The UUID.
 * @returns The UUID in lowercase, or the value as it is.
 */
const lowercaseUuid = (id: Uuid): Uuid =>
  validateUuid(id) ? (id.toLowerCase() as Uuid) : id;

/**
 * Spells an override's IDs in lowercase once, so that deduplicating them,
 * looking up their kinds, asking which are unavailable, and storing them all
 * see one spelling of each.
 * @param override The override as requested.
 * @returns The override with lowercase IDs.
 */
const lowercaseOverride = (override: Override): Override => ({
  ...override,
  actorIds: override.actorIds.map(lowercaseUuid),
  collectionIds: override.collectionIds.map(lowercaseUuid),
});

/**
 * Looks up the resources of an override's IDs and asks which of them are
 * unavailable.  Each query takes every ID as a parameter of its own.
 * @returns The resources, and the lowercase IDs that are unavailable.
 */
async function findOverrideTargets(
  env: DeliveryPlanEnvironment,
  sender: WritingActor,
  ids: readonly Uuid[],
  options: PlanOptions,
) {
  const rows =
    ids.length === 0
      ? []
      : await env.db.query.resources.findMany({
          where: { id: { in: [...ids] } },
        });
  const unavailable = new Set(
    [...((await options.unavailableTargets?.(ids, sender)) ?? [])].map(
      lowercaseUuid,
    ),
  );
  return { rows, unavailable };
}

/**
 * Reads what an override names, refusing an actor ID of anything but an
 * actor, a collection ID of anything but a collection, and what is not
 * available to the principal and the sender's instance.  An ID in both lists
 * is therefore refused.  The override's IDs must be in lowercase, as
 * {@link lowercaseOverride} spells them.
 * @returns The IRIs, or why the override was refused: a target is
 *          unavailable, or the override names more targets than the
 *          database driver can look up at once.
 */
async function readOverride(
  env: DeliveryPlanEnvironment,
  sender: WritingActor,
  override: Override,
  options: PlanOptions,
): Promise<OverrideTargets | DeliveryPlanError> {
  const expected = [
    ...override.actorIds.map((id) => [id, "actor"] as const),
    ...override.collectionIds.map((id) => [id, "collection"] as const),
  ];
  const ids = [...new Set(expected.map(([id]) => id))];
  if (!ids.every((id) => validateUuid(id))) {
    return planError("override_target_unavailable");
  }
  const found = await findOverrideTargets(env, sender, ids, options).catch(
    (error: unknown) => {
      // The driver refuses the query before it has any effect, and the
      // connection stays usable for the failure to be returned.
      if (!exceedsParameterLimit(error)) throw error;
      logger.debug(
        "The {count} override targets exceed the database driver's " +
          "parameter limit: {error}",
        { count: ids.length, error },
      );
      return null;
    },
  );
  if (found == null) return planError("parameter_limit_exceeded");
  const { rows, unavailable } = found;
  const kinds = new Map(
    rows.map(({ id, kind }) => [lowercaseUuid(id), kind] as const),
  );
  if (
    expected.some(([id, kind]) => kinds.get(id) !== kind || unavailable.has(id))
  ) {
    return planError("override_target_unavailable");
  }
  return {
    iris: rows.map(({ iri }) => iri),
    includeFollowers: override.includeFollowers,
  };
}

/**
 * Finds the IRI of an actor's followers collection.
 * @param db The database.
 * @param actorId The actor.
 * @returns The IRI, or null when the actor has none.
 */
async function findFollowersIri(
  db: DeliveryPlanEnvironment["db"],
  actorId: Uuid,
): Promise<string | null> {
  const followers = await db.query.actorCollectionReferences.findFirst({
    where: { actorId, role: "followers" },
    with: { collection: { with: { resource: true } } },
  });
  return followers?.collection?.resource?.iri ?? null;
}

/**
 * Reads the head revision a stored activity would be planned from.
 * @returns The head, or null when no activity has the ID, it has no snapshot,
 *          or the principal may not read it.
 */
const readPlannableHead = async (
  db: DeliveryPlanEnvironment["db"],
  activityId: Uuid,
  options: PlanOptions,
) => {
  if (!validateUuid(activityId)) return null;
  const resource = await db.query.resources.findFirst({
    where: { id: activityId, kind: "activity" },
  });
  const head =
    resource == null
      ? null
      : await loadCurrentResourceRevision(db, resource.id);
  if (head?.kind !== "snapshot") return null;
  // Checked before the document is read, so that no later failure tells of
  // an activity the principal may not read.
  const hidden = (await options.unreadableRevisions?.([head.id])) ?? [];
  return [...hidden].some((id) => areUuidsEqual(id, head.id)) ? null : head;
};

/**
 * Stores a resolved plan, unless the activity was sent meanwhile.  Inside the
 * transaction that stores it, the principal's permission to send as the
 * actor is checked again with its rows locked, since resolving may take long
 * enough for it to be revoked.  The signal is checked after that and again
 * once the activity's pending plan is locked, since it may abort while either
 * waits for its locks.
 * @param env The environment.
 * @param principal Who plans it.
 * @param entry The plan and everything under it.
 * @param signal The signal that stops planning.
 * @returns The stored plan, or why none was stored.
 */
const storePlan = async (
  env: DeliveryPlanEnvironment,
  principal: WritePrincipal,
  entry: NewDeliveryPlanEntry,
  signal: AbortSignal | undefined,
): Promise<PlanOutcome> => {
  try {
    const stored = await insertDeliveryPlan<DeliveryPlanError>(env.db, entry, {
      // Locks the actor and permission rows before the plan, as a confirm
      // does.
      authorize: async (tx) => {
        const sender = await findWritingActor(
          tx,
          env.rootOrigin,
          principal,
          entry.actorId,
          true,
        );
        return isLocalWriteError(sender) ? actorError(sender) : null;
      },
      signal,
    });
    if ("refused" in stored) return failed(stored.refused);
    // A plan of the activity may have been sent while this one was resolved.
    return "dispatch" in stored
      ? failed(planError("already_dispatched", stored.dispatch.id))
      : { ok: true, plan: stored.plan };
  } catch (error) {
    // Nothing was stored; an abort is told as such, whatever else failed.
    signal?.throwIfAborted();
    if (violates(error, "delivery_plans_pending_key") || isDeadlock(error)) {
      return failed(planError("concurrent_write"));
    }
    throw error;
  }
};

/**
 * Reads the activity and its actor, refuses what cannot be planned, and
 * resolves the targets, all before anything is locked.
 * @param env The environment.
 * @param principal Who plans it.
 * @param request The activity and the override, if any.
 * @param options What the principal may not read, and the signal that stops
 *                planning.
 * @returns The plan to store, or why none can be made.
 */
async function preparePlan(
  env: DeliveryPlanEnvironment,
  principal: WritePrincipal,
  request: PlanRequest,
  options: PlanOptions,
): Promise<
  | { readonly entry: NewDeliveryPlanEntry }
  | { readonly error: DeliveryPlanError }
> {
  const { db } = env;
  const requested =
    request.override == null ? null : lowercaseOverride(request.override);
  const head = await readPlannableHead(db, request.activityId, options);
  if (head == null) return { error: planError("activity_not_found") };
  const activity = await toSendableActivity(env, env.rootOrigin, head.document);
  if (activity == null) return { error: planError("unsendable_document") };
  const senderResource = await db.query.resources.findFirst({
    where: { iri: activity.actorId!.href, kind: "actor" },
    columns: { id: true },
  });
  const sender = await findWritingActor(
    db,
    env.rootOrigin,
    principal,
    senderResource?.id ?? ("" as Uuid),
    false,
  );
  if (isLocalWriteError(sender)) return { error: actorError(sender) };
  const dispatch = await findDispatchByActivity(db, request.activityId);
  if (dispatch != null) {
    return { error: planError("already_dispatched", dispatch.id) };
  }
  const override =
    requested == null
      ? null
      : await readOverride(env, sender, requested, options);
  if (override != null && "code" in override) return { error: override };
  const followersIri = await findFollowersIri(db, sender.id);
  const targets =
    override == null
      ? documentTargets(head.addressing, sender.iri)
      : overrideTargets(
          override.iris,
          override.includeFollowers ? followersIri : null,
          sender.iri,
        );
  const resolution = await resolveTargets(env, sender, targets, options);
  return {
    entry: {
      activityId: request.activityId,
      revisionId: head.id,
      actorId: sender.id,
      accountId: principal.accountId,
      override:
        requested == null
          ? null
          : {
              resourceIds: [...requested.actorIds, ...requested.collectionIds],
              includeFollowers: requested.includeFollowers,
            },
      destinations: groupDestinations(
        resolution.recipients,
        // The document is sent as it is, override or not.
        documentAudience(head.addressing, followersIri),
      ),
      collections: resolution.collections,
      unresolved: mergeUnresolved(resolution.unresolved),
    },
  };
}

/**
 * Plans who a saved activity would be delivered to, from its addressing or an
 * override, and stores the plan, superseding the activity's pending one.  It
 * adds nothing to an outbox and schedules no delivery.  An activity that was
 * sent, including while the plan was being resolved, is refused with
 * `already_dispatched`.  The principal's permission to send as the activity's
 * actor is checked before resolving and again in the transaction that stores
 * the plan, so that a permission revoked meanwhile stores nothing.  An
 * actor is delivered through its shared inbox only when the sent document
 * shows it, as `groupDestinations()` tells.
 * @param env The environment.
 * @param principal Who plans it.
 * @param request The activity and the override, if any.
 * @param options What the principal may not read, and the signal that stops
 *                planning.
 * @returns The stored plan, or why none was made.
 */
export async function planDelivery(
  env: DeliveryPlanEnvironment,
  principal: WritePrincipal,
  request: PlanRequest,
  options: PlanOptions = {},
): Promise<PlanOutcome> {
  const { signal } = options;
  signal?.throwIfAborted();
  const prepared = await preparePlan(env, principal, request, options);
  if ("error" in prepared) {
    // Nothing is locked yet, so an abort seen by now is told rather than the
    // refusal, as it is until the pending plan is held.
    signal?.throwIfAborted();
    return failed(prepared.error);
  }
  return storePlan(env, principal, prepared.entry, signal);
}

/**
 * Cancels a pending plan of the principal's.  The principal's permission to
 * send as the plan's actor is checked with its rows locked, in the
 * transaction that cancels the plan, so that a permission revoked meanwhile
 * cancels nothing.
 * @param env The environment.
 * @param principal Who cancels it.
 * @param planId The plan.
 * @param options Whether the principal may read the plan, for when the
 *                principal did not make it.
 * @returns The canceled plan, or why it was not canceled.
 */
export async function cancelDeliveryPlan(
  env: DeliveryPlanEnvironment,
  principal: WritePrincipal,
  planId: Uuid,
  options: PlanAccessOptions = {},
): Promise<PlanOutcome> {
  const { db } = env;
  const plan = validateUuid(planId) ? await findDeliveryPlan(db, planId) : null;
  if (plan == null) return failed(planError("plan_not_found"));
  const refused = await authorError(plan, principal, options);
  if (refused != null) return failed(refused);
  try {
    return await db.transaction(async (tx): Promise<PlanOutcome> => {
      // Locks the actor and permission rows before the plan, in the order a
      // confirm takes them, and refuses before telling the plan's status.
      const sender = await findWritingActor(
        tx,
        env.rootOrigin,
        principal,
        plan.actorId,
        true,
      );
      if (isLocalWriteError(sender)) return failed(actorError(sender));
      const canceled = await closeDeliveryPlan(tx, plan.id, "canceled");
      const current = (await findDeliveryPlan(tx, plan.id))!;
      if (canceled) return { ok: true, plan: current };
      const dispatch =
        current.status === "started"
          ? await findDispatchByActivity(tx, current.activityId)
          : null;
      return failed(
        statusError(
          current.status as Exclude<typeof current.status, "pending">,
          dispatch?.id,
        ),
      );
    });
  } catch (error) {
    if (isDeadlock(error)) return failed(planError("concurrent_write"));
    throw error;
  }
}
