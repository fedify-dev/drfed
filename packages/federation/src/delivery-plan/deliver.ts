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

// Destinations are handed over in batches, and dispatches recovered one at a
// time, to keep the database and remote servers from a burst.
// oxlint-disable no-await-in-loop
import { listRecoverableDestinations } from "@drfed/models/delivery-plan";
import { loadResourceRevision } from "@drfed/models/resource-revision";
import type { Uuid } from "@drfed/models/uuid";
import { getLogger } from "@logtape/logtape";

import {
  deliverToInbox,
  findActivityId,
} from "../activity-delivery/outbound.ts";
import { instanceUrl } from "../origin.ts";
import { toSendableActivity } from "./plan.ts";
import type { DeliveryPlanEnvironment } from "./types.ts";

const logger = getLogger(["drfed", "federation", "delivery-plan"]);

const MAXIMUM_CONCURRENT_HANDOVERS = 20;

/**
 * Hands the destinations of a dispatch to the delivery path, each on its own,
 * so that one failing destination does not hold back the others.
 * @param only The destinations to hand over; every one when omitted.
 */
async function deliverDestinations(
  env: DeliveryPlanEnvironment,
  dispatchId: Uuid,
  only?: ReadonlySet<Uuid>,
): Promise<void> {
  const { db } = env;
  const dispatch = await db.query.activityDispatches.findFirst({
    where: { id: dispatchId },
    with: {
      plan: {
        with: {
          actor: { with: { instance: true } },
          destinations: {
            orderBy: { inboxUrl: "asc" },
            with: { recipients: true },
          },
        },
      },
    },
  });
  if (dispatch?.plan?.actor?.instance == null) {
    throw new Error(`Dispatch ${dispatchId} does not exist.`);
  }
  const { plan } = dispatch;
  const destinations = plan.destinations.filter(
    ({ id }) => only?.has(id) !== false,
  );
  if (destinations.length === 0) return;
  const actor = plan.actor!;
  const origin = instanceUrl(env.rootOrigin, actor.instance!.host, "/");
  // The revision the plan showed, not the current one.
  const revision = await loadResourceRevision(db, plan.revisionId);
  const activity = await toSendableActivity(env, origin, revision?.document);
  if (activity?.id == null) {
    throw new Error(`Dispatch ${dispatchId} has a document it cannot send.`);
  }
  const activityId = await findActivityId(db, activity.id.href);
  const ctx = env.federation.createContext(origin, undefined);
  const sender = { identifier: actor.id, instanceId: actor.instanceId };
  const failures: unknown[] = [];
  for (
    let start = 0;
    start < destinations.length;
    start += MAXIMUM_CONCURRENT_HANDOVERS
  ) {
    const results = await Promise.allSettled(
      destinations
        .slice(start, start + MAXIMUM_CONCURRENT_HANDOVERS)
        // Async, so that a destination whose URLs do not parse fails alone.
        .map(
          async (destination) =>
            await deliverToInbox(
              db,
              ctx,
              sender,
              {
                inboxUrl: destination.inboxUrl,
                recipients: destination.recipients.map(({ actorIri }) => ({
                  id: new URL(actorIri),
                  inboxId: new URL(destination.inboxUrl),
                })),
                destinationId: destination.id,
              },
              activity,
              activityId,
            ),
        ),
    );
    for (const result of results) {
      if (result.status === "rejected") failures.push(result.reason);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      `${failures.length} destinations of dispatch ${dispatchId} failed.`,
    );
  }
}

/**
 * Hands every destination of a reserved dispatch to the delivery path.
 *
 * Call it once, for the reservation that `confirmDeliveryPlan()` answered
 * with `reserved: true`.  A destination whose delivery is still `queued` or
 * `failed` is handed over again under the same record, so that recovery can
 * reuse it; calls that overlap for one dispatch therefore enqueue the same
 * delivery more than once.  What a call leaves undone is tried again by
 * `recoverDispatches()` at the next start.
 * @throws {AggregateError} When any destination could not be handed over or,
 *                          without a message queue, delivered.
 */
export async function deliverDispatch(
  env: DeliveryPlanEnvironment,
  dispatchId: Uuid,
): Promise<void> {
  await deliverDestinations(env, dispatchId);
}

/**
 * Hands over again the destinations a stopped process left undone, reusing
 * their delivery records: those never handed over, and those whose latest
 * delivery is `queued` or `failed` with no message waiting in the queue.  A
 * failure is logged and the rest go on.
 *
 * Run it once at startup, before serving and before the outbox worker
 * starts, with one server per database: the worker removes a message before
 * it settles the delivery, and a message it holds would be taken for a lost
 * one and sent twice, as would one handed over by `deliverDispatch()` or by
 * another server meanwhile.  `waitingDeliveries` names the deliveries whose message
 * still waits in the outbox queue, as `listWaitingDeliveries()` reads them:
 * none for a queue that does not survive a restart.
 */
export async function recoverDispatches(
  env: DeliveryPlanEnvironment,
  options: { readonly waitingDeliveries: ReadonlySet<Uuid> },
): Promise<void> {
  const recoverable = await listRecoverableDestinations(env.db, options);
  const byDispatch = Map.groupBy(recoverable, ({ dispatchId }) => dispatchId);
  for (const [dispatchId, rows] of byDispatch) {
    try {
      await deliverDestinations(
        env,
        dispatchId,
        new Set(rows.map(({ destinationId }) => destinationId)),
      );
    } catch (error) {
      logger.error("Could not recover dispatch {dispatchId}: {error}", {
        dispatchId,
        error,
      });
    }
  }
}
