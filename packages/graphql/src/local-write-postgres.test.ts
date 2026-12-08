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
  commitLocalWrite,
  previewLocalWrite,
} from "@drfed/federation/local-write";
import { unreadableSources } from "@drfed/graphql/readable";
import {
  type Database,
  type Transaction,
  migrate,
  relations,
  schema,
} from "@drfed/models";
import { recordFetchedObject } from "@drfed/models/activity-delivery";
import { ensureResource, storeAddressing } from "@drfed/models/resource";
import {
  appendResourceRevision,
  loadCurrentResourceRevision,
  writeTypedResourceRevision,
} from "@drfed/models/resource-revision";
import { type Uuid, uuidV7 } from "@drfed/models/uuid";
import { MemoryKvStore } from "@fedify/fedify";
import { describe, it } from "@logtape/testing-node/autoload";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import {
  created,
  expires,
  localActorId,
  localInstanceId,
  seedActors,
  seedLocalActor,
} from "./seed.test.ts";

// This service is an isolated, author-owned test cluster.
// oxlint-disable-next-line node/no-process-env
const postgresUrl = process.env.DRFED_TEST_POSTGRES_URL;
const AS = "https://www.w3.org/ns/activitystreams";
const WRITER_ID = "00000000-0000-4000-8000-000000000311" as Uuid;
const WORKSPACE_B_ID = "00000000-0000-4000-8000-000000000111" as Uuid;
const SECOND_ACTOR_ID = "00000000-0000-4000-8000-000000000203" as Uuid;
const ACTOR_IRI = `https://test-instance.drfed.org/users/${localActorId}`;
const FOLLOWERS_IRI = `${ACTOR_IRI}/followers`;
const NOTE_IRI = `${ACTOR_IRI}/notes/head-only`;
const PRINCIPAL = { accountId: WRITER_ID };

interface Connection {
  readonly db: Database;
  readonly client: postgres.Sql;
}

/** A source revision and the change that makes the writer unable to read it. */
interface SourceCase {
  readonly name: string;
  /**
   * Stores a revision the writer may read only by the state the change
   * changes.
   * @returns Its ID and its document.
   */
  readonly arrange: (db: Database) => Promise<{
    revisionId: Uuid;
    document: JsonObject;
  }>;
  readonly change: (db: Database | Transaction) => Promise<unknown>;
}

function connect(url: string): Connection {
  const client = postgres(url, { max: 1, onnotice: () => undefined });
  return { db: drizzle({ client, schema, relations }), client };
}

/**
 * Runs a callback against a fresh database of the test cluster, with a
 * writer who is an accepted member of the instance of the seeded local
 * actor, and a second local instance, workspace B.
 * @returns What the callback returns.
 */
async function withDatabase<T>(
  run: (url: string, env: LocalWriteEnvironment) => Promise<T>,
): Promise<T> {
  assert.ok(postgresUrl, "An isolated PostgreSQL cluster is required.");
  const name = `drfed_graphql_write_${randomUUID().replaceAll("-", "")}`;
  const admin = postgres(postgresUrl, { max: 1, onnotice: () => undefined });
  const url = new URL(postgresUrl);
  url.pathname = `/${name}`;
  let main: Connection | undefined;
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    await migrate({ credentials: { url: url.href } });
    main = connect(url.href);
    await seedLocalActor(main.db, { keys: false });
    await main.db
      .insert(schema.localInstances)
      .values({ id: WORKSPACE_B_ID, slug: "workspace-b", expires });
    await main.db.insert(schema.instances).values({
      id: WORKSPACE_B_ID,
      localId: WORKSPACE_B_ID,
      created,
      host: "workspace-b.drfed.org",
    });
    await main.db.insert(schema.accounts).values({
      id: WRITER_ID,
      email: "writer@example.com",
      name: "Writer",
      created,
    });
    await main.db.insert(schema.instanceMembers).values({
      accountId: WRITER_ID,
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

/**
 * Stores a note that only workspace B received.
 * @returns Its revision ID and its document.
 */
async function receivedByB(
  db: Database,
): Promise<{ revisionId: Uuid; document: JsonObject }> {
  const iri = `https://remote.example.com/notes/${uuidV7()}`;
  const document = {
    id: iri,
    type: "Note",
    content: "only workspace B received this",
    to: ["https://remote.example.com/users/bob/followers"],
  };
  const resource = await ensureResource(db, iri);
  const revision = await appendResourceRevision(db, {
    resourceId: resource.id,
    resourceKind: "object",
    expectedRevisionId: null,
    kind: "snapshot",
    capture: "received",
    document: { "@context": AS, ...document },
    addressing: { to: document.to },
  });
  const deliveryId = uuidV7();
  await db.insert(schema.activityDeliveries).values({
    id: deliveryId,
    instanceId: WORKSPACE_B_ID,
    direction: "inbound",
    status: "received",
    verificationResult: "verified",
    inboxUrl: "https://workspace-b.drfed.org/inbox",
    body: Buffer.from(""),
    created,
    completed: created,
  });
  await db
    .insert(schema.revisionReceipts)
    .values({ deliveryId, revisionId: revision.id, role: "object" });
  return { revisionId: revision.id, document };
}

/**
 * Stores a received note with a legacy typed row of the local actor that
 * agrees with it, which makes only its current revision readable.
 * @returns Its revision ID and its document.
 */
async function headOnlyNote(
  db: Database,
): Promise<{ revisionId: Uuid; document: JsonObject }> {
  const resource = await ensureResource(db, NOTE_IRI);
  const document = {
    id: NOTE_IRI,
    type: "Note",
    content: "readable while current",
    to: [FOLLOWERS_IRI],
  };
  const revision = await appendResourceRevision(db, {
    resourceId: resource.id,
    resourceKind: "object",
    expectedRevisionId: null,
    kind: "snapshot",
    capture: "received",
    document: { "@context": AS, ...document },
    addressing: { to: document.to },
  });
  await db.insert(schema.objects).values({
    id: resource.id,
    actorId: localActorId,
    type: "Note",
    contentHtml: document.content,
    document: revision.document,
  });
  await db.transaction((tx) =>
    storeAddressing(tx, resource.id, { to: document.to }),
  );
  return { revisionId: revision.id, document };
}

/**
 * Deletes the note {@link headOnlyNote} stores, as an inbound `Delete` does,
 * which appends a whiteout as its current revision.
 */
async function deleteNote(db: Database | Transaction): Promise<void> {
  const resource = await ensureResource(db, NOTE_IRI);
  const current = await loadCurrentResourceRevision(db, resource.id);
  assert.ok(current != null);
  await writeTypedResourceRevision(db, {
    resourceId: resource.id,
    expectedRevisionId: current.id,
    kind: "whiteout",
    deleted: Temporal.Now.instant(),
    formerTypes: ["Note"],
  });
}

/** Makes the writer an accepted member of workspace B. */
async function joinB(db: Database): Promise<void> {
  await db.insert(schema.instanceMembers).values({
    accountId: WRITER_ID,
    instanceId: WORKSPACE_B_ID,
    accepted: created,
    created,
  });
}

/**
 * Decides again what the delivery {@link receivedByB} stores carried, as
 * recording the object its listener fetched does.  It is linked to no
 * activity, so it carried nothing and its receipt goes.
 */
async function decideBAgain(db: Database | Transaction): Promise<void> {
  const [delivery] = await db
    .select({ id: schema.activityDeliveries.id })
    .from(schema.activityDeliveries)
    .where(eq(schema.activityDeliveries.instanceId, WORKSPACE_B_ID));
  assert.ok(delivery != null);
  // It begins a transaction of its own, which a transaction begins as a
  // savepoint.
  await recordFetchedObject(db as Database, delivery.id, {});
}

const SOURCE_CASES: readonly SourceCase[] = [
  {
    name: "a membership revocation",
    arrange: async (db) => {
      await joinB(db);
      return await receivedByB(db);
    },
    change: (db) =>
      db.execute(sql`
        DELETE FROM instance_members
        WHERE account_id = ${WRITER_ID} AND instance_id = ${WORKSPACE_B_ID}`),
  },
  {
    name: "an admin change",
    arrange: async (db) => {
      await db.execute(
        sql`UPDATE accounts SET admin = true WHERE id = ${WRITER_ID}`,
      );
      return await receivedByB(db);
    },
    change: (db) =>
      db.execute(
        sql`UPDATE accounts SET admin = false WHERE id = ${WRITER_ID}`,
      ),
  },
  {
    name: "a new revision of the source's resource",
    arrange: headOnlyNote,
    change: deleteNote,
  },
  {
    name: "a recomputation of what a delivery carried",
    arrange: async (db) => {
      await joinB(db);
      return await receivedByB(db);
    },
    change: decideBAgain,
  },
];

const options = { skip: postgresUrl == null };

/** @returns How many revisions DrFed saved for local actors. */
const savedLocally = (db: Database): Promise<number> =>
  db.$count(
    schema.resourceRevisions,
    eq(schema.resourceRevisions.capture, "local"),
  );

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
  client: postgres.Sql,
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
 * A published `Like` of the given document, declared as a snapshot of the
 * given revision.
 * @returns The request.
 */
const likeOf = (source: {
  revisionId: Uuid;
  document: JsonObject;
}): CreateRequest => ({
  operation: "create",
  actorId: localActorId,
  document: {
    "@context": AS,
    type: "Like",
    object: source.document,
    to: [FOLLOWERS_IRI],
  },
  resources: [{ path: [], kind: "activity" }],
  sources: [{ path: ["object"], revisionId: source.revisionId }],
  publish: true,
});

async function previewToken(
  env: LocalWriteEnvironment,
  request: LocalWriteRequest,
): Promise<string> {
  const preview = await previewLocalWrite(env, PRINCIPAL, request, {
    unreadableRevisions: unreadableSources(env.db, WRITER_ID),
  });
  assert.ok(preview.ok, JSON.stringify(!preview.ok && preview.error));
  return preview.preview.token;
}

/**
 * Commits a request on a connection of its own, checking its sources by
 * GraphQL's rule.
 * @returns The outcome.
 */
const commit = (
  env: LocalWriteEnvironment,
  db: Database,
  request: LocalWriteRequest,
  token: string,
  reserveDispatch: () => Promise<void> = () => Promise.resolve(),
): Promise<CommitOutcome> =>
  commitLocalWrite({ ...env, db }, PRINCIPAL, request, {
    previewToken: token,
    unreadableRevisions: unreadableSources(db, WRITER_ID),
    reserveDispatch,
  });

describe("commitLocalWrite() with GraphQL's source check on PostgreSQL", () => {
  for (const { name, arrange, change } of SOURCE_CASES) {
    it(
      `makes ${name} started during a commit wait for the commit`,
      options,
      async () => {
        await withDatabase(async (url, env) => {
          const source = await arrange(env.db);
          const request = likeOf(source);
          const token = await previewToken(env, request);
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
            const outcome = await commit(
              env,
              writer.db,
              request,
              token,
              async () => {
                changing = (async () => {
                  await change(changer.db);
                  changedFirst = true;
                })();
                await waitUntilBlocked(observer.client, changerPid, writerPid);
              },
            );
            assert.ok(outcome.ok, JSON.stringify(!outcome.ok && outcome.error));
            assert.equal(changedFirst, false);
            await changing;
            assert.equal(await env.db.$count(schema.revisionEmbeddings), 1);
            // The change went on once the commit had ended.
            assert.deepEqual(
              await unreadableSources(env.db, WRITER_ID)([source.revisionId]),
              new Set([source.revisionId]),
            );
          } finally {
            await Promise.all(
              [writer, changer, observer].map(({ client }) => client.end()),
            );
          }
        });
      },
    );

    it(
      `refuses a commit after ${name} committed while it waited for the actor's lock`,
      options,
      async () => {
        await withDatabase(async (url, env) => {
          const source = await arrange(env.db);
          const request = likeOf(source);
          const token = await previewToken(env, request);
          const [holder, writer, observer] = [
            connect(url),
            connect(url),
            connect(url),
          ];
          try {
            const holderPid = await backendPid(holder.client);
            const writerPid = await backendPid(writer.client);
            let pending: Promise<CommitOutcome> | undefined;
            await holder.db.transaction(async (tx) => {
              await tx
                .select({ id: schema.actors.id })
                .from(schema.actors)
                .where(eq(schema.actors.id, localActorId))
                .for("update");
              pending = commit(env, writer.db, request, token);
              await waitUntilBlocked(observer.client, writerPid, holderPid);
              await change(tx);
            });
            const outcome = await pending;
            assert.ok(outcome != null && !outcome.ok);
            assert.equal(outcome.error.type, "source_unavailable");
            assert.equal(await savedLocally(env.db), 0);
            assert.equal(await env.db.$count(schema.revisionEmbeddings), 0);
          } finally {
            await Promise.all(
              [holder, writer, observer].map(({ client }) => client.end()),
            );
          }
        });
      },
    );
  }
});

/** Seeds a second local actor of the writer's instance. */
async function seedSecondActor(db: Database): Promise<void> {
  const iri = `https://test-instance.drfed.org/users/${SECOND_ACTOR_ID}`;
  await db.insert(schema.localActors).values({ id: SECOND_ACTOR_ID });
  await seedActors(
    db,
    {
      id: SECOND_ACTOR_ID,
      localId: SECOND_ACTOR_ID,
      instanceId: localInstanceId,
      type: "Person",
      username: "bob",
      iri,
      inboxUrl: `${iri}/inbox`,
      profileUrl: "https://test-instance.drfed.org/@bob",
      created,
    },
    { keys: false },
  );
}

/**
 * Saves a note as an actor.
 * @returns Its resource ID and its current revision.
 */
async function savedNote(
  env: LocalWriteEnvironment,
  actorId: Uuid,
): Promise<{ id: Uuid; revisionId: Uuid; document: JsonObject }> {
  const request: CreateRequest = {
    operation: "create",
    actorId,
    document: {
      "@context": AS,
      type: "Note",
      content: "x",
      to: [`${AS}#Public`],
    },
    resources: [{ path: [], kind: "object" }],
  };
  const outcome = await commit(
    env,
    env.db,
    request,
    await previewToken(env, request),
  );
  assert.ok(outcome.ok, JSON.stringify(!outcome.ok && outcome.error));
  const [note] = outcome.result.resources;
  assert.ok(note != null);
  const head = await loadCurrentResourceRevision(env.db, note.id);
  assert.ok(head?.document != null);
  return {
    id: note.id,
    revisionId: head.id,
    document: head.document as JsonObject,
  };
}

/**
 * An edit of one note that embeds another, declared as a snapshot of the
 * other's revision.
 * @returns The request.
 */
const embedding = (
  actorId: Uuid,
  edited: { id: Uuid; revisionId: Uuid; document: JsonObject },
  source: { revisionId: Uuid; document: JsonObject },
): LocalWriteRequest => {
  const { "@context": _, ...embedded } = source.document;
  return {
    operation: "edit",
    actorId,
    objectId: edited.id,
    expectedRevisionId: edited.revisionId,
    document: { ...edited.document, location: embedded },
    sources: [{ path: ["location"], revisionId: source.revisionId }],
  };
};

describe("commitLocalWrite() locks with GraphQL's source check on PostgreSQL", () => {
  it(
    "decides memberships by the rows it locked, not by one replaced while it waited",
    options,
    async () => {
      await withDatabase(async (url, env) => {
        await env.db.insert(schema.instanceMembers).values({
          accountId: WRITER_ID,
          instanceId: WORKSPACE_B_ID,
          accepted: created,
          created,
        });
        const request = likeOf(await receivedByB(env.db));
        const token = await previewToken(env, request);
        const [holder, writer, observer] = [
          connect(url),
          connect(url),
          connect(url),
        ];
        try {
          const holderPid = await backendPid(holder.client);
          const writerPid = await backendPid(writer.client);
          let pending: Promise<CommitOutcome> | undefined;
          await holder.client.begin(async (tx) => {
            await tx`
              DELETE FROM instance_members
              WHERE account_id = ${WRITER_ID} AND instance_id = ${WORKSPACE_B_ID}`;
            await tx`
              INSERT INTO instance_members
                (account_id, instance_id, accepted, created)
              VALUES (${WRITER_ID}, ${WORKSPACE_B_ID}, now(), now())`;
            pending = commit(env, writer.db, request, token);
            await waitUntilBlocked(observer.client, writerPid, holderPid);
          });
          // The commit's lock skipped the deleted row and did not lock the
          // inserted one, so it may not rely on that one.
          const outcome = await pending;
          assert.ok(outcome != null && !outcome.ok);
          assert.equal(outcome.error.type, "source_unavailable");
          assert.equal(await savedLocally(env.db), 0);
        } finally {
          await Promise.all(
            [holder, writer, observer].map(({ client }) => client.end()),
          );
        }
      });
    },
  );

  it(
    "waits for a revision writer of a source's typed object instead of deadlocking",
    options,
    async () => {
      await withDatabase(async (url, env) => {
        const source = await headOnlyNote(env.db);
        const request = likeOf(source);
        const token = await previewToken(env, request);
        const [note] = await env.db
          .select({ id: schema.resources.id })
          .from(schema.resources)
          .where(eq(schema.resources.iri, NOTE_IRI));
        assert.ok(note != null);
        const [holder, writer, observer] = [
          connect(url),
          connect(url),
          connect(url),
        ];
        try {
          const holderPid = await backendPid(holder.client);
          const writerPid = await backendPid(writer.client);
          let pending: Promise<CommitOutcome> | undefined;
          await holder.db.transaction(async (tx) => {
            // Locked as a typed revision writer locks them before it
            // changes the current revision.
            await tx.execute(sql`
              SELECT 1 FROM resources WHERE id = ${note.id}
              FOR NO KEY UPDATE`);
            await tx.execute(
              sql`SELECT 1 FROM objects WHERE id = ${note.id} FOR UPDATE`,
            );
            pending = commit(env, writer.db, request, token);
            await waitUntilBlocked(observer.client, writerPid, holderPid);
            await settlesSoon(deleteNote(tx));
          });
          const outcome = await pending;
          assert.ok(outcome != null && !outcome.ok);
          assert.equal(outcome.error.type, "source_unavailable");
          assert.equal(await savedLocally(env.db), 0);
        } finally {
          await Promise.all(
            [holder, writer, observer].map(({ client }) => client.end()),
          );
        }
      });
    },
  );

  it(
    "saves two edits that each declare the other's object as a source",
    options,
    async () => {
      await withDatabase(async (url, env) => {
        await seedSecondActor(env.db);
        const first = await savedNote(env, localActorId);
        const second = await savedNote(env, SECOND_ACTOR_ID);
        const requests = [
          embedding(localActorId, first, second),
          embedding(SECOND_ACTOR_ID, second, first),
        ];
        const tokens = await Promise.all(
          requests.map((request) => previewToken(env, request)),
        );
        const [holder, observer] = [connect(url), connect(url)];
        const writers = [connect(url), connect(url)];
        try {
          const writerPids = await Promise.all(
            writers.map(({ client }) => backendPid(client)),
          );
          let pending: Promise<CommitOutcome[]> | undefined;
          // Holding both objects stops both commits before either has
          // locked anything of the other's, so that both go on at once.
          await holder.client.begin(async (tx) => {
            await tx`
              SELECT 1 FROM resources WHERE id IN (${first.id}, ${second.id})
              ORDER BY id FOR NO KEY UPDATE`;
            pending = Promise.all(
              writers.map((writer, index) =>
                commit(env, writer.db, requests[index]!, tokens[index]!),
              ),
            );
            for (const pid of writerPids) {
              await waitUntilBlocked(observer.client, pid);
            }
          });
          const outcomes = await pending!;
          for (const outcome of outcomes) {
            assert.ok(outcome.ok, JSON.stringify(!outcome.ok && outcome.error));
          }
        } finally {
          await Promise.all(
            [holder, observer, ...writers].map(({ client }) => client.end()),
          );
        }
      });
    },
  );
});

describe("previewLocalWrite() with GraphQL's source check on PostgreSQL", () => {
  it(
    "takes no lock, so rows locked elsewhere do not stop it",
    options,
    async () => {
      await withDatabase(async (url, env) => {
        await env.db.insert(schema.instanceMembers).values({
          accountId: WRITER_ID,
          instanceId: WORKSPACE_B_ID,
          accepted: created,
          created,
        });
        const sources = [await receivedByB(env.db), await headOnlyNote(env.db)];
        const [note] = await env.db
          .select({ id: schema.resources.id })
          .from(schema.resources)
          .where(eq(schema.resources.iri, NOTE_IRI));
        assert.ok(note != null);
        const holder = connect(url);
        try {
          await holder.client.begin(async (tx) => {
            await tx`SELECT 1 FROM accounts WHERE id = ${WRITER_ID} FOR UPDATE`;
            await tx`
              SELECT 1 FROM instance_members
              WHERE account_id = ${WRITER_ID} FOR UPDATE`;
            await tx`
              SELECT 1 FROM resource_heads
              WHERE resource_id = ${note.id} FOR UPDATE`;
            await tx`SELECT 1 FROM objects WHERE id = ${note.id} FOR UPDATE`;
            for (const source of sources) {
              const preview = await settlesSoon(
                previewLocalWrite(env, PRINCIPAL, likeOf(source), {
                  unreadableRevisions: unreadableSources(env.db, WRITER_ID),
                }),
              );
              assert.ok(
                preview.ok,
                JSON.stringify(!preview.ok && preview.error),
              );
            }
          });
          assert.equal(await savedLocally(env.db), 0);
        } finally {
          await holder.client.end();
        }
      });
    },
  );
});
