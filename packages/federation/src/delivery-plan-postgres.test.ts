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

// Concurrency needs several connections, which PGlite does not offer.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

import createFederation from "@drfed/federation";
import {
  type DeliveryPlanEnvironment,
  cancelDeliveryPlan,
  confirmDeliveryPlan,
  deliverDispatch,
  listWaitingDeliveries,
  planDelivery,
  recoverDispatches,
} from "@drfed/federation/delivery-plan";
import {
  commitLocalWrite,
  generatePreviewKey,
  previewLocalWrite,
} from "@drfed/federation/local-write";
import { type Database, migrate, relations, schema } from "@drfed/models";
import {
  closeDeliveryPlan,
  insertActivityDispatch,
  lockDeliveryPlan,
} from "@drfed/models/delivery-plan";
import { PUBLIC_IRI } from "@drfed/models/resource";
import { type Uuid, uuidV7 } from "@drfed/models/uuid";
import { InProcessMessageQueue, MemoryKvStore } from "@fedify/fedify";
import { PostgresMessageQueue } from "@fedify/postgres";
import { describe, it } from "@logtape/testing-node/autoload";
import { eq, sql } from "drizzle-orm";
import { jsonb, pgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import {
  created,
  localActorId,
  localInstanceId,
  seedLocalActor,
  seedRemoteActor,
} from "./seed.test.ts";

// This service is an isolated, author-owned test cluster.
// oxlint-disable-next-line node/no-process-env
const postgresUrl = process.env.DRFED_TEST_POSTGRES_URL;
const AS = "https://www.w3.org/ns/activitystreams";
const ACCOUNT_ID = "00000000-0000-4000-8000-000000000301" as Uuid;
const PRINCIPAL = { accountId: ACCOUNT_ID };
const BOB = "https://remote.example.com/users/bob";
const CONNECTIONS = 8;
const QUEUE_TABLE = "fedify_message_v2";

const options = { skip: postgresUrl == null };

const queueTable = pgTable(QUEUE_TABLE, { message: jsonb().notNull() });

type EnqueueOptions = Parameters<InProcessMessageQueue["enqueue"]>[1];

/**
 * A stand-in for `PostgresMessageQueue` of `@fedify/postgres` that only
 * mimics the layout of its table: each message is kept as a JSON object in
 * the `message` column, and no worker ever takes it.  Whether the real queue
 * stores messages in this form is checked by a test that enqueues through
 * the real queue.
 */
class TableQueue extends InProcessMessageQueue {
  readonly #db: Database;

  constructor(db: Database) {
    super();
    this.#db = db;
  }

  static async create(db: Database): Promise<void> {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS ${sql.identifier(QUEUE_TABLE)} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        message jsonb NOT NULL,
        delay interval DEFAULT '0 seconds',
        created timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
        ordering_key text
      )
    `);
  }

  override async enqueue(
    message: unknown,
    enqueueOptions?: EnqueueOptions,
  ): Promise<void> {
    await this.enqueueMany([message], enqueueOptions);
  }

  override async enqueueMany(
    messages: readonly unknown[],
    enqueueOptions?: EnqueueOptions,
  ): Promise<void> {
    for (const message of messages) {
      // oxlint-disable-next-line no-await-in-loop
      await this.#db.execute(sql`
        INSERT INTO ${sql.identifier(QUEUE_TABLE)} (message)
        VALUES (${JSON.stringify(message)}::text::jsonb)
      `);
    }
    await super.enqueueMany(messages, enqueueOptions);
  }
}

/**
 * Starts the process again: a new federation over the same database, whose
 * outbox queue keeps its messages in the queue table.
 * @returns The environment of the new process.
 */
const restart = async (
  env: DeliveryPlanEnvironment,
): Promise<DeliveryPlanEnvironment> => ({
  ...env,
  federation: await createFederation(env.db, {
    kv: new MemoryKvStore(),
    queue: new TableQueue(env.db),
    manuallyStartQueue: true,
  }),
});

/**
 * Runs against a fresh database of the test cluster with a pool of
 * connections, a member of the local instance, and a stored remote actor.
 * Its queue never starts, so no request leaves the process.  The client of
 * the pool is passed too, for what is built on it rather than the database.
 */
async function withEnvironment(
  run: (env: DeliveryPlanEnvironment, client: postgres.Sql) => Promise<void>,
): Promise<void> {
  assert.ok(postgresUrl, "An isolated PostgreSQL cluster is required.");
  const name = `drfed_delivery_plan_${randomUUID().replaceAll("-", "")}`;
  const admin = postgres(postgresUrl, { max: 1, onnotice: () => undefined });
  const url = new URL(postgresUrl);
  url.pathname = `/${name}`;
  let client: postgres.Sql | undefined;
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    await migrate({ credentials: { url: url.href } });
    client = postgres(url.href, {
      max: CONNECTIONS,
      onnotice: () => undefined,
    });
    const db: Database = drizzle({ client, relations });
    await seedLocalActor(db);
    await seedRemoteActor(db);
    await db.insert(schema.accounts).values({
      id: ACCOUNT_ID,
      email: "member@example.com",
      name: "Member",
      created,
    });
    await db.insert(schema.instanceMembers).values({
      accountId: ACCOUNT_ID,
      instanceId: localInstanceId,
      accepted: created,
      created,
    });
    await run(
      {
        db,
        federation: await createFederation(db, {
          kv: new MemoryKvStore(),
          queue: new InProcessMessageQueue(),
          manuallyStartQueue: true,
        }),
        rootOrigin: new URL("https://drfed.org"),
      },
      client,
    );
  } finally {
    await client?.end();
    await admin.unsafe(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1",
      [name],
    );
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}"`);
    await admin.end();
  }
}

async function saveActivity(env: DeliveryPlanEnvironment): Promise<Uuid> {
  const writing = { ...env, previewKey: await generatePreviewKey() };
  const request = {
    operation: "create",
    actorId: localActorId,
    document: {
      "@context": AS,
      type: "Announce",
      object: "https://remote.example.com/notes/1",
      to: [PUBLIC_IRI, BOB],
    },
    resources: [{ path: [], kind: "activity" }],
  } as const;
  const preview = await previewLocalWrite(writing, PRINCIPAL, request);
  assert.ok(preview.ok);
  const outcome = await commitLocalWrite(writing, PRINCIPAL, request, {
    previewToken: preview.preview.token,
  });
  assert.ok(outcome.ok);
  return outcome.result.resources[0]!.id;
}

async function planFor(env: DeliveryPlanEnvironment, activityId: Uuid) {
  const outcome = await planDelivery(env, PRINCIPAL, { activityId });
  assert.ok(outcome.ok, JSON.stringify(outcome));
  return outcome.plan;
}

const confirm = (
  env: DeliveryPlanEnvironment,
  planId: Uuid,
  idempotencyKey: Uuid,
) =>
  confirmDeliveryPlan(env, PRINCIPAL, {
    planId,
    idempotencyKey,
    proceedWithResolvedSubset: false,
  });

/**
 * Waits until a backend of the test's own database waits for a lock.  Each
 * test has a database of its own, so a backend of another test never counts.
 */
async function waitUntilBlocked(db: Database, attempts = 100): Promise<void> {
  const waiting = await db.$count(
    sql`pg_stat_activity`,
    sql`datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`,
  );
  if (waiting > 0) return;
  assert.ok(attempts > 1, "No request waited for a lock.");
  await delay(50);
  await waitUntilBlocked(db, attempts - 1);
}

describe("delivery plans on PostgreSQL", () => {
  it("plans nothing for an activity sent meanwhile", options, async () => {
    await withEnvironment(async (env) => {
      const activityId = await saveActivity(env);
      const first = await planFor(env, activityId);
      // Holds the lock a confirm takes on the pending plan until the new
      // plan waits for it, then sends the plan and lets the new one go on.
      const { planning } = await env.db.transaction(async (tx) => {
        await lockDeliveryPlan(tx, first.id);
        const started = planDelivery(env, PRINCIPAL, { activityId });
        await waitUntilBlocked(env.db);
        await insertActivityDispatch(tx, {
          planId: first.id,
          activityId,
          accountId: ACCOUNT_ID,
          idempotencyKey: uuidV7(),
          proceededWithResolvedSubset: false,
        });
        assert.ok(await closeDeliveryPlan(tx, first.id, "started"));
        return { planning: started };
      });
      const outcome = await planning;

      const dispatches = await env.db.query.activityDispatches.findMany();
      assert.equal(dispatches.length, 1);
      assert.ok(!outcome.ok);
      assert.equal(outcome.error.code, "already_dispatched");
      assert.equal(outcome.error.dispatchId, dispatches[0]!.id);
      const plans = await env.db.query.deliveryPlans.findMany();
      assert.deepEqual(
        plans.map(({ id, status }) => [id, status]),
        [[first.id, "started"]],
      );
    });
  });

  it(
    "stores nothing when aborted while waiting for the pending plan",
    options,
    async () => {
      await withEnvironment(async (env) => {
        const activityId = await saveActivity(env);
        const first = await planFor(env, activityId);
        const reason = new Error("The client went away.");
        const controller = new AbortController();
        // Holds the lock on the pending plan until the new plan waits for it,
        // aborts the new plan, and lets it go on.
        const { planning } = await env.db.transaction(async (tx) => {
          await lockDeliveryPlan(tx, first.id);
          // The plan's rejection and the assertion's result are both observed
          // at once, so that a plan ending before it waits for the lock fails
          // the assertion awaited below rather than leaving a rejection
          // unhandled while the lock is polled.
          const rejected = assert.rejects(
            planDelivery(
              env,
              PRINCIPAL,
              { activityId },
              { signal: controller.signal },
            ),
            (error) => error === reason,
          );
          void rejected.catch(() => undefined);
          await waitUntilBlocked(env.db);
          controller.abort(reason);
          return { planning: rejected };
        });

        await planning;
        const plans = await env.db.query.deliveryPlans.findMany();
        assert.deepEqual(
          plans.map(({ id, status }) => [id, status]),
          [[first.id, "pending"]],
        );
      });
    },
  );

  it(
    "cancels nothing once the permission is revoked meanwhile",
    options,
    async () => {
      await withEnvironment(async (env) => {
        const plan = await planFor(env, await saveActivity(env));
        // Holds the actor row a cancel locks until the cancel waits for it,
        // then revokes the membership and lets the cancel go on.
        const { canceling } = await env.db.transaction(async (tx) => {
          await tx
            .select({ id: schema.actors.id })
            .from(schema.actors)
            .where(eq(schema.actors.id, localActorId))
            .for("update");
          const started = cancelDeliveryPlan(env, PRINCIPAL, plan.id);
          await waitUntilBlocked(env.db);
          await tx
            .delete(schema.instanceMembers)
            .where(eq(schema.instanceMembers.accountId, ACCOUNT_ID));
          return { canceling: started };
        });
        const outcome = await canceling;

        assert.ok(!outcome.ok);
        assert.equal(outcome.error.code, "not_instance_member");
        const plans = await env.db.query.deliveryPlans.findMany();
        assert.deepEqual(
          plans.map(({ id, status }) => [id, status]),
          [[plan.id, "pending"]],
        );
      });
    },
  );

  it("leaves one pending plan of concurrent requests", options, async () => {
    await withEnvironment(async (env) => {
      const activityId = await saveActivity(env);
      const outcomes = await Promise.all(
        Array.from({ length: 4 }, () =>
          planDelivery(env, PRINCIPAL, { activityId }),
        ),
      );
      for (const outcome of outcomes) {
        if (!outcome.ok) {
          assert.equal(outcome.error.code, "concurrent_write");
        }
      }
      const plans = await env.db.query.deliveryPlans.findMany();
      assert.equal(
        plans.filter(({ status }) => status === "pending").length,
        1,
      );
    });
  });

  it("reserves one dispatch for concurrent confirms", options, async () => {
    await withEnvironment(async (env) => {
      const plan = await planFor(env, await saveActivity(env));
      const keys = [uuidV7(), uuidV7()];
      const outcomes = await Promise.all(
        [...keys, ...keys].map(async (key) => ({
          key,
          outcome: await confirm(env, plan.id, key),
        })),
      );
      const dispatches = await env.db.query.activityDispatches.findMany();
      assert.equal(dispatches.length, 1);
      const [dispatch] = dispatches;
      assert.ok(dispatch != null);
      // The key the stored dispatch took won: both of its requests are
      // answered with the dispatch and one of them reserved it, while both
      // requests with the other key are told the plan has started.
      const won = outcomes.filter(({ key }) => key === dispatch.idempotencyKey);
      const lost = outcomes.filter(
        ({ key }) => key !== dispatch.idempotencyKey,
      );
      assert.equal(won.length, 2);
      for (const { outcome } of won) {
        assert.ok(outcome.ok);
        assert.equal(outcome.dispatch.id, dispatch.id);
      }
      assert.equal(
        won.filter(({ outcome }) => outcome.ok && outcome.reserved).length,
        1,
      );
      assert.equal(lost.length, 2);
      for (const { outcome } of lost) {
        assert.ok(!outcome.ok);
        assert.equal(outcome.error.code, "plan_started");
        assert.equal(outcome.error.dispatchId, dispatch.id);
      }
    });
  });

  it("records one delivery per destination", options, async () => {
    await withEnvironment(async (env) => {
      const plan = await planFor(env, await saveActivity(env));
      const outcome = await confirm(env, plan.id, uuidV7());
      assert.ok(outcome.ok);
      await Promise.all([
        deliverDispatch(env, outcome.dispatch.id),
        deliverDispatch(env, outcome.dispatch.id),
        recoverDispatches(env, { waitingDeliveries: new Set<Uuid>() }),
      ]);
      const deliveries = await env.db.query.activityDeliveries.findMany({
        where: { direction: "outbound" },
      });
      assert.equal(deliveries.length, 1);
    });
  });

  it("reads the deliveries of waiting outbox messages", options, async () => {
    await withEnvironment(async (env) => {
      const queue = new TableQueue(env.db);
      await TableQueue.create(env.db);
      const deliveryId = uuidV7();
      await queue.enqueueMany([
        { type: "outbox", drfedActivityDeliveryId: deliveryId },
        { type: "outbox", drfedActivityDeliveryId: deliveryId },
        { type: "outbox" },
        { type: "outbox", drfedActivityDeliveryId: "nonsense" },
        { type: "inbox", drfedActivityDeliveryId: uuidV7() },
      ]);
      assert.deepEqual(
        [...(await listWaitingDeliveries(env.db, QUEUE_TABLE))],
        [deliveryId],
      );
    });
  });

  it("reads the deliveries waiting in the real queue", options, async () => {
    await withEnvironment(async (env, client) => {
      // The outbox queue as createPostgresStore() of @drfed/drfed makes it.
      const queue = new PostgresMessageQueue(client, {
        tableName: QUEUE_TABLE,
      });
      await queue.initialize();
      const sending = {
        ...env,
        federation: await createFederation(env.db, {
          kv: new MemoryKvStore(),
          queue,
          manuallyStartQueue: true,
        }),
      };
      const plan = await planFor(sending, await saveActivity(sending));
      const outcome = await confirm(sending, plan.id, uuidV7());
      assert.ok(outcome.ok);
      await deliverDispatch(sending, outcome.dispatch.id);
      const deliveries = await env.db.query.activityDeliveries.findMany({
        columns: { id: true, status: true },
        where: { direction: "outbound" },
      });
      assert.equal(deliveries.length, 1);
      assert.equal(deliveries[0]!.status, "queued");
      // No worker has started, so the message the queue stored still waits.
      assert.deepEqual(
        [...(await listWaitingDeliveries(env.db, QUEUE_TABLE))],
        [deliveries[0]!.id],
      );
    });
  });

  it("recovers a delivery whose message left the queue", options, async () => {
    await withEnvironment(async (env) => {
      await TableQueue.create(env.db);
      const before = await restart(env);
      const plan = await planFor(before, await saveActivity(before));
      const outcome = await confirm(before, plan.id, uuidV7());
      assert.ok(outcome.ok);
      await deliverDispatch(before, outcome.dispatch.id);
      const outbound = () =>
        env.db.query.activityDeliveries.findMany({
          where: { direction: "outbound" },
        });
      const [delivery] = await outbound();
      assert.equal(delivery!.status, "queued");
      assert.deepEqual(
        [...(await listWaitingDeliveries(env.db, QUEUE_TABLE))],
        [delivery!.id],
      );

      // Its message still waits, so a restart hands nothing over.
      await recoverDispatches(await restart(env), {
        waitingDeliveries: await listWaitingDeliveries(env.db, QUEUE_TABLE),
      });
      assert.equal(await env.db.$count(queueTable), 1);
      assert.deepEqual(await outbound(), [delivery]);

      // A worker took the message, which the queue deletes before handling
      // it, and stopped before settling the delivery.
      await env.db.delete(queueTable);
      await recoverDispatches(await restart(env), {
        waitingDeliveries: await listWaitingDeliveries(env.db, QUEUE_TABLE),
      });
      assert.equal(await env.db.$count(queueTable), 1);
      assert.deepEqual(
        [...(await listWaitingDeliveries(env.db, QUEUE_TABLE))],
        [delivery!.id],
      );
      assert.deepEqual(
        (await outbound()).map(({ id }) => id),
        [delivery!.id],
      );
    });
  });
});
