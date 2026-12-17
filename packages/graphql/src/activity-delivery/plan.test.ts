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

// Each case checks the store between sequential requests.
// oxlint-disable no-await-in-loop

import assert from "node:assert/strict";

import type { OperationTracker } from "@drfed/graphql";
import { type Database, schema } from "@drfed/models";
import { PUBLIC_IRI, ensureResource } from "@drfed/models/resource";
import { appendResourceRevision } from "@drfed/models/resource-revision";
import { type Uuid, uuidV7 } from "@drfed/models/uuid";
import { InProcessMessageQueue } from "@fedify/fedify";
import { describe, it } from "@logtape/testing-node/autoload";

import { hashSecret } from "../auth/hash.ts";
import { type TestHarness, withTestHarness } from "../harness.test.ts";
import {
  created,
  globalId,
  localActorId,
  localInstanceId,
  remoteActorId,
  remoteInstanceId,
  seedActors,
  seedAuthenticatedLocalInstance,
  seedLocalActor,
  seedRemoteActor,
} from "../seed.test.ts";

const AS = "https://www.w3.org/ns/activitystreams";
const BOB = "https://remote.example.com/users/bob";
const BOB_INBOX = `${BOB}/inbox`;
// An actor whose UUID has letters, so that its upper-case spelling differs.
const CAROL_ID = "00000000-0000-4000-8000-0000000002ca" as const;
const CAROL = "https://remote.example.com/users/carol";
const CAROL_INBOX = `${CAROL}/inbox`;
const HELD = "https://held.example/actor";
const NOT_AUTHORIZED = "Not authorized to read fields for ActivityDeliveryPlan";
// Fedify refuses to fetch a private address, so it stays unresolved without a
// request being made.
const UNREACHABLE = "http://127.0.0.1:1/actor";
const LOCAL_FOLLOWERS = `https://test-instance.drfed.org/users/${localActorId}/followers`;

const PLAN_FIELDS = `
  id status
  destinationOverride { targets { iri } includeFollowers }
  destinations {
    totalCount
    edges { node {
      id inboxUrl
      delivery { status }
      deliveries { edges { node { status } } }
      recipients { totalCount edges { node {
        actorIri actor { uuid } addressedDirectly viaSharedInbox viaCollections
      } } }
    } }
  }
  resolvedCollections {
    collectionIri recipientCount itemCount declaredTotalItems
  }
  unresolvedTargets {
    totalCount
    edges { node { iri reason addressedDirectly viaCollections } }
  }
  dispatch { id }
  revision { id }
  account { uuid }
  actor { uuid }
  activity { id }
`;

const DISPATCH_FIELDS = `
  id idempotencyKey proceededWithResolvedSubset
  plan { id status }
  deliveryCounts {
    reserved queued sent failed permanentlyFailed abandoned
  }
`;

const FAILURE_FIELDS = `
  ... on ActivityDeliveryFailure { code message dispatch { id } }
`;

const PLAN = `mutation($input: PlanActivityDeliveryInput!) {
  result: planActivityDelivery(input: $input) {
    __typename
    ... on ActivityDeliveryPlan { ${PLAN_FIELDS} }
    ${FAILURE_FIELDS}
  }
}`;
const SEND = `mutation($input: SendActivityInput!) {
  result: sendActivity(input: $input) {
    __typename
    ... on ActivityDispatch { ${DISPATCH_FIELDS} }
    ${FAILURE_FIELDS}
  }
}`;
const CANCEL = `mutation($input: CancelActivityDeliveryPlanInput!) {
  result: cancelActivityDeliveryPlan(input: $input) {
    __typename
    ... on ActivityDeliveryPlan { id status }
    ${FAILURE_FIELDS}
  }
}`;
const NODE = `query($id: ID!) {
  node(id: $id) {
    __typename
    ... on ActivityDeliveryPlan { status }
    ... on ActivityDeliveryDestination { inboxUrl }
    ... on ActivityDispatch { idempotencyKey }
  }
}`;
const RECIPIENTS = `query($id: ID!) {
  node(id: $id) {
    ... on ActivityDeliveryPlan {
      destinations { edges { node {
        recipients { edges { node { actorIri } } }
      } } }
    }
  }
}`;
const RESOURCE = `query($id: ID!) {
  node(id: $id) {
    ... on Resource {
      deliveryPlans { edges { node { id status } } }
      dispatch { id }
    }
  }
}`;
const CREATE = `mutation($input: LocalCreateInput!, $token: String!) {
  commitLocalCreate(input: $input, previewToken: $token) {
    ... on LocalCreateCommit { resources { resource { id } } }
  }
}`;
const PREVIEW = `mutation($input: LocalCreateInput!) {
  previewLocalCreate(input: $input) {
    ... on LocalCreatePreview { token }
  }
}`;

type Result = Record<string, any>;

interface Body {
  readonly data?: Result | null;
  readonly errors?: readonly { readonly message: string }[];
}

interface Client {
  /** Posts a request, returning its body, errors included. */
  request(query: string, variables: Result, auth?: RequestInit): Promise<Body>;
  run(query: string, variables: Result, auth?: RequestInit): Promise<Result>;
  mutate(query: string, input: Result, auth?: RequestInit): Promise<Result>;
  /**
   * Saves an activity addressed to Public and the IRIs, with the addressing
   * properties given, returning its `Resource` ID.
   */
  save(to: readonly string[], addressing?: Result): Promise<string>;
  readonly auth: RequestInit;
  readonly db: Database;
  /** The outbox messages handed to its queue, which no worker takes from. */
  readonly outbox: readonly unknown[];
}

type EnqueueOptions = Parameters<InProcessMessageQueue["enqueue"]>[1];

const isOutboxMessage = (message: unknown): boolean =>
  typeof message === "object" &&
  message != null &&
  (message as { type?: unknown }).type === "outbox";

/**
 * A queue no worker takes from, which keeps the outbox messages it accepts.
 * `@drfed/federation` has one of its own, but tests of another package cannot
 * import its test files.
 */
class OutboxRecorder extends InProcessMessageQueue {
  readonly outbox: unknown[] = [];

  override async enqueue(
    message: unknown,
    options?: EnqueueOptions,
  ): Promise<void> {
    if (isOutboxMessage(message)) this.outbox.push(message);
    await super.enqueue(message, options);
  }

  override async enqueueMany(
    messages: readonly unknown[],
    options?: EnqueueOptions,
  ): Promise<void> {
    this.outbox.push(...messages.filter(isOutboxMessage));
    await super.enqueueMany(messages, options);
  }
}

async function client(
  harness: TestHarness,
  outbox: readonly unknown[] = [],
): Promise<Client> {
  const auth = await seedAuthenticatedLocalInstance(harness.db);
  await seedLocalActor(harness.db);
  await seedRemoteActor(harness.db);
  const request = async (
    query: string,
    variables: Result,
    init: RequestInit = auth,
  ): Promise<Body> =>
    (await (await harness.post({ query, variables }, init)).json()) as Body;
  const run = async (
    query: string,
    variables: Result,
    init?: RequestInit,
  ): Promise<Result> => {
    const body = await request(query, variables, init);
    assert.equal(body.errors, undefined, JSON.stringify(body.errors));
    return body.data!;
  };
  const mutate = async (query: string, input: Result, init?: RequestInit) =>
    (await run(query, { input }, init))["result"] as Result;
  const save = async (to: readonly string[], addressing: Result = {}) => {
    const input = {
      actorId: globalId("Actor", localActorId),
      document: {
        "@context": AS,
        type: "Announce",
        object: "https://remote.example.com/notes/1",
        to: [PUBLIC_IRI, ...to],
        ...addressing,
      },
      resources: [{ path: [], kind: "activity" }],
    };
    const preview = await run(PREVIEW, { input });
    const committed = await run(CREATE, {
      input,
      token: preview["previewLocalCreate"].token,
    });
    return committed["commitLocalCreate"].resources[0].resource.id as string;
  };
  return { request, run, mutate, save, auth, db: harness.db, outbox };
}

async function withClient(run: (client: Client) => Promise<void>) {
  const queue = new OutboxRecorder();
  await withTestHarness(
    async (harness) => await run(await client(harness, queue.outbox)),
    undefined,
    undefined,
    undefined,
    { queue, manuallyStartQueue: true },
  );
}

/**
 * Adds an account that belongs to no instance and signs it in.
 * @returns Its ID and credentials.
 */
async function signIn(
  db: Database,
  token: string,
  admin = false,
): Promise<{ readonly id: Uuid; readonly auth: RequestInit }> {
  const id = uuidV7();
  await db.insert(schema.accounts).values({
    id,
    email: `${token}@example.com`,
    name: token,
    admin,
    created,
  });
  await db.insert(schema.sessions).values({
    id: uuidV7(),
    accountId: id,
    tokenHash: await hashSecret(token),
  });
  return { id, auth: { headers: { authorization: `Bearer ${token}` } } };
}

/** @returns Credentials of an account that belongs to no instance. */
async function outsider(db: Database, admin = false): Promise<RequestInit> {
  return (await signIn(db, `${admin ? "admin" : "outsider"}-token`, admin))
    .auth;
}

/** @returns Credentials of another accepted member of the local instance. */
async function member(db: Database): Promise<RequestInit> {
  const { id, auth } = await signIn(db, "member-token");
  await db.insert(schema.instanceMembers).values({
    accountId: id,
    instanceId: localInstanceId,
    accepted: created,
    created,
  });
  return auth;
}

/** @returns The global ID of a plan that does not exist. */
const missingPlanId = (): string =>
  Buffer.from(`ActivityDeliveryPlan:${uuidV7()}`).toString("base64");

/**
 * Spells the UUID of a global ID in upper case, asserting that the spelling
 * differs, so that no case passes for want of a letter in the UUID.
 * @param id The global ID.
 * @returns The global ID of the same node, spelled differently.
 */
function upperCased(id: string): string {
  const decoded = Buffer.from(id, "base64").toString();
  const separator = decoded.indexOf(":");
  const uuid = decoded.slice(separator + 1);
  assert.notEqual(uuid, uuid.toUpperCase(), `${uuid} has no letter.`);
  return Buffer.from(
    `${decoded.slice(0, separator)}:${uuid.toUpperCase()}`,
  ).toString("base64");
}

/**
 * Stores a remote actor whose UUID has letters.
 * @param db The store.
 */
async function seedCarol(db: Database): Promise<void> {
  await seedActors(db, {
    id: CAROL_ID,
    instanceId: remoteInstanceId,
    type: "Person",
    username: "carol",
    iri: CAROL,
    inboxUrl: CAROL_INBOX,
    created,
  });
}

/**
 * Stores a `Create` of the seeded remote actor as received, addressed to its
 * followers only and with no receipt, so that only administrators read it.
 * @returns Its `Resource` ID.
 */
async function receivePrivate(db: Database): Promise<string> {
  const iri = "https://remote.example.com/activities/private";
  const to = [`${BOB}/followers`];
  const resource = await ensureResource(db, iri);
  await appendResourceRevision(db, {
    resourceId: resource.id,
    resourceKind: "activity",
    expectedRevisionId: null,
    kind: "snapshot",
    capture: "received",
    document: {
      "@context": AS,
      id: iri,
      type: "Create",
      actor: BOB,
      object: "https://remote.example.com/notes/private",
      to,
    },
    addressing: { to },
  });
  return globalId("Resource", resource.id);
}

const send = (
  planId: string,
  idempotencyKey: Uuid = uuidV7(),
  proceedWithResolvedSubset = false,
) => ({ planId, idempotencyKey, proceedWithResolvedSubset });

/**
 * Plans the delivery of an activity addressed to an actor whose document is
 * held back while `interrupt` runs, and then fails to load.
 * @param interrupt Cancels the request or shuts the server down.
 * @returns The statuses of the plans stored once every operation settles.
 */
async function planInterrupted(
  interrupt: (request: AbortController, shutdown: AbortController) => void,
): Promise<readonly string[]> {
  const loading = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const pending = new Set<Promise<unknown>>();
  const trackOperation: OperationTracker = async (operation) => {
    // oxlint-disable-next-line promise/prefer-await-to-then
    const task = Promise.resolve().then(operation);
    pending.add(task);
    try {
      return await task;
    } finally {
      pending.delete(task);
    }
  };
  const request = new AbortController();
  const shutdown = new AbortController();
  let held = false;
  return await withTestHarness(
    async (harness) => {
      const { save, auth, db } = await client(harness);
      const activityId = await save([HELD]);
      const response = (async () => {
        try {
          await harness.post(
            { query: PLAN, variables: { input: { activityId } } },
            { ...auth, signal: request.signal },
          );
        } catch {
          // A cancelled request has no response.
        }
      })();
      await Promise.race([loading.promise, response]);
      assert.ok(held, "Planning ended without loading the held actor.");
      interrupt(request, shutdown);
      released.resolve();
      await response;
      while (pending.size > 0) {
        // oxlint-disable-next-line no-await-in-loop
        await Promise.allSettled([...pending]);
      }
      const plans = await db
        .select({ status: schema.deliveryPlans.status })
        .from(schema.deliveryPlans);
      return plans.map(({ status }) => status);
    },
    undefined,
    undefined,
    undefined,
    {
      shutdownSignal: shutdown.signal,
      trackOperation,
      authenticatedDocumentLoaderFactory: () => async (url) => {
        if (url === HELD) {
          held = true;
          loading.resolve();
          await released.promise;
        }
        throw new Error(`${url} is not served.`);
      },
    },
  );
}

describe("activity delivery plans", () => {
  it("plans to the end after the request is cancelled", async () => {
    assert.deepEqual(await planInterrupted((request) => request.abort()), [
      "pending",
    ]);
  });

  it("stores no plan once the server shuts down while planning", async () => {
    assert.deepEqual(
      await planInterrupted((_, shutdown) => shutdown.abort()),
      [],
    );
  });

  it("plans by the addressing and supersedes the previous plan", async () => {
    await withClient(async ({ mutate, save, run }) => {
      const activityId = await save([BOB, UNREACHABLE]);
      const first = await mutate(PLAN, { activityId });
      assert.equal(first.status, "pending", JSON.stringify(first));
      assert.equal(first.activity.id, activityId);
      assert.equal(first.destinationOverride, null);
      assert.equal(first.dispatch, null);
      assert.ok(first.revision);
      assert.equal(first.destinations.totalCount, 1);
      const destination = first.destinations.edges[0].node;
      assert.equal(destination.inboxUrl, BOB_INBOX);
      assert.equal(destination.delivery, null);
      assert.deepEqual(destination.recipients.edges[0].node, {
        actorIri: BOB,
        actor: { uuid: remoteActorId },
        addressedDirectly: true,
        viaSharedInbox: false,
        viaCollections: [],
      });
      assert.equal(first.unresolvedTargets.totalCount, 1);
      assert.equal(first.unresolvedTargets.edges[0].node.iri, UNREACHABLE);

      const second = await mutate(PLAN, { activityId });
      const resource = await run(RESOURCE, { id: activityId });
      assert.deepEqual(
        resource["node"].deliveryPlans.edges.map((e: Result) => e.node),
        [
          { id: second.id, status: "pending" },
          { id: first.id, status: "superseded" },
        ],
      );
      const failed = await mutate(SEND, send(first.id));
      assert.equal(failed.code, "plan_superseded");
    });
  });

  it("plans by an override without changing the document", async () => {
    await withClient(async ({ mutate, save }) => {
      const activityId = await save([UNREACHABLE]);
      const plan = await mutate(PLAN, {
        activityId,
        destinationOverride: {
          actorIds: [globalId("Actor", remoteActorId)],
        },
      });
      assert.deepEqual(plan.destinationOverride, {
        targets: [{ iri: BOB }],
        includeFollowers: false,
      });
      assert.equal(plan.destinations.totalCount, 1);
      assert.equal(plan.unresolvedTargets.totalCount, 0);
    });
  });

  it("takes override IDs in either letter case", async () => {
    await withClient(async ({ mutate, save, db }) => {
      await seedCarol(db);
      const activityId = await save([UNREACHABLE]);
      const followersOf = async (actorId: Uuid) =>
        (await db.query.actorCollectionReferences.findFirst({
          where: { actorId, role: "followers" },
        }))!.collectionId;

      const plan = await mutate(PLAN, {
        activityId,
        destinationOverride: {
          actorIds: [upperCased(globalId("Actor", CAROL_ID))],
        },
      });
      assert.equal(plan.status, "pending", JSON.stringify(plan));
      assert.deepEqual(plan.destinationOverride, {
        targets: [{ iri: CAROL }],
        includeFollowers: false,
      });
      assert.deepEqual(
        plan.destinations.edges.map((e: Result) => e.node.inboxUrl),
        [CAROL_INBOX],
      );
      assert.equal(plan.unresolvedTargets.totalCount, 0);

      const planWith = async (collectionId: Uuid) =>
        await mutate(PLAN, {
          activityId,
          destinationOverride: {
            collectionIds: [upperCased(globalId("Collection", collectionId))],
          },
        });
      const own = await planWith(await followersOf(localActorId));
      assert.equal(own.status, "pending", JSON.stringify(own));
      // The spelling does not get a collection of another instance past the
      // check.
      const foreign = await planWith(await followersOf(remoteActorId));
      assert.equal(foreign.code, "override_target_unavailable");
    });
  });

  it("refuses malformed and unavailable input", async () => {
    await withClient(async ({ mutate, save }) => {
      const activityId = await save([BOB]);
      const cases = [
        [{ activityId: "nonsense" }, "invalid_request"],
        [{ activityId: globalId("Resource", uuidV7()) }, "activity_not_found"],
        [
          {
            activityId,
            destinationOverride: { actorIds: [activityId] },
          },
          "invalid_request",
        ],
        [
          {
            activityId,
            destinationOverride: {
              actorIds: [globalId("Actor", uuidV7())],
            },
          },
          "override_target_unavailable",
        ],
      ] as const;
      for (const [input, code] of cases) {
        assert.equal((await mutate(PLAN, input)).code, code);
      }
    });
  });

  it("refuses an override past the database driver's parameter limit", async () => {
    // One more than the PostgreSQL protocol carries in a query.
    const TARGETS = 65_536;
    await withClient(async ({ mutate, save, db }) => {
      const activityId = await save([BOB]);
      const failure = await mutate(PLAN, {
        activityId,
        destinationOverride: {
          actorIds: Array.from({ length: TARGETS }, () =>
            globalId("Actor", uuidV7()),
          ),
        },
      });

      assert.equal(failure.code, "parameter_limit_exceeded");
      assert.equal(await db.$count(schema.deliveryPlans), 0);
    });
  });

  it("tells of an activity only those who may read it", async () => {
    await withClient(async ({ mutate, db }) => {
      const activityId = await receivePrivate(db);
      const stranger = await outsider(db);
      const admin = await outsider(db, true);
      for (const auth of [undefined, stranger]) {
        const failure = await mutate(PLAN, { activityId }, auth);
        assert.equal(failure.code, "activity_not_found");
        assert.equal(failure.dispatch, null);
      }
      // An administrator reads it, and learns why it cannot be sent.
      assert.equal(
        (await mutate(PLAN, { activityId }, admin)).code,
        "actor_not_local",
      );
    });
  });

  it("refuses one ID given as an actor and a collection", async () => {
    await withClient(async ({ mutate, save, db }) => {
      const activityId = await save([BOB]);
      const followers = await db.query.actorCollectionReferences.findFirst({
        where: { actorId: localActorId, role: "followers" },
      });
      const { collectionId } = followers!;
      const failure = await mutate(PLAN, {
        activityId,
        destinationOverride: {
          actorIds: [globalId("Actor", collectionId)],
          collectionIds: [globalId("Collection", collectionId)],
        },
      });
      assert.equal(failure.code, "override_target_unavailable");
    });
  });

  it("takes only collections of the sender's instance", async () => {
    await withClient(async ({ mutate, save, db }) => {
      const activityId = await save([BOB]);
      const followersOf = async (actorId: Uuid) =>
        (await db.query.actorCollectionReferences.findFirst({
          where: { actorId, role: "followers" },
        }))!.collectionId;
      const planWith = async (collectionId: Uuid) =>
        await mutate(PLAN, {
          activityId,
          destinationOverride: {
            collectionIds: [globalId("Collection", collectionId)],
          },
        });

      // The sender's instance owns the sender's followers.
      const own = await planWith(await followersOf(localActorId));
      assert.equal(own.status, "pending");
      assert.equal(own.destinations.totalCount, 0);
      assert.equal(own.unresolvedTargets.totalCount, 0);

      // A remote actor's followers are stored and readable, but the sender's
      // instance neither owns nor received them.
      const foreign = await planWith(await followersOf(remoteActorId));
      assert.equal(foreign.code, "override_target_unavailable");
    });
  });

  it("counts the stored items of a local collection it read", async () => {
    await withClient(async ({ mutate, save, db }) => {
      const activityId = await save([]);
      const followers = await db.query.actorCollectionReferences.findFirst({
        where: { actorId: localActorId, role: "followers" },
      });
      const { collectionId } = followers!;
      // The sender is an item, but no recipient.
      await db.insert(schema.collectionItems).values([
        { collectionId, itemId: remoteActorId, position: 0 },
        { collectionId, itemId: localActorId, position: 1 },
      ]);
      const plan = await mutate(PLAN, {
        activityId,
        destinationOverride: {
          collectionIds: [globalId("Collection", collectionId)],
        },
      });
      assert.equal(plan.status, "pending", JSON.stringify(plan));
      assert.deepEqual(plan.resolvedCollections, [
        {
          collectionIri: LOCAL_FOLLOWERS,
          recipientCount: 1,
          itemCount: 2,
          declaredTotalItems: null,
        },
      ]);
      assert.deepEqual(
        plan.destinations.edges.map((e: Result) => e.node.inboxUrl),
        [BOB_INBOX],
      );
    });
  });

  it("sends a plan once", async () => {
    await withClient(async ({ mutate, save, run, outbox }) => {
      const activityId = await save([BOB, UNREACHABLE]);
      const plan = await mutate(PLAN, { activityId });
      assert.equal(
        (await mutate(SEND, send(plan.id))).code,
        "unresolved_targets",
      );

      const key = uuidV7();
      const dispatch = await mutate(SEND, send(plan.id, key, true));
      // oxlint-disable-next-line no-underscore-dangle
      assert.equal(dispatch.__typename, "ActivityDispatch");
      assert.equal(dispatch.idempotencyKey, key);
      assert.equal(dispatch.proceededWithResolvedSubset, true);
      assert.deepEqual(dispatch.plan, { id: plan.id, status: "started" });
      assert.deepEqual(dispatch.deliveryCounts, {
        reserved: 0,
        queued: 1,
        sent: 0,
        failed: 0,
        permanentlyFailed: 0,
        abandoned: 0,
      });
      // Its one destination was handed to the queue.
      assert.equal(outbox.length, 1);
      assert.equal(
        (await mutate(SEND, send(plan.id, key, true))).id,
        dispatch.id,
      );
      // The same plan, spelled in upper case, is the same request.
      assert.equal(
        (await mutate(SEND, send(upperCased(plan.id), key, true))).id,
        dispatch.id,
      );
      // Neither retry handed the destination to the queue again.
      assert.equal(outbox.length, 1);

      for (const [input, mutation, code] of [
        [send(plan.id, uuidV7(), true), SEND, "plan_started"],
        [{ planId: plan.id }, CANCEL, "plan_started"],
        [{ activityId }, PLAN, "already_dispatched"],
      ] as const) {
        const failure = await mutate(mutation, input);
        assert.equal(failure.code, code);
        assert.deepEqual(failure.dispatch, { id: dispatch.id });
      }
      const other = await save([BOB]);
      const otherPlan = await mutate(PLAN, { activityId: other });
      assert.equal(
        (await mutate(SEND, send(otherPlan.id, key))).code,
        "idempotency_key_reused",
      );

      const resource = await run(RESOURCE, { id: activityId });
      assert.deepEqual(resource["node"].dispatch, { id: dispatch.id });
    });
  });

  it("sends a plan named in upper case once", async () => {
    await withClient(async ({ mutate, save }) => {
      const plan = await mutate(PLAN, { activityId: await save([BOB]) });
      const input = send(upperCased(plan.id));
      const dispatch = await mutate(SEND, input);
      // oxlint-disable-next-line no-underscore-dangle
      assert.equal(dispatch.__typename, "ActivityDispatch");
      assert.deepEqual(dispatch.plan, { id: plan.id, status: "started" });
      // A retry is the same request in either spelling.
      for (const planId of [input.planId, plan.id]) {
        assert.equal(
          (await mutate(SEND, { ...input, planId })).id,
          dispatch.id,
        );
      }
    });
  });

  it("delivers to blind recipients without telling of them", async () => {
    await withClient(async ({ mutate, save, request, run, db }) => {
      const activityId = await save([], { bcc: [BOB] });
      const plan = await mutate(PLAN, { activityId });
      assert.equal(plan.destinations.totalCount, 1, JSON.stringify(plan));
      assert.deepEqual(plan.destinations.edges[0].node.recipients.edges, [
        {
          node: {
            actorIri: BOB,
            actor: { uuid: remoteActorId },
            addressedDirectly: true,
            viaSharedInbox: false,
            viaCollections: [],
          },
        },
      ]);

      for (const auth of [await member(db), await outsider(db, true)]) {
        const { node } = await run(RECIPIENTS, { id: plan.id }, auth);
        assert.deepEqual(
          node.destinations.edges.flatMap((e: Result) =>
            e.node.recipients.edges.map((r: Result) => r.node.actorIri),
          ),
          [BOB],
        );
      }
      // An outsider, and an anonymous request, which `{}` makes.
      for (const auth of [await outsider(db), {}]) {
        const body = await request(RECIPIENTS, { id: plan.id }, auth);
        assert.equal(body.data?.["node"] ?? null, null);
        assert.deepEqual(
          [...new Set(body.errors?.map(({ message }) => message))],
          [NOT_AUTHORIZED],
        );
        assert.ok(!JSON.stringify(body).includes(BOB), JSON.stringify(body));
      }

      const dispatch = await mutate(SEND, send(plan.id));
      // oxlint-disable-next-line no-underscore-dangle
      assert.equal(dispatch.__typename, "ActivityDispatch");
      const deliveries = await db.query.activityDeliveries.findMany({
        where: { inboxUrl: BOB_INBOX },
      });
      assert.equal(deliveries.length, 1);
      const [delivery] = deliveries;
      assert.ok(!Object.hasOwn(delivery!.payload as object, "bcc"));
      assert.ok(!JSON.stringify(delivery!.payload).includes(BOB));
      assert.deepEqual(delivery!.recipientIris, [BOB]);
    });
  });

  it("cancels a pending plan once", async () => {
    await withClient(async ({ mutate, save }) => {
      const plan = await mutate(PLAN, { activityId: await save([BOB]) });
      const canceled = await mutate(CANCEL, { planId: plan.id });
      assert.equal(canceled.status, "canceled");
      for (const [mutation, input] of [
        [CANCEL, { planId: plan.id }],
        [SEND, send(plan.id)],
      ] as const) {
        assert.equal((await mutate(mutation, input)).code, "plan_canceled");
      }
    });
  });

  it("shows plans to the sending instance and administrators", async () => {
    await withClient(async ({ mutate, save, run, db }) => {
      const activityId = await save([BOB]);
      const plan = await mutate(PLAN, { activityId });
      const dispatch = await mutate(SEND, send(plan.id));
      const ids = [plan.id, plan.destinations.edges[0].node.id, dispatch.id];
      const stranger = await outsider(db);
      const admin = await outsider(db, true);
      for (const id of ids) {
        assert.ok((await run(NODE, { id }))["node"]);
        assert.ok((await run(NODE, { id }, admin))["node"]);
        const response = await run(NODE, { id }, stranger).catch(() => null);
        assert.equal(response?.["node"] ?? null, null);
      }
      assert.deepEqual(await run(RESOURCE, { id: activityId }, stranger), {
        node: { deliveryPlans: { edges: [] }, dispatch: null },
      });
      // A plan the viewer may not read fails as one that does not exist.
      for (const planId of [plan.id, missingPlanId()]) {
        for (const [mutation, input] of [
          [SEND, send(planId)],
          [CANCEL, { planId }],
        ] as const) {
          const failure = await mutate(mutation, input, stranger);
          assert.equal(failure.code, "plan_not_found");
          assert.equal(failure.dispatch, null);
        }
      }
      assert.equal(
        (await mutate(PLAN, { activityId }, stranger)).code,
        "not_instance_member",
      );
    });
  });

  it("tells those who may read a plan that they did not make it", async () => {
    await withClient(async ({ mutate, save, run, db }) => {
      const plan = await mutate(PLAN, { activityId: await save([BOB]) });
      for (const auth of [await member(db), await outsider(db, true)]) {
        for (const [mutation, input] of [
          [SEND, send(plan.id, uuidV7(), true)],
          [CANCEL, { planId: plan.id }],
        ] as const) {
          assert.equal(
            (await mutate(mutation, input, auth)).code,
            "not_plan_author",
          );
        }
      }
      assert.deepEqual((await run(NODE, { id: plan.id }))["node"], {
        __typename: "ActivityDeliveryPlan",
        status: "pending",
      });
    });
  });

  it("refuses an author whose membership was revoked", async () => {
    await withClient(async ({ mutate, save, db }) => {
      const plan = await mutate(PLAN, { activityId: await save([BOB]) });
      const key = uuidV7();
      const dispatch = await mutate(SEND, send(plan.id, key));
      // oxlint-disable-next-line no-underscore-dangle
      assert.equal(dispatch.__typename, "ActivityDispatch");
      await db.delete(schema.instanceMembers);

      for (const input of [send(plan.id, key), send(plan.id)]) {
        const failure = await mutate(SEND, input);
        // oxlint-disable-next-line no-underscore-dangle
        assert.equal(failure.__typename, "ActivityDeliveryFailure");
        assert.equal(failure.code, "not_instance_member");
        assert.equal(failure.dispatch, null);
      }
      assert.equal(await db.$count(schema.activityDispatches), 1);
    });
  });
});
