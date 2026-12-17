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

// Writes in one test depend on the state the previous ones left.
// oxlint-disable no-await-in-loop

import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import process from "node:process";
import { describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import createFederation from "@drfed/federation";
import {
  type DeliveryPlanEnvironment,
  type Resolution,
  type ResolvedRecipient,
  cancelDeliveryPlan,
  confirmDeliveryPlan,
  deliverDispatch,
  documentTargets,
  groupDestinations,
  mergeRecipients,
  mergeUnresolved,
  planDelivery,
  rawProperties,
  recoverDispatches,
  resolveTargets,
  withExtensionProperties,
} from "@drfed/federation/delivery-plan";
import {
  type JsonObject,
  commitLocalWrite,
  generatePreviewKey,
  previewLocalWrite,
} from "@drfed/federation/local-write";
import { type Database, schema } from "@drfed/models";
import { countDestinationDeliveries } from "@drfed/models/delivery-plan";
import type { JsonValue } from "@drfed/models/document";
import { expandDocument } from "@drfed/models/expansion";
import { PUBLIC_IRI } from "@drfed/models/resource";
import { type Uuid, uuidV7 } from "@drfed/models/uuid";
import { InProcessMessageQueue, MemoryKvStore } from "@fedify/fedify";
import { Activity } from "@fedify/vocab";
import { eq } from "drizzle-orm";

import { withTemporaryDatabase } from "./harness.test.ts";
import {
  created,
  localActorId,
  localInstanceId,
  remoteInstanceId,
  seedActors,
  seedLocalActor,
} from "./seed.test.ts";

const AS = "https://www.w3.org/ns/activitystreams";
const ROOT_ORIGIN = new URL("https://drfed.org");
const ACCOUNT_ID = "00000000-0000-4000-8000-000000000301" as Uuid;
const OTHER_ACCOUNT_ID = "00000000-0000-4000-8000-000000000302" as Uuid;
const PRINCIPAL = { accountId: ACCOUNT_ID };
const OTHER = { accountId: OTHER_ACCOUNT_ID };
const SENDER_IRI = `https://test-instance.drfed.org/users/${localActorId}`;
const STORED_HOST = "stored.example";
const STORED_INBOX = `https://${STORED_HOST}/inbox`;
/** IDs with hex letters, whose spellings in capitals differ from them. */
const LETTERED_ACCOUNT_ID = "abcdef00-0000-4000-8000-0000000003ab" as Uuid;
const LETTERED_ACTOR_ID = "abcdef00-0000-4000-8000-0000000002ab" as Uuid;
const LETTERED_COLLECTION_ID = "abcdef00-0000-4000-8000-0000000004ab" as Uuid;
const LETTERED_PLAN_IDS = [
  "abcdef00-0000-4000-8000-0000000005aa",
  "abcdef00-0000-4000-8000-0000000005ab",
] as const satisfies readonly Uuid[];
const LETTERED_KEY = "abcdef00-0000-4000-8000-0000000006ab" as Uuid;
/** What a remote inbox answers a delivery. */
const DELIVERED_STATUS = 202;
/** The keys that would carry blind recipients, in any spelling used here. */
const BLIND_KEYS: ReadonlySet<string> = new Set([
  "bto",
  "bcc",
  "hidden",
  "as:bto",
  "as:bcc",
  `${AS}#bto`,
  `${AS}#bcc`,
]);
/**
 * The names only the blind addressing of the blind recipient scenario names.
 * Dave is in `to` as well as in the blind collection, so the body names him.
 */
const BLIND_NAMES = ["carol", "erin", "friends"] as const;
/**
 * The names the queued message to each inbox may not tell: those it is not
 * delivered to, since a message names only its own inbox and recipients.
 */
const UNSEEN_BY_INBOX: ReadonlyMap<string, readonly string[]> = new Map([
  ["/bob/inbox", ["carol", "erin", "friends"]],
  ["/carol/inbox", ["erin", "friends"]],
  ["/erin/inbox", ["carol", "friends"]],
  ["/shared", ["carol", "erin", "friends"]],
]);
const EX = "https://example.com/ns#";
/** The ActivityStreams context with an extension vocabulary and one term. */
const EXTENDED_CONTEXT = [AS, { ex: EX, exTerm: "ex:term" }];
/** The largest `totalItems` a plan keeps as declared. */
const MAXIMUM_DECLARED_TOTAL_ITEMS = 2_147_483_647;
/** The largest document a plan reads, in bytes of its JSON text. */
const MAXIMUM_DOCUMENT_BYTES = 1_048_576;
const POLL_INTERVAL_MS = 20;
const MAXIMUM_POLLS = 500;

interface Received {
  readonly path: string;
  readonly body: string;
}

interface Remote {
  readonly base: string;
  /** The paths of the requests that fetched documents. */
  readonly fetched: string[];
  /** The paths of the inboxes that received a delivery. */
  readonly delivered: string[];
  /** The deliveries received, with their bodies, in order. */
  readonly received: Received[];
}

type Documents = (base: string) => Record<string, object>;

/**
 * Runs against a server of remote documents that accepts any delivery.
 * @param onFetch Called with the path of each document request; the request
 *                is answered once what it returns settles.
 * @returns What the run returns.
 */
async function withRemote<T>(
  documents: Documents,
  run: (remote: Remote) => Promise<T>,
  onFetch?: (path: string) => void | Promise<void>,
): Promise<T> {
  const fetched: string[] = [];
  const delivered: string[] = [];
  const received: Received[] = [];
  let served: Record<string, object> = {};
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method === "POST") {
        delivered.push(path);
        received.push({ path, body: Buffer.concat(chunks).toString("utf8") });
        response.statusCode = DELIVERED_STATUS;
        response.end();
        return;
      }
      fetched.push(path);
      const answer = async () => {
        try {
          await onFetch?.(path);
        } catch (error) {
          response.statusCode = 500;
          response.end(String(error));
          return;
        }
        const document = served[path];
        response.statusCode = document == null ? 404 : 200;
        response.setHeader("Content-Type", "application/activity+json");
        response.end(JSON.stringify(document ?? {}));
      };
      void answer();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  served = documents(base);
  try {
    return await run({ base, fetched, delivered, received });
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
}

const person = (base: string, name: string, shared?: string) => ({
  "@context": AS,
  id: `${base}/${name}`,
  type: "Person",
  inbox: `${base}/${name}/inbox`,
  ...(shared == null ? {} : { endpoints: { sharedInbox: `${base}${shared}` } }),
});

const collection = (base: string, name: string, items: readonly string[]) => ({
  "@context": AS,
  id: `${base}/${name}`,
  type: "Collection",
  totalItems: items.length,
  items: items.map((item) => `${base}/${item}`),
});

/** @returns A collection whose items are on the pages from `first`. */
const paged = (base: string, name: string, first: string) => ({
  "@context": AS,
  id: `${base}/${name}`,
  type: "Collection",
  first: `${base}/${first}`,
});

/** @returns A page of a collection, which goes on to `next` if given. */
const page = (
  base: string,
  name: string,
  items: readonly string[],
  next?: string,
) => ({
  "@context": AS,
  id: `${base}/${name}`,
  type: "CollectionPage",
  items: items.map((item) => `${base}/${item}`),
  ...(next == null ? {} : { next: `${base}/${next}` }),
});

/** @returns A collection whose items are the IRIs as given. */
const listing = (base: string, name: string, items: readonly string[]) => ({
  "@context": AS,
  id: `${base}/${name}`,
  type: "Collection",
  items,
});

/**
 * A collection of empty pages that run on past the request limit.
 * @returns Its documents by path.
 */
const endlessCollection = (base: string, name: string) => ({
  [`/${name}`]: {
    "@context": AS,
    id: `${base}/${name}`,
    type: "Collection",
    first: `${base}/${name}/0`,
  },
  ...Object.fromEntries(
    Array.from({ length: 70 }, (_, index) => [
      `/${name}/${index}`,
      {
        "@context": AS,
        id: `${base}/${name}/${index}`,
        type: "CollectionPage",
        next: `${base}/${name}/${index + 1}`,
      },
    ]),
  ),
});

const DOCUMENTS: Documents = (base) => ({
  "/bob": person(base, "bob"),
  "/carol": person(base, "carol", "/shared"),
  "/dave": person(base, "dave", "/shared"),
  "/erin": person(base, "erin"),
  "/friends": collection(base, "friends", ["carol", "dave", "friends"]),
  "/nobody": collection(base, "nobody", []),
});

/** Adds an account as an accepted member of the local instance. */
async function addMember(
  db: Database,
  accountId: Uuid,
  email: string,
): Promise<void> {
  await db
    .insert(schema.accounts)
    .values({ id: accountId, email, name: "Member", created });
  await db.insert(schema.instanceMembers).values({
    accountId,
    instanceId: localInstanceId,
    accepted: created,
    created,
  });
}

async function seed(db: Database): Promise<void> {
  await seedLocalActor(db);
  await addMember(db, ACCOUNT_ID, "member@example.com");
  await addMember(db, OTHER_ACCOUNT_ID, "other@example.com");
}

async function withEnvironment<T>(
  run: (env: DeliveryPlanEnvironment) => Promise<T>,
  queue?: InProcessMessageQueue,
): Promise<T> {
  return await withTemporaryDatabase(async (db) => {
    await seed(db);
    const federation = await createFederation(db, {
      kv: new MemoryKvStore(),
      allowPrivateAddress: true,
      ...(queue == null ? {} : { queue, manuallyStartQueue: true }),
    });
    return await run({ db, federation, rootOrigin: ROOT_ORIGIN });
  });
}

/**
 * Saves an `Announce` addressed to Public and `to`.
 * @param addressing More properties of the document, such as blind ones.
 * @param context The document's `@context`.
 * @returns The activity's resource ID.
 */
async function saveActivity(
  env: DeliveryPlanEnvironment,
  to: readonly string[],
  addressing: JsonObject = {},
  context: JsonValue = AS,
): Promise<Uuid> {
  return await saveDocument(env, {
    "@context": context,
    type: "Announce",
    object: "https://remote.example/notes/1",
    to: [PUBLIC_IRI, ...to],
    ...addressing,
  });
}

/**
 * Saves an activity's document as it is given.
 * @param embedded Whether the document embeds its `object`.
 * @returns The activity's resource ID.
 */
async function saveDocument(
  env: DeliveryPlanEnvironment,
  document: JsonObject,
  embedded = false,
): Promise<Uuid> {
  const writing = { ...env, previewKey: await generatePreviewKey() };
  const request = {
    operation: "create",
    actorId: localActorId,
    document,
    resources: [
      { path: [], kind: "activity" },
      ...(embedded ? [{ path: ["object"], kind: "object" } as const] : []),
    ],
  } as const;
  const preview = await previewLocalWrite(writing, PRINCIPAL, request);
  assert.ok(preview.ok, JSON.stringify(preview));
  const outcome = await commitLocalWrite(writing, PRINCIPAL, request, {
    previewToken: preview.preview.token,
  });
  assert.ok(outcome.ok, JSON.stringify(outcome));
  const activity = outcome.result.resources.find(
    ({ path }) => path.length === 0,
  );
  assert.ok(activity != null);
  return activity.id;
}

async function plan(env: DeliveryPlanEnvironment, activityId: Uuid) {
  const outcome = await planDelivery(env, PRINCIPAL, { activityId });
  assert.ok(outcome.ok, JSON.stringify(outcome));
  return outcome.plan;
}

const codeOf = (outcome: { ok: boolean; error?: { code: string } }) =>
  outcome.ok ? "ok" : outcome.error?.code;

const confirm = (
  env: DeliveryPlanEnvironment,
  planId: Uuid,
  idempotencyKey: Uuid = uuidV7(),
  proceedWithResolvedSubset = true,
) =>
  confirmDeliveryPlan(env, PRINCIPAL, {
    planId,
    idempotencyKey,
    proceedWithResolvedSubset,
  });

const deliveries = (db: Database) =>
  db.query.activityDeliveries.findMany({
    where: { direction: "outbound" },
    orderBy: { inboxUrl: "asc" },
  });

/**
 * Expands a delivered body offline.
 * @returns Its root node.
 */
async function expandedRoot(body: string): Promise<Record<string, unknown>> {
  const expansion = await expandDocument(JSON.parse(body));
  assert.equal(expansion.outcome, "expanded", JSON.stringify(expansion));
  assert.ok(expansion.outcome === "expanded");
  assert.equal(expansion.document.length, 1);
  return expansion.document[0] as Record<string, unknown>;
}

/** @returns Recovery options naming the deliveries whose message waits. */
const waiting = (...deliveryIds: Uuid[]) => ({
  waitingDeliveries: new Set(deliveryIds),
});

type EnqueueOptions = Parameters<InProcessMessageQueue["enqueue"]>[1];

const isOutboxMessage = (message: unknown): boolean =>
  typeof message === "object" &&
  message != null &&
  (message as { type?: unknown }).type === "outbox";

/**
 * A queue no worker takes from, which keeps the outbox messages it accepts and
 * refuses the first few it is given.
 */
class OutboxRecorder extends InProcessMessageQueue {
  readonly outbox: unknown[] = [];
  #refusals: number;

  constructor(refusals = 0) {
    super();
    this.#refusals = refusals;
  }

  #accept(messages: readonly unknown[]): void {
    const outbox = messages.filter(isOutboxMessage);
    if (outbox.length > 0 && this.#refusals > 0) {
      this.#refusals -= 1;
      throw new Error("The queue is unavailable.");
    }
    this.outbox.push(...outbox);
  }

  override async enqueue(
    message: unknown,
    options?: EnqueueOptions,
  ): Promise<void> {
    this.#accept([message]);
    await super.enqueue(message, options);
  }

  override async enqueueMany(
    messages: readonly unknown[],
    options?: EnqueueOptions,
  ): Promise<void> {
    this.#accept(messages);
    await super.enqueueMany(messages, options);
  }
}

/** @returns The IRI and reason of each unresolved target of the plan. */
const unresolvedTargets = async (db: Database, planId: Uuid) =>
  (
    await db.query.deliveryPlanUnresolvedTargets.findMany({
      where: { planId },
      orderBy: { iri: "asc" },
    })
  ).map(({ iri, reason }) => [iri, reason]);

/** @returns The IRI and recipient count of each collection of the plan. */
const resolvedCollections = async (db: Database, planId: Uuid) =>
  (
    await db.query.deliveryPlanCollections.findMany({
      where: { planId },
      orderBy: { collectionIri: "asc" },
    })
  ).map(({ collectionIri, recipientCount }) => [collectionIri, recipientCount]);

/**
 * @returns The IRI of each collection of the plan, with its recipient count,
 *          the items read from it, and the `totalItems` it declares.
 */
const collectionCounts = async (db: Database, planId: Uuid) =>
  (
    await db.query.deliveryPlanCollections.findMany({
      where: { planId },
      orderBy: { collectionIri: "asc" },
    })
  ).map(({ collectionIri, recipientCount, itemCount, declaredTotalItems }) => [
    collectionIri,
    recipientCount,
    itemCount,
    declaredTotalItems,
  ]);

/** @returns The IRI, reason and error of each unresolved target of the plan. */
const unresolvedErrors = async (db: Database, planId: Uuid) =>
  (
    await db.query.deliveryPlanUnresolvedTargets.findMany({
      where: { planId },
      orderBy: { iri: "asc" },
    })
  ).map(({ iri, reason, error }) => [iri, reason, error]);

/**
 * Runs a step, failing it if any promise rejected without a handler
 * meanwhile, as an abort that escaped the promise of the step would.
 */
async function withoutUnhandledRejections(
  run: () => Promise<void>,
): Promise<void> {
  const unhandled: unknown[] = [];
  const listener = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", listener);
  try {
    await run();
    // A rejection is told unhandled once the microtasks have run.
    await delay(0);
  } finally {
    process.off("unhandledRejection", listener);
  }
  assert.deepEqual(unhandled, []);
}

/** @returns The IRI of each recipient of the plan. */
const recipientIris = async (db: Database, planId: Uuid) =>
  (
    await db.query.deliveryPlanRecipients.findMany({
      where: { planId },
      orderBy: { actorIri: "asc" },
    })
  ).map(({ actorIri }) => actorIri);

/** @returns The IRI of the stored remote actor at the index. */
const storedActorIri = (index: number) =>
  `https://${STORED_HOST}/users/${index}`;

/** @returns The IRIs of as many stored remote actors, in order. */
const storedActorIris = (count: number) =>
  Array.from({ length: count }, (_, index) => storedActorIri(index));

/**
 * Stores remote actors in a few statements, all behind one shared inbox, so
 * that resolving them makes no request.
 * @returns Their resource IDs, in order.
 */
async function storeActors(db: Database, count: number): Promise<Uuid[]> {
  const rows = storedActorIris(count).map((iri) => ({ id: uuidV7(), iri }));
  await db
    .insert(schema.instances)
    .values({ id: remoteInstanceId, created, host: STORED_HOST });
  await db
    .insert(schema.resources)
    .values(rows.map(({ id, iri }) => ({ id, iri, kind: "actor" as const })));
  await db.insert(schema.actors).values(
    rows.map(({ id, iri }) => ({
      id,
      instanceId: remoteInstanceId as Uuid,
      type: "Person" as const,
      inboxUrl: `${iri}/inbox`,
      document: { endpoints: { sharedInbox: STORED_INBOX } },
      created,
    })),
  );
  return rows.map(({ id }) => id);
}

/**
 * Stores one remote actor with its inbox and document as given, so that
 * resolving it makes no request.
 * @param id The actor's resource ID.
 * @returns The actor's resource ID.
 */
async function storeActor(
  db: Database,
  iri: string,
  inboxUrl: string,
  document: JsonObject = {},
  id: Uuid = uuidV7(),
): Promise<Uuid> {
  await db
    .insert(schema.instances)
    .values({ id: remoteInstanceId, created, host: STORED_HOST })
    .onConflictDoNothing();
  await db.insert(schema.resources).values({ id, iri, kind: "actor" });
  await db.insert(schema.actors).values({
    id,
    instanceId: remoteInstanceId as Uuid,
    type: "Person",
    inboxUrl,
    document,
    created,
  });
  return id;
}

/** @returns The URL with its scheme in capitals, as no one writes it. */
const shouting = (url: string) => url.replace(/^http:/u, "HTTP:");

/** @returns The UUID in capitals. */
const capitals = (id: Uuid) => id.toUpperCase() as Uuid;

/** @returns The inbox and recipient IRIs of each destination of the plan. */
const planDestinations = async (db: Database, planId: Uuid) =>
  (
    await db.query.deliveryPlanDestinations.findMany({
      where: { planId },
      orderBy: { inboxUrl: "asc" },
      with: { recipients: { orderBy: { actorIri: "asc" } } },
    })
  ).map(({ inboxUrl, recipients }) => [
    inboxUrl,
    recipients.map(({ actorIri }) => actorIri),
  ]);

/** @returns Each recipient of the plan with the collections it came through. */
const recipientCollections = async (db: Database, planId: Uuid) =>
  (
    await db.query.deliveryPlanRecipients.findMany({
      where: { planId },
      orderBy: { actorIri: "asc" },
      with: { collections: true },
    })
  ).map(({ actorIri, collections }) => [
    actorIri,
    collections.map(({ collectionIri }) => collectionIri).toSorted(),
  ]);

/**
 * Makes a plan of the activity and gives it an ID with hex letters, so that
 * its spelling in capitals differs.  The plan must have nothing under it.
 * @returns The plan's new ID.
 */
async function letteredPlan(
  env: DeliveryPlanEnvironment,
  activityId: Uuid,
  planId: Uuid,
): Promise<Uuid> {
  const { id } = await plan(env, activityId);
  await env.db
    .update(schema.deliveryPlans)
    .set({ id: planId })
    .where(eq(schema.deliveryPlans.id, id));
  return planId;
}

/**
 * Waits until the check holds, as a queue worker makes it hold.
 * @returns Nothing; fails when the check never holds.
 */
async function assertEventually(check: () => Promise<boolean>): Promise<void> {
  for (let poll = 0; poll < MAXIMUM_POLLS; poll += 1) {
    if (await check()) return;
    await delay(POLL_INTERVAL_MS);
  }
  assert.fail("The queue worker did not finish.");
}

/**
 * Lists the keys that would carry blind recipients, leaving out `@context`,
 * whose term definitions are no addressing.
 * @returns The keys found.
 */
function blindKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(blindKeys);
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, entry]) => [
    ...(BLIND_KEYS.has(key) ? [key] : []),
    ...(key === "@context" ? [] : blindKeys(entry)),
  ]);
}

/** Asserts that a serialized document tells nothing of blind recipients. */
function assertNoBlind(label: string, text: string, base: string): void {
  for (const name of BLIND_NAMES) {
    assert.ok(!text.includes(`${base}/${name}`), `${label} names ${name}`);
  }
  assert.deepEqual(blindKeys(JSON.parse(text)), [], label);
}

/**
 * Stores actors whose inboxes are spelled other than Fedify spells them, one
 * delivered to by its own inbox and two by two spellings of one shared inbox,
 * and saves an activity addressed to them.
 * @returns The activity's resource ID.
 */
async function saveOddlySpelled(
  env: DeliveryPlanEnvironment,
  base: string,
): Promise<Uuid> {
  await storeActor(env.db, `${base}/p1`, `${base}/p1/./inbox`);
  await storeActor(env.db, `${base}/p2`, `${base}/p2/inbox`, {
    endpoints: { sharedInbox: `${shouting(base)}/shared` },
  });
  await storeActor(env.db, `${base}/p3`, `${base}/p3/inbox`, {
    endpoints: { sharedInbox: `${base}/./shared` },
  });
  return await saveActivity(
    env,
    ["p1", "p2", "p3"].map((name) => `${base}/${name}`),
  );
}

/** @returns Each destination's recipients, with how each was reached. */
const destinationProvenance = async (db: Database, planId: Uuid) =>
  (
    await db.query.deliveryPlanDestinations.findMany({
      where: { planId },
      orderBy: { inboxUrl: "asc" },
      with: {
        recipients: {
          orderBy: { actorIri: "asc" },
          with: { collections: true },
        },
      },
    })
  ).map(({ inboxUrl, recipients }) => [
    inboxUrl,
    recipients.map(
      ({ actorIri, addressedDirectly, viaSharedInbox, collections }) => [
        actorIri,
        addressedDirectly,
        viaSharedInbox,
        collections.map(({ collectionIri }) => collectionIri).toSorted(),
      ],
    ),
  ]);

/**
 * Checks that no outbox message a queue holds tells of blind recipients, and
 * runs a worker until every delivery is sent.
 */
async function runQueued(
  env: DeliveryPlanEnvironment,
  queue: OutboxRecorder,
  { base, received }: Remote,
): Promise<void> {
  assert.equal(queue.outbox.length, UNSEEN_BY_INBOX.size);
  for (const message of queue.outbox) {
    const { activity, ...envelope } = message as Record<string, unknown>;
    assertNoBlind("A queued activity", JSON.stringify(activity), base);
    const inbox = String(envelope.inbox);
    const unseen = UNSEEN_BY_INBOX.get(inbox.slice(base.length));
    assert.ok(unseen != null, inbox);
    for (const name of unseen) {
      assert.ok(
        !JSON.stringify(envelope).includes(`${base}/${name}`),
        `The message to ${inbox} names ${name}`,
      );
    }
  }
  assert.deepEqual(received, []);
  const abort = new AbortController();
  const worker = env.federation.startQueue(undefined, {
    signal: abort.signal,
  });
  try {
    await assertEventually(async () => {
      const rows = await deliveries(env.db);
      return (
        rows.length === UNSEEN_BY_INBOX.size &&
        rows.every(({ status }) => status === "sent")
      );
    });
  } finally {
    abort.abort();
    await worker;
  }
}

/**
 * Checks that the sender's outbox page and the activity's own route tell
 * nothing of blind recipients.
 */
async function assertServedWithoutBlind(
  env: DeliveryPlanEnvironment,
  activityId: Uuid,
  base: string,
): Promise<void> {
  const resource = await env.db.query.resources.findFirst({
    where: { id: activityId },
  });
  const read = async (iri: string) => {
    const response = await env.federation.fetch(
      new Request(iri, { headers: { accept: "application/activity+json" } }),
      { contextData: undefined },
    );
    assert.equal(response.status, 200, iri);
    return await response.text();
  };
  const outboxPage = await read(`${SENDER_IRI}/outbox?cursor=`);
  assert.ok(outboxPage.includes(resource!.iri));
  assertNoBlind("The outbox page", outboxPage, base);
  assertNoBlind("The served activity", await read(resource!.iri), base);
}

/**
 * Saves an activity with blind recipients, one of them a collection reached
 * through an aliased `bcc`, and sends it, checking that the plan tells of
 * them and that nothing sent, recorded, or served does.  Carol and Dave
 * declare one shared inbox: Carol, named only blindly, gets her own inbox,
 * since a server reading the shared inbox would not find her in the body,
 * and Dave, named in `to` and reached blindly too, gets the shared inbox once.
 */
async function sendBlindly(
  env: DeliveryPlanEnvironment,
  remote: Remote,
  queue?: OutboxRecorder,
): Promise<void> {
  const { base, received } = remote;
  const activityId = await saveActivity(
    env,
    [`${base}/bob`, `${base}/dave`],
    { bto: [`${base}/carol`], hidden: [`${base}/friends`, `${base}/erin`] },
    [AS, { hidden: { "@id": "as:bcc", "@type": "@id" } }],
  );
  const { id } = await plan(env, activityId);
  assert.deepEqual(await destinationProvenance(env.db, id), [
    [`${base}/bob/inbox`, [[`${base}/bob`, true, false, []]]],
    [
      `${base}/carol/inbox`,
      [[`${base}/carol`, true, false, [`${base}/friends`]]],
    ],
    [`${base}/erin/inbox`, [[`${base}/erin`, true, false, []]]],
    [`${base}/shared`, [[`${base}/dave`, true, true, [`${base}/friends`]]]],
  ]);
  assert.deepEqual(await resolvedCollections(env.db, id), [
    [`${base}/friends`, 2],
  ]);
  assert.deepEqual(await unresolvedTargets(env.db, id), []);
  const outcome = await confirm(env, id, uuidV7(), false);
  assert.ok(outcome.ok, JSON.stringify(outcome));

  await deliverDispatch(env, outcome.dispatch.id);
  if (queue != null) await runQueued(env, queue, remote);

  assert.deepEqual(
    received.map(({ path }) => path).toSorted(),
    [...UNSEEN_BY_INBOX.keys()].toSorted(),
  );
  for (const { path, body } of received) {
    assertNoBlind(`The body sent to ${path}`, body, base);
    assert.ok(body.includes(`${base}/bob`), `The body sent to ${path}`);
  }
  const rows = await deliveries(env.db);
  assert.deepEqual(
    rows.map(({ inboxUrl, status, recipientIris: iris }) => [
      inboxUrl,
      status,
      iris.toSorted(),
    ]),
    [
      [`${base}/bob/inbox`, "sent", [`${base}/bob`]],
      [`${base}/carol/inbox`, "sent", [`${base}/carol`]],
      [`${base}/erin/inbox`, "sent", [`${base}/erin`]],
      [`${base}/shared`, "sent", [`${base}/dave`]],
    ],
  );
  for (const { inboxUrl, payload } of rows) {
    assertNoBlind(`The payload to ${inboxUrl}`, JSON.stringify(payload), base);
  }
  await assertServedWithoutBlind(env, activityId, base);
}

/** @returns Each destination's inbox, with each recipient and its route. */
const inboxChoice = async (db: Database, planId: Uuid) =>
  (
    await db.query.deliveryPlanDestinations.findMany({
      where: { planId },
      orderBy: { inboxUrl: "asc" },
      with: { recipients: { orderBy: { actorIri: "asc" } } },
    })
  ).map(({ inboxUrl, recipients }) => [
    inboxUrl,
    recipients.map(({ actorIri, viaSharedInbox }) => [
      actorIri,
      viaSharedInbox,
    ]),
  ]);

/** Adds actors to the sender's followers collection, in order. */
async function addFollowers(db: Database, ids: readonly Uuid[]): Promise<void> {
  const followers = await db.query.actorCollectionReferences.findFirst({
    where: { actorId: localActorId, role: "followers" },
  });
  await db.insert(schema.collectionItems).values(
    ids.map((itemId, position) => ({
      collectionId: followers!.collectionId,
      itemId,
      position,
    })),
  );
}

/**
 * Stores local actors of the sender's instance, which are stored without a
 * document.
 * @returns Their IRIs and own inboxes, in order.
 */
async function storeLocalActors(
  db: Database,
  names: readonly string[],
): Promise<{ readonly iri: string; readonly inbox: string }[]> {
  const actors = names.map((name) => {
    const id = uuidV7();
    const iri = `https://test-instance.drfed.org/users/${id}`;
    return { id, name, iri, inbox: `${iri}/inbox` };
  });
  await db.insert(schema.localActors).values(actors.map(({ id }) => ({ id })));
  await seedActors(
    db,
    actors.map(({ id, name, iri, inbox }) => ({
      id,
      localId: id,
      instanceId: localInstanceId,
      type: "Person" as const,
      username: name,
      iri,
      inboxUrl: inbox,
      created,
    })),
    { keys: false },
  );
  return actors.map(({ iri, inbox }) => ({ iri, inbox }));
}

/** @returns The shared inbox the sender declares when it is served. */
async function servedSharedInbox(
  env: DeliveryPlanEnvironment,
): Promise<string> {
  const response = await env.federation.fetch(
    new Request(SENDER_IRI, {
      headers: { accept: "application/activity+json" },
    }),
    { contextData: undefined },
  );
  assert.equal(response.status, 200);
  const { endpoints } = (await response.json()) as {
    endpoints?: { sharedInbox?: unknown };
  };
  assert.equal(typeof endpoints?.sharedInbox, "string");
  return endpoints!.sharedInbox as string;
}

/**
 * Runs a plan with a database whose transactions abort the signal as they
 * begin, as a client that goes away while its plan waits to be stored.
 * @returns The database.
 */
const abortingOnTransaction = (
  db: Database,
  controller: AbortController,
  reason: unknown,
): Database =>
  new Proxy(db, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (property === "transaction") {
        return (...args: Parameters<Database["transaction"]>) => {
          controller.abort(reason);
          return target.transaction(...args);
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

describe("documentTargets()", () => {
  it("leaves out Public and the sender, each IRI once", () => {
    assert.deepEqual(
      documentTargets(
        [PUBLIC_IRI, "as:Public", SENDER_IRI, "https://a/1", "https://a/1"].map(
          (iri) => ({ iri }),
        ),
        SENDER_IRI,
      ),
      [{ iri: "https://a/1" }],
    );
  });
});

describe("groupDestinations()", () => {
  const followersIri = "https://a/followers";
  const route = (
    actorIri: string,
    inboxes: ResolvedRecipient["inboxes"],
    listedByIris: readonly string[] = [],
  ): ResolvedRecipient => ({
    actorIri,
    inboxes,
    addressedDirectly: listedByIris.length === 0,
    collectionIris: listedByIris,
    listedByIris,
  });

  it("merges every way an actor was reached into one destination", () => {
    const inboxes = {
      inboxUrl: "https://a/1/inbox",
      sharedInboxUrl: "https://a/inbox",
    };
    assert.deepEqual(
      groupDestinations(
        [
          route("https://a/1", inboxes, ["b"]),
          route("https://a/1", inboxes),
          route("https://a/1", inboxes, [followersIri]),
        ],
        { visibleIris: new Set([followersIri]), followersIri },
      ),
      [
        {
          inboxUrl: "https://a/inbox",
          recipients: [
            {
              actorIri: "https://a/1",
              viaSharedInbox: true,
              addressedDirectly: true,
              collectionIris: ["b", followersIri],
            },
          ],
        },
      ],
    );
  });

  it("uses a shared inbox only for an actor the document shows", () => {
    const shared = "https://a/inbox";
    const inboxes = (name: string) => ({
      inboxUrl: `https://a/${name}/inbox`,
      sharedInboxUrl: shared,
    });
    const destinations = groupDestinations(
      [
        route("https://a/named", inboxes("named")),
        route("https://a/follower", inboxes("follower"), [followersIri]),
        route("https://a/member", inboxes("member"), ["https://a/other"]),
        route("https://a/blind", inboxes("blind")),
        route("https://a/alone", {
          inboxUrl: "https://a/alone/inbox",
          sharedInboxUrl: null,
        }),
      ],
      {
        visibleIris: new Set([
          "https://a/named",
          "https://a/alone",
          "https://a/other",
          followersIri,
          PUBLIC_IRI,
        ]),
        followersIri,
      },
    );
    assert.deepEqual(
      destinations
        .map(({ inboxUrl, recipients }) => [
          inboxUrl,
          recipients.map(({ actorIri, viaSharedInbox }) => [
            actorIri,
            viaSharedInbox,
          ]),
        ])
        .toSorted(([left], [right]) =>
          String(left).localeCompare(String(right)),
        ),
      [
        ["https://a/alone/inbox", [["https://a/alone", false]]],
        ["https://a/blind/inbox", [["https://a/blind", false]]],
        [
          shared,
          [
            ["https://a/named", true],
            ["https://a/follower", true],
          ],
        ],
        ["https://a/member/inbox", [["https://a/member", false]]],
      ],
    );
  });
});

describe("rawProperties()", () => {
  it("leaves out keywords and terms no context defines, at any depth", () => {
    assert.deepEqual(
      rawProperties({
        "@id": "https://a/1",
        "@type": [`${AS}#Like`],
        "_:undefined": [{ "@value": 1 }],
        [`${EX}term`]: [
          {
            "@id": "https://a/node",
            "_:undefined": [{ "@value": 2 }],
            [`${EX}deep`]: [{ "_:undefined": [{ "@value": 3 }] }],
          },
        ],
        // A JSON literal holds no properties, whatever its keys look like.
        [`${EX}json`]: [{ "@type": "@json", "@value": { "_:kept": 1 } }],
      }),
      [
        [`${EX}term`, [{ "@id": "https://a/node", [`${EX}deep`]: [{}] }]],
        [`${EX}json`, [{ "@type": "@json", "@value": { "_:kept": 1 } }]],
      ],
    );
    assert.deepEqual(rawProperties([]), []);
    assert.deepEqual(rawProperties(null), []);
  });
});

describe("withExtensionProperties()", () => {
  const parse = async (document: JsonObject) => {
    const activity = await Activity.fromJsonLd(structuredClone(document));
    return await withExtensionProperties(activity, document);
  };
  const serialized = async (activity: Activity) =>
    await expandedRoot(
      JSON.stringify(await activity.toJsonLd({ format: "compact" })),
    );

  it("keeps extension properties at every depth of what Fedify knows", async () => {
    const document = {
      "@context": EXTENDED_CONTEXT,
      id: "https://local.example/activities/1",
      type: "Create",
      actor: SENDER_IRI,
      exTerm: "of the activity",
      undefinedTerm: "not sent",
      object: {
        id: "https://local.example/notes/1",
        type: "Note",
        content: "x",
        exTerm: "of the note",
        undefinedTerm: "not sent",
        attachment: [
          {
            type: "Document",
            url: "https://local.example/a.png",
            exTerm: "of the attachment",
          },
        ],
        tag: [
          {
            type: "Mention",
            href: "https://remote.example/users/bob",
            exTerm: "of the tag",
          },
        ],
      },
    };
    const root = await serialized(await parse(document));
    const termOf = (node: unknown) =>
      (node as Record<string, unknown>)[`${EX}term`];
    const first = (node: unknown, property: string) =>
      ((node as Record<string, unknown>)[`${AS}#${property}`] as unknown[])[0];
    assert.deepEqual(termOf(root), [{ "@value": "of the activity" }]);
    const note = first(root, "object");
    assert.deepEqual(termOf(note), [{ "@value": "of the note" }]);
    assert.deepEqual(termOf(first(note, "attachment")), [
      { "@value": "of the attachment" },
    ]);
    assert.deepEqual(termOf(first(note, "tag")), [{ "@value": "of the tag" }]);
    assert.ok(!JSON.stringify(root).includes("not sent"));

    // Without writing them back, Fedify sends none of them.
    const plain = await Activity.fromJsonLd(structuredClone(document));
    assert.ok(!JSON.stringify(await serialized(plain)).includes(`${EX}term`));
  });

  it("sends an activity as parsed when its document does not expand", async () => {
    const activity = await Activity.fromJsonLd({
      "@context": AS,
      id: "https://local.example/activities/1",
      type: "Like",
      actor: SENDER_IRI,
      object: "https://remote.example/notes/1",
    });
    assert.equal(
      await withExtensionProperties(activity, {
        "@context": "https://unloaded.example/context",
      }),
      activity,
    );
  });
});

describe("resolveTargets()", () => {
  const sender = {
    id: localActorId as Uuid,
    iri: SENDER_IRI,
    instanceId: localInstanceId as Uuid,
    origin: new URL(new URL(SENDER_IRI).origin),
  };

  it("keeps each actor and unresolved IRI once however often reached", async () => {
    /** @returns A collection listing two actors, a missing IRI, and the next. */
    const link = (base: string, index: number, last: number) => ({
      "@context": AS,
      id: `${base}/c${index}`,
      type: "Collection",
      items: [
        storedActorIri(0),
        storedActorIri(1),
        `${base}/gone`,
        ...(index < last ? [`${base}/c${index + 1}`] : []),
      ],
    });
    const documents: Documents = (base) => ({
      "/c0": link(base, 0, 2),
      "/c1": link(base, 1, 2),
      "/c2": link(base, 2, 2),
    });
    await withRemote(documents, async ({ base }) => {
      await withEnvironment(async (env) => {
        await storeActors(env.db, 2);
        const named = [0, 1, 2].map((index) => `${base}/c${index}`);
        // Each target reaches the chain below it again.
        const { recipients, unresolved } = await resolveTargets(
          env,
          sender,
          named.map((iri) => ({ iri })),
        );

        assert.deepEqual(
          recipients.map(
            ({ actorIri, addressedDirectly, collectionIris, listedByIris }) => [
              actorIri,
              addressedDirectly,
              collectionIris,
              listedByIris,
            ],
          ),
          [
            [storedActorIri(0), false, named, named],
            [storedActorIri(1), false, named, named],
          ],
        );
        assert.deepEqual(
          unresolved.map(
            ({ iri, reason, addressedDirectly, viaCollectionIris }) => [
              iri,
              reason,
              addressedDirectly,
              viaCollectionIris,
            ],
          ),
          [[`${base}/gone`, "not_found", false, named]],
        );
      });
    });
  });

  it("resolves targets together as it resolves each alone", async () => {
    // The collections c0 and c1 list each other, c2 lists them with c3 and
    // c4, and c8 lists c2; c3 is left incomplete by a document past the size
    // limit, c4 hides its items, and c5 stops at its item limit below c6 and
    // c7.  Every target but c0 and c7 reaches collections whose members an
    // earlier target expanded, and takes what was found there instead of
    // walking them again, so it has to find what it finds resolved alone.
    const documents: Documents = (base) => {
      const at = (name: string) => `${base}/${name}`;
      return {
        "/c0": listing(base, "c0", [at("c1"), storedActorIri(0)]),
        "/c1": listing(base, "c1", [at("c0"), storedActorIri(1), at("gone")]),
        "/c2": listing(base, "c2", [
          at("c0"),
          at("c3"),
          at("c4"),
          storedActorIri(2),
        ]),
        "/c3": listing(base, "c3", [
          at("note"),
          at("gone"),
          at("large"),
          storedActorIri(2),
          storedActorIri(3),
        ]),
        "/c4": {
          "@context": AS,
          id: at("c4"),
          type: "Collection",
          totalItems: 5,
        },
        "/c5": listing(
          base,
          "c5",
          Array.from({ length: 1001 }, () => storedActorIri(0)),
        ),
        "/c6": listing(base, "c6", [at("c5"), storedActorIri(3)]),
        "/c7": listing(base, "c7", [at("c6")]),
        "/c8": listing(base, "c8", [at("c2")]),
        "/note": { "@context": AS, id: at("note"), type: "Note" },
        "/large": {
          ...person(base, "large"),
          summary: "x".repeat(MAXIMUM_DOCUMENT_BYTES),
        },
      };
    };
    await withRemote(documents, async ({ base }) => {
      await withEnvironment(async (env) => {
        await storeActors(env.db, 4);
        const at = (...names: string[]) =>
          names.map((name) => `${base}/${name}`);
        const targets = at(
          "c0",
          "c1",
          "c2",
          "c3",
          "c4",
          "c7",
          "c6",
          "c5",
          "c8",
        ).map((iri) => ({ iri }));
        const together = await resolveTargets(env, sender, targets);
        const alone: Resolution[] = [];
        for (const target of targets) {
          alone.push(await resolveTargets(env, sender, [target]));
        }

        assert.deepEqual(together, {
          recipients: mergeRecipients(
            alone.flatMap(({ recipients }) => recipients),
          ),
          collections: alone.flatMap(({ collections }) => collections),
          unresolved: mergeUnresolved(
            alone.flatMap(({ unresolved }) => unresolved),
          ),
        });
        assert.deepEqual(
          together.recipients.map(
            ({ actorIri, collectionIris, listedByIris }) => [
              actorIri,
              collectionIris,
              listedByIris,
            ],
          ),
          [
            [storedActorIri(1), at("c0", "c1", "c2", "c8"), at("c1")],
            [
              storedActorIri(0),
              at("c0", "c1", "c2", "c5", "c6", "c7", "c8"),
              at("c0", "c5"),
            ],
            [storedActorIri(2), at("c2", "c3", "c8"), at("c2", "c3")],
            [
              storedActorIri(3),
              at("c2", "c3", "c6", "c7", "c8"),
              at("c3", "c6"),
            ],
          ],
        );
        assert.deepEqual(
          together.collections.map(({ collectionIri }) => collectionIri),
          at("c0", "c1"),
        );
        assert.deepEqual(
          together.unresolved.map(
            ({ iri, reason, addressedDirectly, viaCollectionIris }) => [
              iri,
              reason,
              addressedDirectly,
              viaCollectionIris,
            ],
          ),
          [
            [
              `${base}/gone`,
              "not_found",
              false,
              at("c0", "c1", "c2", "c3", "c8"),
            ],
            [`${base}/note`, "unsupported_type", false, at("c2", "c3", "c8")],
            [`${base}/large`, "limit_exceeded", false, at("c2", "c3", "c8")],
            [`${base}/c4`, "not_enumerable", true, at("c2", "c8")],
            [`${base}/c5`, "limit_exceeded", true, at("c6", "c7")],
          ],
        );
      });
    });
  });

  it("stops where the actor limit stopped a collection taken again", async () => {
    // The collection c1 lists 500 actors and then c2, which lists 501 more
    // and then one of c1's, so the actor limit stops c2 at its last 2.  It
    // stops there whenever c2 is walked, so the targets after c0 take what
    // was found instead: the limit met in c2 for each of them, and nothing
    // past where it stopped, not even an actor reached another way.
    const actors = storedActorIris(1001);
    const documents: Documents = (base) => ({
      "/c0": listing(base, "c0", [`${base}/c1`]),
      "/c1": listing(base, "c1", [...actors.slice(0, 500), `${base}/c2`]),
      "/c2": listing(base, "c2", [...actors.slice(500), storedActorIri(0)]),
    });
    await withRemote(documents, async ({ base }) => {
      await withEnvironment(async (env) => {
        await storeActors(env.db, 1001);
        const named = [0, 1, 2].map((index) => `${base}/c${index}`);
        const { recipients, collections, unresolved } = await resolveTargets(
          env,
          sender,
          named.map((iri) => ({ iri })),
        );

        assert.deepEqual(
          recipients.map(({ actorIri, collectionIris, listedByIris }) => [
            actorIri,
            collectionIris,
            listedByIris,
          ]),
          actors
            .slice(0, 1000)
            .map((actor, index) =>
              index < 500
                ? [actor, named.slice(0, 2), [named[1]]]
                : [actor, named, [named[2]]],
            ),
        );
        assert.deepEqual(collections, []);
        assert.deepEqual(
          unresolved.map(
            ({ iri, reason, addressedDirectly, viaCollectionIris }) => [
              iri,
              reason,
              addressedDirectly,
              viaCollectionIris,
            ],
          ),
          [[named[2], "limit_exceeded", true, named.slice(0, 2)]],
        );
      });
    });
  });

  it("rejects an abort with no target to resolve", async () => {
    const reason = new Error("The server is shutting down.");
    await withEnvironment(async (env) => {
      await assert.rejects(
        resolveTargets(env, sender, [], { signal: AbortSignal.abort(reason) }),
        (error) => error === reason,
      );
    });
  });
});

describe("planDelivery()", () => {
  it("resolves actors and collections without sending anything", async () => {
    await withRemote(DOCUMENTS, async ({ base, delivered }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(
          env,
          ["bob", "friends", "nobody", "gone"].map((name) => `${base}/${name}`),
        );
        const { id, status } = await plan(env, activityId);

        assert.equal(status, "pending");
        const stored = await env.db.query.deliveryPlans.findFirst({
          where: { id },
          with: {
            destinations: {
              orderBy: { inboxUrl: "asc" },
              with: {
                recipients: {
                  orderBy: { actorIri: "asc" },
                  with: { collections: true },
                },
              },
            },
            collections: { orderBy: { collectionIri: "asc" } },
            unresolvedTargets: true,
          },
        });
        assert.deepEqual(
          stored!.destinations.map(({ inboxUrl, recipients }) => [
            inboxUrl,
            recipients.map(({ actorIri }) => actorIri),
          ]),
          // Friends is not the sender's followers, so a server reading the
          // shared inbox would not find its members in the body.
          [
            [`${base}/bob/inbox`, [`${base}/bob`]],
            [`${base}/carol/inbox`, [`${base}/carol`]],
            [`${base}/dave/inbox`, [`${base}/dave`]],
          ],
        );
        assert.deepEqual(
          stored!.destinations[1]!.recipients[0]!.collections.map(
            ({ collectionIri }) => collectionIri,
          ),
          [`${base}/friends`],
        );
        assert.deepEqual(
          stored!.collections.map(({ collectionIri, recipientCount }) => [
            collectionIri,
            recipientCount,
          ]),
          [
            [`${base}/friends`, 2],
            [`${base}/nobody`, 0],
          ],
        );
        // The friends collection lists itself: an item, but no recipient.
        assert.deepEqual(await collectionCounts(env.db, id), [
          [`${base}/friends`, 2, 3, 3],
          [`${base}/nobody`, 0, 0, 0],
        ]);
        assert.deepEqual(
          stored!.unresolvedTargets.map(({ iri, reason, statusCode }) => [
            iri,
            reason,
            statusCode,
          ]),
          [[`${base}/gone`, "not_found", 404]],
        );
        assert.equal(await env.db.$count(schema.collectionItems), 0);
        assert.equal(await env.db.$count(schema.activityDeliveries), 0);
        assert.deepEqual(delivered, []);
      });
    });
  });

  it("stops at the collection request limit", async () => {
    const pages: Documents = (base) => endlessCollection(base, "long");
    await withRemote(pages, async ({ base, fetched }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/long`]);
        const { id } = await plan(env, activityId);

        const unresolved =
          await env.db.query.deliveryPlanUnresolvedTargets.findMany({
            where: { planId: id },
          });
        assert.deepEqual(
          unresolved.map(({ iri, reason }) => [iri, reason]),
          [[`${base}/long`, "limit_exceeded"]],
        );
        assert.equal(fetched.length, 64);
        assert.equal(await env.db.$count(schema.deliveryPlanCollections), 0);
      });
    });
  });

  it("charges a target to the request limit once it is a collection", async () => {
    const documents: Documents = (base) => ({
      ...endlessCollection(base, "long"),
      "/second": {
        "@context": AS,
        id: `${base}/second`,
        type: "Collection",
        first: `${base}/second/0`,
      },
      "/second/0": {
        "@context": AS,
        id: `${base}/second/0`,
        type: "CollectionPage",
        items: [`${base}/carol`],
      },
      "/bob": person(base, "bob"),
      "/carol": person(base, "carol"),
    });
    await withRemote(documents, async ({ base, fetched }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [
          `${base}/long`,
          `${base}/second`,
          `${base}/bob`,
        ]);
        const { id } = await plan(env, activityId);

        assert.deepEqual(await unresolvedTargets(env.db, id), [
          [`${base}/long`, "limit_exceeded"],
          [`${base}/second`, "limit_exceeded"],
        ]);
        // The second collection is fetched to learn its type, but no page.
        assert.equal(fetched.filter((path) => path === "/second").length, 1);
        assert.ok(!fetched.includes("/second/0"));
        // An actor is no collection request, so it resolves past the limit.
        assert.deepEqual(await recipientIris(env.db, id), [`${base}/bob`]);
        assert.equal(fetched.length, 66);
        assert.deepEqual(await resolvedCollections(env.db, id), []);
      });
    });
  });

  it("reads a page named as a target to its own items only", async () => {
    const documents: Documents = (base) => ({
      "/window": {
        "@context": AS,
        id: `${base}/window`,
        type: "CollectionPage",
        items: [`${base}/bob`],
        next: `${base}/window/next`,
      },
      "/window/next": {
        "@context": AS,
        id: `${base}/window/next`,
        type: "CollectionPage",
        items: [`${base}/carol`],
      },
      "/bob": person(base, "bob"),
      "/carol": person(base, "carol"),
    });
    await withRemote(documents, async ({ base, fetched }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/window`]);
        const { id } = await plan(env, activityId);

        assert.deepEqual(await recipientIris(env.db, id), [`${base}/bob`]);
        assert.deepEqual(await resolvedCollections(env.db, id), [
          [`${base}/window`, 1],
        ]);
        assert.deepEqual(await unresolvedTargets(env.db, id), []);
        assert.deepEqual(fetched, ["/window", "/bob"]);
      });
    });
  });

  it("stops at the recipient limit within a collection", async () => {
    const documents: Documents = (base) => ({
      "/crowd": {
        "@context": AS,
        id: `${base}/crowd`,
        type: "Collection",
        items: storedActorIris(1001),
      },
    });
    await withRemote(documents, async ({ base, fetched }) => {
      await withEnvironment(async (env) => {
        await storeActors(env.db, 1001);
        const activityId = await saveActivity(env, [`${base}/crowd`]);
        const { id } = await plan(env, activityId);

        assert.deepEqual(await unresolvedTargets(env.db, id), [
          [`${base}/crowd`, "limit_exceeded"],
        ]);
        assert.deepEqual(await resolvedCollections(env.db, id), []);
        const recipients = await recipientIris(env.db, id);
        assert.equal(recipients.length, 1000);
        assert.ok(!recipients.includes(storedActorIri(1000)));
        // Stored actors are read without a request.
        assert.deepEqual(fetched, ["/crowd"]);
      });
    });
  });

  it("stops at the item limit of a collection that repeats an actor", async () => {
    const documents: Documents = (base) => ({
      "/echo": {
        "@context": AS,
        id: `${base}/echo`,
        type: "Collection",
        items: [
          ...Array.from({ length: 1000 }, () => storedActorIri(0)),
          storedActorIri(1),
        ],
      },
    });
    await withRemote(documents, async ({ base }) => {
      await withEnvironment(async (env) => {
        await storeActors(env.db, 2);
        const activityId = await saveActivity(env, [`${base}/echo`]);
        const { id } = await plan(env, activityId);

        assert.deepEqual(await unresolvedTargets(env.db, id), [
          [`${base}/echo`, "limit_exceeded"],
        ]);
        assert.deepEqual(await resolvedCollections(env.db, id), []);
        // Only one actor is met, but the items past the limit are not read.
        assert.deepEqual(await recipientIris(env.db, id), [storedActorIri(0)]);
      });
    });
  });

  it("stops at the item limit on the last page", async () => {
    // One actor repeated, so that the limit of actors does not stop it first.
    const documents: Documents = (base) => ({
      "/pages": paged(base, "pages", "pages/1"),
      "/pages/1": {
        "@context": AS,
        id: `${base}/pages/1`,
        type: "CollectionPage",
        items: Array.from({ length: 600 }, () => storedActorIri(0)),
        next: `${base}/pages/2`,
      },
      "/pages/2": {
        "@context": AS,
        id: `${base}/pages/2`,
        type: "CollectionPage",
        items: [
          ...Array.from({ length: 400 }, () => storedActorIri(0)),
          storedActorIri(1),
        ],
      },
    });
    await withRemote(documents, async ({ base, fetched }) => {
      await withEnvironment(async (env) => {
        await storeActors(env.db, 2);
        const activityId = await saveActivity(env, [`${base}/pages`]);
        const { id } = await plan(env, activityId);

        assert.deepEqual(await unresolvedTargets(env.db, id), [
          [`${base}/pages`, "limit_exceeded"],
        ]);
        assert.deepEqual(await resolvedCollections(env.db, id), []);
        assert.deepEqual(await recipientIris(env.db, id), [storedActorIri(0)]);
        assert.deepEqual(fetched, ["/pages", "/pages/1", "/pages/2"]);
      });
    });
  });

  it("leaves the pages after the item limit unread", async () => {
    const documents: Documents = (base) => ({
      "/full": {
        "@context": AS,
        id: `${base}/full`,
        type: "Collection",
        items: storedActorIris(1000),
        first: `${base}/full/1`,
      },
      "/full/1": {
        "@context": AS,
        id: `${base}/full/1`,
        type: "CollectionPage",
        items: [],
      },
    });
    await withRemote(documents, async ({ base, fetched }) => {
      await withEnvironment(async (env) => {
        await storeActors(env.db, 1000);
        const activityId = await saveActivity(env, [`${base}/full`]);
        const { id } = await plan(env, activityId);

        assert.deepEqual(await unresolvedTargets(env.db, id), [
          [`${base}/full`, "limit_exceeded"],
        ]);
        assert.equal((await recipientIris(env.db, id)).length, 1000);
        assert.deepEqual(fetched, ["/full"]);
      });
    });
  });

  it("refuses a document past the size limit", async () => {
    /** @returns An actor whose document has as many bytes of JSON text. */
    const sized = (base: string, name: string, bytes: number) => {
      const document = { ...person(base, name), summary: "" };
      const padding = bytes - Buffer.byteLength(JSON.stringify(document));
      return { ...document, summary: "x".repeat(padding) };
    };
    const documents: Documents = (base) => ({
      "/fits": sized(base, "fits", MAXIMUM_DOCUMENT_BYTES),
      "/large": sized(base, "large", MAXIMUM_DOCUMENT_BYTES + 1),
    });
    await withRemote(documents, async ({ base }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [
          `${base}/fits`,
          `${base}/large`,
        ]);
        const { id } = await plan(env, activityId);

        assert.deepEqual(await recipientIris(env.db, id), [`${base}/fits`]);
        assert.deepEqual(await unresolvedErrors(env.db, id), [
          [
            `${base}/large`,
            "limit_exceeded",
            `DocumentTooLargeError: The document of ${base}/large has ` +
              `${MAXIMUM_DOCUMENT_BYTES + 1} bytes, more than the ` +
              `${MAXIMUM_DOCUMENT_BYTES} bytes a plan reads.`,
          ],
        ]);
      });
    });
  });

  it("resolves a collection of as many actors as the limit", async () => {
    const documents: Documents = (base) => ({
      "/thousand": {
        "@context": AS,
        id: `${base}/thousand`,
        type: "Collection",
        items: storedActorIris(1000),
      },
    });
    await withRemote(documents, async ({ base }) => {
      await withEnvironment(async (env) => {
        await storeActors(env.db, 1000);
        const activityId = await saveActivity(env, [`${base}/thousand`]);
        const { id } = await plan(env, activityId);

        assert.deepEqual(await unresolvedTargets(env.db, id), []);
        assert.deepEqual(await resolvedCollections(env.db, id), [
          [`${base}/thousand`, 1000],
        ]);
        assert.equal((await recipientIris(env.db, id)).length, 1000);
      });
    });
  });

  it("leaves pages past the item limit unread and unresolved", async () => {
    const documents: Documents = (base) => ({
      "/capped": {
        "@context": AS,
        id: `${base}/capped`,
        type: "Collection",
        first: `${base}/capped/0`,
      },
      // Public is no recipient, but it is an item read all the same.
      "/capped/0": {
        "@context": AS,
        id: `${base}/capped/0`,
        type: "CollectionPage",
        items: [
          `${base}/bob`,
          ...Array.from({ length: 1000 }, () => PUBLIC_IRI),
        ],
        next: `${base}/capped/1`,
      },
      "/capped/1": {
        "@context": AS,
        id: `${base}/capped/1`,
        type: "CollectionPage",
        items: [`${base}/carol`],
      },
      "/bob": person(base, "bob"),
      "/carol": person(base, "carol"),
    });
    await withRemote(documents, async ({ base, fetched }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/capped`]);
        const { id } = await plan(env, activityId);

        assert.deepEqual(await unresolvedTargets(env.db, id), [
          [`${base}/capped`, "limit_exceeded"],
        ]);
        assert.deepEqual(await resolvedCollections(env.db, id), []);
        // What was read before the stop is still delivered to.
        assert.deepEqual(await recipientIris(env.db, id), [`${base}/bob`]);
        assert.deepEqual(fetched, ["/capped", "/capped/0", "/bob"]);
      });
    });
  });

  it("leaves local items past the item limit unread and unresolved", async () => {
    await withEnvironment(async (env) => {
      const ids = await storeActors(env.db, 1001);
      const followers = await env.db.query.actorCollectionReferences.findFirst({
        where: { actorId: localActorId, role: "followers" },
      });
      // The sender is no recipient, but it is an item read all the same.
      await env.db.insert(schema.collectionItems).values(
        [localActorId, ...ids].map((itemId, position) => ({
          collectionId: followers!.collectionId,
          itemId,
          position,
        })),
      );
      const activityId = await saveActivity(env, [`${SENDER_IRI}/followers`]);
      const { id } = await plan(env, activityId);

      assert.deepEqual(await unresolvedTargets(env.db, id), [
        [`${SENDER_IRI}/followers`, "limit_exceeded"],
      ]);
      assert.deepEqual(await resolvedCollections(env.db, id), []);
      // What was read before the stop is still delivered to.
      const recipients = await recipientIris(env.db, id);
      assert.equal(recipients.length, 999);
      assert.ok(recipients.includes(storedActorIri(998)));
      assert.ok(!recipients.includes(storedActorIri(999)));
    });
  });

  it("leaves a collection that gives no items unresolved", async () => {
    const documents: Documents = (base) => ({
      "/counted": {
        "@context": AS,
        id: `${base}/counted`,
        type: "OrderedCollection",
        totalItems: 3,
      },
      "/opaque": {
        "@context": AS,
        id: `${base}/opaque`,
        type: "Collection",
      },
    });
    await withRemote(documents, async ({ base }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [
          `${base}/counted`,
          `${base}/opaque`,
        ]);
        const { id } = await plan(env, activityId);

        assert.deepEqual(await unresolvedTargets(env.db, id), [
          [`${base}/counted`, "not_enumerable"],
          [`${base}/opaque`, "not_enumerable"],
        ]);
        assert.deepEqual(await resolvedCollections(env.db, id), []);
        assert.equal(
          codeOf(await confirm(env, id, uuidV7(), false)),
          "unresolved_targets",
        );
      });
    });
  });

  it("leaves an actor without an inbox unresolved", async () => {
    const documents: Documents = (base) => ({
      "/inboxless": {
        "@context": AS,
        id: `${base}/inboxless`,
        type: "Person",
      },
    });
    await withRemote(documents, async ({ base }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/inboxless`]);
        const { id } = await plan(env, activityId);

        assert.deepEqual(await unresolvedTargets(env.db, id), [
          [`${base}/inboxless`, "no_inbox"],
        ]);
        assert.deepEqual(await recipientIris(env.db, id), []);
        assert.equal(await env.db.$count(schema.deliveryPlanDestinations), 0);
      });
    });
  });

  it("plans a stored inbox by the URL it is delivered to", async () => {
    await withRemote(DOCUMENTS, async ({ base }) => {
      await withEnvironment(async (env) => {
        const { id } = await plan(env, await saveOddlySpelled(env, base));

        // Two spellings of one shared inbox are one destination.
        assert.deepEqual(await planDestinations(env.db, id), [
          [`${base}/p1/inbox`, [`${base}/p1`]],
          [`${base}/shared`, [`${base}/p2`, `${base}/p3`]],
        ]);
        assert.deepEqual(await unresolvedTargets(env.db, id), []);
      });
    });
  });

  it("leaves an actor whose stored inbox is no URL unresolved", async () => {
    await withRemote(DOCUMENTS, async ({ base }) => {
      await withEnvironment(async (env) => {
        await storeActor(env.db, `${base}/broken`, "not a url");
        const activityId = await saveActivity(env, [
          `${base}/broken`,
          `${base}/bob`,
        ]);
        const { id } = await plan(env, activityId);

        const unresolved =
          await env.db.query.deliveryPlanUnresolvedTargets.findMany({
            where: { planId: id },
          });
        assert.deepEqual(
          unresolved.map(({ iri, reason }) => [iri, reason]),
          [[`${base}/broken`, "no_inbox"]],
        );
        assert.match(
          unresolved[0]!.error ?? "",
          /not a url.+not an HTTP\(S\) URL/u,
        );
        assert.deepEqual(await planDestinations(env.db, id), [
          [`${base}/bob/inbox`, [`${base}/bob`]],
        ]);
      });
    });
  });

  it("reads each page of a cycle once and resolves the collection", async () => {
    const documents: Documents = (base) => ({
      "/bob": person(base, "bob"),
      "/carol": person(base, "carol"),
      // A page that leads on to a page leading back to it.
      "/two": paged(base, "two", "two/a"),
      "/two/a": page(base, "two/a", ["bob"], "two/b"),
      "/two/b": page(base, "two/b", ["carol"], "two/a"),
      // A page that leads on to itself.
      "/one": paged(base, "one", "one/a"),
      "/one/a": page(base, "one/a", ["bob"], "one/a"),
      // A page that leads back to its collection.
      "/back": paged(base, "back", "back/a"),
      "/back/a": page(base, "back/a", ["bob"], "back"),
    });
    await withRemote(documents, async ({ base, fetched }) => {
      await withEnvironment(async (env) => {
        for (const [name, pages, members] of [
          ["two", ["two/a", "two/b"], ["bob", "carol"]],
          ["one", ["one/a"], ["bob"]],
          ["back", ["back/a"], ["bob"]],
        ] as const) {
          const activityId = await saveActivity(env, [`${base}/${name}`]);
          fetched.splice(0);
          const { id } = await plan(env, activityId);

          assert.deepEqual(
            fetched,
            [name, ...pages, ...members].map((path) => `/${path}`),
            name,
          );
          assert.deepEqual(
            await resolvedCollections(env.db, id),
            [[`${base}/${name}`, members.length]],
            name,
          );
          assert.deepEqual(await unresolvedTargets(env.db, id), [], name);
        }
      });
    });
  });

  it("resolves collections that list each other", async () => {
    const documents: Documents = (base) => ({
      "/bob": person(base, "bob"),
      "/carol": person(base, "carol"),
      "/x": collection(base, "x", ["bob", "y"]),
      "/y": collection(base, "y", ["carol", "x"]),
    });
    await withRemote(documents, async ({ base, fetched }) => {
      await withEnvironment(async (env) => {
        const alone = await saveActivity(env, [`${base}/x`]);
        fetched.splice(0);
        const { id } = await plan(env, alone);

        assert.deepEqual(await resolvedCollections(env.db, id), [
          [`${base}/x`, 2],
        ]);
        assert.deepEqual(await unresolvedTargets(env.db, id), []);
        assert.deepEqual(fetched.toSorted(), ["/bob", "/carol", "/x", "/y"]);

        const both = await saveActivity(env, [`${base}/x`, `${base}/y`]);
        fetched.splice(0);
        const second = await plan(env, both);

        assert.deepEqual(await resolvedCollections(env.db, second.id), [
          [`${base}/x`, 2],
          [`${base}/y`, 2],
        ]);
        assert.deepEqual(await unresolvedTargets(env.db, second.id), []);
        assert.deepEqual(await recipientCollections(env.db, second.id), [
          [`${base}/bob`, [`${base}/x`, `${base}/y`]],
          [`${base}/carol`, [`${base}/x`, `${base}/y`]],
        ]);
        assert.deepEqual(fetched.toSorted(), ["/bob", "/carol", "/x", "/y"]);
      });
    });
  });

  it("leaves a collection that lists items without an ID unresolved", async () => {
    const documents: Documents = (base) => ({
      "/bob": person(base, "bob"),
      "/carol": person(base, "carol"),
      "/mixed": {
        "@context": AS,
        id: `${base}/mixed`,
        type: "Collection",
        items: [
          `${base}/bob`,
          { type: "Person", inbox: `${base}/anonymous/inbox` },
          { type: "Collection", items: [`${base}/carol`] },
        ],
      },
      "/paged": paged(base, "paged", "paged/0"),
      "/paged/0": {
        ...page(base, "paged/0", []),
        items: [
          `${base}/bob`,
          { type: "Person", inbox: `${base}/anonymous/inbox` },
        ],
      },
    });
    await withRemote(documents, async ({ base, fetched }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [
          `${base}/mixed`,
          `${base}/paged`,
        ]);
        const { id } = await plan(env, activityId);

        assert.deepEqual(await unresolvedErrors(env.db, id), [
          [
            `${base}/mixed`,
            "not_enumerable",
            "2 items of the collection have no ID.",
          ],
          [
            `${base}/paged`,
            "not_enumerable",
            "1 item of the collection has no ID.",
          ],
        ]);
        // What has an IRI is still delivered to.
        assert.deepEqual(await recipientIris(env.db, id), [`${base}/bob`]);
        assert.deepEqual(await collectionCounts(env.db, id), []);
        // An embedded collection without an ID is not read in place.
        assert.ok(!fetched.includes("/carol"));
        assert.equal(
          codeOf(await confirm(env, id, uuidV7(), false)),
          "unresolved_targets",
        );
      });
    });
  });

  it("reads items embedded with an ID by their IRIs", async () => {
    const documents: Documents = (base) => ({
      "/bob": person(base, "bob"),
      "/carol": person(base, "carol"),
      "/embedded": {
        "@context": AS,
        id: `${base}/embedded`,
        type: "Collection",
        items: [
          { id: `${base}/bob`, type: "Person" },
          { id: `${base}/carol`, type: "Person" },
        ],
      },
    });
    await withRemote(documents, async ({ base, fetched }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/embedded`]);
        fetched.splice(0);
        const { id } = await plan(env, activityId);

        assert.deepEqual(await unresolvedTargets(env.db, id), []);
        assert.deepEqual(await collectionCounts(env.db, id), [
          [`${base}/embedded`, 2, 2, null],
        ]);
        assert.deepEqual(fetched, ["/embedded", "/bob", "/carol"]);
      });
    });
  });

  it("records how many items a collection lists and declares", async () => {
    const documents: Documents = (base) => ({
      "/bob": person(base, "bob"),
      "/carol": person(base, "carol"),
      // Fewer items than declared, listed in place and on a page.
      "/short": { ...collection(base, "short", ["bob"]), totalItems: 3 },
      "/pshort": { ...paged(base, "pshort", "pshort/0"), totalItems: 3 },
      "/pshort/0": page(base, "pshort/0", ["bob"]),
      // More items than declared.
      "/over": { ...collection(base, "over", ["bob", "carol"]), totalItems: 1 },
      // No count declared, and an item that names no recipient.
      "/plain": {
        "@context": AS,
        id: `${base}/plain`,
        type: "Collection",
        items: [`${base}/bob`, PUBLIC_IRI],
      },
      // A page's `totalItems` counts the collection it is part of.
      "/window": {
        ...page(base, "window", ["bob"]),
        totalItems: 10,
      },
      // The same item on two pages.
      "/twice": paged(base, "twice", "twice/0"),
      "/twice/0": page(base, "twice/0", ["bob"], "twice/1"),
      "/twice/1": page(base, "twice/1", ["bob", "carol"]),
    });
    await withRemote(documents, async ({ base }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(
          env,
          ["short", "pshort", "over", "plain", "window", "twice"].map(
            (name) => `${base}/${name}`,
          ),
        );
        const { id } = await plan(env, activityId);

        assert.deepEqual(await collectionCounts(env.db, id), [
          [`${base}/over`, 2, 2, 1],
          [`${base}/plain`, 1, 2, null],
          [`${base}/pshort`, 1, 1, 3],
          [`${base}/short`, 1, 1, 3],
          [`${base}/twice`, 2, 2, null],
          [`${base}/window`, 1, 1, null],
        ]);
        // A count that disagrees leaves nothing unresolved.
        assert.deepEqual(await unresolvedTargets(env.db, id), []);
        assert.equal(codeOf(await confirm(env, id, uuidV7(), false)), "ok");
      });
    });
  });

  it("counts the stored items of a local collection", async () => {
    await withEnvironment(async (env) => {
      const ids = await storeActors(env.db, 3);
      const followers = await env.db.query.actorCollectionReferences.findFirst({
        where: { actorId: localActorId, role: "followers" },
      });
      // The sender is no recipient, but it is an item all the same.
      await env.db.insert(schema.collectionItems).values(
        [localActorId, ...ids].map((itemId, position) => ({
          collectionId: followers!.collectionId,
          itemId,
          position,
        })),
      );
      const activityId = await saveActivity(env, [`${SENDER_IRI}/followers`]);
      const { id } = await plan(env, activityId);

      assert.deepEqual(await collectionCounts(env.db, id), [
        [`${SENDER_IRI}/followers`, 3, 4, null],
      ]);
    });
  });

  it("stores nothing when the signal aborts while planning", async () => {
    const reason = new Error("The client went away.");
    const controller = new AbortController();
    let armed = false;
    await withRemote(
      DOCUMENTS,
      async ({ base, fetched }) => {
        await withEnvironment(async (env) => {
          const activityId = await saveActivity(env, [`${base}/friends`]);
          const earlier = await plan(env, activityId);
          fetched.splice(0);
          armed = true;

          await withoutUnhandledRejections(async () => {
            await assert.rejects(
              planDelivery(
                env,
                PRINCIPAL,
                { activityId },
                { signal: controller.signal },
              ),
              (error) => error === reason,
            );
          });
          // Nothing is fetched past the request that saw the abort.
          assert.deepEqual(fetched, ["/friends", "/carol"]);
          const plans = await env.db.query.deliveryPlans.findMany({
            where: { activityId },
          });
          assert.deepEqual(
            plans.map(({ id, status }) => [id, status]),
            [[earlier.id, "pending"]],
          );
        });
      },
      (path) => {
        if (armed && path === "/carol") controller.abort(reason);
      },
    );
  });

  it("stores nothing when the signal aborts as the plan is stored", async () => {
    const reason = new Error("The client went away.");
    const controller = new AbortController();
    await withRemote(DOCUMENTS, async ({ base }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/bob`]);
        const earlier = await plan(env, activityId);
        const aborting = {
          ...env,
          db: abortingOnTransaction(env.db, controller, reason),
        };

        await withoutUnhandledRejections(async () => {
          await assert.rejects(
            planDelivery(
              aborting,
              PRINCIPAL,
              { activityId },
              { signal: controller.signal },
            ),
            (error) => error === reason,
          );
        });
        assert.ok(controller.signal.aborted);
        const plans = await env.db.query.deliveryPlans.findMany({
          where: { activityId },
        });
        assert.deepEqual(
          plans.map(({ id, status }) => [id, status]),
          [[earlier.id, "pending"]],
        );
      });
    });
  });

  it("tells an abort rather than a refusal found while planning", async () => {
    const reason = new Error("The server is shutting down.");
    const controller = new AbortController();
    await withEnvironment(async (env) => {
      const activityId = await saveActivity(env, [storedActorIri(0)]);

      await withoutUnhandledRejections(async () => {
        await assert.rejects(
          planDelivery(
            env,
            PRINCIPAL,
            { activityId },
            {
              signal: controller.signal,
              // The activity is hidden from the principal once it aborted.
              unreadableRevisions: (ids) => {
                controller.abort(reason);
                return Promise.resolve(new Set(ids));
              },
            },
          ),
          (error) => error === reason,
        );
      });
      assert.equal(await env.db.$count(schema.deliveryPlans), 0);
    });
  });

  it("tells an abort rather than a permission revoked meanwhile", async () => {
    const reason = new Error("The server is shutting down.");
    const controller = new AbortController();
    let revoke: (() => Promise<void>) | null = null;
    await withRemote(
      DOCUMENTS,
      async ({ base }) => {
        await withEnvironment(async (env) => {
          const activityId = await saveActivity(env, [`${base}/bob`]);
          const other = await planDelivery(env, OTHER, { activityId });
          assert.ok(other.ok);
          revoke = async () => {
            await env.db
              .delete(schema.instanceMembers)
              .where(eq(schema.instanceMembers.accountId, ACCOUNT_ID));
          };
          // The signal aborts as the plan is stored, while the permission is
          // checked again.
          const aborting = {
            ...env,
            db: abortingOnTransaction(env.db, controller, reason),
          };

          await withoutUnhandledRejections(async () => {
            await assert.rejects(
              planDelivery(
                aborting,
                PRINCIPAL,
                { activityId },
                { signal: controller.signal },
              ),
              (error) => error === reason,
            );
          });
          const plans = await env.db.query.deliveryPlans.findMany({
            where: { activityId },
          });
          assert.deepEqual(
            plans.map(({ id, status }) => [id, status]),
            [[other.plan.id, "pending"]],
          );
        });
      },
      async (path) => {
        if (path === "/bob") await revoke?.();
      },
    );
  });

  it("stores nothing once the permission is revoked while planning", async () => {
    let revoke: (() => Promise<void>) | null = null;
    await withRemote(
      DOCUMENTS,
      async ({ base, fetched }) => {
        await withEnvironment(async (env) => {
          const activityId = await saveActivity(env, [`${base}/bob`]);
          const other = await planDelivery(env, OTHER, { activityId });
          assert.ok(other.ok);
          revoke = async () => {
            await env.db
              .delete(schema.instanceMembers)
              .where(eq(schema.instanceMembers.accountId, ACCOUNT_ID));
          };

          const outcome = await planDelivery(env, PRINCIPAL, { activityId });

          assert.ok(fetched.includes("/bob"));
          // The same failure as for a principal without the permission.
          assert.deepEqual(
            outcome,
            await planDelivery(env, PRINCIPAL, { activityId }),
          );
          assert.equal(codeOf(outcome), "not_instance_member");
          const plans = await env.db.query.deliveryPlans.findMany({
            where: { activityId },
          });
          assert.deepEqual(
            plans.map(({ id, status }) => [id, status]),
            [[other.plan.id, "pending"]],
          );
        });
      },
      async (path) => {
        if (path === "/bob") await revoke?.();
      },
    );
  });

  it("takes a totalItems that is no count as not declared", async () => {
    const values = {
      large: MAXIMUM_DECLARED_TOTAL_ITEMS + 1,
      negative: -1,
      fraction: 1.5,
      text: "1",
      largest: MAXIMUM_DECLARED_TOTAL_ITEMS,
      zero: 0,
    } as const;
    const documents: Documents = (base) => ({
      "/bob": person(base, "bob"),
      ...Object.fromEntries(
        Object.entries(values).map(([name, totalItems]) => [
          `/${name}`,
          { ...collection(base, name, ["bob"]), totalItems },
        ]),
      ),
    });
    await withRemote(documents, async ({ base }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(
          env,
          Object.keys(values).map((name) => `${base}/${name}`),
        );
        const { id } = await plan(env, activityId);

        assert.deepEqual(await unresolvedTargets(env.db, id), []);
        assert.deepEqual(await collectionCounts(env.db, id), [
          [`${base}/fraction`, 1, 1, null],
          [`${base}/large`, 1, 1, null],
          [`${base}/largest`, 1, 1, MAXIMUM_DECLARED_TOTAL_ITEMS],
          [`${base}/negative`, 1, 1, null],
          [`${base}/text`, 1, 1, null],
          [`${base}/zero`, 1, 1, 0],
        ]);
      });
    });
  });

  it("plans nothing with a signal that has already aborted", async () => {
    const reason = new Error("The client went away.");
    await withRemote(DOCUMENTS, async ({ base, fetched }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/bob`]);

        await withoutUnhandledRejections(async () => {
          await assert.rejects(
            planDelivery(
              env,
              PRINCIPAL,
              { activityId },
              { signal: AbortSignal.abort(reason) },
            ),
            (error) => error === reason,
          );
        });
        assert.deepEqual(fetched, []);
        assert.equal(await env.db.$count(schema.deliveryPlans), 0);
      });
    });
  });

  it("supersedes the pending plan and refuses to use it", async () => {
    await withRemote(DOCUMENTS, async ({ base }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/bob`]);
        const first = await plan(env, activityId);
        const second = await plan(env, activityId);

        assert.equal(codeOf(await confirm(env, first.id)), "plan_superseded");
        assert.equal(
          codeOf(await cancelDeliveryPlan(env, OTHER, second.id)),
          "not_plan_author",
        );
        assert.equal(
          codeOf(await cancelDeliveryPlan(env, PRINCIPAL, second.id)),
          "ok",
        );
        assert.equal(
          codeOf(await cancelDeliveryPlan(env, PRINCIPAL, second.id)),
          "plan_canceled",
        );
        assert.equal(codeOf(await confirm(env, second.id)), "plan_canceled");
      });
    });
  });

  it("plans an override with the sender's followers", async () => {
    await withRemote(DOCUMENTS, async ({ base }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/bob`]);
        const outcome = await planDelivery(env, PRINCIPAL, {
          activityId,
          override: {
            actorIds: [],
            collectionIds: [],
            includeFollowers: true,
          },
        });

        assert.ok(outcome.ok);
        const collections =
          await env.db.query.deliveryPlanCollections.findMany();
        assert.deepEqual(
          collections.map(({ collectionIri, recipientCount }) => [
            collectionIri,
            recipientCount,
          ]),
          [[`${SENDER_IRI}/followers`, 0]],
        );
        assert.equal(await env.db.$count(schema.deliveryPlanDestinations), 0);
        // An empty audience is resolved, so nothing needs to be confirmed.
        assert.equal(
          codeOf(await confirm(env, outcome.plan.id, uuidV7(), false)),
          "ok",
        );
      });
    });
  });

  it("refuses an actor ID of a collection, even in both lists", async () => {
    await withEnvironment(async (env) => {
      const activityId = await saveActivity(env, []);
      const followers = await env.db.query.actorCollectionReferences.findFirst({
        where: { actorId: localActorId, role: "followers" },
      });
      const { collectionId } = followers!;
      const planWith = (
        actorIds: readonly Uuid[],
        collectionIds: readonly Uuid[],
      ) =>
        planDelivery(env, PRINCIPAL, {
          activityId,
          override: { actorIds, collectionIds, includeFollowers: false },
        });

      assert.equal(
        codeOf(await planWith([collectionId], [collectionId])),
        "override_target_unavailable",
      );
      assert.equal(
        codeOf(await planWith([collectionId], [])),
        "override_target_unavailable",
      );
      assert.equal(await env.db.$count(schema.deliveryPlans), 0);
      // The same ID twice in one list is still one target.
      assert.equal(
        codeOf(await planWith([], [collectionId, collectionId])),
        "ok",
      );
    });
  });

  it("refuses an override past the database driver's parameter limit", async () => {
    // One more than the PostgreSQL protocol carries in a query.
    const TARGETS = 65_536;
    await withEnvironment(async (env) => {
      const activityId = await saveActivity(env, []);
      const outcome = await planDelivery(env, PRINCIPAL, {
        activityId,
        override: {
          actorIds: Array.from({ length: TARGETS }, () => uuidV7()),
          collectionIds: [],
          includeFollowers: false,
        },
      });

      assert.equal(codeOf(outcome), "parameter_limit_exceeded");
      assert.equal(await env.db.$count(schema.deliveryPlans), 0);
      // The refused query leaves the connection usable.
      assert.equal(
        codeOf(await planDelivery(env, PRINCIPAL, { activityId })),
        "ok",
      );
    });
  });

  it("reads override IDs in either letter case", async () => {
    await withRemote(DOCUMENTS, async ({ base }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, []);
        const actorIri = storedActorIri(0);
        await storeActor(
          env.db,
          actorIri,
          `${actorIri}/inbox`,
          {},
          LETTERED_ACTOR_ID,
        );
        await env.db.insert(schema.resources).values({
          id: LETTERED_COLLECTION_ID,
          iri: `${base}/friends`,
          kind: "collection",
        });
        const override = {
          actorIds: [capitals(LETTERED_ACTOR_ID), LETTERED_ACTOR_ID],
          collectionIds: [capitals(LETTERED_COLLECTION_ID)],
          includeFollowers: false,
        };
        const asked: Uuid[] = [];
        const refused = await planDelivery(
          env,
          PRINCIPAL,
          { activityId, override },
          {
            unavailableTargets: (ids) => {
              asked.push(...ids);
              return Promise.resolve(
                new Set([capitals(LETTERED_COLLECTION_ID)]),
              );
            },
          },
        );

        // A target unavailable in any spelling stays unavailable.
        assert.equal(codeOf(refused), "override_target_unavailable");
        assert.deepEqual(asked, [LETTERED_ACTOR_ID, LETTERED_COLLECTION_ID]);
        const outcome = await planDelivery(env, PRINCIPAL, {
          activityId,
          override,
        });
        assert.ok(outcome.ok, JSON.stringify(outcome));
        const overrides = await env.db.query.deliveryPlanOverrides.findMany({
          where: { planId: outcome.plan.id },
          orderBy: { resourceId: "asc" },
        });
        assert.deepEqual(
          overrides.map(({ resourceId }) => resourceId),
          [LETTERED_ACTOR_ID, LETTERED_COLLECTION_ID],
        );
        assert.deepEqual(await recipientIris(env.db, outcome.plan.id), [
          `${base}/carol`,
          `${base}/dave`,
          actorIri,
        ]);
      });
    });
  });

  it("refuses an activity whose revision the principal may not read", async () => {
    await withEnvironment(async (env) => {
      const activityId = await saveActivity(env, []);
      const asked: Uuid[] = [];
      const outcome = await planDelivery(
        env,
        PRINCIPAL,
        { activityId },
        {
          unreadableRevisions: (ids) => {
            asked.push(...ids);
            return Promise.resolve(new Set(ids));
          },
        },
      );

      assert.equal(codeOf(outcome), "activity_not_found");
      const head = await env.db.query.resourceHeads.findFirst({
        where: { resourceId: activityId },
      });
      assert.deepEqual(asked, [head!.revisionId]);
      assert.equal(await env.db.$count(schema.deliveryPlans), 0);
      assert.equal(
        codeOf(
          await planDelivery(
            env,
            PRINCIPAL,
            { activityId },
            { unreadableRevisions: () => Promise.resolve(new Set()) },
          ),
        ),
        "ok",
      );
    });
  });

  it("refuses an activity sent while the plan was resolved", async () => {
    await withEnvironment(async (env) => {
      const activityId = await saveActivity(env, []);
      const first = await plan(env, activityId);
      // The override's check runs after the early check for a dispatch and
      // before the plan is stored, where resolving targets would take time.
      const outcome = await planDelivery(
        env,
        PRINCIPAL,
        {
          activityId,
          override: {
            actorIds: [localActorId],
            collectionIds: [],
            includeFollowers: false,
          },
        },
        {
          unavailableTargets: async () => {
            assert.equal(codeOf(await confirm(env, first.id)), "ok");
            return new Set();
          },
        },
      );

      const dispatches = await env.db.query.activityDispatches.findMany();
      assert.equal(dispatches.length, 1);
      assert.ok(!outcome.ok);
      assert.equal(outcome.error.code, "already_dispatched");
      assert.equal(outcome.error.dispatchId, dispatches[0]!.id);
      const plans = await env.db.query.deliveryPlans.findMany({
        where: { activityId },
      });
      assert.deepEqual(
        plans.map(({ id, status }) => [id, status]),
        [[first.id, "started"]],
      );
    });
  });
});

describe("planDelivery() inbox choice", () => {
  it("uses a shared inbox for an actor named in to or cc", async () => {
    await withRemote(DOCUMENTS, async ({ base }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/carol`], {
          cc: [`${base}/dave`],
        });
        const { id } = await plan(env, activityId);

        assert.deepEqual(await inboxChoice(env.db, id), [
          [
            `${base}/shared`,
            [
              [`${base}/carol`, true],
              [`${base}/dave`, true],
            ],
          ],
        ]);
      });
    });
  });

  it("uses its own inbox for an actor named only in bto or bcc", async () => {
    await withRemote(DOCUMENTS, async ({ base }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [], {
          bto: [`${base}/carol`],
          bcc: [`${base}/dave`],
        });
        const { id } = await plan(env, activityId);

        assert.deepEqual(await inboxChoice(env.db, id), [
          [`${base}/carol/inbox`, [[`${base}/carol`, false]]],
          [`${base}/dave/inbox`, [[`${base}/dave`, false]]],
        ]);
      });
    });
  });

  it("uses a shared inbox for the sender's followers named in to or cc", async () => {
    await withEnvironment(async (env) => {
      const ids = await storeActors(env.db, 2);
      await addFollowers(env.db, ids);
      const followers = `${SENDER_IRI}/followers`;
      for (const addressing of [{ to: [followers] }, { cc: [followers] }]) {
        // One follower is named blindly as well, and is delivered to once.
        const activityId = await saveActivity(env, [], {
          ...addressing,
          bcc: [storedActorIri(0)],
        });
        const { id } = await plan(env, activityId);

        assert.deepEqual(await inboxChoice(env.db, id), [
          [
            STORED_INBOX,
            [
              [storedActorIri(0), true],
              [storedActorIri(1), true],
            ],
          ],
        ]);
      }
    });
  });

  it("uses own inboxes for followers named only in bcc", async () => {
    await withEnvironment(async (env) => {
      await addFollowers(env.db, await storeActors(env.db, 2));
      const activityId = await saveActivity(env, [], {
        bcc: [`${SENDER_IRI}/followers`],
      });
      const { id } = await plan(env, activityId);

      assert.deepEqual(await inboxChoice(env.db, id), [
        [`${storedActorIri(0)}/inbox`, [[storedActorIri(0), false]]],
        [`${storedActorIri(1)}/inbox`, [[storedActorIri(1), false]]],
      ]);
    });
  });

  it("uses own inboxes for members of another collection named in to", async () => {
    await withRemote(DOCUMENTS, async ({ base }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/friends`]);
        const { id } = await plan(env, activityId);

        assert.deepEqual(await inboxChoice(env.db, id), [
          [`${base}/carol/inbox`, [[`${base}/carol`, false]]],
          [`${base}/dave/inbox`, [[`${base}/dave`, false]]],
        ]);
      });
    });
  });

  it("judges an override by what the document shows", async () => {
    await withEnvironment(async (env) => {
      const ids = await storeActors(env.db, 3);
      await addFollowers(env.db, [ids[2]!]);
      // The document names the first actor, and neither the second nor the
      // followers collection.
      const activityId = await saveActivity(env, [storedActorIri(0)]);
      const outcome = await planDelivery(env, PRINCIPAL, {
        activityId,
        override: {
          actorIds: [ids[0]!, ids[1]!],
          collectionIds: [],
          includeFollowers: true,
        },
      });
      assert.ok(outcome.ok, JSON.stringify(outcome));

      assert.deepEqual(await inboxChoice(env.db, outcome.plan.id), [
        [STORED_INBOX, [[storedActorIri(0), true]]],
        [`${storedActorIri(1)}/inbox`, [[storedActorIri(1), false]]],
        [`${storedActorIri(2)}/inbox`, [[storedActorIri(2), false]]],
      ]);
    });
  });

  it("gives stored local actors the shared inbox they are served with", async () => {
    await withEnvironment(async (env) => {
      const [bea, cal] = await storeLocalActors(env.db, ["bea", "cal"]);
      const shared = await servedSharedInbox(env);
      const visible = await saveActivity(env, [bea!.iri, cal!.iri]);
      const blind = await saveActivity(env, [], { bcc: [bea!.iri, cal!.iri] });

      assert.deepEqual(
        await inboxChoice(env.db, (await plan(env, visible)).id),
        [
          [
            shared,
            [
              [bea!.iri, true],
              [cal!.iri, true],
            ].toSorted(([left], [right]) =>
              String(left).localeCompare(String(right)),
            ),
          ],
        ],
      );
      assert.deepEqual(
        await inboxChoice(env.db, (await plan(env, blind)).id),
        [
          [bea!.inbox, [[bea!.iri, false]]],
          [cal!.inbox, [[cal!.iri, false]]],
        ].toSorted(([left], [right]) =>
          String(left).localeCompare(String(right)),
        ),
      );
    });
  });

  it("leaves an actor with only a shared inbox unresolved", async () => {
    const documents: Documents = (base) => ({
      "/shared-only": {
        "@context": AS,
        id: `${base}/shared-only`,
        type: "Person",
        endpoints: { sharedInbox: `${base}/shared` },
      },
    });
    await withRemote(documents, async ({ base }) => {
      await withEnvironment(async (env) => {
        await storeActor(env.db, `${base}/odd`, "not a url", {
          endpoints: { sharedInbox: `${base}/shared` },
        });
        const targets = [`${base}/odd`, `${base}/shared-only`];
        // Neither a visible nor a blind recipient falls back to the shared
        // inbox.
        for (const addressing of [{ to: targets }, { bcc: targets }]) {
          const activityId = await saveActivity(env, [], addressing);
          const { id } = await plan(env, activityId);

          assert.deepEqual(await unresolvedTargets(env.db, id), [
            [`${base}/odd`, "no_inbox"],
            [`${base}/shared-only`, "no_inbox"],
          ]);
          assert.deepEqual(await inboxChoice(env.db, id), []);
        }
      });
    });
  });

  it("delivers only to an HTTP(S) inbox", async () => {
    await withRemote(DOCUMENTS, async ({ base }) => {
      await withEnvironment(async (env) => {
        await storeActor(env.db, `${base}/mailed`, `${base}/mailed/inbox`, {
          endpoints: { sharedInbox: "mailto:shared@remote.example" },
        });
        await storeActor(env.db, `${base}/mailbox`, "mailto:a@remote.example", {
          endpoints: { sharedInbox: `${base}/shared` },
        });
        const activityId = await saveActivity(env, [
          `${base}/mailed`,
          `${base}/mailbox`,
        ]);
        const { id } = await plan(env, activityId);

        // A visible actor keeps its own inbox over a shared one that is no
        // HTTP(S) URL.
        assert.deepEqual(await inboxChoice(env.db, id), [
          [`${base}/mailed/inbox`, [[`${base}/mailed`, false]]],
        ]);
        const unresolved =
          await env.db.query.deliveryPlanUnresolvedTargets.findMany({
            where: { planId: id },
          });
        assert.deepEqual(
          unresolved.map(({ iri, reason, error }) => [iri, reason, error]),
          [
            [
              `${base}/mailbox`,
              "no_inbox",
              "The inbox mailto:a@remote.example is not an HTTP(S) URL.",
            ],
          ],
        );
      });
    });
  });
});

describe("confirmDeliveryPlan()", () => {
  it("reserves one dispatch for repeated requests", async () => {
    await withRemote(DOCUMENTS, async ({ base, fetched }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [
          `${base}/bob`,
          `${base}/gone`,
        ]);
        const { id } = await plan(env, activityId);
        const requested = fetched.length;
        const key = uuidV7();

        assert.equal(
          codeOf(await confirm(env, id, key, false)),
          "unresolved_targets",
        );
        const first = await confirm(env, id, key);
        const again = await confirm(env, id, key);

        assert.ok(first.ok && again.ok);
        assert.equal(first.reserved, true);
        assert.equal(again.reserved, false);
        assert.equal(again.dispatch.id, first.dispatch.id);
        assert.equal(codeOf(await confirm(env, id)), "plan_started");
        assert.equal(
          codeOf(
            await confirmDeliveryPlan(env, OTHER, {
              planId: id,
              idempotencyKey: uuidV7(),
              proceedWithResolvedSubset: true,
            }),
          ),
          "not_plan_author",
        );
        assert.equal(
          codeOf(await planDelivery(env, PRINCIPAL, { activityId })),
          "already_dispatched",
        );
        assert.equal(await env.db.$count(schema.collectionItems), 1);
        assert.equal(await env.db.$count(schema.activityDispatches), 1);
        // Confirming asks no remote server anything.
        assert.equal(fetched.length, requested);
      });
    });
  });

  it("takes a plan ID or a key in either letter case as the same", async () => {
    await withEnvironment(async (env) => {
      const [firstId, secondId] = LETTERED_PLAN_IDS;
      const lower = await letteredPlan(
        env,
        await saveActivity(env, []),
        firstId,
      );
      const first = await confirm(env, lower, LETTERED_KEY);
      const again = await confirm(env, capitals(lower), LETTERED_KEY);
      const shouted = await confirm(env, lower, capitals(LETTERED_KEY));

      assert.ok(first.ok && again.ok && shouted.ok, JSON.stringify(again));
      assert.equal(first.reserved, true);
      assert.deepEqual(
        [again, shouted].map(({ dispatch, reserved }) => [
          dispatch.id,
          reserved,
        ]),
        [
          [first.dispatch.id, false],
          [first.dispatch.id, false],
        ],
      );

      // A first request that spells the plan ID in capitals.
      const upper = capitals(
        await letteredPlan(env, await saveActivity(env, []), secondId),
      );
      const key = uuidV7();
      const sent = await confirm(env, upper, key);
      const retried = await confirm(env, upper, key);

      assert.ok(sent.ok && retried.ok, JSON.stringify(retried));
      assert.equal(sent.reserved, true);
      assert.equal(retried.reserved, false);
      assert.equal(retried.dispatch.id, sent.dispatch.id);
      assert.equal(sent.dispatch.planId, secondId);
      assert.equal(await env.db.$count(schema.activityDispatches), 2);
    });
  });

  it("knows the plan's author by an account ID in either letter case", async () => {
    await withEnvironment(async (env) => {
      await addMember(env.db, LETTERED_ACCOUNT_ID, "lettered@example.com");
      const lower = { accountId: LETTERED_ACCOUNT_ID };
      const upper = { accountId: capitals(LETTERED_ACCOUNT_ID) };
      const activityId = await saveActivity(env, []);

      const canceled = await planDelivery(env, lower, { activityId });
      assert.ok(canceled.ok);
      assert.equal(
        codeOf(await cancelDeliveryPlan(env, upper, canceled.plan.id)),
        "ok",
      );
      const made = await planDelivery(env, upper, { activityId });
      assert.ok(made.ok);
      const request = {
        planId: made.plan.id,
        idempotencyKey: LETTERED_KEY,
        proceedWithResolvedSubset: true,
      };
      const sent = await confirmDeliveryPlan(env, upper, request);
      const again = await confirmDeliveryPlan(env, lower, request);

      assert.ok(sent.ok && again.ok, JSON.stringify(sent));
      assert.equal(again.dispatch.id, sent.dispatch.id);
      assert.equal(again.reserved, false);
      assert.equal(
        codeOf(await cancelDeliveryPlan(env, upper, made.plan.id)),
        "plan_started",
      );
    });
  });

  it("reserves nothing once the permission is gone", async () => {
    await withRemote(DOCUMENTS, async ({ base }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/bob`]);
        const { id } = await plan(env, activityId);
        await env.db.delete(schema.instanceMembers);

        assert.equal(codeOf(await confirm(env, id)), "not_instance_member");
        const stored = await env.db.query.deliveryPlans.findFirst({
          where: { id },
        });
        assert.equal(stored!.status, "pending");
        assert.equal(await env.db.$count(schema.collectionItems), 0);
      });
    });
  });

  it("refuses a sent plan's author whose permission is gone", async () => {
    await withEnvironment(async (env) => {
      const { id } = await plan(env, await saveActivity(env, []));
      const key = uuidV7();
      assert.equal(codeOf(await confirm(env, id, key)), "ok");
      await env.db.delete(schema.instanceMembers);

      // Neither a repeated request nor a new one tells of the dispatch.
      assert.equal(codeOf(await confirm(env, id, key)), "not_instance_member");
      assert.equal(codeOf(await confirm(env, id)), "not_instance_member");
      assert.equal(
        codeOf(await cancelDeliveryPlan(env, PRINCIPAL, id)),
        "not_instance_member",
      );
      assert.equal(await env.db.$count(schema.activityDispatches), 1);
    });
  });

  it("tells another account of a plan only if it may read it", async () => {
    await withEnvironment(async (env) => {
      const { id } = await plan(env, await saveActivity(env, []));
      const hidden = { readablePlan: () => Promise.resolve(false) };
      const shown = { readablePlan: () => Promise.resolve(true) };
      const request = {
        planId: id,
        idempotencyKey: uuidV7(),
        proceedWithResolvedSubset: true,
      };
      const refusals = async () => [
        [
          await confirmDeliveryPlan(env, OTHER, request, hidden),
          await cancelDeliveryPlan(env, OTHER, id, hidden),
        ].map(codeOf),
        [
          await confirmDeliveryPlan(env, OTHER, request, shown),
          await cancelDeliveryPlan(env, OTHER, id, shown),
          await confirmDeliveryPlan(env, OTHER, request),
          await cancelDeliveryPlan(env, OTHER, id),
        ].map(codeOf),
      ];

      assert.deepEqual(await refusals(), [
        ["plan_not_found", "plan_not_found"],
        Array.from({ length: 4 }, () => "not_plan_author"),
      ]);
      // Hiding the plan tells no more than a plan that does not exist.
      assert.deepEqual(
        await confirmDeliveryPlan(env, OTHER, request, hidden),
        await confirmDeliveryPlan(
          env,
          OTHER,
          { ...request, planId: uuidV7() },
          hidden,
        ),
      );
      // Whether the plan is readable is never asked of its author.
      const own = { ...request, idempotencyKey: uuidV7() };
      const sent = await confirmDeliveryPlan(env, PRINCIPAL, own, hidden);
      const again = await confirmDeliveryPlan(env, PRINCIPAL, own, hidden);
      assert.ok(sent.ok && again.ok);
      assert.equal(again.dispatch.id, sent.dispatch.id);
      assert.equal(
        codeOf(await cancelDeliveryPlan(env, PRINCIPAL, id, hidden)),
        "plan_started",
      );
      assert.deepEqual(await refusals(), [
        ["plan_not_found", "plan_not_found"],
        Array.from({ length: 4 }, () => "not_plan_author"),
      ]);
    });
  });
});

describe("deliverDispatch()", () => {
  it("delivers each destination once and records it", async () => {
    await withRemote(DOCUMENTS, async ({ base, delivered }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [
          `${base}/bob`,
          `${base}/friends`,
        ]);
        const { id } = await plan(env, activityId);
        const outcome = await confirm(env, id);
        assert.ok(outcome.ok);

        await deliverDispatch(env, outcome.dispatch.id);
        await recoverDispatches(env, waiting());

        assert.deepEqual(delivered.toSorted(), [
          "/bob/inbox",
          "/carol/inbox",
          "/dave/inbox",
        ]);
        const rows = await deliveries(env.db);
        assert.deepEqual(
          rows.map(({ status, planDestinationId }) => [
            status,
            planDestinationId != null,
          ]),
          Array.from({ length: 3 }, () => ["sent", true]),
        );
        assert.equal((await countDestinationDeliveries(env.db, id)).sent, 3);
      });
    });
  });

  it("recovers a reserved dispatch that was never handed over", async () => {
    await withRemote(DOCUMENTS, async ({ base, delivered }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/bob`]);
        const { id } = await plan(env, activityId);
        assert.ok((await confirm(env, id)).ok);
        assert.equal(
          (await countDestinationDeliveries(env.db, id)).reserved,
          1,
        );

        await recoverDispatches(env, waiting());

        assert.deepEqual(delivered, ["/bob/inbox"]);
        assert.equal((await deliveries(env.db)).length, 1);
      });
    });
  });

  it("enqueues again under the record of a lost message", async () => {
    const queue = new OutboxRecorder();
    await withRemote(DOCUMENTS, async ({ base, delivered }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/bob`]);
        const { id } = await plan(env, activityId);
        const outcome = await confirm(env, id);
        assert.ok(outcome.ok);

        await deliverDispatch(env, outcome.dispatch.id);
        const [first] = await deliveries(env.db);
        assert.equal(first!.status, "queued");
        assert.notEqual(first!.enqueued, null);
        assert.equal(queue.outbox.length, 1);

        // Its message still waits in the queue.
        await recoverDispatches(env, waiting(first!.id));
        assert.deepEqual(await deliveries(env.db), [first]);
        assert.equal(queue.outbox.length, 1);

        // A worker took its message and stopped before settling it.
        await recoverDispatches(env, waiting());
        const rows = await deliveries(env.db);
        assert.deepEqual(
          rows.map((row) => [row.id, row.status]),
          [[first!.id, "queued"]],
        );
        assert.equal(queue.outbox.length, 2);
        assert.ok(JSON.stringify(queue.outbox[1]).includes(first!.id));
        // No worker was started, so nothing was sent.
        assert.deepEqual(delivered, []);
      }, queue);
    });
  });

  it("sends a failed delivery again unless its message waits", async () => {
    await withRemote(DOCUMENTS, async ({ base, delivered }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/bob`]);
        const { id } = await plan(env, activityId);
        const outcome = await confirm(env, id);
        assert.ok(outcome.ok);
        await deliverDispatch(env, outcome.dispatch.id);
        const [sent] = await deliveries(env.db);
        assert.equal(sent!.status, "sent");
        // As an attempt that failed leaves it, awaiting a retry.
        await env.db
          .update(schema.activityDeliveries)
          .set({ status: "failed" })
          .where(eq(schema.activityDeliveries.id, sent!.id));

        await recoverDispatches(env, waiting(sent!.id));
        assert.deepEqual(delivered, ["/bob/inbox"]);

        // Without a queue that survives a restart, its retry was lost.
        await recoverDispatches(env, waiting());
        assert.deepEqual(delivered, ["/bob/inbox", "/bob/inbox"]);
        assert.deepEqual(
          (await deliveries(env.db)).map((row) => [row.id, row.status]),
          [[sent!.id, "sent"]],
        );
        assert.equal(await env.db.$count(schema.activityDeliveryAttempts), 2);
      });
    });
  });

  it("never sends again a delivery that has ended", async () => {
    await withRemote(DOCUMENTS, async ({ base, delivered }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/bob`]);
        const { id } = await plan(env, activityId);
        const outcome = await confirm(env, id);
        assert.ok(outcome.ok);
        await deliverDispatch(env, outcome.dispatch.id);
        const [sent] = await deliveries(env.db);

        for (const status of ["permanently_failed", "abandoned"] as const) {
          await env.db
            .update(schema.activityDeliveries)
            .set({ status })
            .where(eq(schema.activityDeliveries.id, sent!.id));
          await recoverDispatches(env, waiting());
          assert.deepEqual(
            (await deliveries(env.db)).map((row) => [row.id, row.status]),
            [[sent!.id, status]],
          );
        }
        assert.deepEqual(delivered, ["/bob/inbox"]);
      });
    });
  });

  it("records a failed hand-over to the queue as no attempt", async () => {
    const queue = new OutboxRecorder(1);
    await withRemote(DOCUMENTS, async ({ base, delivered }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/bob`]);
        const { id } = await plan(env, activityId);
        const outcome = await confirm(env, id);
        assert.ok(outcome.ok);

        await assert.rejects(deliverDispatch(env, outcome.dispatch.id));
        const [failed] = await deliveries(env.db);
        assert.equal(failed!.status, "failed");
        assert.equal(failed!.enqueued, null);
        assert.match(failed!.error ?? "", /queue is unavailable/u);
        assert.equal(await env.db.$count(schema.activityDeliveryAttempts), 0);
        assert.equal(queue.outbox.length, 0);

        // No message waits, so a restart hands the same record over again.
        await recoverDispatches(env, waiting());
        const rows = await deliveries(env.db);
        assert.deepEqual(
          rows.map((row) => row.id),
          [failed!.id],
        );
        assert.notEqual(rows[0]!.enqueued, null);
        assert.equal(await env.db.$count(schema.activityDeliveryAttempts), 0);
        assert.equal(queue.outbox.length, 1);
        assert.deepEqual(delivered, []);
      }, queue);
    });
  });

  it("counts a delivery the queue never had as reserved", async () => {
    const queue = new OutboxRecorder();
    await withRemote(DOCUMENTS, async ({ base }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env, [`${base}/bob`]);
        const { id } = await plan(env, activityId);
        const outcome = await confirm(env, id);
        assert.ok(outcome.ok);
        const counts = async () => {
          const { reserved, queued } = await countDestinationDeliveries(
            env.db,
            id,
          );
          return { reserved, queued };
        };
        assert.deepEqual(await counts(), { reserved: 1, queued: 0 });

        await deliverDispatch(env, outcome.dispatch.id);
        assert.deepEqual(await counts(), { reserved: 0, queued: 1 });

        // As a server that stopped before enqueuing the message leaves it.
        await env.db.update(schema.activityDeliveries).set({ enqueued: null });
        const [unqueued] = await deliveries(env.db);
        assert.equal(unqueued!.status, "queued");
        assert.deepEqual(await counts(), { reserved: 1, queued: 0 });

        await recoverDispatches(env, waiting());
        assert.deepEqual(await counts(), { reserved: 0, queued: 1 });
      }, queue);
    });
  });

  it("sends the extension properties of an activity by meaning", async () => {
    await withRemote(DOCUMENTS, async ({ base, received }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(
          env,
          [`${base}/bob`],
          {
            exTerm: "of the activity",
            "ex:count": 2,
            [`${EX}node`]: {
              id: "https://example.com/node",
              type: "ex:Thing",
              "ex:deep": { exTerm: "deeper" },
            },
            undefinedTerm: "not sent",
          },
          EXTENDED_CONTEXT,
        );
        const { id } = await plan(env, activityId);
        const outcome = await confirm(env, id);
        assert.ok(outcome.ok);

        await deliverDispatch(env, outcome.dispatch.id);

        assert.deepEqual(
          received.map(({ path }) => path),
          ["/bob/inbox"],
        );
        const [{ body }] = received as [Received];
        const root = await expandedRoot(body);
        assert.deepEqual(root[`${EX}term`], [{ "@value": "of the activity" }]);
        assert.deepEqual(root[`${EX}count`], [{ "@value": 2 }]);
        assert.deepEqual(root[`${EX}node`], [
          {
            "@id": "https://example.com/node",
            "@type": [`${EX}Thing`],
            [`${EX}deep`]: [{ [`${EX}term`]: [{ "@value": "deeper" }] }],
          },
        ]);
        // A term no context defines has no IRI to be sent under.
        assert.ok(!body.includes("undefinedTerm"), body);
        // Fedify spells what it does not know with full IRIs.
        assert.equal(
          (JSON.parse(body) as JsonObject)[`${EX}term`],
          "of the activity",
        );
      });
    });
  });

  it("sends the extension properties of an embedded object", async () => {
    const queue = new OutboxRecorder();
    await withRemote(DOCUMENTS, async ({ base }) => {
      await withEnvironment(async (env) => {
        const activityId = await saveDocument(
          env,
          {
            "@context": EXTENDED_CONTEXT,
            type: "Create",
            to: [PUBLIC_IRI, `${base}/bob`],
            exTerm: "of the activity",
            object: {
              type: "Note",
              content: "x",
              to: [PUBLIC_IRI, `${base}/bob`],
              exTerm: "of the note",
              "ex:node": { "ex:deep": { exTerm: "deeper" } },
            },
          },
          true,
        );
        const { id } = await plan(env, activityId);
        const outcome = await confirm(env, id);
        assert.ok(outcome.ok);

        await deliverDispatch(env, outcome.dispatch.id);

        assert.equal(queue.outbox.length, 1);
        const { activity } = queue.outbox[0] as { activity: JsonObject };
        const root = await expandedRoot(JSON.stringify(activity));
        assert.deepEqual(root[`${EX}term`], [{ "@value": "of the activity" }]);
        const [note] = root[`${AS}#object`] as [Record<string, unknown>];
        assert.deepEqual(note[`${EX}term`], [{ "@value": "of the note" }]);
        assert.deepEqual(note[`${EX}node`], [
          { [`${EX}deep`]: [{ [`${EX}term`]: [{ "@value": "deeper" }] }] },
        ]);
      }, queue);
    });
  });

  it("delivers to a stored inbox spelled another way", async () => {
    await withRemote(DOCUMENTS, async ({ base, delivered }) => {
      await withEnvironment(async (env) => {
        const { id } = await plan(env, await saveOddlySpelled(env, base));
        const outcome = await confirm(env, id);
        assert.ok(outcome.ok);

        await deliverDispatch(env, outcome.dispatch.id);

        // One POST to the shared inbox, however its actors spell it.
        assert.deepEqual(delivered.toSorted(), ["/p1/inbox", "/shared"]);
        const rows = await deliveries(env.db);
        assert.deepEqual(
          rows.map(({ inboxUrl, status, statusCode }) => [
            inboxUrl,
            status,
            statusCode,
          ]),
          [
            [`${base}/p1/inbox`, "sent", DELIVERED_STATUS],
            [`${base}/shared`, "sent", DELIVERED_STATUS],
          ],
        );
      });
    });
  });

  it("tags the queued message of a stored inbox spelled another way", async () => {
    const queue = new OutboxRecorder();
    await withRemote(DOCUMENTS, async ({ base, delivered }) => {
      await withEnvironment(async (env) => {
        const { id } = await plan(env, await saveOddlySpelled(env, base));
        const outcome = await confirm(env, id);
        assert.ok(outcome.ok);

        await deliverDispatch(env, outcome.dispatch.id);

        const rows = await deliveries(env.db);
        assert.deepEqual(
          rows.map(({ inboxUrl, status }) => [inboxUrl, status]),
          [
            [`${base}/p1/inbox`, "queued"],
            [`${base}/shared`, "queued"],
          ],
        );
        assert.ok(rows.every(({ enqueued }) => enqueued != null));
        assert.deepEqual(
          queue.outbox
            .map((message) => {
              const { inbox, drfedActivityDeliveryId } = message as {
                inbox?: unknown;
                drfedActivityDeliveryId?: unknown;
              };
              return [inbox, drfedActivityDeliveryId];
            })
            .toSorted(([left], [right]) =>
              String(left).localeCompare(String(right)),
            ),
          rows.map(({ inboxUrl, id: deliveryId }) => [inboxUrl, deliveryId]),
        );
        assert.deepEqual(delivered, []);
      }, queue);
    });
  });

  it("delivers the rest of a plan with an inbox that is no URL", async () => {
    await withRemote(DOCUMENTS, async ({ base, delivered }) => {
      await withEnvironment(async (env) => {
        await storeActor(env.db, `${base}/broken`, "not a url");
        const activityId = await saveActivity(env, [
          `${base}/broken`,
          `${base}/bob`,
        ]);
        const { id } = await plan(env, activityId);
        assert.deepEqual(await unresolvedTargets(env.db, id), [
          [`${base}/broken`, "no_inbox"],
        ]);
        const outcome = await confirm(env, id, uuidV7(), true);
        assert.ok(outcome.ok);

        await deliverDispatch(env, outcome.dispatch.id);

        assert.deepEqual(delivered, ["/bob/inbox"]);
        const rows = await deliveries(env.db);
        assert.deepEqual(
          rows.map(({ inboxUrl, status }) => [inboxUrl, status]),
          [[`${base}/bob/inbox`, "sent"]],
        );
      });
    });
  });

  it("sends no blind recipient without a queue", async () => {
    await withRemote(DOCUMENTS, async (remote) => {
      await withEnvironment(async (env) => {
        await sendBlindly(env, remote);
      });
    });
  });

  it("sends no blind recipient through a queue", async () => {
    const queue = new OutboxRecorder();
    await withRemote(DOCUMENTS, async (remote) => {
      await withEnvironment(async (env) => {
        await sendBlindly(env, remote, queue);
      }, queue);
    });
  });
});
