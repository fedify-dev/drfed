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

// Batches are inserted one after another in one transaction.
// oxlint-disable no-await-in-loop
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";

import type { Database, Transaction } from "./db.ts";
import {
  type ActivityDelivery,
  type ActivityDispatch,
  type DeliveryPlan,
  type DeliveryPlanStatus,
  type UnresolvedTargetReason,
  activityDeliveries,
  activityDispatches,
  actors,
  deliveryPlanCollections,
  deliveryPlanDestinations,
  deliveryPlanOverrides,
  deliveryPlanRecipientCollections,
  deliveryPlanRecipients,
  deliveryPlanUnresolvedTargets,
  deliveryPlans,
} from "./schema.ts";
import { storableText } from "./text.ts";
import { type Uuid, uuidV7 } from "./uuid.ts";

/** How many rows one statement inserts at most. */
const MAXIMUM_INSERT_BATCH = 500;

export interface NewPlanRecipient {
  readonly actorIri: string;
  readonly addressedDirectly: boolean;
  readonly viaSharedInbox: boolean;
  /** The named collections it was reached through. */
  readonly collectionIris: readonly string[];
}

export interface NewPlanDestination {
  readonly inboxUrl: string;
  readonly recipients: readonly NewPlanRecipient[];
}

/** A named collection a plan traversed to its end, empty or not. */
export interface NewPlanCollection {
  readonly collectionIri: string;
  readonly recipientCount: number;
  /**
   * The number of distinct item IRIs read from the collection's own `items`
   * and pages, before the sender and the Public collection are dropped and
   * before nested collections are expanded.  Items that failed to resolve
   * still count.  For a local collection, the number of stored items read.
   */
  readonly itemCount: number;
  /**
   * The `totalItems` the collection document declared.  Null when it declared
   * none or declared a value that is not a count from 0 to 2147483647, for a
   * local collection, and for a `CollectionPage`.  It can differ from
   * `itemCount` in either direction.
   */
  readonly declaredTotalItems: number | null;
}

export interface NewUnresolvedTarget {
  readonly iri: string;
  readonly reason: UnresolvedTargetReason;
  readonly addressedDirectly: boolean;
  readonly viaCollectionIris: readonly string[];
  readonly statusCode?: number | null;
  readonly error?: string | null;
}

export interface NewDeliveryPlanEntry {
  readonly activityId: Uuid;
  readonly revisionId: Uuid;
  readonly actorId: Uuid;
  readonly accountId: Uuid;
  /** The override as requested, or null for document addressing. */
  readonly override: {
    readonly resourceIds: readonly Uuid[];
    readonly includeFollowers: boolean;
  } | null;
  readonly destinations: readonly NewPlanDestination[];
  readonly collections: readonly NewPlanCollection[];
  readonly unresolved: readonly NewUnresolvedTarget[];
}

const batches = <T>(rows: readonly T[]): T[][] =>
  Array.from(
    { length: Math.ceil(rows.length / MAXIMUM_INSERT_BATCH) },
    (_, index) =>
      rows.slice(
        index * MAXIMUM_INSERT_BATCH,
        (index + 1) * MAXIMUM_INSERT_BATCH,
      ),
  );

// PostgreSQL's text holds no U+0000, which a network error may quote.
const text = (value: string | null | undefined): string | null =>
  value == null
    ? null
    : storableText(value)
      ? value
      : value.toWellFormed().replaceAll("\0", "�");

async function insertChildren(
  tx: Transaction,
  planId: Uuid,
  entry: NewDeliveryPlanEntry,
): Promise<void> {
  const overrides = [...new Set(entry.override?.resourceIds ?? [])].map(
    (resourceId) => ({ planId, resourceId }),
  );
  const destinations = entry.destinations.map((destination) => ({
    ...destination,
    id: uuidV7(),
  }));
  const recipients = destinations.flatMap((destination) =>
    destination.recipients.map((recipient) => ({
      ...recipient,
      planId,
      destinationId: destination.id,
    })),
  );
  const recipientCollections = recipients.flatMap(
    ({ destinationId, actorIri, collectionIris }) =>
      collectionIris.map((collectionIri) => ({
        destinationId,
        actorIri,
        collectionIri,
      })),
  );
  for (const rows of batches(overrides)) {
    await tx.insert(deliveryPlanOverrides).values(rows);
  }
  for (const rows of batches(destinations)) {
    await tx
      .insert(deliveryPlanDestinations)
      .values(rows.map(({ id, inboxUrl }) => ({ id, planId, inboxUrl })));
  }
  for (const rows of batches(recipients)) {
    await tx
      .insert(deliveryPlanRecipients)
      .values(rows.map(({ collectionIris: _, ...row }) => row));
  }
  for (const rows of batches(recipientCollections)) {
    await tx.insert(deliveryPlanRecipientCollections).values(rows);
  }
  for (const rows of batches(entry.collections)) {
    await tx
      .insert(deliveryPlanCollections)
      .values(rows.map((row) => ({ ...row, planId })));
  }
  for (const rows of batches(entry.unresolved)) {
    await tx.insert(deliveryPlanUnresolvedTargets).values(
      rows.map((row) => ({
        ...row,
        planId,
        viaCollectionIris: [...row.viaCollectionIris],
        error: text(row.error),
      })),
    );
  }
}

/** How {@link insertDeliveryPlan} checks a plan inside its transaction. */
export interface InsertDeliveryPlanOptions<Refusal> {
  /**
   * Decides whether the plan may still be stored, inside the transaction
   * and before it locks anything else, so that the rows it locks, such as
   * the sending actor and the principal's permission, come before the plan
   * row, in the order a confirmation locks them.  A refusal it returns
   * stores nothing.
   */
  readonly authorize?: (tx: Transaction) => Promise<Refusal | null>;
  /**
   * Checked once `authorize` has run, so that an aborted call is not told a
   * refusal, and again once the activity's pending plan is locked, before
   * anything is written: an abort rolls the transaction back, and the
   * returned promise rejects with the signal's reason.
   */
  readonly signal?: AbortSignal | undefined;
}

/**
 * Stores a plan with everything under it, superseding the activity's pending
 * plan, whoever made that one, unless the activity was sent.  It first runs
 * `authorize` and checks `signal`, then locks the sending actor
 * `FOR KEY SHARE` and the activity's pending plan `FOR UPDATE`, in the order
 * confirming a plan locks them, checks `signal` again, and then looks for
 * the activity's dispatch, so that a plan confirmed while this one was being
 * made is seen rather than superseded.
 * @param db The database.
 * @param entry The plan and everything under it.
 * @param options The checks inside the transaction.
 * @returns The stored plan; the activity's dispatch when it was sent; or the
 *          refusal of `authorize`.  Nothing is written unless a plan is
 *          returned.
 * @throws {Error} When another pending plan of the activity is committed
 *                 meanwhile, or the signal's reason when it aborted.
 */
export async function insertDeliveryPlan<Refusal = never>(
  db: Database,
  entry: NewDeliveryPlanEntry,
  options: InsertDeliveryPlanOptions<Refusal> = {},
): Promise<
  | { readonly plan: DeliveryPlan }
  | { readonly dispatch: ActivityDispatch }
  | { readonly refused: Refusal }
> {
  const { authorize, signal } = options;
  return await db.transaction(async (tx) => {
    const refused = (await authorize?.(tx)) ?? null;
    // The signal may abort while `authorize` waits for its locks.
    signal?.throwIfAborted();
    if (refused != null) return { refused };
    // Inserting the plan takes this lock for its foreign key anyway; taking
    // it first keeps the order of a confirm, which locks the actor row
    // `FOR UPDATE` before the plan.
    await tx
      .select({ id: actors.id })
      .from(actors)
      .where(eq(actors.id, entry.actorId))
      .for("key share");
    await tx
      .select({ id: deliveryPlans.id })
      .from(deliveryPlans)
      .where(
        and(
          eq(deliveryPlans.activityId, entry.activityId),
          eq(deliveryPlans.status, "pending"),
        ),
      )
      .for("update");
    // The signal may abort while this waits for the locks above.
    signal?.throwIfAborted();
    const dispatch = await findDispatchByActivity(tx, entry.activityId);
    if (dispatch != null) return { dispatch };
    await tx
      .update(deliveryPlans)
      .set({ status: "superseded" })
      .where(
        and(
          eq(deliveryPlans.activityId, entry.activityId),
          eq(deliveryPlans.status, "pending"),
        ),
      );
    const [plan] = await tx
      .insert(deliveryPlans)
      .values({
        id: uuidV7(),
        activityId: entry.activityId,
        revisionId: entry.revisionId,
        actorId: entry.actorId,
        accountId: entry.accountId,
        overridden: entry.override != null,
        includeFollowers: entry.override?.includeFollowers ?? false,
      })
      .returning();
    if (plan == null) throw new Error("Missing delivery plan after insertion.");
    await insertChildren(tx, plan.id, entry);
    return { plan };
  });
}

/** @returns The plan, or null when there is none. */
export async function findDeliveryPlan(
  db: Database | Transaction,
  id: Uuid,
): Promise<DeliveryPlan | null> {
  const [plan] = await db
    .select()
    .from(deliveryPlans)
    .where(eq(deliveryPlans.id, id));
  return plan ?? null;
}

/**
 * Locks a plan until the transaction ends.
 * @returns The plan, or null when there is none.
 */
export async function lockDeliveryPlan(
  tx: Transaction,
  id: Uuid,
): Promise<DeliveryPlan | null> {
  const [plan] = await tx
    .select()
    .from(deliveryPlans)
    .where(eq(deliveryPlans.id, id))
    .for("update");
  return plan ?? null;
}

/**
 * Moves a pending plan to its final status.  A plan changes status only once.
 * @returns Whether the plan was still pending.
 */
export async function closeDeliveryPlan(
  db: Database | Transaction,
  id: Uuid,
  status: Exclude<DeliveryPlanStatus, "pending">,
): Promise<boolean> {
  const rows = await db
    .update(deliveryPlans)
    .set({ status })
    .where(and(eq(deliveryPlans.id, id), eq(deliveryPlans.status, "pending")))
    .returning({ id: deliveryPlans.id });
  return rows.length > 0;
}

/** @returns Whether the plan left any target unresolved. */
export async function hasUnresolvedTargets(
  db: Database | Transaction,
  planId: Uuid,
): Promise<boolean> {
  const count = await db.$count(
    deliveryPlanUnresolvedTargets,
    eq(deliveryPlanUnresolvedTargets.planId, planId),
  );
  return count > 0;
}

/**
 * Reserves the delivery of a plan.
 * @returns The dispatch.
 */
export async function insertActivityDispatch(
  tx: Transaction,
  entry: {
    readonly planId: Uuid;
    readonly activityId: Uuid;
    readonly accountId: Uuid;
    readonly idempotencyKey: Uuid;
    readonly proceededWithResolvedSubset: boolean;
  },
): Promise<ActivityDispatch> {
  const [dispatch] = await tx
    .insert(activityDispatches)
    .values({ id: uuidV7(), ...entry })
    .returning();
  if (dispatch == null) {
    throw new Error("Missing activity dispatch after insertion.");
  }
  return dispatch;
}

/** @returns The account's dispatch with the idempotency key, if any. */
export async function findDispatchByKey(
  db: Database | Transaction,
  accountId: Uuid,
  idempotencyKey: Uuid,
): Promise<ActivityDispatch | null> {
  const [dispatch] = await db
    .select()
    .from(activityDispatches)
    .where(
      and(
        eq(activityDispatches.accountId, accountId),
        eq(activityDispatches.idempotencyKey, idempotencyKey),
      ),
    );
  return dispatch ?? null;
}

/** @returns The activity's dispatch, if it was ever sent. */
export async function findDispatchByActivity(
  db: Database | Transaction,
  activityId: Uuid,
): Promise<ActivityDispatch | null> {
  const [dispatch] = await db
    .select()
    .from(activityDispatches)
    .where(eq(activityDispatches.activityId, activityId));
  return dispatch ?? null;
}

/**
 * Locks a destination until the transaction ends, so that only one of the
 * processes delivering to it records its delivery.
 *
 * The lock is released with the transaction, and the delivery is enqueued
 * after it.  It therefore keeps a destination from getting two delivery
 * records, but not one delivery from being enqueued twice; callers ensure
 * that by calling `deliverDispatch()` once per reservation.
 */
export async function lockDeliveryDestination(
  tx: Transaction,
  destinationId: Uuid,
): Promise<void> {
  await tx
    .select({ id: deliveryPlanDestinations.id })
    .from(deliveryPlanDestinations)
    .where(eq(deliveryPlanDestinations.id, destinationId))
    .for("update");
}

/** @returns The latest delivery to the destination, if any. */
export async function findDestinationDelivery(
  db: Database | Transaction,
  destinationId: Uuid,
): Promise<ActivityDelivery | null> {
  const [delivery] = await db
    .select()
    .from(activityDeliveries)
    .where(eq(activityDeliveries.planDestinationId, destinationId))
    .orderBy(desc(activityDeliveries.created), desc(activityDeliveries.id))
    .limit(1);
  return delivery ?? null;
}

/** Records that the delivery was handed to the message queue. */
export async function markDeliveryEnqueued(
  db: Database | Transaction,
  deliveryId: Uuid,
): Promise<void> {
  await db
    .update(activityDeliveries)
    .set({ enqueued: Temporal.Now.instant() })
    .where(
      and(
        eq(activityDeliveries.id, deliveryId),
        eq(activityDeliveries.direction, "outbound"),
      ),
    );
}

const latestDelivery = (db: Database | Transaction) =>
  db
    .select({
      id: activityDeliveries.id,
      status: activityDeliveries.status,
      enqueued: activityDeliveries.enqueued,
    })
    .from(activityDeliveries)
    .where(
      eq(activityDeliveries.planDestinationId, deliveryPlanDestinations.id),
    )
    .orderBy(desc(activityDeliveries.created), desc(activityDeliveries.id))
    .limit(1)
    .as("latest_delivery");

/**
 * The reserved destinations whose delivery a stopped process may have left
 * undone: those without a delivery, and those whose latest delivery is still
 * pending (`queued` or `failed`) with no message waiting in the queue.  A
 * delivery ended any other way is never handed over again.
 *
 * A queue worker removes a message before it settles the delivery, so read
 * the waiting messages before any worker starts; otherwise a message being
 * handled is taken for a lost one.  `waitingDeliveries` names the deliveries
 * whose message waits in the queue: none for a queue that does not survive a
 * restart.
 * @returns The destinations by dispatch.
 */
export async function listRecoverableDestinations(
  db: Database,
  { waitingDeliveries }: { readonly waitingDeliveries: ReadonlySet<Uuid> },
): Promise<{ readonly dispatchId: Uuid; readonly destinationId: Uuid }[]> {
  const latest = latestDelivery(db);
  const rows = await db
    .select({
      dispatchId: activityDispatches.id,
      destinationId: deliveryPlanDestinations.id,
      deliveryId: latest.id,
    })
    .from(activityDispatches)
    .innerJoin(
      deliveryPlanDestinations,
      eq(deliveryPlanDestinations.planId, activityDispatches.planId),
    )
    .leftJoinLateral(latest, sql`true`)
    .where(
      or(isNull(latest.status), inArray(latest.status, ["queued", "failed"])),
    )
    .orderBy(activityDispatches.id, deliveryPlanDestinations.id);
  // Filtered here rather than in SQL, so that any number of waiting messages
  // fits in one statement.
  return rows.flatMap(({ dispatchId, destinationId, deliveryId }) =>
    deliveryId != null && waitingDeliveries.has(deliveryId)
      ? []
      : [{ dispatchId, destinationId }],
  );
}

/** Destinations counted by the status of their latest delivery. */
export interface DeliveryCounts {
  /**
   * No hand-over to the message queue is recorded: no delivery is recorded,
   * or the latest one is `queued` without `enqueued`.  The message of such a
   * delivery may still be in the queue, when writing `enqueued` failed after
   * enqueuing it.
   */
  readonly reserved: number;
  /** Handed to the message queue and waiting there. */
  readonly queued: number;
  readonly sent: number;
  readonly failed: number;
  readonly permanentlyFailed: number;
  readonly abandoned: number;
}

const COUNT_KEYS = {
  queued: "queued",
  sent: "sent",
  failed: "failed",
  permanently_failed: "permanentlyFailed",
  abandoned: "abandoned",
} as const;

/**
 * Counts the destinations of a plan by the status of their latest delivery.
 *
 * A delivery is recorded as `queued` before its message is enqueued, and
 * `enqueued` is written once the queue has it.  A `queued` delivery without
 * `enqueued` counts as `reserved`, like a destination without a delivery,
 * since no hand-over is recorded for it: a process stopped in between, or
 * writing `enqueued` failed, in which case the message is in the queue and
 * the destination counts as `reserved` until an attempt ends.  Recovery
 * reads the queue, not `enqueued`, so it does not hand such a message over
 * again.
 * @returns The counts, adding up to the number of destinations.
 */
export async function countDestinationDeliveries(
  db: Database,
  planId: Uuid,
): Promise<DeliveryCounts> {
  const latest = latestDelivery(db);
  const counted = sql<string | null>`case
    when ${latest.status} = 'queued' and ${latest.enqueued} is null then null
    else ${latest.status}
  end`;
  const rows = await db
    .select({ status: counted, count: sql<number>`count(*)::int` })
    .from(deliveryPlanDestinations)
    .leftJoinLateral(latest, sql`true`)
    .where(eq(deliveryPlanDestinations.planId, planId))
    .groupBy(counted);
  return rows.reduce<DeliveryCounts>(
    (counts, { status, count }) => {
      const key =
        status == null
          ? "reserved"
          : COUNT_KEYS[status as keyof typeof COUNT_KEYS];
      return { ...counts, [key]: counts[key] + count };
    },
    {
      reserved: 0,
      queued: 0,
      sent: 0,
      failed: 0,
      permanentlyFailed: 0,
      abandoned: 0,
    },
  );
}
