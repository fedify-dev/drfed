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
  closeDeliveryPlan,
  findDeliveryPlan,
  findDispatchByActivity,
  findDispatchByKey,
  hasUnresolvedTargets,
  insertActivityDispatch,
  lockDeliveryPlan,
} from "@drfed/models/delivery-plan";
import {
  addActorCollectionItem,
  lockActorCollection,
} from "@drfed/models/resource";
import { areUuidsEqual, validateUuid } from "@drfed/models/uuid";

import { findWritingActor } from "../local-write/actor.ts";
import {
  type WritePrincipal,
  isLocalWriteError,
} from "../local-write/types.ts";
import {
  actorError,
  authorError,
  isDeadlock,
  planError,
  statusError,
  violates,
} from "./errors.ts";
import type {
  ConfirmRequest,
  DeliveryPlanEnvironment,
  DeliveryPlanError,
  DispatchOutcome,
  PlanAccessOptions,
} from "./types.ts";

const failed = (error: DeliveryPlanError): DispatchOutcome => ({
  ok: false,
  error,
});

/**
 * Finds the dispatch an earlier request with the same key reserved, and
 * returns it only while the principal may still send as the plan's actor, as
 * the earlier request needed.  A principal whose permission is gone gets the
 * refusal, as a new request would, rather than a dispatch that the principal
 * may no longer read.
 * @returns Its outcome, or null when the key is unused.
 */
async function findEarlier(
  env: DeliveryPlanEnvironment,
  principal: WritePrincipal,
  request: ConfirmRequest,
): Promise<DispatchOutcome | null> {
  const { db } = env;
  const dispatch = await findDispatchByKey(
    db,
    principal.accountId,
    request.idempotencyKey,
  );
  if (dispatch == null) return null;
  if (
    !validateUuid(request.planId) ||
    !areUuidsEqual(dispatch.planId, request.planId)
  ) {
    return failed(planError("idempotency_key_reused"));
  }
  // Nothing deletes a plan, so the dispatch's plan is there.
  const plan = (await findDeliveryPlan(db, dispatch.planId))!;
  const sender = await findWritingActor(
    db,
    env.rootOrigin,
    principal,
    plan.actorId,
    false,
  );
  return isLocalWriteError(sender)
    ? failed(actorError(sender))
    : { ok: true, dispatch, reserved: false };
}

/**
 * Confirms a pending plan of the principal's, adding the activity to the
 * outbox and reserving its dispatch in one transaction.  It makes no network
 * request and hands nothing to the queue; call `deliverDispatch()` for that.
 * The principal's permission to send as the plan's actor is checked before
 * anything about the plan's status is told, and for a repeated request too.
 * @param env The environment.
 * @param principal Who sends it.
 * @param request The plan, the idempotency key, and whether unresolved
 *                targets may be left out.
 * @param options Whether the principal may read the plan, for when the
 *                principal did not make it.
 * @returns The dispatch, or why nothing was reserved.
 */
export async function confirmDeliveryPlan(
  env: DeliveryPlanEnvironment,
  principal: WritePrincipal,
  request: ConfirmRequest,
  options: PlanAccessOptions = {},
): Promise<DispatchOutcome> {
  const { db } = env;
  if (!validateUuid(request.idempotencyKey)) {
    return failed(planError("invalid_request"));
  }
  const earlier = await findEarlier(env, principal, request);
  if (earlier != null) return earlier;
  const plan = validateUuid(request.planId)
    ? await findDeliveryPlan(db, request.planId)
    : null;
  if (plan == null) return failed(planError("plan_not_found"));
  const refused = await authorError(plan, principal, options);
  if (refused != null) return failed(refused);
  try {
    return await db.transaction(async (tx): Promise<DispatchOutcome> => {
      // Locks the actor and permission rows before the plan, in the order
      // local writes take them, and refuses before telling the plan's status.
      const sender = await findWritingActor(
        tx,
        env.rootOrigin,
        principal,
        plan.actorId,
        true,
      );
      if (isLocalWriteError(sender)) return failed(actorError(sender));
      const { status } = (await lockDeliveryPlan(tx, plan.id))!;
      if (status !== "pending") {
        const dispatch =
          status === "started"
            ? await findDispatchByActivity(tx, plan.activityId)
            : null;
        return dispatch != null &&
          areUuidsEqual(dispatch.accountId, principal.accountId) &&
          areUuidsEqual(dispatch.idempotencyKey, request.idempotencyKey)
          ? { ok: true, dispatch, reserved: false }
          : failed(statusError(status, dispatch?.id));
      }
      if (
        !request.proceedWithResolvedSubset &&
        (await hasUnresolvedTargets(tx, plan.id))
      ) {
        return failed(planError("unresolved_targets"));
      }
      const sent = await findDispatchByActivity(tx, plan.activityId);
      if (sent != null) {
        return failed(planError("already_dispatched", sent.id));
      }
      await lockActorCollection(tx, sender.id, "outbox");
      await addActorCollectionItem(tx, sender.id, "outbox", plan.activityId);
      const dispatch = await insertActivityDispatch(tx, {
        planId: plan.id,
        activityId: plan.activityId,
        accountId: principal.accountId,
        idempotencyKey: request.idempotencyKey,
        proceededWithResolvedSubset: request.proceedWithResolvedSubset,
      });
      if (!(await closeDeliveryPlan(tx, plan.id, "started"))) {
        throw new Error("A locked pending plan changed its status.");
      }
      return { ok: true, dispatch, reserved: true };
    });
  } catch (error) {
    if (violates(error, "activity_dispatches_idempotency_key")) {
      const concurrent = await findEarlier(env, principal, request);
      if (concurrent != null) return concurrent;
    }
    if (violates(error, "activity_dispatches_activity_id_key")) {
      const sent = await findDispatchByActivity(db, plan.activityId);
      return failed(planError("already_dispatched", sent?.id));
    }
    if (isDeadlock(error)) return failed(planError("concurrent_write"));
    throw error;
  }
}
