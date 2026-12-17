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

import type { Database } from "@drfed/models";
import {
  recordOutbound,
  settleOutbound,
} from "@drfed/models/activity-delivery";
import {
  findDestinationDelivery,
  lockDeliveryDestination,
  markDeliveryEnqueued,
} from "@drfed/models/delivery-plan";
import type { ActivityDelivery } from "@drfed/models/schema";
import type { Uuid } from "@drfed/models/uuid";
import type { Context, Federation } from "@fedify/fedify";
import {
  type Activity,
  PUBLIC_COLLECTION,
  type Recipient,
} from "@fedify/vocab";
import { getLogger } from "@logtape/logtape";

import { canonicalizeAuthority } from "../origin.ts";
import { describeActivity, remoteHost } from "./describe.ts";
import {
  type Delivery,
  type Settlement,
  deliveredStatus,
  failureOf,
  reportsSent,
  withDelivery,
} from "./queue.ts";
import { trackRequest } from "./tracking.ts";

const logger = getLogger(["drfed", "federation", "activity-delivery"]);

const queued = new WeakSet<Federation<unknown>>();

/**
 * The stored activity of an IRI, which a delivery of it is linked to.  Look
 * it up once per activity and pass it to every `deliverToInbox()` call.
 * @returns Its ID, or null when it is not stored or cannot be looked up.
 */
export async function findActivityId(
  db: Database,
  activityIri: string,
): Promise<Uuid | null> {
  try {
    const resource = await db.query.resources.findFirst({
      columns: { id: true },
      where: { iri: activityIri, kind: "activity" },
      // A delivery links to the typed row, which an activity saved only as
      // revisions does not have.
      with: { activity: { columns: { id: true } } },
    });
    return resource?.activity?.id ?? null;
  } catch (error) {
    logger.error("Could not look up the delivered activity: {error}", {
      error,
    });
    return null;
  }
}

/**
 * Note when a delivery was handed to the message queue, which a `queued`
 * status alone does not tell: the delivery is recorded before the hand-over.
 * The note only informs the delivery monitor, so a failure to write it leaves
 * the hand-over, which has already succeeded, standing.
 */
async function noteEnqueued(db: Database, deliveryId: Uuid): Promise<void> {
  try {
    await markDeliveryEnqueued(db, deliveryId);
  } catch (error) {
    logger.warn(
      "Could not note when delivery {deliveryId} was enqueued: {error}",
      { deliveryId, error },
    );
  }
}

/**
 * How a delivery Fedify returned from without sending or enqueuing settles:
 * no attempt was made, and none will be.
 */
const undelivered: Settlement = {
  status: "permanently_failed",
  attempted: false,
  statusCode: null,
  error: "Fedify made no delivery to the inbox.",
  responseBody: null,
};

/** Mark a federation as delivering through a message queue. */
export function markQueued(federation: Federation<unknown>): void {
  queued.add(federation);
}

/**
 * Group recipients by inbox, without the sender and Public.  Fedify delivers
 * only to a recipient that has both an ID and an inbox, so any other is left
 * out.
 * @returns The recipients of each inbox URL.
 */
export function groupRecipients(
  recipients: readonly Recipient[],
  senderIri: string | undefined,
): Map<string, Recipient[]> {
  const targets = new Map<string, Recipient[]>();
  for (const recipient of recipients) {
    const iri = recipient.id?.href;
    if (
      iri == null ||
      recipient.inboxId == null ||
      iri === senderIri ||
      iri === PUBLIC_COLLECTION.href
    ) {
      continue;
    }
    const url = recipient.inboxId.href;
    const group = targets.get(url) ?? [];
    if (group.some((member) => member.id?.href === iri)) continue;
    targets.set(url, [...group, recipient]);
  }
  return targets;
}

/** A local actor sending, with the instance its deliveries belong to. */
export interface LocalSender {
  readonly identifier: Uuid;
  readonly instanceId: Uuid;
}

/** One inbox to deliver an activity to. */
export interface InboxTarget {
  readonly inboxUrl: string;
  readonly recipients: readonly Recipient[];
  /** The planned destination this delivery carries out. */
  readonly destinationId?: Uuid;
}

type OutboundRecord = (db: Database) => Promise<ActivityDelivery | undefined>;

/**
 * Finds the pending delivery of a planned destination, or records one, so that
 * a handover repeated after a stopped process settles the same record.
 * @returns The delivery to run, or undefined when the destination has already
 *          reached an end.
 */
const claimDestination =
  (destinationId: Uuid, record: OutboundRecord): OutboundRecord =>
  async (db) =>
    await db.transaction(async (tx) => {
      await lockDeliveryDestination(tx, destinationId);
      const latest = await findDestinationDelivery(tx, destinationId);
      if (latest == null) return await record(tx);
      return latest.status === "queued" || latest.status === "failed"
        ? latest
        : undefined;
    });

/**
 * Deliver an activity, which carries no blind recipients, to one inbox through
 * the current federation, recording the delivery.
 *
 * With a planned destination, its record is the evidence the delivery rests
 * on: nothing is sent without one, and a destination whose delivery has ended
 * is left as it is.  Otherwise a failure to record does not stop the send.
 * @param activityId The stored activity the delivery is linked to, as
 *                   `findActivityId()` looked it up for the activity.
 */
export async function deliverToInbox(
  db: Database,
  ctx: Context<unknown>,
  sender: LocalSender,
  { inboxUrl, recipients, destinationId }: InboxTarget,
  activity: Activity,
  activityId: Uuid | null,
): Promise<void> {
  if (activity.id == null) {
    throw new TypeError("A delivered activity must have an ID.");
  }
  const activityIri = activity.id.href;
  const record = async () => {
    const payload = await activity.toJsonLd({
      format: "compact",
      contextLoader: ctx.contextLoader,
    });
    const description = await describeActivity(payload, {
      contextLoader: ctx.contextLoader,
    });
    const recipientIris = recipients.flatMap((recipient) =>
      recipient.id == null ? [] : [recipient.id.href],
    );
    const remoteActorIri =
      recipients.length === 1 ? (recipientIris[0] ?? null) : null;
    const entry = {
      ...description,
      instanceId: sender.instanceId,
      actorId: sender.identifier,
      activityIri,
      activityId,
      remoteActorIri,
      remoteHost: remoteHost(remoteActorIri, inboxUrl),
      inboxUrl,
      recipientIris,
      payload,
      planDestinationId: destinationId ?? null,
    };
    return async (target: Database) => await recordOutbound(target, entry);
  };
  let row: ActivityDelivery | undefined;
  if (destinationId == null) {
    try {
      row = await (await record())(db);
    } catch (error) {
      logger.error("Could not record outgoing activity: {error}", { error });
    }
  } else {
    row = await claimDestination(destinationId, await record())(db);
    if (row == null) return;
  }
  const settle = async (settlement: Settlement) => {
    if (row == null) return;
    try {
      await settleOutbound(db, {
        ...settlement,
        id: row.id,
        activityIri,
        inboxUrl,
      });
    } catch (error) {
      logger.error("Could not settle outgoing activity: {error}", { error });
    }
  };
  const send = () =>
    ctx.sendActivity(
      { identifier: sender.identifier },
      [...recipients],
      activity,
    );
  const delivery: Delivery | undefined =
    row == null ? undefined : { deliveryId: row.id, inboxUrl, enqueued: false };
  const { spans, responses } = await trackRequest(() =>
    delivery == null ? send() : withDelivery(delivery, send),
  ).catch(async (error: unknown) => {
    // With a message queue, Fedify only signs and enqueues here, so a failure
    // is a hand-over to the queue that failed, not an attempt at the inbox.
    // Whether a message was tagged does not tell: the tag precedes the
    // enqueue it may fail.
    await settle({
      ...failureOf(error),
      status: "failed",
      attempted: !queued.has(ctx.federation),
    });
    throw error;
  });
  // Fedify returns without sending to a recipient it leaves out: the sent
  // event tells a delivery made from none, and the enqueued message a
  // delivery pending from none.  A group is always one inbox, so Fedify never
  // fans it out through a queue.
  if (!queued.has(ctx.federation)) {
    await settle(
      reportsSent(spans, inboxUrl)
        ? {
            status: "sent",
            attempted: true,
            statusCode: deliveredStatus(responses, inboxUrl),
          }
        : undelivered,
    );
  } else if (delivery?.enqueued === false) {
    await settle(undelivered);
  } else if (delivery != null) {
    await noteEnqueued(db, delivery.deliveryId);
  }
}

/**
 * Deliver to explicit recipients through the current federation.
 * Each activity needs a unique IRI.  `bto` and `bcc` are removed before delivery.
 * A recipient without an ID or an inbox gets no delivery, and so no record.
 * With a message queue, `createFederation()` settles each attempt the worker
 * makes; without one, the one attempt settles here.
 * Local actor key dispatchers must be registered before using this entry point.
 */
export async function deliverActivity(
  db: Database,
  ctx: Context<unknown>,
  sender: { identifier: Uuid },
  recipients: Recipient | Recipient[],
  activity: Activity,
): Promise<void> {
  if (activity.id == null) {
    throw new TypeError("A delivered activity must have an ID.");
  }
  const actor = await db.query.actors.findFirst({
    where: {
      id: sender.identifier,
      localId: { isNotNull: true },
      instance: {
        host: canonicalizeAuthority(ctx.host),
        localId: { isNotNull: true },
      },
    },
  });
  if (actor == null) {
    throw new TypeError("Delivery requires a local sender on this instance.");
  }
  const delivered = activity.clone({ btos: [], bccs: [] });
  const targets = groupRecipients(
    Array.isArray(recipients) ? recipients : [recipients],
    activity.actorId?.href,
  );
  const activityId = await findActivityId(db, activity.id.href);
  // Resolve each destination independently: one failing inbox must not mark a
  // successful delivery as failed or leave it queued.
  const results = await Promise.allSettled(
    Array.from(targets, ([inboxUrl, group]) =>
      deliverToInbox(
        db,
        ctx,
        { identifier: actor.id, instanceId: actor.instanceId },
        { inboxUrl, recipients: group },
        delivered,
        activityId,
      ),
    ),
  );
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
}
