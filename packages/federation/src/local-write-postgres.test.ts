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

// Polling waits for lock states one step at a time.
// oxlint-disable no-await-in-loop, promise/avoid-new

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

import createFederation from "@drfed/federation";
import {
  type CommitOutcome,
  type CreateRequest,
  type JsonObject,
  type LocalWriteEnvironment,
  type LocalWriteRequest,
  type SavedResource,
  commitLocalWrite,
  previewLocalWrite,
} from "@drfed/federation/local-write";
import {
  loadActivitySnapshot,
  publicDocument,
} from "@drfed/federation/serving";
import { type Database, migrate, relations, schema } from "@drfed/models";
import { PUBLIC_IRI } from "@drfed/models/resource";
import { loadCurrentResourceRevision } from "@drfed/models/resource-revision";
import type { Uuid } from "@drfed/models/uuid";
import { MemoryKvStore } from "@fedify/fedify";
import { describe, it } from "@logtape/testing-node/autoload";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import {
  created,
  localActorId,
  localInstanceId,
  seedActors,
  seedLocalActor,
} from "./seed.test.ts";
import {
  ACTIVITY_TYPES,
  BLIND_RECIPIENT,
  typeDocument,
} from "./serving-fixture.test.ts";

// This service is an isolated, author-owned test cluster.
// oxlint-disable-next-line node/no-process-env
const postgresUrl = process.env.DRFED_TEST_POSTGRES_URL;
const ACCOUNT_ID = "00000000-0000-4000-8000-000000000301" as Uuid;
const SECOND_ACTOR_ID = "00000000-0000-4000-8000-000000000203" as Uuid;
const PRINCIPAL = { accountId: ACCOUNT_ID };
/** The SQLSTATE PostgreSQL aborts the victim of a deadlock with. */
const DEADLOCK_DETECTED = "40P01";

interface Connection {
  readonly db: Database;
  readonly client: postgres.Sql;
}

function connect(url: string): Connection {
  const client = postgres(url, { max: 1, onnotice: () => undefined });
  return { db: drizzle({ client, schema, relations }), client };
}

/**
 * Runs a callback against a fresh database of the test cluster, with a
 * member who may write as the seeded local actor.
 * @returns What the callback returns.
 */
async function withDatabase<T>(
  run: (url: string, env: LocalWriteEnvironment) => Promise<T>,
): Promise<T> {
  assert.ok(postgresUrl, "An isolated PostgreSQL cluster is required.");
  const name = `drfed_local_write_${randomUUID().replaceAll("-", "")}`;
  const admin = postgres(postgresUrl, { max: 1, onnotice: () => undefined });
  const url = new URL(postgresUrl);
  url.pathname = `/${name}`;
  let main: Connection | undefined;
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    await migrate({ credentials: { url: url.href } });
    main = connect(url.href);
    await seedLocalActor(main.db, { keys: false });
    await main.db.insert(schema.accounts).values({
      id: ACCOUNT_ID,
      email: "member@example.com",
      name: "Member",
      created,
    });
    await main.db.insert(schema.instanceMembers).values({
      accountId: ACCOUNT_ID,
      instanceId: localInstanceId,
      accepted: created,
      created,
    });
    const env: LocalWriteEnvironment = {
      db: main.db,
      federation: await createFederation(main.db, { kv: new MemoryKvStore() }),
      rootOrigin: new URL("https://drfed.org"),
      previewKey: await crypto.subtle.generateKey(
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign", "verify"],
      ),
    };
    return await run(url.href, env);
  } finally {
    await main?.client.end();
    await admin.unsafe(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1",
      [name],
    );
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}"`);
    await admin.end();
  }
}

/** Seeds a second local actor of the member's instance. */
async function seedSecondActor(db: Database): Promise<void> {
  await db.insert(schema.localActors).values({ id: SECOND_ACTOR_ID });
  await seedActors(
    db,
    {
      id: SECOND_ACTOR_ID,
      localId: SECOND_ACTOR_ID,
      instanceId: localInstanceId,
      type: "Person",
      username: "bob",
      iri: `https://test-instance.drfed.org/users/${SECOND_ACTOR_ID}`,
      inboxUrl: `https://test-instance.drfed.org/users/${SECOND_ACTOR_ID}/inbox`,
      profileUrl: "https://test-instance.drfed.org/@bob",
      created,
    },
    { keys: false },
  );
}

function note(
  to: readonly string[],
  actorId: Uuid = localActorId,
): CreateRequest {
  return {
    operation: "create",
    actorId,
    document: {
      "@context": "https://www.w3.org/ns/activitystreams",
      type: "Note",
      content: "x",
      to: [...to],
    },
    resources: [{ path: [], kind: "object" }],
  };
}

async function previewToken(
  env: LocalWriteEnvironment,
  request: CreateRequest,
): Promise<string> {
  const preview = await previewLocalWrite(env, PRINCIPAL, request);
  assert.ok(preview.ok);
  return preview.preview.token;
}

const options = { skip: postgresUrl == null };

/** @returns The process ID of the server backend of the connection. */
async function backendPid(client: postgres.Sql): Promise<number> {
  const [row] = await client<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
  assert.ok(row != null);
  return row.pid;
}

/**
 * Waits until one backend waits for a lock another one holds, or any other
 * one when none is given, such as when it waits in line behind another
 * waiter.  It asks by their process IDs, since `pg_locks` shows the locks of
 * every database in the cluster, and other tests may wait for locks at the
 * same time.
 */
async function waitUntilBlocked(
  client: postgres.Sql | postgres.TransactionSql,
  blocked: number,
  by?: number,
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [row] = await client<{ blocked: boolean }[]>`
      SELECT coalesce(${by ?? null}::int = ANY(blockers), cardinality(blockers) > 0)
        AS blocked
      FROM (SELECT pg_blocking_pids(${blocked}::int) AS blockers) AS waits`;
    if (row?.blocked === true) return;
    await delay(50);
  }
  assert.fail(`Backend ${blocked} did not wait for ${by ?? "a lock"}.`);
}

/**
 * Fails if the promise does not settle within a few seconds.
 * @returns What the promise resolves to.
 */
async function settlesSoon<T>(promise: Promise<T>): Promise<T> {
  const timer = new AbortController();
  try {
    return await Promise.race([
      promise,
      delay(5000, undefined, { signal: timer.signal }).then(() => {
        throw new Error("It waited for a lock.");
      }),
    ]);
  } finally {
    timer.abort();
  }
}

/**
 * Commits a published write on its own connection, and runs a change on
 * another one while the commit's transaction is open, after the commit has
 * checked permission.  It lets the commit end only once the change waits.
 * @returns The commit's outcome, and whether the change had settled before
 *          the commit ended.
 */
async function commitDuringChange(
  url: string,
  env: LocalWriteEnvironment,
  request: LocalWriteRequest,
  token: string,
  change: (client: postgres.Sql) => Promise<unknown>,
): Promise<{ outcome: CommitOutcome; changedFirst: boolean }> {
  const [writer, changer, observer] = [
    connect(url),
    connect(url),
    connect(url),
  ];
  try {
    const writerPid = await backendPid(writer.client);
    const changerPid = await backendPid(changer.client);
    let changing: Promise<unknown> | undefined;
    let changedFirst = false;
    const outcome = await commitLocalWrite(
      { ...env, db: writer.db },
      PRINCIPAL,
      request,
      {
        previewToken: token,
        reserveDispatch: async () => {
          changing = (async () => {
            await change(changer.client);
            changedFirst = true;
          })();
          await waitUntilBlocked(observer.client, changerPid, writerPid);
        },
      },
    );
    const settled = changedFirst;
    await changing;
    return { outcome, changedFirst: settled };
  } finally {
    await Promise.all(
      [writer, changer, observer].map(({ client }) => client.end()),
    );
  }
}

describe("commitLocalWrite() on PostgreSQL", () => {
  it(
    "saves a token's resources once when two commits race",
    options,
    async () => {
      await withDatabase(async (url, env) => {
        const request = note([PUBLIC_IRI]);
        const token = await previewToken(env, request);
        const connections = [connect(url), connect(url)];
        try {
          const outcomes = await Promise.all(
            connections.map((connection) =>
              commitLocalWrite(
                { ...env, db: connection.db },
                PRINCIPAL,
                request,
                {
                  previewToken: token,
                },
              ),
            ),
          );
          assert.deepEqual(outcomes.map(({ ok }) => ok).toSorted(), [
            false,
            true,
          ]);
          const failed = outcomes.find(({ ok }) => !ok);
          assert.ok(failed != null && !failed.ok);
          assert.equal(failed.error.type, "resource_conflict");
          assert.equal(await env.db.$count(schema.resourceRevisions), 1);
        } finally {
          await Promise.all(connections.map(({ client }) => client.end()));
        }
      });
    },
  );

  it(
    "registers shared recipients in one order, so opposite orders do not deadlock",
    options,
    async () => {
      await withDatabase(async (url, env) => {
        // Two actors, so that the writers do not wait for each other on one
        // actor's lock.  Recipients sort in their array order.
        await seedSecondActor(env.db);
        const recipients = Array.from(
          { length: 20 },
          (_, index) =>
            `https://remote.example/users/${String(index).padStart(2, "0")}`,
        );
        const requests = [
          note(recipients),
          note(recipients.toReversed(), SECOND_ACTOR_ID),
        ];
        const tokens = await Promise.all(
          requests.map((request) => previewToken(env, request)),
        );
        const holder = connect(url);
        const connections = [connect(url), connect(url)];
        try {
          const writerPids = await Promise.all(
            connections.map(({ client }) => backendPid(client)),
          );
          let pending: Promise<CommitOutcome[]> | undefined;
          // Holding a recipient in the middle stops both writers there.  In
          // opposite orders, each would by then hold the recipients the other
          // needs next, and releasing it would deadlock them.
          await holder.client.begin(async (tx) => {
            await tx`
              INSERT INTO resources (id, iri, kind)
              VALUES (${randomUUID()}, ${recipients[10]!}, 'unknown')`;
            pending = Promise.all(
              connections.map((connection, index) =>
                commitLocalWrite(
                  { ...env, db: connection.db },
                  PRINCIPAL,
                  requests[index]!,
                  { previewToken: tokens[index]! },
                ),
              ),
            );
            for (const pid of writerPids) {
              await waitUntilBlocked(tx, pid);
            }
          });
          const outcomes = await pending!;
          assert.ok(outcomes.every(({ ok }) => ok));
          assert.equal(await env.db.$count(schema.resourceRevisions), 2);
        } finally {
          await holder.client.end();
          await Promise.all(connections.map(({ client }) => client.end()));
        }
      });
    },
  );

  it(
    "sees a membership revoked while it waited for the actor's lock",
    options,
    async () => {
      await withDatabase(async (url, env) => {
        const request = note([PUBLIC_IRI]);
        const token = await previewToken(env, request);
        const holder = connect(url);
        const writer = connect(url);
        try {
          const holderPid = await backendPid(holder.client);
          const writerPid = await backendPid(writer.client);
          let pending: ReturnType<typeof commitLocalWrite> | undefined;
          await holder.client.begin(async (tx) => {
            await tx`SELECT id FROM actors WHERE id = ${localActorId} FOR UPDATE`;
            pending = commitLocalWrite(
              { ...env, db: writer.db },
              PRINCIPAL,
              request,
              { previewToken: token },
            );
            await waitUntilBlocked(tx, writerPid, holderPid);
            await tx`DELETE FROM instance_members WHERE account_id = ${ACCOUNT_ID}`;
          });
          // The writer goes on only once the revocation has committed.
          const outcome = await pending;
          assert.ok(outcome != null && !outcome.ok);
          assert.equal(outcome.error.type, "not_instance_member");
          assert.equal(await env.db.$count(schema.resourceRevisions), 0);
        } finally {
          await holder.client.end();
          await writer.client.end();
        }
      });
    },
  );

  it(
    "sees an instance expired while it waited for the actor's lock",
    options,
    async () => {
      await withDatabase(async (url, env) => {
        const request = note([PUBLIC_IRI]);
        const token = await previewToken(env, request);
        const holder = connect(url);
        const writer = connect(url);
        try {
          const holderPid = await backendPid(holder.client);
          const writerPid = await backendPid(writer.client);
          let pending: ReturnType<typeof commitLocalWrite> | undefined;
          await holder.client.begin(async (tx) => {
            await tx`SELECT id FROM actors WHERE id = ${localActorId} FOR UPDATE`;
            pending = commitLocalWrite(
              { ...env, db: writer.db },
              PRINCIPAL,
              request,
              { previewToken: token },
            );
            await waitUntilBlocked(tx, writerPid, holderPid);
            await tx`
              UPDATE local_instances SET expires = now() - interval '1 day'
              WHERE id = ${localInstanceId}`;
          });
          const outcome = await pending;
          assert.ok(outcome != null && !outcome.ok);
          assert.equal(outcome.error.type, "instance_expired");
          assert.equal(await env.db.$count(schema.resourceRevisions), 0);
        } finally {
          await holder.client.end();
          await writer.client.end();
        }
      });
    },
  );

  it(
    "decides by the membership it locked, not by one replaced while it waited",
    options,
    async () => {
      await withDatabase(async (url, env) => {
        const request = note([PUBLIC_IRI]);
        const token = await previewToken(env, request);
        const holder = connect(url);
        const writer = connect(url);
        try {
          const holderPid = await backendPid(holder.client);
          const writerPid = await backendPid(writer.client);
          let pending: ReturnType<typeof commitLocalWrite> | undefined;
          await holder.client.begin(async (tx) => {
            await tx`DELETE FROM instance_members WHERE account_id = ${ACCOUNT_ID}`;
            await tx`
              INSERT INTO instance_members
                (account_id, instance_id, accepted, created)
              VALUES (${ACCOUNT_ID}, ${localInstanceId}, now(), now())`;
            pending = commitLocalWrite(
              { ...env, db: writer.db },
              PRINCIPAL,
              request,
              { previewToken: token },
            );
            await waitUntilBlocked(tx, writerPid, holderPid);
          });
          // The writer's lock skipped the deleted row and did not lock the
          // inserted one, so it may not rely on that one.
          const outcome = await pending;
          assert.ok(outcome != null && !outcome.ok);
          assert.equal(outcome.error.type, "not_instance_member");
          assert.equal(await env.db.$count(schema.resourceRevisions), 0);
        } finally {
          await holder.client.end();
          await writer.client.end();
        }
      });
    },
  );

  it(
    "keeps all its writes or none when PostgreSQL breaks a deadlock it is in",
    options,
    async () => {
      await withDatabase(async (url, env) => {
        const request: CreateRequest = {
          operation: "create",
          actorId: localActorId,
          document: {
            "@context": "https://www.w3.org/ns/activitystreams",
            type: "Like",
            object: "https://remote.example/notes/1",
            to: [PUBLIC_IRI],
          },
          resources: [{ path: [], kind: "activity" }],
          publish: true,
        };
        const token = await previewToken(env, request);
        await env.db.execute(sql`
          CREATE TABLE deadlock_probes (id integer PRIMARY KEY)`);
        await env.db.execute(sql`INSERT INTO deadlock_probes VALUES (1), (2)`);
        const holder = connect(url);
        const writer = connect(url);
        try {
          const holderPid = await backendPid(holder.client);
          const writerPid = await backendPid(writer.client);
          let pending: ReturnType<typeof commitLocalWrite> | undefined;
          // PostgreSQL aborts either one; which depends on when the deadlock
          // check of each runs.
          const held = await holder.client
            .begin(async (tx) => {
              await tx`SELECT 1 FROM deadlock_probes WHERE id = 2 FOR UPDATE`;
              pending = commitLocalWrite(
                { ...env, db: writer.db },
                PRINCIPAL,
                request,
                {
                  previewToken: token,
                  reserveDispatch: async (inner) => {
                    await inner.execute(sql`
                      SELECT 1 FROM deadlock_probes WHERE id = 1 FOR UPDATE`);
                    await inner.execute(sql`
                      SELECT 1 FROM deadlock_probes WHERE id = 2 FOR UPDATE`);
                  },
                },
              );
              await waitUntilBlocked(tx, writerPid, holderPid);
              await tx`SELECT 1 FROM deadlock_probes WHERE id = 1 FOR UPDATE`;
            })
            .then(
              () => undefined,
              (error: unknown) => error,
            );
          const outcome = await pending;
          assert.ok(outcome != null);
          if (held === undefined) {
            assert.ok(!outcome.ok);
            assert.equal(outcome.error.type, "concurrent_write");
            assert.equal(await env.db.$count(schema.resourceRevisions), 0);
          } else {
            assert.equal((held as { code?: unknown }).code, DEADLOCK_DETECTED);
            assert.ok(outcome.ok, JSON.stringify(!outcome.ok && outcome.error));
            assert.equal(await env.db.$count(schema.resourceRevisions), 1);
          }
        } finally {
          await holder.client.end();
          await writer.client.end();
        }
      });
    },
  );

  for (const [name, change] of [
    [
      "a membership revocation",
      (client: postgres.Sql) =>
        client`DELETE FROM instance_members WHERE account_id = ${ACCOUNT_ID}`,
    ],
    [
      "an expiry change",
      (client: postgres.Sql) =>
        client`
          UPDATE local_instances SET expires = now() - interval '1 day'
          WHERE id = ${localInstanceId}`,
    ],
  ] as const) {
    it(
      `makes ${name} started during a commit wait for the commit`,
      options,
      async () => {
        await withDatabase(async (url, env) => {
          const request: CreateRequest = {
            operation: "create",
            actorId: localActorId,
            document: {
              "@context": "https://www.w3.org/ns/activitystreams",
              type: "Like",
              object: "https://remote.example/notes/1",
              to: [PUBLIC_IRI],
            },
            resources: [{ path: [], kind: "activity" }],
            publish: true,
          };
          const token = await previewToken(env, request);
          const { outcome, changedFirst } = await commitDuringChange(
            url,
            env,
            request,
            token,
            change,
          );
          assert.ok(outcome.ok, JSON.stringify(!outcome.ok && outcome.error));
          assert.equal(changedFirst, false);
          // The change went on once the commit had ended.
          assert.equal(
            (await previewLocalWrite(env, PRINCIPAL, request)).ok,
            false,
          );
        });
      },
    );
  }
});

describe("previewLocalWrite() on PostgreSQL", () => {
  it(
    "takes no lock, so rows locked elsewhere do not stop it",
    options,
    async () => {
      await withDatabase(async (url, env) => {
        const request = note([PUBLIC_IRI]);
        const holder = connect(url);
        try {
          await holder.client.begin(async (tx) => {
            await tx`SELECT id FROM actors WHERE id = ${localActorId} FOR UPDATE`;
            await tx`
              SELECT 1 FROM instance_members
              WHERE account_id = ${ACCOUNT_ID} FOR UPDATE`;
            await tx`
              SELECT 1 FROM local_instances
              WHERE id = ${localInstanceId} FOR UPDATE`;
            const preview = await settlesSoon(
              previewLocalWrite(env, PRINCIPAL, request),
            );
            assert.ok(preview.ok);
          });
          assert.equal(await env.db.$count(schema.resourceRevisions), 0);
        } finally {
          await holder.client.end();
        }
      });
    },
  );
});

/**
 * Previews and commits a write with a no-op dispatch reservation.
 * @returns The saved resources.
 */
async function write(
  env: LocalWriteEnvironment,
  request: LocalWriteRequest,
): Promise<readonly SavedResource[]> {
  const preview = await previewLocalWrite(env, PRINCIPAL, request);
  assert.ok(preview.ok, JSON.stringify(!preview.ok && preview.error));
  const outcome = await commitLocalWrite(env, PRINCIPAL, request, {
    previewToken: preview.preview.token,
    reserveDispatch: () => Promise.resolve(),
  });
  assert.ok(outcome.ok, JSON.stringify(!outcome.ok && outcome.error));
  return outcome.result.resources;
}

/**
 * Requests a resource from the federation as ActivityStreams.
 * @returns The status, and the body of a success or a `Tombstone`'s 410.
 */
async function fetchDocument(
  env: LocalWriteEnvironment,
  iri: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await env.federation.fetch(
    new Request(iri, { headers: { accept: "application/activity+json" } }),
    { contextData: undefined },
  );
  return {
    status: response.status,
    body:
      response.ok || response.status === 410
        ? ((await response.json()) as Record<string, unknown>)
        : {},
  };
}

describe("federation reads on PostgreSQL", () => {
  const ACTOR_IRI = `https://test-instance.drfed.org/users/${localActorId}`;

  it(
    "serves saved documents as stored in JSON columns, and hides deleted content",
    options,
    async () => {
      await withDatabase(async (_url, env) => {
        const AS = "https://www.w3.org/ns/activitystreams";
        const get = (iri: string) => fetchDocument(env, iri);
        const [like] = await write(env, {
          operation: "create",
          actorId: localActorId,
          document: {
            "@context": [
              AS,
              { ex: "https://ext.example/ns#", mood: "ex:mood" },
            ],
            type: "Like",
            to: [PUBLIC_IRI],
            bcc: ["https://remote.example/users/blind"],
            object: "https://remote.example/notes/1",
            mood: { zeta: 1, alpha: [true, null], text: '안녕 "🙂" \\ é' },
          },
          resources: [{ path: [], kind: "activity" }],
          publish: true,
        });
        const served = await get(like!.iri);
        assert.equal(served.status, 200);
        assert.deepEqual(served.body, publicDocument(like!.document));
        // Out of the order jsonb would store them in.
        assert.deepEqual(Object.keys(served.body.mood as object), [
          "zeta",
          "alpha",
          "text",
        ]);
        const [noteResource, create] = await write(env, {
          operation: "create",
          actorId: localActorId,
          document: {
            "@context": AS,
            type: "Create",
            to: [PUBLIC_IRI],
            object: { type: "Note", content: "x", to: [PUBLIC_IRI] },
          },
          resources: [
            { path: [], kind: "activity" },
            { path: ["object"], kind: "object" },
          ],
          publish: true,
        });
        const head = await loadCurrentResourceRevision(
          env.db,
          noteResource!.id,
        );
        const [deletion] = await write(env, {
          operation: "delete",
          actorId: localActorId,
          objectId: noteResource!.id,
          expectedRevisionId: head!.id,
        });
        assert.equal((await get(noteResource!.iri)).status, 410);
        assert.equal((await get(create!.iri)).status, 404);
        assert.equal((await get(deletion!.iri)).status, 200);
        const collection = await get(`${ACTOR_IRI}/outbox`);
        const page = await get(`${ACTOR_IRI}/outbox?cursor=`);
        const items = page.body.orderedItems as JsonObject[];
        assert.deepEqual(
          items.map(({ id }) => id),
          [deletion!.iri, like!.iri],
        );
        assert.equal(collection.body.totalItems, 2);
      });
    },
  );

  it(
    "serves every activity type as saved, and pages them in one outbox",
    options,
    async () => {
      await withDatabase(async (_url, env) => {
        const get = (iri: string) => fetchDocument(env, iri);
        const iris: string[] = [];
        for (const type of ACTIVITY_TYPES) {
          const [saved] = await write(env, {
            operation: "create",
            actorId: localActorId,
            document: typeDocument(type),
            resources: [{ path: [], kind: "activity" }],
            publish: true,
          });
          // The JSON column keeps the blind recipient that serving removes.
          const stored = await loadActivitySnapshot(env.db, saved!.id);
          assert.ok(stored != null, type);
          assert.deepEqual(stored.document, saved!.document, type);
          assert.deepEqual(stored.document.bto, [BLIND_RECIPIENT], type);
          const { status, body } = await get(saved!.iri);
          assert.equal(status, 200, type);
          assert.deepEqual(body, publicDocument(stored.document), type);
          iris.push(saved!.iri);
        }
        const ids = (body: Record<string, unknown>) =>
          (body.orderedItems as JsonObject[]).map(({ id }) => id);
        const collection = await get(`${ACTOR_IRI}/outbox`);
        assert.equal(collection.body.totalItems, ACTIVITY_TYPES.length);
        const first = await get(`${ACTOR_IRI}/outbox?cursor=`);
        const last = await get(String(first.body.next));
        assert.equal(last.body.next, undefined);
        assert.deepEqual(
          [...ids(first.body), ...ids(last.body)],
          iris.toReversed(),
        );
      });
    },
  );
});
