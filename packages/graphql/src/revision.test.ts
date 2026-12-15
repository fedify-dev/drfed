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

// Writes and pages depend on the ones before them.
// oxlint-disable no-await-in-loop
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  type CreateRequest,
  type EmbeddedSource,
  type JsonObject,
  type LocalWriteEnvironment,
  type LocalWriteRequest,
  type PreviewOptions,
  type SavedResource,
  commitLocalWrite,
  previewLocalWrite,
} from "@drfed/federation/local-write";
import {
  associatedResource,
  readableAsOfObjectRevision,
  selectReadableAsOfObjects,
  unreadableRevisions,
  unreadableSources,
} from "@drfed/graphql/readable";
import type { SearchExpressionWire } from "@drfed/graphql/search-expression-wire";
import { searchObjectsAsOf } from "@drfed/graphql/search-objects";
import { type Database, schema } from "@drfed/models";
import { PUBLIC_IRI, ensureResource } from "@drfed/models/resource";
import {
  appendResourceRevision,
  captureLegacyResourceRevision,
  loadCurrentResourceRevision,
  writeTypedResourceRevision,
} from "@drfed/models/resource-revision";
import type { Account } from "@drfed/models/schema";
import { type Uuid, uuidV7 } from "@drfed/models/uuid";
import { maxExpressionDepth, queryParser } from "@drfed/search-query";
import { and, eq } from "drizzle-orm";

import { hashSecret } from "./auth/hash.ts";
import { type TestHarness, withTestHarness } from "./harness.test.ts";
import {
  accountId,
  created,
  expires,
  globalId,
  localActorId,
  localInstanceId,
  remoteActorId,
  seedAuthenticatedLocalInstance,
  seedLocalActor,
  seedObjects,
  seedRemoteActor,
} from "./seed.test.ts";

const AS = "https://www.w3.org/ns/activitystreams";
const ACTOR_IRI = `https://test-instance.drfed.org/users/${localActorId}`;
const FEATURED_IRI = `${ACTOR_IRI}/featured`;
const BLIND = "https://remote.example/users/blind";
const EXTENSION = { ordered: [2, 1, 2], enabled: false, empty: null };
const PRINCIPAL = { accountId: accountId as Uuid };
const ACTIVITY: CreateRequest["resources"] = [{ path: [], kind: "activity" }];
const CAROL = "https://remote.example/users/carol";

const revisionId = (id: string): string =>
  Buffer.from(`ResourceRevision:${id}`).toString("base64");

interface Writer {
  readonly harness: TestHarness;
  readonly env: LocalWriteEnvironment;
  /** The account of the local instance's member, who writes. */
  readonly account: Account;
  readonly auth: RequestInit;
  /**
   * Saves new resources and returns their IDs and IRIs, root last.  Declared
   * sources are checked against what the writer may read.
   */
  save(
    document: JsonObject,
    resources?: CreateRequest["resources"],
    sources?: readonly EmbeddedSource[],
  ): Promise<{ id: Uuid; iri: string }[]>;
  /** Commits a local write, including explicitly published activities. */
  change(request: LocalWriteRequest): Promise<readonly SavedResource[]>;
  /** Sends a query, anonymously unless `init` authenticates it. */
  query(
    query: string,
    variables?: Record<string, unknown>,
    init?: RequestInit,
  ): Promise<{ data?: Record<string, any>; errors?: unknown[] }>;
}

/**
 * Checks declared sources as the GraphQL layer reads revisions for an
 * account.
 * @returns The options that pass the check to a local write.
 */
const readerOf = (db: Database, account: Account): PreviewOptions => ({
  unreadableRevisions: unreadableSources(db, account.id),
});

async function withWriter(
  // oxlint-disable-next-line promise/prefer-await-to-callbacks
  callback: (writer: Writer) => Promise<void>,
): Promise<void> {
  await withTestHarness(async (harness) => {
    const auth = await seedAuthenticatedLocalInstance(harness.db);
    await seedLocalActor(harness.db);
    const account = await harness.db.query.accounts.findFirst({
      where: { id: accountId },
    });
    assert.ok(account != null);
    const env: LocalWriteEnvironment = {
      db: harness.db,
      federation: harness.federation,
      rootOrigin: new URL("https://drfed.org"),
      previewKey: await crypto.subtle.generateKey(
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign", "verify"],
      ),
    };
    const access = readerOf(harness.db, account);
    const commit = async (request: LocalWriteRequest) => {
      const preview = await previewLocalWrite(env, PRINCIPAL, request, access);
      assert.ok(preview.ok, JSON.stringify(!preview.ok && preview.error));
      const outcome = await commitLocalWrite(env, PRINCIPAL, request, {
        ...access,
        previewToken: preview.preview.token,
        // Saves do not require a reservation. Nothing is sent here.
        ...(request.operation === "create" && !request.publish
          ? {}
          : { reserveDispatch: () => Promise.resolve() }),
      });
      assert.ok(outcome.ok, JSON.stringify(!outcome.ok && outcome.error));
      return outcome.result;
    };
    // oxlint-disable-next-line promise/prefer-await-to-callbacks, node/callback-return
    await callback({
      harness,
      env,
      account,
      auth,
      async save(document, resources, sources) {
        const result = await commit({
          operation: "create",
          actorId: localActorId,
          document: { "@context": AS, ...document },
          resources: resources ?? [{ path: [], kind: "object" }],
          ...(sources == null ? {} : { sources }),
        });
        return result.resources.map(({ id, iri }) => ({ id, iri }));
      },
      async change(request) {
        return (await commit(request)).resources;
      },
      async query(query, variables, init) {
        const response = await harness.post(
          { query, variables: variables ?? {} },
          init,
        );
        return await response.json();
      },
    });
  });
}

async function head(db: Database, id: Uuid) {
  const revision = await loadCurrentResourceRevision(db, id);
  assert.ok(revision != null);
  return revision;
}

const edit = (
  objectId: Uuid,
  expectedRevisionId: Uuid,
  document: JsonObject,
): LocalWriteRequest => ({
  operation: "edit",
  actorId: localActorId,
  objectId,
  expectedRevisionId,
  document,
});

const currentRoot = (selection: string): string =>
  `query($id: ID!) { node(id: $id) { ... on Resource { currentRevision { root { ${selection} } } } } }`;

const revisionQuery = `query($id: ID!) {
  node(id: $id) { ... on Resource {
    iri kind
    currentRevision {
      kind document
      root { type iri extensions { key value } }
    }
  } }
}`;

async function fetchResource(harness: TestHarness, iri: string) {
  return await harness.federation.fetch(
    new Request(iri, { headers: { accept: "application/activity+json" } }),
    { contextData: undefined },
  );
}

const activityDocument = (type: string) => ({
  "@context": [AS, { test: "https://example.test/vocab#" }],
  type,
  to: [PUBLIC_IRI],
  bto: [BLIND],
  "test:extension": structuredClone(EXTENSION),
});

describe("Saved documents across GraphQL and ActivityPub", () => {
  it("preserves nested values, references, and poll fields while redacting blind recipients", async () => {
    await withWriter(async ({ auth, change, harness, query }) => {
      const unresolved = "https://remote.example/resources/unresolved";
      const choice = { type: "Note", name: "Monday" };
      const addressed = { to: [PUBLIC_IRI], bcc: [BLIND] };
      const cases: {
        type: "Accept" | "Undo" | "Add" | "Arrive" | "Question";
        fields: JsonObject;
        publicFields?: JsonObject;
      }[] = [
        {
          type: "Accept",
          fields: {
            object: { type: "Follow", object: unresolved, ...addressed },
          },
          publicFields: {
            object: { type: "Follow", object: unresolved, to: [PUBLIC_IRI] },
          },
        },
        {
          type: "Undo",
          fields: {
            object: {
              type: "Like",
              object: unresolved,
              "test:extension": EXTENSION,
              ...addressed,
            },
          },
          publicFields: {
            object: {
              type: "Like",
              object: unresolved,
              "test:extension": EXTENSION,
              to: [PUBLIC_IRI],
            },
          },
        },
        {
          type: "Add",
          fields: {
            object: unresolved,
            target: { type: "OrderedCollection", id: FEATURED_IRI },
          },
        },
        { type: "Arrive", fields: { location: unresolved } },
        {
          type: "Question",
          fields: {
            oneOf: [
              { ...choice, ...addressed },
              { type: "Note", name: "Friday" },
            ],
            closed: "2026-11-14T12:00:00Z",
          },
          publicFields: {
            oneOf: [
              { ...choice, to: [PUBLIC_IRI] },
              { type: "Note", name: "Friday" },
            ],
            closed: "2026-11-14T12:00:00Z",
          },
        },
      ];
      for (const { type, fields, publicFields = fields } of cases) {
        const { bto, ...base } = activityDocument(type);
        const [activity] = await change({
          operation: "create",
          actorId: localActorId,
          document: { ...base, ...fields, bto },
          resources: ACTIVITY,
          publish: true,
        });
        assert.ok(activity != null, type);
        const stored = await head(harness.db, activity.id);
        const published = (stored.document as JsonObject | null)?.published;
        assert.equal(typeof published, "string", type);
        const identity = {
          id: activity.iri,
          actor: ACTOR_IRI,
          published,
        };
        const read = await query(
          revisionQuery,
          { id: globalId("Resource", activity.id) },
          auth,
        );
        assert.equal(read.errors, undefined, type);
        const actual = read.data?.node.currentRevision.document;
        assert.deepEqual(
          actual,
          { ...base, ...fields, bto, ...identity },
          type,
        );
        const structured = await query(
          currentRoot(`
            objects: relations(property: object) {
              iri representation node {
                type
                relations(property: object) { iri representation }
              }
            }
            targets: relations(property: target) { iri representation node { type } }
            poll { mode closedTime choices { node { document } } }
          `),
          { id: globalId("Resource", activity.id) },
          auth,
        );
        assert.equal(structured.errors, undefined, type);
        const root = structured.data?.node.currentRevision.root;
        assert.ok(root != null, type);
        const { objects, targets, poll } = root;
        if (type === "Accept" || type === "Undo") {
          assert.deepEqual(objects, [
            {
              iri: null,
              representation: "embedded",
              node: {
                type: `${AS}#${type === "Accept" ? "Follow" : "Like"}`,
                relations: [{ iri: unresolved, representation: "reference" }],
              },
            },
          ]);
        } else if (type === "Add") {
          assert.deepEqual(objects, [
            { iri: unresolved, representation: "reference", node: null },
          ]);
          assert.deepEqual(targets, [
            {
              iri: FEATURED_IRI,
              representation: "embedded",
              node: { type: `${AS}#OrderedCollection` },
            },
          ]);
        } else {
          assert.deepEqual(objects, []);
        }
        if (type === "Question") {
          assert.deepEqual(poll, {
            mode: "exclusive",
            closedTime: fields.closed,
            choices: (fields.oneOf as JsonObject[]).map((document) => ({
              node: { document },
            })),
          });
        }
        const response = await fetchResource(harness, activity.iri);
        assert.equal(response.status, 200, type);
        assert.deepEqual(
          await response.json(),
          { ...base, ...publicFields, ...identity },
          type,
        );
      }
    });
  });
});

describe("DocumentNode.poll", () => {
  it("reads aliased Question choices and an explicit false closing value", async () => {
    await withWriter(async ({ auth, save, query }) => {
      const choice = {
        type: "Note",
        name: "Friday",
        content: "The first choice",
        score: 2,
      };
      const [poll] = await save({
        "@context": [
          AS,
          {
            options: { "@id": "as:anyOf", "@type": "@id" },
            closing: { "@id": "as:closed", "@type": "xsd:dateTime" },
            choice: "https://remote.example/choices/",
            score: "https://example.com/score",
          },
        ],
        type: "Question",
        options: [choice, null, "choice:monday"],
        closing: [null, false],
      });
      assert.ok(poll != null);
      const result = await query(
        currentRoot(`
          poll {
            mode closed closedTime
            choices { path iri node { document extensions { key value } } }
          }
        `),
        { id: globalId("Resource", poll.id) },
        auth,
      );
      assert.deepEqual(result, {
        data: {
          node: {
            currentRevision: {
              root: {
                poll: {
                  mode: "inclusive",
                  closed: false,
                  closedTime: null,
                  choices: [
                    {
                      path: ["options", 0],
                      iri: null,
                      node: {
                        document: choice,
                        extensions: [{ key: "score", value: 2 }],
                      },
                    },
                    {
                      path: ["options", 2],
                      iri: "https://remote.example/choices/monday",
                      node: null,
                    },
                  ],
                },
              },
            },
          },
        },
      });
    });
  });

  it("reads and serves saved Questions in Create and Update after the current poll changes", async () => {
    await withWriter(async ({ auth, harness, change, query }) => {
      const closed = "2026-11-14T21:00:00.123456789+09:00";
      const monday = { type: "Note", name: "Monday" };
      const friday = { type: "Note", name: "Friday" };
      const [poll, creation] = await change({
        operation: "create",
        actorId: localActorId,
        document: {
          "@context": AS,
          type: "Create",
          to: [PUBLIC_IRI],
          object: {
            type: "Question",
            oneOf: monday,
            closed,
            to: [PUBLIC_IRI],
          },
        },
        resources: [...ACTIVITY, { path: ["object"], kind: "object" }],
        publish: true,
      });
      assert.ok(poll != null && creation != null);
      const original = await head(harness.db, poll.id);
      const { oneOf: _, ...originalFields } = original.document as JsonObject;
      const [, update] = await change(
        edit(poll.id, original.id, {
          ...originalFields,
          anyOf: [friday],
          closed: false,
        }),
      );
      assert.ok(update != null);
      const current = await head(harness.db, poll.id);
      const openEnded = { ...(current.document as JsonObject) };
      delete openEnded.anyOf;
      delete openEnded.closed;
      await change(edit(poll.id, current.id, openEnded));

      const result = await query(
        `query($poll: ID!, $creation: ID!, $update: ID!) {
          poll: node(id: $poll) { ... on Resource {
            currentRevision { root { poll { mode closed closedTime choices { iri } } } }
          } }
          creation: node(id: $creation) { ...activityPoll }
          update: node(id: $update) { ...activityPoll }
        }
        fragment activityPoll on Resource {
          currentRevision { root {
            type
            poll { mode }
            relations(property: object) { node { poll {
              mode closed closedTime choices { path node { document } }
            } } }
          } }
        }`,
        {
          poll: globalId("Resource", poll.id),
          creation: globalId("Resource", creation.id),
          update: globalId("Resource", update.id),
        },
        auth,
      );
      const activityPoll = (type: string, pollFields: JsonObject) => ({
        currentRevision: {
          root: {
            type: `${AS}#${type}`,
            poll: null,
            relations: [{ node: { poll: pollFields } }],
          },
        },
      });
      assert.deepEqual(result, {
        data: {
          poll: {
            currentRevision: {
              root: {
                poll: {
                  mode: null,
                  closed: null,
                  closedTime: null,
                  choices: [],
                },
              },
            },
          },
          creation: activityPoll("Create", {
            mode: "exclusive",
            closed: null,
            closedTime: "2026-11-14T12:00:00.123456789Z",
            choices: [
              { path: ["object", "oneOf"], node: { document: monday } },
            ],
          }),
          update: activityPoll("Update", {
            mode: "inclusive",
            closed: false,
            closedTime: null,
            choices: [
              { path: ["object", "anyOf", 0], node: { document: friday } },
            ],
          }),
        },
      });
      const createResponse = await fetchResource(harness, creation.iri);
      assert.equal(createResponse.status, 200);
      const createdPoll = (await createResponse.json()).object;
      assert.equal(createdPoll.id, poll.iri);
      assert.deepEqual(createdPoll.oneOf, monday);
      assert.equal(createdPoll.closed, closed);
      assert.equal(createdPoll.anyOf, undefined);

      const updateResponse = await fetchResource(harness, update.iri);
      assert.equal(updateResponse.status, 200);
      const updatedPoll = (await updateResponse.json()).object;
      assert.equal(updatedPoll.id, poll.iri);
      assert.deepEqual(updatedPoll.anyOf, [friday]);
      assert.equal(updatedPoll.closed, false);
      assert.equal(updatedPoll.oneOf, undefined);

      const currentResponse = await fetchResource(harness, poll.iri);
      assert.equal(currentResponse.status, 200);
      const currentPoll = await currentResponse.json();
      assert.equal(currentPoll.id, poll.iri);
      assert.equal(currentPoll.oneOf, undefined);
      assert.equal(currentPoll.anyOf, undefined);
      assert.equal(currentPoll.closed, undefined);
    });
  });
});

describe("Resource.currentRevision", () => {
  it("reads relations of embedded documents, as the Like in an Undo", async () => {
    await withWriter(async ({ save, query }) => {
      const [note] = await save({ type: "Note", content: "liked" });
      assert.ok(note != null);
      const [undo] = await save(
        {
          type: "Undo",
          object: { type: "Like", actor: ACTOR_IRI, object: note.iri },
        },
        [{ path: [], kind: "activity" }],
      );
      assert.ok(undo != null);
      const body = await query(
        currentRoot(`
          type kind iri
          relations(property: object) {
            property path representation iri resource { iri }
            node {
              path property type kind iri
              relations(property: object) {
                path representation iri node { type }
                resource { iri kind currentRevision { root { type } } }
              }
            }
          }`),
        { id: globalId("Resource", undo.id) },
      );
      assert.equal(body.errors, undefined);
      assert.deepEqual(body.data?.node.currentRevision.root, {
        type: `${AS}#Undo`,
        kind: "activity",
        iri: undo.iri,
        relations: [
          {
            property: "object",
            path: ["object"],
            representation: "embedded",
            iri: null,
            resource: null,
            node: {
              path: ["object"],
              property: "object",
              type: `${AS}#Like`,
              kind: "activity",
              iri: null,
              relations: [
                {
                  path: ["object", "object"],
                  representation: "reference",
                  iri: note.iri,
                  node: null,
                  resource: {
                    iri: note.iri,
                    kind: "object",
                    currentRevision: { root: { type: `${AS}#Note` } },
                  },
                },
              ],
            },
          },
        ],
      });
    });
  });

  it("keeps the saved Create through a Note edit and deletion", async () => {
    await withWriter(async ({ harness, save, change, query }) => {
      const [note, create] = await change({
        operation: "create",
        actorId: localActorId,
        document: {
          "@context": AS,
          type: "Create",
          to: [PUBLIC_IRI],
          object: { type: "Note", content: "A", to: [PUBLIC_IRI] },
        },
        resources: [...ACTIVITY, { path: ["object"], kind: "object" }],
        publish: true,
      });
      assert.ok(note != null && create != null);
      const saved = await head(harness.db, note.id);
      const initial = await fetchResource(harness, create.iri);
      assert.equal(initial.status, 200);
      const originalCreate = await initial.json();
      assert.equal(originalCreate.object.content, "A");

      for (const type of ["Update", "Delete"]) {
        const [experiment] = await save({ type, object: note.iri }, ACTIVITY);
        assert.ok(experiment != null);
        const read = await query(revisionQuery, {
          id: globalId("Resource", experiment.id),
        });
        assert.equal(read.errors, undefined);
        assert.equal(read.data?.node.currentRevision.document.object, note.iri);
        assert.equal((await head(harness.db, note.id)).id, saved.id);
      }

      const [, update] = await change(
        edit(note.id, saved.id, {
          ...(saved.document as JsonObject),
          content: "B",
        }),
      );
      assert.ok(update != null);
      const body = await query(
        currentRoot(`relations(property: object) {
          representation iri
          node { document }
          resource { currentRevision { sequence document } }
        }`),
        { id: globalId("Resource", create.id) },
      );
      assert.equal(body.errors, undefined);
      assert.ok(body.data != null);
      const [relation] = body.data.node.currentRevision.root.relations;
      assert.equal(relation.representation, "embedded");
      assert.equal(relation.iri, note.iri);
      assert.equal(relation.node.document.content, "A");
      assert.equal(relation.resource.currentRevision.sequence, 2);
      assert.equal(relation.resource.currentRevision.document.content, "B");

      const afterEdit = await fetchResource(harness, create.iri);
      assert.equal(afterEdit.status, 200);
      assert.deepEqual(await afterEdit.json(), originalCreate);
      const response = await fetchResource(harness, update.iri);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).object.content, "B");

      const current = await head(harness.db, note.id);
      const [deletion] = await change({
        operation: "delete",
        actorId: localActorId,
        objectId: note.id,
        expectedRevisionId: current.id,
      });
      assert.ok(deletion != null);
      const tombstone = await fetchResource(harness, note.iri);
      assert.equal(tombstone.status, 410);
      assert.equal((await tombstone.json()).id, note.iri);
      assert.equal((await fetchResource(harness, create.iri)).status, 404);
      const deleteResponse = await fetchResource(harness, deletion.iri);
      assert.equal(deleteResponse.status, 200);
      const servedDelete = await deleteResponse.json();
      assert.equal(servedDelete.type, "Delete");
      assert.equal(servedDelete.object, note.iri);
      const deleteRead = await query(revisionQuery, {
        id: globalId("Resource", deletion.id),
      });
      assert.equal(deleteRead.errors, undefined);
      assert.deepEqual(
        deleteRead.data?.node.currentRevision.document,
        servedDelete,
      );

      const history = await query(revisionQuery, {
        id: globalId("Resource", create.id),
      });
      assert.equal(history.errors, undefined);
      assert.deepEqual(
        history.data?.node.currentRevision.document,
        originalCreate,
      );
      const deleted = await query(revisionQuery, {
        id: globalId("Resource", note.id),
      });
      assert.equal(deleted.errors, undefined);
      assert.deepEqual(deleted.data?.node.currentRevision, {
        kind: "whiteout",
        document: null,
        root: null,
      });
    });
  });

  it("reads no object of an intransitive activity", async () => {
    await withWriter(async ({ save, query }) => {
      const [arrive] = await save({ type: "Arrive" }, [
        { path: [], kind: "activity" },
      ]);
      assert.ok(arrive != null);
      const body = await query(
        currentRoot(`
          objects: relations(property: object) { iri }
          actors: relations(property: actor) {
            representation iri resource { kind }
          }`),
        { id: globalId("Resource", arrive.id) },
      );
      assert.deepEqual(body, {
        data: {
          node: {
            currentRevision: {
              root: {
                objects: [],
                actors: [
                  {
                    representation: "reference",
                    iri: ACTOR_IRI,
                    resource: { kind: "actor" },
                  },
                ],
              },
            },
          },
        },
      });
    });
  });

  it("reads the collection target of an Add", async () => {
    await withWriter(async ({ save, query }) => {
      const [note] = await save({ type: "Note", content: "featured" });
      assert.ok(note != null);
      const [add] = await save(
        {
          type: "Add",
          object: note.iri,
          target: { type: "OrderedCollection", id: FEATURED_IRI },
        },
        [{ path: [], kind: "activity" }],
      );
      assert.ok(add != null);
      const body = await query(
        currentRoot(`relations(property: target) {
          representation iri node { kind type } resource { kind iri }
        }`),
        { id: globalId("Resource", add.id) },
      );
      assert.deepEqual(body.data?.node.currentRevision.root.relations, [
        {
          representation: "embedded",
          iri: FEATURED_IRI,
          node: { kind: "collection", type: `${AS}#OrderedCollection` },
          resource: { kind: "collection", iri: FEATURED_IRI },
        },
      ]);
    });
  });

  it("tells unregistered IRIs from registered ones of an unknown kind", async () => {
    await withWriter(async ({ harness, save, query }) => {
      const unregistered = "https://remote.example/unregistered";
      const unknown = "https://remote.example/unknown";
      await ensureResource(harness.db, unknown);
      const [undo] = await save(
        {
          type: "Undo",
          object: [
            { type: "Like", object: unregistered },
            { type: "Like", object: unknown },
          ],
        },
        [{ path: [], kind: "activity" }],
      );
      assert.ok(undo != null);
      const body = await query(
        currentRoot(`relations(property: object) {
          path node { relations { iri resource { iri kind } } }
        }`),
        { id: globalId("Resource", undo.id) },
      );
      assert.deepEqual(body.data?.node.currentRevision.root.relations, [
        {
          path: ["object", 0],
          node: { relations: [{ iri: unregistered, resource: null }] },
        },
        {
          path: ["object", 1],
          node: {
            relations: [
              { iri: unknown, resource: { iri: unknown, kind: "unknown" } },
            ],
          },
        },
      ]);
    });
  });

  it("returns a document with a context outside the offline allowlist uninterpreted", async () => {
    await withWriter(async ({ harness, query }) => {
      const resource = await ensureResource(
        harness.db,
        `${ACTOR_IRI}/${uuidV7()}`,
      );
      const document = {
        "@context": [AS, "https://context.example/ns"],
        id: resource.iri,
        type: "Note",
        content: "contextual",
      };
      await appendResourceRevision(harness.db, {
        resourceId: resource.id,
        resourceKind: "object",
        expectedRevisionId: null,
        kind: "snapshot",
        capture: "local",
        document,
      });
      const body = await query(
        `query($id: ID!) { node(id: $id) { ... on Resource { currentRevision {
          kind capture interpreted root { type } document
          diagnostics { reason category severity path }
        } } } }`,
        { id: globalId("Resource", resource.id) },
      );
      assert.deepEqual(body, {
        data: {
          node: {
            currentRevision: {
              kind: "snapshot",
              capture: "local",
              interpreted: false,
              root: null,
              document,
              diagnostics: [
                {
                  reason: "context_unavailable_offline",
                  category: "support",
                  severity: "error",
                  path: ["@context", 1],
                },
              ],
            },
          },
        },
      });
    });
  });

  it("returns a document with an unsupported property uninterpreted", async () => {
    await withWriter(async ({ harness, query }) => {
      const resource = await ensureResource(
        harness.db,
        `${ACTOR_IRI}/${uuidV7()}`,
      );
      const document = {
        "@context": AS,
        id: resource.iri,
        type: "Note",
        content: "tagged",
        tag: [{ type: "Mention", href: ACTOR_IRI }],
      };
      await appendResourceRevision(harness.db, {
        resourceId: resource.id,
        resourceKind: "object",
        expectedRevisionId: null,
        kind: "snapshot",
        capture: "local",
        document,
      });
      const body = await query(
        `query($id: ID!) { node(id: $id) { ... on Resource { currentRevision {
          interpreted root { type } document diagnostics { reason category severity path }
        } } } }`,
        { id: globalId("Resource", resource.id) },
      );
      assert.deepEqual(body, {
        data: {
          node: {
            currentRevision: {
              interpreted: false,
              root: null,
              document,
              diagnostics: [
                {
                  reason: "unsupported_property",
                  category: "support",
                  severity: "error",
                  path: ["tag"],
                },
              ],
            },
          },
        },
      });
    });
  });

  it("shows anyone the blind recipients of a local resource", async () => {
    await withWriter(async ({ save, query }) => {
      const [note] = await save({
        type: "Note",
        content: "secret",
        to: [PUBLIC_IRI],
        bto: [BLIND],
        bcc: [{ type: "Person", id: BLIND }, BLIND],
      });
      assert.ok(note != null);
      const body = await query(
        `query($id: ID!) { node(id: $id) { ... on Resource { currentRevision {
          document
          root {
            addressing { property position path representation iri }
            bcc: addressing(property: bcc) {
              iri node { iri document } resource { kind }
            }
          }
        } } } }`,
        { id: globalId("Resource", note.id) },
      );
      assert.equal(body.errors, undefined);
      const revision = body.data?.node.currentRevision;
      assert.deepEqual(revision.document.bto, [BLIND]);
      assert.deepEqual(revision.document.bcc, [
        { type: "Person", id: BLIND },
        BLIND,
      ]);
      assert.deepEqual(revision.root.addressing, [
        {
          property: "to",
          position: 0,
          path: ["to", 0],
          representation: "reference",
          iri: PUBLIC_IRI,
        },
        {
          property: "bto",
          position: 0,
          path: ["bto", 0],
          representation: "reference",
          iri: BLIND,
        },
        {
          property: "bcc",
          position: 0,
          path: ["bcc", 0],
          representation: "embedded",
          iri: BLIND,
        },
        {
          property: "bcc",
          position: 1,
          path: ["bcc", 1],
          representation: "reference",
          iri: BLIND,
        },
      ]);
      assert.deepEqual(revision.root.bcc, [
        {
          iri: BLIND,
          node: { iri: BLIND, document: { type: "Person", id: BLIND } },
          resource: { kind: "unknown" },
        },
        { iri: BLIND, node: null, resource: { kind: "unknown" } },
      ]);
    });
  });

  it("returns custom extension properties by their source keys", async () => {
    await withWriter(async ({ save, query }) => {
      const [note] = await save({
        "@context": [AS, { ex: "https://ext.example/ns#" }],
        type: "Note",
        content: "extended",
        "ex:mood": { level: 3 },
      });
      assert.ok(note != null);
      const body = await query(currentRoot("extensions { key value }"), {
        id: globalId("Resource", note.id),
      });
      assert.deepEqual(body.data?.node.currentRevision.root.extensions, [
        { key: "ex:mood", value: { level: 3 } },
      ]);
    });
  });
});

describe("Resource.revisions", () => {
  it("pages revisions newest first and rejects an invalid cursor", async () => {
    await withWriter(async ({ harness, save, change, query }) => {
      const [note] = await save({ type: "Note", content: "1" });
      assert.ok(note != null);
      for (const content of ["2", "3"]) {
        const current = await head(harness.db, note.id);
        await change(
          edit(note.id, current.id, {
            ...(current.document as JsonObject),
            content,
          }),
        );
      }
      const page = `query($id: ID!, $first: Int, $after: String, $last: Int, $before: String) {
        node(id: $id) { ... on Resource {
          revisions(first: $first, after: $after, last: $last, before: $before) {
            edges { cursor node { sequence document } }
            pageInfo { hasNextPage hasPreviousPage }
          }
        } }
      }`;
      const id = globalId("Resource", note.id);
      const seen: [number, string][] = [];
      let after: string | undefined;
      for (let index = 0; index < 5; index += 1) {
        const body = await query(page, { id, first: 1, after });
        assert.equal(body.errors, undefined);
        assert.ok(body.data != null);
        const { edges, pageInfo } = body.data.node.revisions;
        assert.equal(edges.length, 1);
        seen.push([edges[0].node.sequence, edges[0].node.document.content]);
        if (!pageInfo.hasNextPage) break;
        after = edges[0].cursor;
      }
      assert.deepEqual(seen, [
        [3, "3"],
        [2, "2"],
        [1, "1"],
      ]);
      const last = await query(page, { id, last: 2 });
      assert.deepEqual(
        last.data?.node.revisions.edges.map(
          ({ node }: { node: { sequence: number } }) => node.sequence,
        ),
        [2, 1],
      );
      assert.equal(last.data?.node.revisions.pageInfo.hasPreviousPage, true);
      for (const cursor of [
        "invalid",
        Buffer.from("DC:x").toString("base64"),
      ]) {
        const invalid = await query(page, { id, first: 1, after: cursor });
        assert.ok((invalid.errors?.length ?? 0) > 0);
      }
    });
  });

  it("ends with a whiteout whose former types are IRIs", async () => {
    await withWriter(async ({ harness, save, change, query }) => {
      const [note] = await save({ type: "Note", content: "gone" });
      assert.ok(note != null);
      const current = await head(harness.db, note.id);
      await change({
        operation: "delete",
        actorId: localActorId,
        objectId: note.id,
        expectedRevisionId: current.id,
      });
      const whiteout = await head(harness.db, note.id);
      const fields = `kind deleted formerTypes document interpreted root { type } diagnostics { reason }`;
      const body = await query(
        `query($id: ID!, $revision: ID!) {
          node(id: $id) { ... on Resource {
            currentRevision { id ${fields} }
            revisions { edges { node { kind } } }
          } }
          revision: node(id: $revision) { ... on ResourceRevision { ${fields} resource { iri } } }
        }`,
        {
          id: globalId("Resource", note.id),
          revision: revisionId(whiteout.id),
        },
      );
      assert.equal(body.errors, undefined);
      const expected = {
        kind: "whiteout",
        deleted: whiteout.deleted?.toString(),
        formerTypes: [`${AS}#Note`],
        document: null,
        interpreted: false,
        root: null,
        diagnostics: [],
      };
      assert.deepEqual(body.data?.node.currentRevision, {
        id: revisionId(whiteout.id),
        ...expected,
      });
      assert.deepEqual(body.data?.node.revisions.edges, [
        { node: { kind: "whiteout" } },
        { node: { kind: "snapshot" } },
      ]);
      // A whiteout's own deletion time does not hide it as a node.
      assert.deepEqual(body.data?.revision, {
        ...expected,
        resource: { iri: note.iri },
      });
    });
  });
});

describe("Access to revisions", () => {
  // The rules for remote resources are still those of their legacy typed
  // rows, so this fixture builds them.
  it("follows the rule of a remote resource the viewer may not read", async () => {
    await withWriter(async ({ harness, auth, query }) => {
      const { db } = harness;
      await seedRemoteActor(db);
      const remoteId = uuidV7();
      const remoteIri = `https://remote.example.com/notes/${remoteId}`;
      await seedObjects(db, {
        id: remoteId,
        actorId: remoteActorId,
        type: "Note",
        iri: remoteIri,
        contentHtml: "private",
        document: { type: "Note", content: "private" },
        addressing: { to: ["https://remote.example.com/users/carol"] },
      });
      const revision = await db.transaction((tx) =>
        captureLegacyResourceRevision(tx, remoteId),
      );
      // A local note addresses the remote one, which reaches its resource.
      const localId = uuidV7();
      await seedObjects(db, {
        id: localId,
        actorId: localActorId,
        type: "Note",
        iri: `${ACTOR_IRI}/${localId}`,
        contentHtml: "public",
        addressing: { to: [remoteIri] },
      });
      const read = `query($local: ID!, $revision: ID!) {
        local: node(id: $local) { ... on Object { to {
          iri currentRevision { document } revisions { edges { node { document } } }
        } } }
        revision: node(id: $revision) { ... on ResourceRevision { document } }
        revisions: nodes(ids: [$revision]) { id }
      }`;
      const variables = {
        local: globalId("Object", localId),
        revision: revisionId(revision),
      };
      // Neither an anonymous viewer nor a member of an instance that did not
      // receive it may read it.
      for (const init of [undefined, auth]) {
        assert.deepEqual(await query(read, variables, init), {
          data: {
            local: {
              to: [
                {
                  iri: remoteIri,
                  currentRevision: null,
                  revisions: { edges: [] },
                },
              ],
            },
            revision: null,
            revisions: [null],
          },
        });
      }
    });
  });

  // Deletion hides typed rows from their existing fields, so the fixture
  // builds one to tell that it hides no revision; a resource without typed
  // rows is covered by the whiteout test above.
  it("keeps the history of a deleted object and author readable", async () => {
    await withWriter(async ({ harness, auth, save, query }) => {
      const { db } = harness;
      const noteId = uuidV7();
      const noteIri = `${ACTOR_IRI}/notes/${noteId}`;
      const document = {
        "@context": AS,
        id: noteIri,
        type: "Note",
        content: "deleted contents",
      };
      await seedObjects(db, {
        id: noteId,
        actorId: localActorId,
        type: "Note",
        iri: noteIri,
        contentHtml: "deleted contents",
        document,
      });
      const snapshot = await db.transaction((tx) =>
        captureLegacyResourceRevision(tx, noteId),
      );
      const [like] = await save({ type: "Like", object: noteIri }, [
        { path: [], kind: "activity" },
      ]);
      assert.ok(like != null);
      await writeTypedResourceRevision(db, {
        resourceId: noteId,
        expectedRevisionId: snapshot,
        kind: "whiteout",
        deleted: Temporal.Now.instant(),
        formerTypes: ["Note"],
      });
      const read = `query($note: ID!, $revision: ID!, $like: ID!) {
        note: node(id: $note) { ... on Resource {
          detail { __typename }
          currentRevision { kind }
          revisions { edges { node { kind document } } }
        } }
        revision: node(id: $revision) { ... on ResourceRevision { document } }
        like: node(id: $like) { ... on Resource { currentRevision { root {
          relations(property: object) { iri resource { iri } }
        } } } }
      }`;
      const variables = {
        note: globalId("Resource", noteId),
        revision: revisionId(snapshot),
        like: globalId("Resource", like.id),
      };
      const expected = {
        data: {
          note: {
            // The existing fields keep hiding what was deleted.
            detail: null,
            currentRevision: { kind: "whiteout" },
            revisions: {
              edges: [
                { node: { kind: "whiteout", document: null } },
                { node: { kind: "snapshot", document } },
              ],
            },
          },
          revision: { document },
          like: {
            currentRevision: {
              root: {
                relations: [{ iri: noteIri, resource: { iri: noteIri } }],
              },
            },
          },
        },
      };
      for (const init of [undefined, auth]) {
        assert.deepEqual(await query(read, variables, init), expected);
      }
      // Nor does deleting the author hide the history.
      await db
        .update(schema.actors)
        .set({ deleted: Temporal.Now.instant() })
        .where(eq(schema.actors.id, localActorId));
      assert.deepEqual(await query(read, variables), expected);
    });
  });

  it("keeps the history of a generic resource received from elsewhere closed", async () => {
    await withWriter(async ({ harness, auth, save }) => {
      const resource = await ensureResource(
        harness.db,
        `https://remote.example/generic/${uuidV7()}`,
      );
      const received = await appendResourceRevision(harness.db, {
        resourceId: resource.id,
        resourceKind: "object",
        expectedRevisionId: null,
        kind: "snapshot",
        capture: "received",
        document: {
          "@context": AS,
          id: resource.iri,
          type: "Note",
          content: "private revision contents",
        },
      });
      const [like] = await save({ type: "Like", object: resource.iri }, [
        { path: [], kind: "activity" },
      ]);
      assert.ok(like != null);
      const history =
        "iri kind currentRevision { document } revisions { edges { node { document } } }";
      const read = `query($id: ID!, $revision: ID!, $like: ID!) {
        node(id: $id) { ... on Resource { ${history} } }
        revision: node(id: $revision) { ... on ResourceRevision { document } }
        like: node(id: $like) { ... on Resource { currentRevision { root {
          relations(property: object) { resource { ${history} } }
        } } } }
      }`;
      const variables = {
        id: globalId("Resource", resource.id),
        revision: revisionId(received.id),
        like: globalId("Resource", like.id),
      };
      const closed = {
        iri: resource.iri,
        kind: "object",
        currentRevision: null,
        revisions: { edges: [] },
      };
      for (const init of [undefined, auth]) {
        const response = await harness.post({ query: read, variables }, init);
        const text = await response.text();
        assert.ok(!text.includes("private revision contents"));
        assert.deepEqual(JSON.parse(text), {
          data: {
            node: closed,
            revision: null,
            like: {
              currentRevision: {
                root: { relations: [{ resource: closed }] },
              },
            },
          },
        });
      }
    });
  });
});

/**
 * Signs in an account: an administrator, an accepted member of the given
 * local instance, or one that is neither.
 * @returns Its account and the request options that authenticate as it.
 */
async function seedViewer(
  db: Database,
  { admin = false, memberOf }: { admin?: boolean; memberOf?: Uuid } = {},
): Promise<{ account: Account; auth: RequestInit }> {
  const id = uuidV7();
  const token = `token-${id}`;
  const [account] = await db
    .insert(schema.accounts)
    .values({
      id,
      email: `${id}@example.com`,
      name: admin ? "Admin" : "Viewer",
      admin,
      created,
    })
    .returning();
  assert.ok(account != null);
  await db.insert(schema.sessions).values({
    id: uuidV7(),
    accountId: id,
    tokenHash: await hashSecret(token),
  });
  if (memberOf != null) {
    await db.insert(schema.instanceMembers).values({
      accountId: id,
      instanceId: memberOf,
      accepted: created,
      created,
    });
  }
  return { account, auth: { headers: { authorization: `Bearer ${token}` } } };
}

/**
 * Opens a second workspace, a local instance apart from the writer's.
 * @returns Its instance ID.
 */
async function seedWorkspace(db: Database): Promise<Uuid> {
  const id = uuidV7();
  await db
    .insert(schema.localInstances)
    .values({ id, slug: "workspace-b", expires });
  await db
    .insert(schema.instances)
    .values({ id, localId: id, created, host: "workspace-b.drfed.org" });
  return id;
}

/**
 * Stores a revision received from elsewhere, addressed as given.
 * @returns Its resource's IRI and the revision ID.
 */
async function receive(
  db: Database,
  iri: string,
  to: readonly string[],
  content: string,
): Promise<{ resourceId: Uuid; revisionId: Uuid }> {
  const resource = await ensureResource(db, iri);
  const current = await loadCurrentResourceRevision(db, resource.id);
  const revision = await appendResourceRevision(db, {
    resourceId: resource.id,
    resourceKind: "object",
    expectedRevisionId: current?.id ?? null,
    kind: "snapshot",
    capture: "received",
    document: { "@context": AS, id: iri, type: "Note", content, to: [...to] },
    addressing: { to: [...to] },
  });
  return { resourceId: resource.id, revisionId: revision.id };
}

/** @returns The inbound delivery ID after recording a receipt for the revision. */
async function receipt(
  db: Database,
  revision: Uuid,
  instanceId: Uuid = localInstanceId,
  role: "activity" | "object" = "object",
  arrival = Temporal.Now.instant(),
): Promise<Uuid> {
  const deliveryId = uuidV7();
  await db.insert(schema.activityDeliveries).values({
    id: deliveryId,
    instanceId,
    direction: "inbound",
    status: "received",
    verificationResult: "verified",
    inboxUrl: `${ACTOR_IRI}/inbox`,
    body: Buffer.from(""),
    created: arrival,
    completed: arrival.add({ seconds: 1 }),
  });
  await db
    .insert(schema.revisionReceipts)
    .values({ deliveryId, revisionId: revision, role });
  return deliveryId;
}

describe("LocalInstance.searchObjects", () => {
  const operation = `
    query Search($instance: ID!, $expression: SearchExpressionInput!, $asOf: DateTime!, $after: String, $first: Int = 5, $count: Boolean! = true) {
      node(id: $instance) {
        ... on LocalInstance {
          searchObjects(expression: $expression, asOf: $asOf, first: $first, after: $after) {
            ...SearchCount @include(if: $count)
            edges {
              node {
                revision { id document resource { id iri } }
              }
            }
            pageInfo { endCursor hasNextPage }
          }
        }
      }
    }
    fragment SearchCount on ObjectSearchConnection {
      ... on ObjectSearchConnection { totalCount countAgain: totalCount }
    }
  `;
  const asOf = "2026-11-25T00:00:00Z";
  const variables = {
    instance: Buffer.from(`LocalInstance:${localInstanceId}`).toString(
      "base64",
    ),
    expression: { contains: { path: [`${AS}#content`], text: "needle" } },
    asOf,
  };

  // Regression test for
  // https://github.com/fedify-dev/drfed/pull/191#discussion_r4765416519:
  // a cutoff PostgreSQL cannot read must be rejected as invalid input.
  it("rejects a cutoff outside the years 0001 to 9999 in UTC", async () => {
    await withWriter(async ({ auth, query }) => {
      for (const cutoff of [
        "0000-01-01T00:00:00Z",
        "-000001-01-01T00:00:00Z",
        "+010000-01-01T00:00:00Z",
        // Year 0001 in its own offset, but year 0000 in UTC.
        "0001-01-01T00:00:00+01:00",
      ]) {
        const result = await query(
          operation,
          { ...variables, asOf: cutoff },
          auth,
        );
        assert.deepEqual(
          (result.errors as { message: string }[] | undefined)?.map(
            ({ message }) => message,
          ),
          ["Object search asOf must be in the years 0001 to 9999 in UTC."],
          cutoff,
        );
      }
      for (const cutoff of [
        "0001-01-01T00:00:00Z",
        "9999-12-31T23:59:59.999999999Z",
      ]) {
        const result = await query(
          operation,
          { ...variables, asOf: cutoff },
          auth,
        );
        assert.equal(result.errors, undefined, JSON.stringify(result.errors));
        assert.equal(result.data?.node.searchObjects.totalCount, 0, cutoff);
      }
    });
  });

  it("returns the matched historical revision without falling back after it stops matching", async () => {
    await withWriter(async ({ harness: { db }, auth, query }) => {
      const match = await receive(
        db,
        `${CAROL}/notes/search-match`,
        [],
        "needle",
      );
      const arrival = Temporal.Instant.from(asOf);
      await receipt(db, match.revisionId, localInstanceId, "object", arrival);
      const newer = await receive(
        db,
        `${CAROL}/notes/search-match`,
        [],
        "different",
      );
      await receipt(
        db,
        newer.revisionId,
        localInstanceId,
        "object",
        arrival.add({ seconds: 1 }),
      );

      const result = await query(operation, variables, auth);
      assert.equal(result.errors, undefined, JSON.stringify(result.errors));
      const connection = result.data?.node.searchObjects;
      assert.ok(connection);
      assert.equal(connection.totalCount, 1);
      assert.equal(connection.countAgain, 1);
      assert.deepEqual(connection.edges, [
        {
          node: {
            revision: {
              id: revisionId(match.revisionId),
              document: {
                "@context": AS,
                id: `${CAROL}/notes/search-match`,
                type: "Note",
                content: "needle",
                to: [],
              },
              resource: {
                id: globalId("Resource", match.resourceId),
                iri: `${CAROL}/notes/search-match`,
              },
            },
          },
        },
      ]);
      const { endCursor, hasNextPage } = connection.pageInfo;
      assert.equal(typeof endCursor, "string");
      assert.equal(hasNextPage, false);

      const withoutCount = await query(
        operation,
        { ...variables, count: false },
        auth,
      );
      assert.equal(withoutCount.errors, undefined);
      assert.deepEqual(
        withoutCount.data?.node.searchObjects.edges,
        connection.edges,
      );
      assert.equal(
        Object.hasOwn(withoutCount.data?.node.searchObjects, "totalCount"),
        false,
      );

      const later = {
        ...variables,
        asOf: arrival.add({ seconds: 1 }).toString(),
      };
      const noFallback = await query(operation, later, auth);
      assert.equal(noFallback.errors, undefined);
      assert.equal(noFallback.data?.node.searchObjects.totalCount, 0);
      assert.deepEqual(noFallback.data?.node.searchObjects.edges, []);

      const wrongCutoff = await query(
        operation,
        { ...later, after: endCursor },
        auth,
      );
      assert.match(
        JSON.stringify(wrongCutoff.errors),
        /Invalid object search cursor/u,
      );
    });
  });

  it("denies a member of another instance", async () => {
    await withWriter(async ({ harness: { db }, query }) => {
      const other = await seedWorkspace(db);
      const { auth } = await seedViewer(db, { memberOf: other });
      const result = await query(operation, variables, auth);
      assert.equal(result.data?.node, null);
      assert.match(
        JSON.stringify(result.errors),
        /Not authorized to read fields for LocalInstance/u,
      );
    });
  });

  it("counts all distinct matches before paging and binds cursors to the search", async () => {
    await withWriter(async ({ harness: { db }, query }) => {
      const other = await seedWorkspace(db);
      // The admin can read both instances, so this exercises cursor scope.
      const { auth } = await seedViewer(db, { admin: true });
      const cutoff = Temporal.Instant.from(asOf);
      const observed = cutoff.subtract({ microseconds: 1 });
      const matches = [];
      for (const suffix of ["a", "b", "c"]) {
        const match = await receive(
          db,
          `${CAROL}/notes/${suffix}`,
          [],
          "needle",
        );
        await receipt(
          db,
          match.revisionId,
          localInstanceId,
          "object",
          observed,
        );
        matches.push(match);
      }
      const expected = matches.sort((left, right) =>
        right.resourceId.localeCompare(left.resourceId),
      );
      await receipt(
        db,
        expected.at(-1)!.revisionId,
        localInstanceId,
        "object",
        cutoff,
      );
      const nonmatch = await receive(
        db,
        `${CAROL}/notes/no-match`,
        [],
        "different",
      );
      await receipt(
        db,
        nonmatch.revisionId,
        localInstanceId,
        "object",
        observed,
      );
      const elsewhere = await receive(
        db,
        `${CAROL}/notes/elsewhere`,
        [],
        "needle",
      );
      await receipt(db, elsewhere.revisionId, other, "object", observed);

      let after: string | undefined;
      let firstCursor: string | undefined;
      for (const [index, match] of [...expected, undefined].entries()) {
        const result = await query(
          operation,
          { ...variables, first: 1, after },
          auth,
        );
        assert.equal(result.errors, undefined, JSON.stringify(result.errors));
        const page = result.data?.node.searchObjects;
        assert.ok(page);
        assert.equal(page.totalCount, matches.length);
        assert.equal(page.edges.length, match == null ? 0 : 1);
        assert.equal(
          page.edges[0]?.node.revision.id,
          match && revisionId(match.revisionId),
        );
        assert.equal(page.pageInfo.hasNextPage, index < matches.length - 1);
        after = page.pageInfo.endCursor ?? undefined;
        firstCursor ??= after;
      }
      assert.ok(firstCursor);
      for (const changed of [
        { instance: Buffer.from(`LocalInstance:${other}`).toString("base64") },
        {
          expression: {
            contains: { ...variables.expression.contains, text: "different" },
          },
        },
      ]) {
        const result = await query(
          operation,
          { ...variables, ...changed, after: firstCursor },
          auth,
        );
        assert.match(
          JSON.stringify(result.errors),
          /Invalid object search cursor/u,
        );
      }
    });
  });

  it("rejects an over-depth expression at the search field", async () => {
    await withWriter(async ({ auth, query }) => {
      let expression: SearchExpressionWire = variables.expression;
      for (let depth = 0; depth < maxExpressionDepth; depth += 1) {
        expression = { not: expression };
      }
      const result = await query(operation, { ...variables, expression }, auth);
      assert.equal(result.data?.node, null);
      assert.match(
        JSON.stringify(result.errors),
        /Search expression depth exceeds/u,
      );
    });
  });
});

it("searchObjectsAsOf enforces instance access without GraphQL scopes", async () => {
  await withWriter(async ({ harness: { db }, account }) => {
    const other = await seedWorkspace(db);
    const match = await receive(
      db,
      `${CAROL}/notes/elsewhere`,
      [PUBLIC_IRI],
      "needle",
    );
    const observed = Temporal.Instant.from("2026-11-25T00:00:00Z");
    await receipt(db, match.revisionId, other, "object", observed);
    const parsed = queryParser.run(`.<${AS}#content> ~= "needle"`);
    if (parsed.isError) assert.fail(parsed.error);
    const { hits, totalCount } = await searchObjectsAsOf(
      { db, account },
      other,
      observed,
      parsed.result,
      { first: 5, includeTotalCount: true },
    );
    assert.deepEqual(hits, []);
    assert.equal(totalCount, 0);
  });
});

async function asOfObjects(
  db: Database,
  account: Account,
  instanceId: Uuid,
  cutoff: Temporal.Instant,
  onlyRevision?: Uuid,
) {
  const point = await db
    .select({
      id: schema.resourceRevisions.id,
      kind: schema.resourceRevisions.kind,
    })
    .from(schema.resourceRevisions)
    .where(
      and(
        readableAsOfObjectRevision(
          { db, account },
          instanceId,
          cutoff,
          schema.resourceRevisions,
        ),
        onlyRevision == null
          ? undefined
          : eq(schema.resourceRevisions.id, onlyRevision),
      ),
    )
    .orderBy(schema.resourceRevisions.id);
  const bulk = selectReadableAsOfObjects({ db, account }, instanceId, cutoff);
  const rows = await db
    .select({ id: bulk.id, kind: bulk.kind })
    .from(bulk)
    .where(onlyRevision == null ? undefined : eq(bulk.id, onlyRevision))
    .orderBy(bulk.id);
  assert.deepEqual(rows, point);
  return rows;
}

describe("Readable object states at an instance cutoff", () => {
  it("does not substitute an older readable state for an unreadable selection", async () => {
    await withWriter(async ({ harness: { db }, account }) => {
      const admin = await seedViewer(db, { admin: true });
      const iri = `${ACTOR_IRI}/objects/${uuidV7()}`;
      const first = await receive(db, iri, [PUBLIC_IRI], "public");
      const second = await receive(db, iri, [ACTOR_IRI], "private");
      const cutoff = (await head(db, second.resourceId)).created;
      await receive(db, iri, [PUBLIC_IRI], "later head");
      // The typed owner associates the resource, but the legacy readability
      // rule applies only to the current revision, not historical snapshots.
      await db.insert(schema.objects).values({
        id: second.resourceId,
        actorId: localActorId,
        type: "Note",
        contentHtml: "later head",
      });
      assert.deepEqual(
        await unreadableRevisions({ db, account }, [
          first.revisionId,
          second.revisionId,
        ]),
        new Set([second.revisionId]),
      );
      assert.deepEqual(
        await asOfObjects(db, account, localInstanceId, cutoff),
        [],
      );
      assert.deepEqual(
        await asOfObjects(db, admin.account, localInstanceId, cutoff),
        [{ id: second.revisionId, kind: "snapshot" }],
      );
    });
  });

  it("selects the exact received revision and checks instance access separately", async () => {
    await withWriter(async ({ harness: { db }, account }) => {
      const other = await seedWorkspace(db);
      const member = await seedViewer(db, { memberOf: other });
      const admin = await seedViewer(db, { admin: true });
      const iri = `${CAROL}/notes/${uuidV7()}`;
      const first = await receive(db, iri, [ACTOR_IRI], "first");
      const second = await receive(db, iri, [ACTOR_IRI], "second");
      const arrival = Temporal.Now.instant().round({
        smallestUnit: "millisecond",
      });
      await receipt(db, first.revisionId, other, "object", arrival);
      await receipt(db, second.revisionId, localInstanceId, "object", arrival);

      assert.deepEqual(
        await asOfObjects(
          db,
          member.account,
          other,
          arrival.subtract({ nanoseconds: 1 }),
        ),
        [],
      );
      assert.deepEqual(await asOfObjects(db, account, other, arrival), []);
      for (const viewer of [member.account, admin.account]) {
        assert.deepEqual(await asOfObjects(db, viewer, other, arrival), [
          { id: first.revisionId, kind: "snapshot" },
        ]);
        assert.deepEqual(
          await asOfObjects(db, viewer, other, arrival, second.revisionId),
          [],
        );
      }
      assert.deepEqual(
        await asOfObjects(db, account, localInstanceId, arrival),
        [{ id: second.revisionId, kind: "snapshot" }],
      );

      const later = arrival.add({ seconds: 2 });
      await receipt(db, second.revisionId, other, "object", later);
      await receipt(db, second.revisionId, other, "object", later);
      await receipt(
        db,
        first.revisionId,
        other,
        "object",
        later.add({ seconds: 1 }),
      );
      assert.deepEqual(await asOfObjects(db, member.account, other, later), [
        { id: second.revisionId, kind: "snapshot" },
      ]);
      assert.deepEqual(
        await asOfObjects(db, member.account, other, later.add({ seconds: 1 })),
        [{ id: second.revisionId, kind: "snapshot" }],
      );
    });
  });

  it("selects a local whiteout instead of falling back to its saved document", async () => {
    await withWriter(async ({ harness: { db }, account, save, change }) => {
      const [saved] = await save({ type: "Note", content: "before deletion" });
      const snapshot = await head(db, saved!.id);
      await change({
        operation: "delete",
        actorId: localActorId,
        objectId: saved!.id,
        expectedRevisionId: snapshot.id,
      });
      const whiteout = await head(db, saved!.id);
      assert.deepEqual(
        await asOfObjects(db, account, localInstanceId, snapshot.created),
        [{ id: snapshot.id, kind: "snapshot" }],
      );
      assert.deepEqual(
        await asOfObjects(db, account, localInstanceId, whiteout.created),
        [{ id: whiteout.id, kind: "whiteout" }],
      );
      assert.deepEqual(
        await asOfObjects(
          db,
          account,
          localInstanceId,
          whiteout.created,
          snapshot.id,
        ),
        [],
      );
    });
  });
});

describe("LocalInstance resource connections", () => {
  const instanceNodeId = (id: Uuid) =>
    Buffer.from(`LocalInstance:${id}`).toString("base64");
  const browseObjects = `
    query BrowseObjects($instance: ID!, $first: Int!, $after: String, $filter: InstanceResourceFilter) {
      node(id: $instance) {
        ... on LocalInstance {
          objects(first: $first, after: $after, filter: $filter) {
            totalCount
            edges { node { id } }
            pageInfo { endCursor hasNextPage }
          }
        }
      }
    }
  `;

  it("uses the backing instance ID for lists, detail lookups, and search", async () => {
    await withWriter(async ({ harness: { db }, account, auth, query }) => {
      const localId = uuidV7();
      const backingId = uuidV7();
      await db
        .insert(schema.localInstances)
        .values({ id: localId, slug: "browse-distinct", expires });
      await db.insert(schema.instances).values({
        id: backingId,
        localId,
        host: "browse-distinct.drfed.org",
      });
      await db.insert(schema.instanceMembers).values({
        accountId: account.id,
        instanceId: backingId,
        accepted: created,
        created,
      });
      const iri = `${CAROL}/notes/distinct-instance`;
      const received = await receive(db, iri, [], "needle");
      const arrival = Temporal.Instant.from("2026-11-25T00:00:00Z");
      await receipt(db, received.revisionId, backingId, "object", arrival);
      const id = globalId("Resource", received.resourceId);
      const result = await query(
        `query DistinctInstance($instance: ID!, $resource: ID!, $iri: IRI!, $asOf: DateTime!) {
          node(id: $instance) {
            ... on LocalInstance {
              objects(first: 5, filter: { observed: { from: $asOf } }) {
                totalCount edges { node { id } }
              }
              resource(id: $resource) { id }
              resourceByIri(iri: $iri) { id }
              searchObjects(asOf: $asOf, expression: { contains: { path: ["${AS}#content"], text: "needle" } }) {
                totalCount edges { node { revision { id } } }
              }
            }
          }
        }`,
        {
          instance: instanceNodeId(localId),
          resource: id,
          iri,
          asOf: arrival.toString(),
        },
        auth,
      );
      assert.equal(result.errors, undefined, JSON.stringify(result.errors));
      assert.deepEqual(result.data?.node, {
        objects: { totalCount: 1, edges: [{ node: { id } }] },
        resource: { id },
        resourceByIri: { id },
        searchObjects: {
          totalCount: 1,
          edges: [
            { node: { revision: { id: revisionId(received.revisionId) } } },
          ],
        },
      });
    });
  });

  it("lists saved unsent activities, revision-only objects, and owned collections", async () => {
    await withWriter(async ({ harness: { db }, auth, query, save }) => {
      const [activity] = await save(
        { type: "Like", object: "https://remote.example/notes/example" },
        ACTIVITY,
      );
      const [object] = await save({ type: "Note", content: "saved only" });
      assert.ok(activity && object);
      assert.equal(await db.$count(schema.activityDeliveries), 0);
      assert.equal(
        await db.$count(schema.objects, eq(schema.objects.id, object.id)),
        0,
      );

      const result = await query(
        `query BrowseInstance($instance: ID!) {
          node(id: $instance) {
            ... on LocalInstance {
              activities(first: 10, filter: { typeIri: "${AS}#Like", actorIri: "${ACTOR_IRI}", origin: LOCAL }) {
                totalCount edges { node { id kind } }
              }
              objects(first: 10) { totalCount edges { node { id kind } } }
              collections(first: 10, filter: { typeIri: "${AS}#OrderedCollection", actorIri: "${ACTOR_IRI}", origin: LOCAL }) {
                edges { node { iri kind } }
              }
            }
          }
        }`,
        { instance: instanceNodeId(localInstanceId) },
        auth,
      );
      assert.equal(result.errors, undefined, JSON.stringify(result.errors));
      const instance = result.data?.node;
      assert.ok(instance);
      assert.deepEqual(instance.activities, {
        totalCount: 1,
        edges: [
          { node: { id: globalId("Resource", activity.id), kind: "activity" } },
        ],
      });
      assert.deepEqual(instance.objects, {
        totalCount: 1,
        edges: [
          { node: { id: globalId("Resource", object.id), kind: "object" } },
        ],
      });
      assert.ok(
        instance.collections.edges.some(
          ({ node }: { node: { iri: string; kind: string } }) =>
            node.iri === FEATURED_IRI && node.kind === "collection",
        ),
      );
    });
  });

  it("pages tied objects by resource ID and counts a repeated receipt once", async () => {
    await withWriter(async ({ harness: { db }, auth, query }) => {
      const left = await receive(
        db,
        `${CAROL}/notes/list-a`,
        [ACTOR_IRI],
        "first",
      );
      const right = await receive(
        db,
        `${CAROL}/notes/list-b`,
        [ACTOR_IRI],
        "second",
      );
      const [higher, lower] =
        left.resourceId > right.resourceId ? [left, right] : [right, left];
      for (const { resourceId, revisionId: observedRevision } of [
        higher,
        lower,
      ]) {
        await db
          .update(schema.resources)
          .set({ created })
          .where(eq(schema.resources.id, resourceId));
        await receipt(db, observedRevision);
      }
      await receipt(db, lower.revisionId);

      const variables = { instance: instanceNodeId(localInstanceId), first: 1 };
      const first = await query(browseObjects, variables, auth);
      assert.equal(first.errors, undefined, JSON.stringify(first.errors));
      const page = first.data?.node.objects;
      assert.ok(page);
      assert.equal(page.totalCount, 2);
      assert.deepEqual(page.edges, [
        { node: { id: globalId("Resource", higher.resourceId) } },
      ]);
      assert.equal(page.pageInfo.hasNextPage, true);
      assert.equal(typeof page.pageInfo.endCursor, "string");

      const next = await query(
        browseObjects,
        { ...variables, after: page.pageInfo.endCursor },
        auth,
      );
      assert.equal(next.errors, undefined, JSON.stringify(next.errors));
      assert.equal(next.data?.node.objects.totalCount, 2);
      assert.deepEqual(next.data?.node.objects.edges, [
        { node: { id: globalId("Resource", lower.resourceId) } },
      ]);
      assert.equal(next.data?.node.objects.pageInfo.hasNextPage, false);

      const wrongKind = await query(
        browseObjects.replace("objects(", "activities("),
        { ...variables, after: page.pageInfo.endCursor },
        auth,
      );
      assert.match(
        JSON.stringify(wrongKind.errors),
        /Invalid instance resource cursor/u,
      );
    });
  });

  it("does not expose a private receipt through another instance's resource browser", async () => {
    await withWriter(async ({ harness: { db }, account, auth, query }) => {
      const other = await seedWorkspace(db);
      await db.insert(schema.instanceMembers).values({
        accountId: account.id,
        instanceId: other,
        accepted: created,
        created,
      });
      const iri = `${CAROL}/notes/only-a`;
      const match = await receive(db, iri, [ACTOR_IRI], "private");
      const asOf = "2026-11-25T00:00:00Z";
      await receipt(
        db,
        match.revisionId,
        localInstanceId,
        "object",
        Temporal.Instant.from(asOf),
      );
      const operation = `
        query PrivateReceipt($instance: ID!, $iri: IRI!, $asOf: DateTime!) {
          node(id: $instance) {
            ... on LocalInstance {
              objects(first: 10) { totalCount edges { node { id } } }
              resourceByIri(iri: $iri) { id }
              searchObjects(asOf: $asOf, expression: {
                contains: { path: ["${AS}#content"], text: "private" }
              }) {
                totalCount edges { node { revision { id } } }
              }
            }
          }
        }`;

      const { auth: adminAuth } = await seedViewer(db, { admin: true });
      const id = globalId("Resource", match.resourceId);
      for (const viewer of [auth, adminAuth]) {
        const inOwner = await query(
          operation,
          { instance: instanceNodeId(localInstanceId), iri, asOf },
          viewer,
        );
        assert.equal(inOwner.errors, undefined, JSON.stringify(inOwner.errors));
        assert.deepEqual(inOwner.data?.node, {
          objects: { totalCount: 1, edges: [{ node: { id } }] },
          resourceByIri: { id },
          searchObjects: {
            totalCount: 1,
            edges: [
              { node: { revision: { id: revisionId(match.revisionId) } } },
            ],
          },
        });
      }

      const { auth: otherAuth } = await seedViewer(db, { memberOf: other });
      for (const viewer of [auth, otherAuth, adminAuth]) {
        const elsewhere = await query(
          operation,
          { instance: instanceNodeId(other), iri, asOf },
          viewer,
        );
        assert.equal(
          elsewhere.errors,
          undefined,
          JSON.stringify(elsewhere.errors),
        );
        assert.deepEqual(elsewhere.data?.node, {
          objects: { totalCount: 0, edges: [] },
          resourceByIri: null,
          searchObjects: { totalCount: 0, edges: [] },
        });
      }
    });
  });
});

describe("LocalInstance resource filters", () => {
  it("filters by readable metadata, origin, and three distinct clocks", async () => {
    await withWriter(async ({ harness: { db }, auth, query, save }) => {
      const [local] = await save({ type: "Article", content: "local draft" });
      assert.ok(local);
      const iri = `${CAROL}/notes/filtered`;
      const remote = await ensureResource(db, iri);
      const revision = await appendResourceRevision(db, {
        resourceId: remote.id,
        resourceKind: "object",
        expectedRevisionId: null,
        kind: "snapshot",
        capture: "received",
        document: {
          "@context": AS,
          id: iri,
          type: "Note",
          attributedTo: CAROL,
          published: ["2026-01-01T00:00:00Z", "2026-03-01T00:00:00Z"],
        },
      });
      await db
        .update(schema.resources)
        .set({ created: Temporal.Instant.from("2026-02-01T00:00:00Z") })
        .where(eq(schema.resources.id, remote.id));
      await receipt(
        db,
        revision.id,
        localInstanceId,
        "object",
        Temporal.Instant.from("2026-03-01T00:00:00Z"),
      );
      const operation = `query Filter($instance: ID!, $filter: InstanceResourceFilter!, $after: String) {
        node(id: $instance) { ... on LocalInstance {
          objects(first: 1, filter: $filter, after: $after) {
            totalCount edges { node { id } } pageInfo { endCursor }
          }
        } }
      }`;
      const instance = Buffer.from(`LocalInstance:${localInstanceId}`).toString(
        "base64",
      );
      const load = async (filter: Record<string, unknown>, after?: string) => {
        const result = await query(
          operation,
          { instance, filter, after },
          auth,
        );
        assert.equal(result.errors, undefined, JSON.stringify(result.errors));
        return result.data?.node.objects;
      };
      const january = {
        from: "2026-01-01T00:00:00Z",
        before: "2026-02-01T00:00:00Z",
      };
      const filter = {
        typeIri: `${AS}#Note`,
        actorIri: CAROL,
        origin: "REMOTE",
        published: january,
        registered: { from: "2026-02-01T00:00:00Z" },
        observed: { from: "2026-03-01T00:00:00Z" },
      };
      const page = await load(filter);
      assert.equal(page.totalCount, 1);
      assert.deepEqual(page.edges, [
        { node: { id: globalId("Resource", remote.id) } },
      ]);
      assert.equal(
        (
          await load({
            published: {
              from: "2026-02-01T00:00:00Z",
              before: "2026-03-01T00:00:00Z",
            },
          })
        ).totalCount,
        0,
      );
      assert.equal(
        (await load({ ...filter, registered: january })).totalCount,
        0,
      );
      assert.equal(
        (await load({ ...filter, observed: january })).totalCount,
        0,
      );
      assert.equal(
        (await load({ ...filter, actorIri: ACTOR_IRI })).totalCount,
        0,
      );
      assert.equal(
        (await load({ ...filter, typeIri: `${AS}#Article` })).totalCount,
        0,
      );
      assert.deepEqual(
        (
          await load({
            origin: "LOCAL",
            actorIri: ACTOR_IRI,
            typeIri: `${AS}#Article`,
          })
        ).edges,
        [{ node: { id: globalId("Resource", local.id) } }],
      );
      const next = await load(filter, page.pageInfo.endCursor);
      assert.equal(next.totalCount, 1);
      assert.deepEqual(next.edges, []);
      const changed = await query(
        operation,
        {
          instance,
          filter: { ...filter, origin: "LOCAL" },
          after: page.pageInfo.endCursor,
        },
        auth,
      );
      assert.match(
        JSON.stringify(changed.errors),
        /Invalid instance resource cursor/u,
      );

      // The latest revision is not readable here, but the resource still is.
      const other = await seedWorkspace(db);
      const hidden = await receive(db, iri, [], "private elsewhere");
      await receipt(db, hidden.revisionId, other);
      assert.equal((await load({ typeIri: `${AS}#Note` })).totalCount, 0);
      assert.equal((await load({ origin: "REMOTE" })).totalCount, 1);
    });
  });
});

describe("LocalInstance.resource", () => {
  const operation = `
    query InstanceResource($instance: ID!, $resource: ID!, $checkGlobal: Boolean! = true) {
      scoped: node(id: $instance) {
        ... on LocalInstance {
          resource(id: $resource) {
            id
            detail { __typename }
            currentRevision { document }
          }
        }
      }
      global: node(id: $resource) @include(if: $checkGlobal) { id }
    }
  `;
  const instanceId = (id: Uuid) =>
    Buffer.from(`LocalInstance:${id}`).toString("base64");

  it("opens a revision-only resource only through its associated instance", async () => {
    await withWriter(async ({ harness: { db }, account, auth, query }) => {
      const other = await seedWorkspace(db);
      await db.insert(schema.instanceMembers).values({
        accountId: account.id,
        instanceId: other,
        accepted: created,
        created,
      });
      const received = await receive(
        db,
        `${CAROL}/notes/scoped-detail`,
        [ACTOR_IRI],
        "private snapshot",
      );
      await receipt(db, received.revisionId);
      const resource = globalId("Resource", received.resourceId);
      const variables = { instance: instanceId(localInstanceId), resource };
      const owner = await query(operation, variables, auth);
      assert.equal(owner.errors, undefined, JSON.stringify(owner.errors));
      assert.equal(owner.data?.scoped.resource.id, resource);
      assert.equal(owner.data?.scoped.resource.detail, null);
      assert.equal(
        owner.data?.scoped.resource.currentRevision.document.content,
        "private snapshot",
      );

      const elsewhere = await query(
        operation,
        { ...variables, instance: instanceId(other) },
        auth,
      );
      assert.equal(
        elsewhere.errors,
        undefined,
        JSON.stringify(elsewhere.errors),
      );
      assert.deepEqual(elsewhere.data, {
        scoped: { resource: null },
        global: { id: resource },
      });

      const unknown = await query(
        operation,
        {
          ...variables,
          resource: globalId("Resource", uuidV7()),
          checkGlobal: false,
        },
        auth,
      );
      assert.equal(unknown.errors, undefined, JSON.stringify(unknown.errors));
      assert.equal(unknown.data?.scoped.resource, null);

      const { auth: otherAuth } = await seedViewer(db, { memberOf: other });
      const denied = await query(
        operation,
        { ...variables, checkGlobal: false },
        otherAuth,
      );
      assert.deepEqual(denied.data, { scoped: null });
      assert.match(
        JSON.stringify(denied.errors),
        /Not authorized to read fields for LocalInstance/u,
      );
    });
  });
});

describe("LocalInstance.resourceByIri", () => {
  it("uses the exact IRI and does not turn references into instance resources", async () => {
    await withWriter(
      async ({ harness: { db }, account, auth, query, save }) => {
        const other = await seedWorkspace(db);
        await db.insert(schema.instanceMembers).values({
          accountId: account.id,
          instanceId: other,
          accepted: created,
          created,
        });
        const iri = `${CAROL}/notes/Dürst`;
        const received = await receive(db, iri, [ACTOR_IRI], "saved remotely");
        await receipt(db, received.revisionId);
        const reference = `${CAROL}/notes/reference-only`;
        await save({ type: "Like", object: reference }, ACTIVITY);
        // Even a registry row for the target is not association evidence.
        await ensureResource(db, reference);

        const operation = `
        query InstanceResourceByIri($instance: ID!, $iri: IRI!) {
          node(id: $instance) {
            ... on LocalInstance {
              resourceByIri(iri: $iri) {
                id iri detail { __typename } currentRevision { document }
              }
            }
          }
        }
      `;
        const lookup = async (id: Uuid, address: string) => {
          const result = await query(
            operation,
            {
              instance: Buffer.from(`LocalInstance:${id}`).toString("base64"),
              iri: address,
            },
            auth,
          );
          assert.equal(result.errors, undefined, JSON.stringify(result.errors));
          assert.ok(result.data?.node);
          return result.data.node.resourceByIri;
        };

        const match = await lookup(localInstanceId, iri);
        assert.equal(match.id, globalId("Resource", received.resourceId));
        assert.equal(match.iri, iri);
        assert.equal(match.detail, null);
        assert.equal(match.currentRevision.document.content, "saved remotely");
        for (const [id, address] of [
          [other, iri],
          [localInstanceId, iri.replace("ü", "%C3%BC")],
          [localInstanceId, reference],
          [localInstanceId, `${CAROL}/notes/unknown`],
        ] as const) {
          assert.equal(await lookup(id, address), null);
        }
      },
    );
  });
});

it("only confirms related links to resources in the requested instance", async () => {
  await withWriter(async ({ harness: { db }, account, auth, query }) => {
    const other = await seedWorkspace(db);
    await db.insert(schema.instanceMembers).values({
      accountId: account.id,
      instanceId: other,
      accepted: created,
      created,
    });
    const here = await receive(db, `${CAROL}/notes/link-here`, [], "here");
    const there = await receive(db, `${CAROL}/notes/link-there`, [], "there");
    await receipt(db, here.revisionId);
    await receipt(db, there.revisionId, other);
    const hereId = globalId("Resource", here.resourceId);
    const thereId = globalId("Resource", there.resourceId);
    const result = await query(
      `query ScopedLinks($ids: [ID!]!, $other: ID!) {
        here: localInstanceBySlug(slug: "test-instance") {
          resourcesByIds(ids: $ids) { id }
        }
        there: node(id: $other) {
          ... on LocalInstance { resourcesByIds(ids: $ids) { id } }
        }
      }`,
      {
        ids: [hereId, thereId, hereId, globalId("Resource", uuidV7())],
        other: Buffer.from(`LocalInstance:${other}`).toString("base64"),
      },
      auth,
    );
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    assert.deepEqual(result.data, {
      here: { resourcesByIds: [{ id: hereId }] },
      there: { resourcesByIds: [{ id: thereId }] },
    });
  });
});

it("reports local ownership and exact delivery evidence only in the requested instance", async () => {
  await withWriter(async ({ harness: { db }, account, auth, query, save }) => {
    const other = await seedWorkspace(db);
    await db.insert(schema.instanceMembers).values({
      accountId: account.id,
      instanceId: other,
      accepted: created,
      created,
    });
    const [local] = await save({ type: "Note", content: "locally owned" });
    assert.ok(local);
    const iri = `${CAROL}/notes/instance-evidence`;
    const first = await receive(db, iri, [], "first");
    const second = await receive(db, iri, [], "second");
    const hereDelivery = await receipt(db, first.revisionId);
    const thereDelivery = await receipt(db, second.revisionId, other);
    await receipt(
      db,
      second.revisionId,
      localInstanceId,
      "object",
      Temporal.Now.instant().subtract({ seconds: 60 }),
    );

    const evidence = async (
      instanceId: Uuid,
      resourceId: Uuid,
      deliveryId: Uuid,
    ) => {
      const result = await query(
        `query ResourceEvidence($instance: ID!, $resource: ID!, $delivery: ID!) {
          node(id: $instance) {
            ... on LocalInstance {
              resourceEvidence(id: $resource) {
                ownedLocally
                latestObservation { sequence deliveryId }
              }
              activityDelivery(id: $delivery) { uuid direction }
            }
          }
        }`,
        {
          instance: Buffer.from(`LocalInstance:${instanceId}`).toString(
            "base64",
          ),
          resource: globalId("Resource", resourceId),
          delivery: Buffer.from(`ActivityDelivery:${deliveryId}`).toString(
            "base64",
          ),
        },
        auth,
      );
      assert.equal(result.errors, undefined, JSON.stringify(result.errors));
      assert.ok(result.data?.node);
      return result.data.node;
    };
    const deliveryNodeId = (id: Uuid) =>
      Buffer.from(`ActivityDelivery:${id}`).toString("base64");
    assert.deepEqual(await evidence(localInstanceId, local.id, hereDelivery), {
      resourceEvidence: { ownedLocally: true, latestObservation: null },
      activityDelivery: { uuid: hereDelivery, direction: "inbound" },
    });
    assert.equal(
      (await evidence(other, local.id, hereDelivery)).resourceEvidence,
      null,
    );
    assert.deepEqual(
      await evidence(localInstanceId, first.resourceId, thereDelivery),
      {
        resourceEvidence: {
          ownedLocally: false,
          latestObservation: {
            sequence: 1,
            deliveryId: deliveryNodeId(hereDelivery),
          },
        },
        activityDelivery: null,
      },
    );
    assert.deepEqual(await evidence(other, first.resourceId, thereDelivery), {
      resourceEvidence: {
        ownedLocally: false,
        latestObservation: {
          sequence: 2,
          deliveryId: deliveryNodeId(thereDelivery),
        },
      },
      activityDelivery: { uuid: thereDelivery, direction: "inbound" },
    });
  });
});

// Regression test for
// https://github.com/fedify-dev/drfed/pull/191#discussion_r4777447176:
// a sent local activity's details must show the deliveries it was sent in.
it("lists the deliveries this instance sent an activity in", async () => {
  await withWriter(async ({ harness: { db }, account, auth, query }) => {
    const other = await seedWorkspace(db);
    await db.insert(schema.instanceMembers).values({
      accountId: account.id,
      instanceId: other,
      accepted: created,
      created,
    });
    const createdObject = await query(
      `mutation Create($actor: ID!, $addressing: AddressingInput!) {
        createObject(actor: $actor, contentHtml: "<p>Sent</p>", addressing: $addressing) {
          ... on Object { uuid }
        }
      }`,
      {
        actor: globalId("Actor", localActorId),
        addressing: { to: [PUBLIC_IRI] },
      },
      auth,
    );
    assert.equal(
      createdObject.errors,
      undefined,
      JSON.stringify(createdObject.errors),
    );
    assert.ok(createdObject.data);
    const objectId: Uuid = createdObject.data.createObject.uuid;
    const activity = await db.query.activities.findFirst({
      where: { objectId },
      with: { resource: { columns: { iri: true } } },
    });
    assert.ok(activity?.resource);
    const activityIri = activity.resource.iri;
    const at = (second: number) =>
      Temporal.Instant.from(`2026-09-01T00:00:0${second}Z`);
    const outbound = async (
      values: Partial<typeof schema.activityDeliveries.$inferInsert> & {
        created: Temporal.Instant;
      },
    ) => {
      const id = uuidV7();
      await db.insert(schema.activityDeliveries).values({
        id,
        instanceId: localInstanceId,
        actorId: localActorId,
        direction: "outbound",
        status: "sent",
        statusCode: 202,
        inboxUrl: "https://remote.example/inbox",
        activityIri,
        completed: values.created.add({ seconds: 1 }),
        ...values,
      });
      return id;
    };
    const byId = await outbound({ activityId: activity.id, created: at(1) });
    // Recorded when the activity could not be looked up; only its IRI ties it.
    const byIri = await outbound({ activityId: null, created: at(3) });
    await outbound({
      activityIri: `${activityIri}#another`,
      created: at(4),
    });
    await outbound({
      instanceId: other,
      activityId: activity.id,
      created: at(5),
    });
    await db.insert(schema.activityDeliveries).values({
      id: uuidV7(),
      instanceId: localInstanceId,
      direction: "inbound",
      status: "received",
      verificationResult: "verified",
      inboxUrl: `${ACTOR_IRI}/inbox`,
      activityIri,
      activityId: activity.id,
      body: Buffer.from(""),
      created: at(2),
      completed: at(2),
    });

    const evidence = async (resourceId: Uuid) => {
      const result = await query(
        `query Sent($resource: ID!) {
          localInstanceBySlug(slug: "test-instance") {
            resourceEvidence(id: $resource) {
              latestObservation { sequence }
              outboundDeliveries {
                totalCount
                recent { uuid direction inboxUrl }
              }
            }
          }
        }`,
        { resource: globalId("Resource", resourceId) },
        auth,
      );
      assert.equal(result.errors, undefined, JSON.stringify(result.errors));
      assert.ok(result.data);
      return result.data.localInstanceBySlug.resourceEvidence;
    };
    const sent = (uuid: Uuid) => ({
      uuid,
      direction: "outbound",
      inboxUrl: "https://remote.example/inbox",
    });
    assert.deepEqual(await evidence(activity.id), {
      latestObservation: null,
      outboundDeliveries: { totalCount: 2, recent: [sent(byIri), sent(byId)] },
    });
    assert.deepEqual(await evidence(objectId), {
      latestObservation: null,
      outboundDeliveries: null,
    });
  });
});

async function associatedResources(
  db: Database,
  instanceId: Uuid,
  kind: "activity" | "object" | "collection" = "object",
) {
  const rows = await db
    .select({ id: schema.resources.id })
    .from(schema.resources)
    .where(
      and(
        eq(schema.resources.kind, kind),
        associatedResource(instanceId, schema.resources.id),
      ),
    );
  return rows.map(({ id }) => id).sort();
}

describe("Instance association for stored resources", () => {
  it("includes a saved revision-only object in its owner's instance", async () => {
    await withWriter(async ({ harness: { db }, save }) => {
      const [saved] = await save({ type: "Note", content: "unsent" });
      const other = await seedWorkspace(db);
      assert.ok(saved != null);
      assert.equal(
        await db.$count(schema.objects, eq(schema.objects.id, saved.id)),
        0,
      );
      assert.equal(await db.$count(schema.activityDeliveries), 0);
      assert.deepEqual(await associatedResources(db, localInstanceId), [
        saved.id,
      ]);
      assert.deepEqual(await associatedResources(db, other), []);
    });
  });

  it("includes revision-only activities and owned collections in the owner's instance", async () => {
    await withWriter(async ({ harness: { db }, save }) => {
      const other = await seedWorkspace(db);
      const [saved] = await save(
        { type: "Like", object: "https://remote.example/notes/example" },
        ACTIVITY,
      );
      assert.ok(saved != null);
      assert.deepEqual(
        await associatedResources(db, localInstanceId, "activity"),
        [saved.id],
      );
      assert.deepEqual(await associatedResources(db, other, "activity"), []);
      const featured = await db.query.resources.findFirst({
        where: { iri: FEATURED_IRI },
      });
      assert.ok(featured != null);
      const collections = await associatedResources(
        db,
        localInstanceId,
        "collection",
      );
      assert.ok(collections.includes(featured.id));
      assert.deepEqual(await associatedResources(db, other, "collection"), []);
    });
  });

  it("uses typed ownership for legacy objects and their activities", async () => {
    await withWriter(async ({ harness: { db } }) => {
      await seedRemoteActor(db);
      const localId = uuidV7();
      const localActivityId = uuidV7();
      const remoteId = uuidV7();
      await seedObjects(db, [
        {
          id: localId,
          actorId: localActorId,
          activityId: localActivityId,
          type: "Note",
          iri: `https://test-instance.drfed.org/notes/${localId}`,
          contentHtml: "local",
        },
        {
          id: remoteId,
          actorId: remoteActorId,
          type: "Note",
          iri: `https://remote.example.com/notes/${remoteId}`,
          contentHtml: "remote",
        },
      ]);
      assert.deepEqual(await associatedResources(db, localInstanceId), [
        localId,
      ]);
      assert.deepEqual(
        await associatedResources(db, localInstanceId, "activity"),
        [localActivityId],
      );
    });
  });

  it("excludes a cached public object without receipt or ownership evidence", async () => {
    await withWriter(async ({ harness: { db }, save }) => {
      const [saved] = await save({ type: "Note", content: "locally owned" });
      const cached = await receive(
        db,
        `${CAROL}/notes/${uuidV7()}`,
        [PUBLIC_IRI],
        "public but not received here",
      );
      assert.ok(saved != null);
      assert.deepEqual(
        await unreadableRevisions({ db }, [cached.revisionId]),
        new Set(),
      );
      assert.deepEqual(await associatedResources(db, localInstanceId), [
        saved.id,
      ]);
    });
  });

  it("excludes a private object from B even for a viewer who can read it through A", async () => {
    await withWriter(async ({ harness: { db }, account }) => {
      const other = await seedWorkspace(db);
      await db.insert(schema.instanceMembers).values({
        accountId: account.id,
        instanceId: other,
        accepted: created,
        created,
      });
      const remote = await receive(
        db,
        `${CAROL}/notes/${uuidV7()}`,
        [ACTOR_IRI],
        "received only in A",
      );
      await receipt(db, remote.revisionId);
      assert.deepEqual(
        await unreadableRevisions({ db, account }, [remote.revisionId]),
        new Set(),
      );
      assert.deepEqual(await associatedResources(db, localInstanceId), [
        remote.resourceId,
      ]);
      assert.deepEqual(await associatedResources(db, other), []);
    });
  });
});

/**
 * Saves a local activity that embeds a document as its `object`, with the
 * embedding recorded when a source is given.  It records the source
 * directly, without the check a local write makes, as if the writer could
 * read the source when saving and may not any more.
 * @returns The activity's resource ID, IRI, and revision ID.
 */
async function embed(
  db: Database,
  type: string,
  object: JsonObject,
  source?: { revisionId: Uuid; relation: "snapshot" | "derived" },
): Promise<{ resourceId: Uuid; iri: string; revisionId: Uuid }> {
  const resource = await ensureResource(db, `${ACTOR_IRI}/${uuidV7()}`);
  const revision = await appendResourceRevision(db, {
    resourceId: resource.id,
    resourceKind: "activity",
    expectedRevisionId: null,
    kind: "snapshot",
    capture: "local",
    document: {
      "@context": AS,
      id: resource.iri,
      type,
      actor: ACTOR_IRI,
      object,
    },
    ...(source == null
      ? {}
      : {
          embeddings: [
            {
              path: ["object"],
              sourceRevisionId: source.revisionId,
              relation: source.relation,
            },
          ],
        }),
  });
  return {
    resourceId: resource.id,
    iri: resource.iri,
    revisionId: revision.id,
  };
}

const withoutContext = ({ "@context": _, ...rest }: JsonObject): JsonObject =>
  rest;

/**
 * Replaces an IRI in a response, to compare two responses about resources
 * that differ only in their IRIs.
 * @returns The response with the IRI replaced.
 */
const withoutIri = (value: unknown, iri: string): unknown =>
  JSON.parse(JSON.stringify(value).replaceAll(iri, "<iri>"));

describe("Access to revisions across workspaces", () => {
  it("limits a private received poll to viewers who can read its activity revision", async () => {
    await withWriter(async ({ harness, auth, query }) => {
      const { db } = harness;
      const workspace = await seedWorkspace(db);
      const member = await seedViewer(db, { memberOf: workspace });
      const admin = await seedViewer(db, { admin: true });
      const resource = await ensureResource(
        db,
        `https://remote.example/creates/${uuidV7()}`,
      );
      const choice = { type: "Note", name: "Private choice" };
      const received = await appendResourceRevision(db, {
        resourceId: resource.id,
        resourceKind: "activity",
        expectedRevisionId: null,
        kind: "snapshot",
        capture: "received",
        document: {
          "@context": AS,
          id: resource.iri,
          type: "Create",
          actor: CAROL,
          to: [ACTOR_IRI],
          object: {
            type: "Question",
            oneOf: [choice],
            closed: false,
            to: [ACTOR_IRI],
          },
        },
        addressing: { to: [ACTOR_IRI] },
      });
      await receipt(db, received.id, workspace, "activity");

      const read = `query($resource: ID!, $revision: ID!) {
        direct: node(id: $revision) { ...pollRevision }
        resource: node(id: $resource) { ... on Resource {
          currentRevision { ...pollRevision }
          revision(sequence: 1) { ...pollRevision }
          revisions(first: 1) { edges { node { ...pollRevision } } }
        } }
      }
      fragment pollRevision on ResourceRevision {
        id
        root { relations(property: object) { node { poll {
          mode closed choices { node { document } }
        } } } }
      }`;
      const variables = {
        resource: globalId("Resource", resource.id),
        revision: revisionId(received.id),
      };
      for (const init of [undefined, auth]) {
        assert.deepEqual(await query(read, variables, init), {
          data: {
            direct: null,
            resource: {
              currentRevision: null,
              revision: null,
              revisions: { edges: [] },
            },
          },
        });
      }
      const revision = {
        id: variables.revision,
        root: {
          relations: [
            {
              node: {
                poll: {
                  mode: "exclusive",
                  closed: false,
                  choices: [{ node: { document: choice } }],
                },
              },
            },
          ],
        },
      };
      for (const init of [member.auth, admin.auth]) {
        assert.deepEqual(await query(read, variables, init), {
          data: {
            direct: revision,
            resource: {
              currentRevision: revision,
              revision,
              revisions: { edges: [{ node: revision }] },
            },
          },
        });
      }
    });
  });

  // Workspace A is the writer's local instance; only workspace B received a
  // private Note from elsewhere.
  const privateNote = async (db: Database) => {
    const workspaceB = await seedWorkspace(db);
    const iri = `https://remote.example/notes/${uuidV7()}`;
    const received = await receive(
      db,
      iri,
      [`${CAROL}/followers`],
      "only workspace B received this",
    );
    await receipt(db, received.revisionId, workspaceB);
    const stored = await head(db, received.resourceId);
    return {
      workspaceB,
      ...received,
      embedded: withoutContext(stored.document as JsonObject),
    };
  };

  it("hides a revision only B received from A, but no local document embedding it", async () => {
    await withWriter(async ({ harness, auth, query }) => {
      const { db } = harness;
      const note = await privateNote(db);
      const memberB = await seedViewer(db, { memberOf: note.workspaceB });
      const outsider = await seedViewer(db);
      const admin = await seedViewer(db, { admin: true });
      const sourced = await embed(db, "Like", note.embedded, {
        revisionId: note.revisionId,
        relation: "snapshot",
      });
      const pasted = await embed(db, "Like", note.embedded);
      const read = `query($note: ID!, $revision: ID!, $sourced: ID!, $pasted: ID!) {
        note: node(id: $note) { ... on Resource {
          currentRevision { id }
          revision(sequence: 1) { id }
          revisions { edges { node { id } } pageInfo { hasNextPage } }
        } }
        revision: node(id: $revision) { ... on ResourceRevision { sequence } }
        revisions: nodes(ids: [$revision]) { id }
        sourced: node(id: $sourced) { ...embedding }
        pasted: node(id: $pasted) { ...embedding }
      }
      fragment embedding on Resource { currentRevision {
        document
        root { relations(property: object) { node {
          document
          source { relation status revision { id } }
        } } }
      } }`;
      const own = revisionId(note.revisionId);
      const variables = {
        note: globalId("Resource", note.resourceId),
        revision: own,
        sourced: globalId("Resource", sourced.resourceId),
        pasted: globalId("Resource", pasted.resourceId),
      };
      const copy = async (resourceId: Uuid, source: unknown) => ({
        currentRevision: {
          document: (await head(db, resourceId)).document,
          root: {
            relations: [{ node: { document: note.embedded, source } }],
          },
        },
      });
      const closed = {
        data: {
          note: {
            currentRevision: null,
            revision: null,
            revisions: { edges: [], pageInfo: { hasNextPage: false } },
          },
          revision: null,
          revisions: [null],
          sourced: await copy(sourced.resourceId, null),
          pasted: await copy(pasted.resourceId, null),
        },
      };
      const open = {
        data: {
          note: {
            currentRevision: { id: own },
            revision: { id: own },
            revisions: {
              edges: [{ node: { id: own } }],
              pageInfo: { hasNextPage: false },
            },
          },
          revision: { sequence: 1 },
          revisions: [{ id: own }],
          sourced: await copy(sourced.resourceId, {
            relation: "snapshot",
            status: "current",
            revision: { id: own },
          }),
          pasted: await copy(pasted.resourceId, null),
        },
      };
      // Neither a member of A, nor of no workspace, nor anyone anonymous may
      // read the revision, even by its ID alone; the local documents that
      // embed it stay whole, and the one that recorded it as its source
      // reads as the pasted one, but for its IRI.
      for (const init of [undefined, auth, outsider.auth]) {
        const response = await harness.post({ query: read, variables }, init);
        const text = await response.text();
        assert.ok(!text.includes(own));
        const body = JSON.parse(text);
        assert.deepEqual(body, closed);
        assert.deepEqual(
          withoutIri(body.data.sourced, sourced.iri),
          withoutIri(body.data.pasted, pasted.iri),
        );
      }
      for (const init of [memberB.auth, admin.auth]) {
        assert.deepEqual(await query(read, variables, init), open);
      }
    });
  });

  it("refuses a member of A to embed a revision only B received as a source", async () => {
    await withWriter(async ({ harness, env, account, save }) => {
      const { db } = harness;
      const note = await privateNote(db);
      const memberB = await seedViewer(db, { memberOf: note.workspaceB });
      const admin = await seedViewer(db, { admin: true });
      const like = (revision: Uuid): LocalWriteRequest => ({
        operation: "create",
        actorId: localActorId,
        document: {
          "@context": AS,
          type: "Like",
          object: note.embedded,
          to: [PUBLIC_IRI],
        },
        resources: ACTIVITY,
        sources: [{ path: ["object"], revisionId: revision }],
      });
      const access = readerOf(db, account);
      const refused = await previewLocalWrite(
        env,
        PRINCIPAL,
        like(note.revisionId),
        access,
      );
      assert.ok(!refused.ok);
      assert.equal(refused.error.type, "source_unavailable");
      assert.deepEqual(
        refused.error.diagnostics.map(({ path }) => path),
        [["object"]],
      );
      // It fails as a revision that does not exist does.
      assert.deepEqual(
        await previewLocalWrite(env, PRINCIPAL, like(uuidV7()), access),
        refused,
      );
      // Pasting it without a source is not refused.
      await save(
        { type: "Like", object: note.embedded, to: [PUBLIC_IRI] },
        ACTIVITY,
      );
      // Members of B and administrators may read it, so may declare it.
      assert.deepEqual(
        await unreadableRevisions({ db, account }, [note.revisionId]),
        new Set([note.revisionId]),
      );
      for (const viewer of [memberB, admin]) {
        assert.deepEqual(
          await unreadableRevisions({ db, account: viewer.account }, [
            note.revisionId,
          ]),
          new Set(),
        );
      }
    });
  });
});

describe("Access to revisions by their own evidence", () => {
  it("opens no earlier private revision by a later public one, nor tells of it by paging", async () => {
    await withWriter(async ({ auth, harness, query, save }) => {
      const { db } = harness;
      const workspaceB = await seedWorkspace(db);
      const memberB = await seedViewer(db, { memberOf: workspaceB });
      const iri = `https://remote.example/notes/${uuidV7()}`;
      await receive(db, iri, [PUBLIC_IRI], "public at first");
      const hidden = await receive(db, iri, [CAROL], "private");
      await receipt(db, hidden.revisionId, workspaceB);
      await receive(db, iri, [PUBLIC_IRI], "public again");
      const [like] = await save(
        { type: "Like", object: iri, to: [PUBLIC_IRI] },
        ACTIVITY,
      );
      assert.ok(like != null);
      const reference = `query($like: ID!, $revision: ID!) {
        direct: node(id: $revision) { ... on ResourceRevision { document } }
        like: node(id: $like) { ... on Resource {
          currentRevision { root { relations(property: object) {
            iri
            resource {
              currentRevision { sequence }
              revision(sequence: 2) { document }
            }
          } } }
        } }
      }`;
      const variables = {
        like: globalId("Resource", like.id),
        revision: revisionId(hidden.revisionId),
      };
      const following = (old: { document: unknown } | null) => ({
        currentRevision: {
          root: {
            relations: [
              {
                iri,
                resource: { currentRevision: { sequence: 3 }, revision: old },
              },
            ],
          },
        },
      });
      for (const viewer of [undefined, auth]) {
        assert.deepEqual(await query(reference, variables, viewer), {
          data: { direct: null, like: following(null) },
        });
      }
      const privateRead = await query(reference, variables, memberB.auth);
      assert.equal(privateRead.errors, undefined);
      assert.equal(privateRead.data?.direct.document.content, "private");
      assert.deepEqual(
        privateRead.data?.like,
        following(privateRead.data?.direct),
      );

      const read = `query($id: ID!, $first: Int, $after: String) {
        node(id: $id) { ... on Resource {
          currentRevision { sequence }
          revision(sequence: 2) { sequence }
          revisions(first: $first, after: $after) {
            edges { cursor node { sequence } }
            pageInfo { hasNextPage }
          }
        } }
      }`;
      const id = globalId("Resource", hidden.resourceId);
      const page = async (
        init: RequestInit | undefined,
        first: number,
        after?: string,
      ) => {
        const body = await query(read, { id, first, after }, init);
        assert.equal(body.errors, undefined);
        assert.ok(body.data != null);
        const { currentRevision, revision, revisions } = body.data.node;
        return {
          currentRevision,
          revision,
          sequences: revisions.edges.map(
            ({ node }: { node: { sequence: number } }) => node.sequence,
          ),
          cursor: revisions.edges.at(-1)?.cursor as string | undefined,
          hasNextPage: revisions.pageInfo.hasNextPage,
        };
      };
      const both = await page(undefined, 2);
      assert.deepEqual(
        { ...both, cursor: undefined },
        {
          currentRevision: { sequence: 3 },
          revision: null,
          sequences: [3, 1],
          cursor: undefined,
          hasNextPage: false,
        },
      );
      // Pages of one revision skip the private one as if it did not exist.
      const first = await page(undefined, 1);
      assert.deepEqual([first.sequences, first.hasNextPage], [[3], true]);
      const second = await page(undefined, 1, first.cursor);
      assert.deepEqual([second.sequences, second.hasNextPage], [[1], false]);
      const forB = await page(memberB.auth, 2);
      assert.deepEqual(
        [forB.revision, forB.sequences, forB.hasNextPage],
        [{ sequence: 2 }, [3, 2], true],
      );
    });
  });

  it("keeps an earlier public revision readable after a private one", async () => {
    await withWriter(async ({ harness, query }) => {
      const { db } = harness;
      const iri = `https://remote.example/notes/${uuidV7()}`;
      const first = await receive(db, iri, [PUBLIC_IRI], "public");
      await receive(db, iri, ["https://remote.example/users/carol"], "private");
      const stored = (await db.query.resourceRevisions.findFirst({
        where: { id: first.revisionId },
      }))!;
      const like = await embed(
        db,
        "Like",
        withoutContext(stored.document as JsonObject),
        { revisionId: first.revisionId, relation: "snapshot" },
      );
      const read = `query($id: ID!, $like: ID!) {
        node(id: $id) { ... on Resource {
          currentRevision { id }
          revisions { edges { node { sequence document } } }
        } }
        like: node(id: $like) { ... on Resource { currentRevision { root {
          relations(property: object) { node { source {
            relation status revision { sequence }
          } } }
        } } } }
      }`;
      const variables = {
        id: globalId("Resource", first.resourceId),
        like: globalId("Resource", like.resourceId),
      };
      const sourceOf = (status: string | null) => ({
        currentRevision: {
          root: {
            relations: [
              {
                node: {
                  source: {
                    relation: "snapshot",
                    status,
                    revision: { sequence: 1 },
                  },
                },
              },
            ],
          },
        },
      });
      const response = await harness.post({ query: read, variables });
      const text = await response.text();
      assert.ok(!text.includes('"private"'));
      assert.deepEqual(JSON.parse(text), {
        data: {
          node: {
            currentRevision: null,
            revisions: {
              edges: [{ node: { sequence: 1, document: stored.document } }],
            },
          },
          // Whether a later revision exists is not told without reading it.
          like: sourceOf(null),
        },
      });
      const admin = await seedViewer(db, { admin: true });
      const body = await query(read, variables, admin.auth);
      assert.equal(body.data?.node.revisions.edges.length, 2);
      assert.deepEqual(body.data?.like, sourceOf("superseded"));
    });
  });
});

describe("Resource nodes read through their revisions", () => {
  // The rule for a remote resource with a legacy typed row follows its
  // current state, which no delivery to the viewer's workspace opens here;
  // only a receipt opens its revision.
  it("finds a resource by a revision the viewer may read, but not its typed details", async () => {
    await withWriter(async ({ harness, query }) => {
      const { db } = harness;
      await seedRemoteActor(db);
      const workspaceB = await seedWorkspace(db);
      const memberB = await seedViewer(db, { memberOf: workspaceB });
      const outsider = await seedViewer(db);
      const remoteId = uuidV7();
      const iri = `https://remote.example.com/notes/${remoteId}`;
      const document = { type: "Note", content: "private" };
      await seedObjects(db, {
        id: remoteId,
        actorId: remoteActorId,
        type: "Note",
        iri,
        contentHtml: "private",
        document,
        addressing: { to: [CAROL] },
      });
      const revision = await db.transaction((tx) =>
        captureLegacyResourceRevision(tx, remoteId),
      );
      await receipt(db, revision, workspaceB);
      const like = await embed(db, "Like", { ...document, id: iri });
      const read = `query($id: ID!, $typed: ID!, $like: ID!) {
        node(id: $id) { ... on Resource {
          iri
          detail { __typename }
          revisions { edges { node { sequence document } } }
        } }
        typed: node(id: $typed) { ... on Object { uuid } }
        nodes(ids: [$id, $typed]) { id }
        like: node(id: $like) { ... on Resource { currentRevision { root {
          relations(property: object) { resource { iri } }
        } } } }
      }`;
      const variables = {
        id: globalId("Resource", remoteId),
        typed: globalId("Object", remoteId),
        like: globalId("Resource", like.resourceId),
      };
      const relations = (resource: unknown) => ({
        currentRevision: { root: { relations: [{ resource }] } },
      });
      assert.deepEqual(await query(read, variables, memberB.auth), {
        data: {
          node: {
            iri,
            // The typed details follow the rule of the current state.
            detail: null,
            revisions: { edges: [{ node: { sequence: 1, document } }] },
          },
          typed: null,
          nodes: [{ id: variables.id }, null],
          like: relations({ iri }),
        },
      });
      // Without a revision to read, nothing tells of the resource.
      for (const init of [undefined, outsider.auth]) {
        assert.deepEqual(await query(read, variables, init), {
          data: {
            node: null,
            typed: null,
            nodes: [null, null],
            like: relations(null),
          },
        });
      }
    });
  });
});

describe("DocumentNode.source", () => {
  const source = `query($id: ID!) { node(id: $id) { ... on Resource {
    currentRevision { root { source { relation } relations(property: object) {
      node { source { relation status revision { id sequence } } }
    } } }
  } } }`;

  const read = async (
    query: Writer["query"],
    resourceId: Uuid,
  ): Promise<unknown> => {
    const body = await query(source, { id: globalId("Resource", resourceId) });
    assert.equal(body.errors, undefined);
    const root = body.data?.node.currentRevision.root;
    // The root is no embedded document.
    assert.equal(root.source, null);
    return root.relations[0].node.source;
  };

  it("follows a saved Create and the Update of its edited Note to the deletion", async () => {
    await withWriter(async ({ harness, save, change, query }) => {
      const [note, create] = await save(
        {
          type: "Create",
          to: [PUBLIC_IRI],
          object: { type: "Note", content: "A", to: [PUBLIC_IRI] },
        },
        [
          { path: [], kind: "activity" },
          { path: ["object"], kind: "object", representation: "embedded" },
        ],
      );
      assert.ok(note != null && create != null);
      const first = await head(harness.db, note.id);
      const [, update] = await change(
        edit(note.id, first.id, {
          ...(first.document as JsonObject),
          content: "B",
        }),
      );
      assert.ok(update != null);
      const second = await head(harness.db, note.id);
      const of = (revision: Uuid, sequence: number, status: string) => ({
        relation: "snapshot",
        status,
        revision: { id: revisionId(revision), sequence },
      });
      assert.deepEqual(
        await read(query, create.id),
        of(first.id, 1, "superseded"),
      );
      assert.deepEqual(
        await read(query, update.id),
        of(second.id, 2, "current"),
      );
      await change({
        operation: "delete",
        actorId: localActorId,
        objectId: note.id,
        expectedRevisionId: second.id,
      });
      assert.deepEqual(
        await read(query, create.id),
        of(first.id, 1, "deleted"),
      );
      assert.deepEqual(
        await read(query, update.id),
        of(second.id, 2, "deleted"),
      );
    });
  });

  it("knows the source of a loaded document only when it is declared", async () => {
    await withWriter(async ({ harness, save, query }) => {
      const [note] = await save({
        type: "Note",
        content: "A",
        to: [PUBLIC_IRI],
      });
      assert.ok(note != null);
      const loaded = await head(harness.db, note.id);
      const object = withoutContext(loaded.document as JsonObject);
      const sources = [{ path: ["object"], revisionId: loaded.id }];
      const like = (embedded: JsonObject) => ({
        type: "Like",
        object: embedded,
        to: [PUBLIC_IRI],
      });
      const [kept] = await save(like(object), ACTIVITY, sources);
      const [derived] = await save(
        like({ ...object, content: "changed" }),
        ACTIVITY,
        sources,
      );
      // A pasted copy has an unknown source, even when it keeps the
      // current revision.
      const [pasted] = await save(like(object), ACTIVITY);
      assert.ok(kept != null && derived != null && pasted != null);
      const of = (relation: string) => ({
        relation,
        status: "current",
        revision: { id: revisionId(loaded.id), sequence: 1 },
      });
      assert.deepEqual(await read(query, kept.id), of("snapshot"));
      assert.deepEqual(await read(query, derived.id), of("derived"));
      assert.equal(await read(query, pasted.id), null);
    });
  });

  it("tells snapshots and derived documents and where their sources stand", async () => {
    await withWriter(async ({ harness, query }) => {
      const { db } = harness;
      const note = await ensureResource(db, `${ACTOR_IRI}/notes/${uuidV7()}`);
      const document = { id: note.iri, type: "Note", content: "1" };
      const first = await appendResourceRevision(db, {
        resourceId: note.id,
        resourceKind: "object",
        expectedRevisionId: null,
        kind: "snapshot",
        capture: "local",
        document: { "@context": AS, ...document },
      });
      const create = await embed(db, "Create", document, {
        revisionId: first.id,
        relation: "snapshot",
      });
      const announce = await embed(
        db,
        "Announce",
        { ...document, content: "changed" },
        { revisionId: first.id, relation: "derived" },
      );
      const pasted = await embed(db, "Like", document);
      const expected = (relation: string, status: string) => ({
        relation,
        status,
        revision: { id: revisionId(first.id), sequence: 1 },
      });
      assert.deepEqual(
        await read(query, create.resourceId),
        expected("snapshot", "current"),
      );
      assert.deepEqual(
        await read(query, announce.resourceId),
        expected("derived", "current"),
      );
      // A document embedded without a recorded source has an unknown one.
      assert.equal(await read(query, pasted.resourceId), null);
      const second = await appendResourceRevision(db, {
        resourceId: note.id,
        resourceKind: "object",
        expectedRevisionId: first.id,
        kind: "snapshot",
        capture: "local",
        document: { "@context": AS, ...document, content: "2" },
      });
      assert.deepEqual(
        await read(query, create.resourceId),
        expected("snapshot", "superseded"),
      );
      await appendResourceRevision(db, {
        resourceId: note.id,
        resourceKind: "object",
        expectedRevisionId: second.id,
        kind: "whiteout",
        deleted: Temporal.Now.instant(),
        formerTypes: ["Note"],
      });
      assert.deepEqual(
        await read(query, create.resourceId),
        expected("snapshot", "deleted"),
      );
    });
  });
});
