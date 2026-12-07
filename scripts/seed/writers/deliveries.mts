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

// No path delivers between seeded instances, so the seed records deliveries
// in `activity_deliveries` directly.

import type { JsonObject } from "@drfed/federation/local-write";
import { type Database, schema } from "@drfed/models";
import { type Uuid, uuidV7 } from "@drfed/models/uuid";

import type { CaseContext } from "../case.mts";
import type { Workspace } from "../environment.mts";
import type { LegacyNote } from "./legacy.mts";
import { loadHead } from "./local.mts";

export const ACCEPTED = 202;
export const SERVER_ERROR = 500;

/** How an outbound delivery ended. */
export interface Outcome {
  readonly status: "sent" | "failed";
  readonly statusCode: number;
  readonly error?: string;
}

/**
 * Reads the inbox of a workspace's actor.
 * @returns The inbox URL.
 */
async function inboxOf(db: Database, { actorId }: Workspace): Promise<string> {
  const actor = await db.query.actors.findFirst({ where: { id: actorId } });
  if (actor == null) throw new Error(`No actor ${actorId}.`);
  return actor.inboxUrl;
}

/**
 * The `Create` as DrFed delivers it: its saved document without blind
 * recipients.
 * @returns The payload.
 */
async function payloadOf(db: Database, createId: Uuid): Promise<JsonObject> {
  const {
    bto: _bto,
    bcc: _bcc,
    ...payload
  } = (await loadHead(db, createId)).document;
  return payload;
}

/**
 * Reads the first revision of a resource, which must be a snapshot.
 * @returns The revision's ID.
 */
async function firstSnapshotOf(db: Database, resourceId: Uuid): Promise<Uuid> {
  const revision = await db.query.resourceRevisions.findFirst({
    where: { resourceId, sequence: 1, kind: "snapshot" },
  });
  if (revision == null) throw new Error(`No first snapshot of ${resourceId}.`);
  return revision.id as Uuid;
}

/**
 * Records that workspace A sent a `Create` to the actor of another
 * workspace, and, when it was sent, that the other workspace received it.
 */
export async function recordDelivery(
  { db, alice }: CaseContext,
  { object, create }: LegacyNote,
  recipient: Workspace,
  outcome: Outcome,
): Promise<void> {
  const payload = await payloadOf(db, create.id);
  const inboxUrl = await inboxOf(db, recipient);
  const completed = Temporal.Now.instant();
  const common = {
    type: "Create",
    types: ["Create"],
    activityIri: create.iri,
    activityId: create.id,
    objectType: "Note",
    objectIri: object.iri,
    inboxUrl,
    requestUrl: inboxUrl,
    payload,
    completed,
  } satisfies Partial<typeof schema.activityDeliveries.$inferInsert>;
  await db.insert(schema.activityDeliveries).values({
    ...common,
    id: uuidV7(),
    instanceId: alice.instanceId,
    actorId: alice.actorId,
    direction: "outbound",
    status: outcome.status,
    statusCode: outcome.statusCode,
    error: outcome.error ?? null,
    recipientIris: [recipient.actorIri],
  });
  if (outcome.status !== "sent") return;
  const deliveryId = uuidV7();
  await db.insert(schema.activityDeliveries).values({
    ...common,
    id: deliveryId,
    instanceId: recipient.instanceId,
    actorId: recipient.actorId,
    direction: "inbound",
    status: "received",
    verificationMechanism: "http_signature",
    verificationResult: "verified",
    carriedSnapshot: true,
    carriedObjectSnapshot: true,
    remoteActorIri: alice.actorIri,
    remoteHost: alice.host,
    body: Buffer.from(JSON.stringify(payload)),
    statusCode: ACCEPTED,
  });
  // As inbound persistence does for a delivery that carried its snapshots,
  // link it to the first revisions of the activity and its object: the
  // object may be edited after it was delivered.
  await db.insert(schema.revisionReceipts).values([
    {
      deliveryId,
      revisionId: await firstSnapshotOf(db, create.id),
      role: "activity",
    },
    {
      deliveryId,
      revisionId: await firstSnapshotOf(db, object.id),
      role: "object",
    },
  ]);
}

/**
 * Records that workspace A sent a `Create` to a remote inbox outside the
 * seeded instances.  Without `activityId`, the delivery names the activity
 * only by its IRI, as when the activity could not be looked up as it was
 * sent.
 */
export async function recordRemoteDelivery(
  { db, alice }: CaseContext,
  { object, create }: LegacyNote,
  inboxUrl: string,
  outcome: Outcome,
  activityId: Uuid | null,
): Promise<void> {
  await db.insert(schema.activityDeliveries).values({
    id: uuidV7(),
    instanceId: alice.instanceId,
    actorId: alice.actorId,
    direction: "outbound",
    status: outcome.status,
    statusCode: outcome.statusCode,
    error: outcome.error ?? null,
    type: "Create",
    types: ["Create"],
    activityIri: create.iri,
    activityId,
    objectType: "Note",
    objectIri: object.iri,
    inboxUrl,
    requestUrl: inboxUrl,
    payload: await payloadOf(db, create.id),
    completed: Temporal.Now.instant(),
  });
}
