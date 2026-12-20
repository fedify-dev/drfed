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
  cancelDeliveryPlan,
  confirmDeliveryPlan,
  planDelivery,
} from "@drfed/federation/delivery-plan";
import { PUBLIC_IRI } from "@drfed/models/resource";
import type { DeliveryPlan } from "@drfed/models/schema";
import { uuidV7 } from "@drfed/models/uuid";

import {
  CAROL_FOLLOWERS_IRI,
  type CaseContext,
  type CaseRun,
  type SeedCase,
  carolNote,
  labelled,
} from "../case.mts";
import {
  recordCollectionPlan,
  recordPlannedDelivery,
} from "../writers/deliveries.mts";
import { ACTIVITY } from "../writers/local.mts";

// Fedify refuses to fetch a private address, so a plan leaves it unresolved
// without a request.
const UNREACHABLE = "http://127.0.0.1:1/actor";
const LIKED = carolNote("liked");
// Carol's followers declare three items but list two: Bob and the sender.
const DECLARED_FOLLOWERS = 3;

/**
 * Saves a `Like` of workspace A, which nothing delivers by itself.
 * @returns The saved activity.
 */
const saveLike = ({ writer }: CaseContext, to: readonly string[]) =>
  writer.save(
    { type: "Like", object: LIKED, to: [PUBLIC_IRI, ...to] },
    ACTIVITY,
  );

/**
 * Plans the delivery of an activity as the member of workspace A.
 * @returns The plan.
 */
async function plan(
  { env, alice }: CaseContext,
  activityId: Awaited<ReturnType<typeof saveLike>>["id"],
): Promise<DeliveryPlan> {
  const outcome = await planDelivery(
    env,
    { accountId: alice.member.accountId },
    { activityId },
  );
  if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
  return outcome.plan;
}

/** Sends a plan without handing it over, which no server here accepts. */
async function confirm(
  { env, alice }: CaseContext,
  { id }: DeliveryPlan,
): Promise<void> {
  const outcome = await confirmDeliveryPlan(
    env,
    { accountId: alice.member.accountId },
    {
      planId: id,
      idempotencyKey: uuidV7(),
      proceedWithResolvedSubset: true,
    },
  );
  if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
}

const pendingPlan: CaseRun = async (context) => {
  const like = await saveLike(context, [context.bob.actorIri, UNREACHABLE]);
  await plan(context, like.id);
  return [labelled("Like", like)];
};

const undercountedCollectionPlan: CaseRun = async (context) => {
  const like = await saveLike(context, [CAROL_FOLLOWERS_IRI]);
  await recordCollectionPlan(context, like.id, {
    iri: CAROL_FOLLOWERS_IRI,
    items: [context.bob, context.alice],
    declaredTotalItems: DECLARED_FOLLOWERS,
  });
  return [labelled("Like", like)];
};

const canceledPlan: CaseRun = async (context) => {
  const like = await saveLike(context, [context.bob.actorIri]);
  const { id } = await plan(context, like.id);
  const outcome = await cancelDeliveryPlan(
    context.env,
    { accountId: context.alice.member.accountId },
    id,
  );
  if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
  return [labelled("Like", like)];
};

const supersededPlan: CaseRun = async (context) => {
  const like = await saveLike(context, [context.bob.actorIri]);
  await plan(context, like.id);
  await plan(context, like.id);
  return [labelled("Like", like)];
};

// This state and those of `unqueuedDispatch` and `refusedDispatch` are what
// startup recovery exists to end: `mise run dev` hands them over as it starts,
// so a running server shows them handed over, and only the seed report shows
// them as seeded.
const reservedDispatch: CaseRun = async (context) => {
  const like = await saveLike(context, [context.bob.actorIri]);
  await confirm(context, await plan(context, like.id));
  return [labelled("Like", like)];
};

// What a server that stopped between recording a delivery and enqueuing its
// message leaves: a `queued` delivery the queue never had, which the counts
// show as reserved.
const unqueuedDispatch: CaseRun = async (context) => {
  const like = await saveLike(context, [context.bob.actorIri]);
  const planned = await plan(context, like.id);
  await confirm(context, planned);
  await recordPlannedDelivery(context, planned.id, like, {
    status: "queued",
    statusCode: null,
  });
  return [labelled("Like", like)];
};

const sentDispatch: CaseRun = async (context) => {
  const like = await saveLike(context, [context.bob.actorIri]);
  const planned = await plan(context, like.id);
  await confirm(context, planned);
  await recordPlannedDelivery(context, planned.id, like, {
    status: "sent",
    statusCode: 202,
  });
  return [labelled("Like", like)];
};

// A queue that refuses a message cannot be had here, so the delivery is
// recorded as a failed hand-over leaves it: failed, with no status code and
// no attempt.
const refusedDispatch: CaseRun = async (context) => {
  const like = await saveLike(context, [context.bob.actorIri]);
  const planned = await plan(context, like.id);
  await confirm(context, planned);
  await recordPlannedDelivery(context, planned.id, like, {
    status: "failed",
    statusCode: null,
    error: "The outbox queue is unavailable.",
  });
  return [labelled("Like", like)];
};

const emptyDispatch: CaseRun = async (context) => {
  const like = await saveLike(context, []);
  await confirm(context, await plan(context, like.id));
  return [labelled("Like", like)];
};

export const PLAN_CASES: readonly SeedCase[] = [
  {
    key: "plan-pending",
    title: "A delivery plan with an inbox and an unresolved target",
    run: pendingPlan,
  },
  {
    key: "plan-collection-declares-more",
    title:
      "A delivery plan through a collection that declared more items than " +
      "it listed",
    run: undercountedCollectionPlan,
  },
  {
    key: "plan-canceled",
    title: "A canceled delivery plan",
    run: canceledPlan,
  },
  {
    key: "plan-superseded",
    title: "A delivery plan superseded by a newer one",
    run: supersededPlan,
  },
  {
    key: "dispatch-reserved",
    title:
      "A dispatch reserved with no delivery recorded yet, until the server " +
      "starts and hands it over",
    run: reservedDispatch,
  },
  {
    key: "dispatch-recorded-not-enqueued",
    title:
      "A dispatch whose delivery was recorded but never enqueued, counted " +
      "as reserved until the server starts and hands it over",
    run: unqueuedDispatch,
  },
  {
    key: "dispatch-sent",
    title: "A dispatch whose destination accepted the delivery",
    run: sentDispatch,
  },
  {
    key: "dispatch-not-handed-over",
    title:
      "A dispatch whose delivery failed before it reached the queue, until " +
      "the server starts and hands it over again",
    run: refusedDispatch,
  },
  {
    key: "dispatch-without-destinations",
    title: "A dispatch of an activity that reaches no inbox",
    run: emptyDispatch,
  },
];
