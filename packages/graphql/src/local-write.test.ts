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

import { createYogaServer } from "@drfed/graphql";
import type { UserContext } from "@drfed/graphql/builder";
import { schema as graphqlSchema } from "@drfed/graphql/schema";
import { type Database, schema } from "@drfed/models";
import { PUBLIC_IRI, ensureResource } from "@drfed/models/resource";
import {
  appendResourceRevision,
  loadCurrentResourceRevision,
} from "@drfed/models/resource-revision";
import { type Uuid, uuidV7 } from "@drfed/models/uuid";
import { describe, it } from "@logtape/testing-node/autoload";
import { and, eq } from "drizzle-orm";
import { graphql } from "graphql";

import { type TestHarness, withTestHarness } from "./harness.test.ts";
import {
  accountId,
  created,
  expires,
  globalId,
  localActorId,
  remoteActorId,
  seedAuthenticatedLocalInstance,
  seedLocalActor,
  seedRemoteActor,
  sessionId,
} from "./seed.test.ts";

const AS = "https://www.w3.org/ns/activitystreams";
const ACTOR_IRI = `https://test-instance.drfed.org/users/${localActorId}`;
const ACTOR_ID = globalId("Actor", localActorId);
const LIKED = "https://remote.example/notes/1";
const FOLLOWERS = "https://remote.example/users/carol/followers";
const ENDPOINT = "https://drfed.test/graphql";
const WORKSPACE_HOST = "workspace-b.drfed.org";

const PREVIEW = `mutation($input: LocalCreateInput!) {
  previewLocalCreate(input: $input) {
    resultType: __typename
    ... on LocalCreatePreview {
      token
      resources {
        path kind generated uuid iri document
        root { type addressing { property iri } relations { property iri } }
      }
      changes {
        changeType: __typename reason path
        ... on DocumentAddition { after }
        ... on DocumentReplacement { before after }
        ... on DocumentRemoval { before }
      }
      diagnostics { reason path severity }
    }
    ... on LocalWriteFailure { code message diagnostics { reason path } }
  }
}`;

const COMMIT = `mutation($input: LocalCreateInput!, $token: String!) {
  commitLocalCreate(input: $input, previewToken: $token) {
    resultType: __typename
    ... on LocalCreateCommit {
      resources {
        path kind iri
        resource { id iri }
        revision { id document root { extensions { key value } } }
      }
    }
    ... on LocalWriteFailure { code message diagnostics { reason path } }
  }
}`;

const REVISION = `query($id: ID!) {
  node(id: $id) {
    ... on ResourceRevision {
      document
      root { type extensions { key value } }
    }
  }
}`;

const SOURCE = `query($id: ID!) {
  node(id: $id) {
    ... on ResourceRevision {
      root {
        relations {
          property
          node { source { relation revision { id } } }
        }
      }
    }
  }
}`;

const NOTE = {
  "@context": AS,
  type: "Note",
  content: "<p>Hello</p>",
  to: [PUBLIC_IRI],
  bcc: ["https://remote.example/users/blind"],
};

type Input = Record<string, unknown>;
type Body = { data?: Record<string, any>; errors?: unknown[] };

const TABLES = [
  schema.resources,
  schema.resourceRevisions,
  schema.addressing,
  schema.collectionItems,
  schema.activityDeliveries,
] as const;

async function counts(db: Database): Promise<number[]> {
  const result: number[] = [];
  for (const table of TABLES) result.push(await db.$count(table));
  return result;
}

function input(
  document: Input,
  resources: readonly Input[] = [{ path: [], kind: "object" }],
  extra: Input = {},
): Input {
  return { actorId: ACTOR_ID, document, resources, ...extra };
}

interface Client {
  preview(input: Input): Promise<Record<string, any>>;
  commit(input: Input, token: string): Promise<Record<string, any>>;
  query(query: string, variables: Input): Promise<Body>;
}

async function client(
  harness: TestHarness,
  init?: RequestInit,
): Promise<Client> {
  const auth = init ?? (await seedAuthenticatedLocalInstance(harness.db));
  const query = async (text: string, variables: Input): Promise<Body> =>
    (await (
      await harness.post({ query: text, variables }, auth)
    ).json()) as Body;
  const data = async (text: string, variables: Input, field: string) => {
    const body = await query(text, variables);
    assert.equal(body.errors, undefined, JSON.stringify(body.errors));
    return body.data![field] as Record<string, any>;
  };
  return {
    preview: (value) => data(PREVIEW, { input: value }, "previewLocalCreate"),
    commit: (value, token) =>
      data(COMMIT, { input: value, token }, "commitLocalCreate"),
    query,
  };
}

/**
 * Opens a second local instance, apart from the writer's.
 * @returns Its instance ID.
 */
async function seedWorkspace(db: Database): Promise<Uuid> {
  const id = uuidV7();
  await db
    .insert(schema.localInstances)
    .values({ id, slug: "workspace-b", expires });
  await db
    .insert(schema.instances)
    .values({ id, localId: id, created, host: WORKSPACE_HOST });
  return id;
}

/**
 * Stores a Note from elsewhere, addressed to followers, that only the given
 * local instance received, so that only its members may read the revision.
 * @returns The revision's ID and its document as another document embeds it.
 */
async function receivePrivateNote(
  db: Database,
  instanceId: Uuid,
): Promise<{ revisionId: Uuid; embedded: Input }> {
  const iri = `https://remote.example/notes/${uuidV7()}`;
  const resource = await ensureResource(db, iri);
  const revision = await appendResourceRevision(db, {
    resourceId: resource.id,
    resourceKind: "object",
    expectedRevisionId: null,
    kind: "snapshot",
    capture: "received",
    document: {
      "@context": AS,
      id: iri,
      type: "Note",
      content: "only workspace B received this",
      to: [FOLLOWERS],
    },
    addressing: { to: [FOLLOWERS] },
  });
  const deliveryId = uuidV7();
  const arrival = Temporal.Now.instant();
  await db.insert(schema.activityDeliveries).values({
    id: deliveryId,
    instanceId,
    direction: "inbound",
    status: "received",
    verificationResult: "verified",
    inboxUrl: `https://${WORKSPACE_HOST}/inbox`,
    body: Buffer.from(""),
    created: arrival,
    completed: arrival.add({ seconds: 1 }),
  });
  await db
    .insert(schema.revisionReceipts)
    .values({ deliveryId, revisionId: revision.id, role: "object" });
  const stored = await loadCurrentResourceRevision(db, resource.id);
  assert.ok(stored != null);
  const { "@context": _, ...embedded } = stored.document as Input;
  return { revisionId: revision.id, embedded };
}

async function save(api: Client, value: Input): Promise<Record<string, any>> {
  const preview = await api.preview(value);
  assert.equal(preview.resultType, "LocalCreatePreview", preview.message);
  const commit = await api.commit(value, preview.token);
  assert.equal(commit.resultType, "LocalCreateCommit", commit.message);
  return { preview, commit };
}

describe("Mutation.previewLocalCreate and commitLocalCreate", () => {
  it("saves a Note alone exactly as previewed, without an outbox item or delivery", async () => {
    await withTestHarness(async (harness) => {
      const api = await client(harness);
      await seedLocalActor(harness.db);
      const value = input(NOTE);
      const before = await counts(harness.db);
      const preview = await api.preview(value);
      assert.equal(preview.resultType, "LocalCreatePreview");
      // A preview writes nothing.
      assert.deepEqual(await counts(harness.db), before);
      const [prepared] = preview.resources;
      assert.equal(preview.resources.length, 1);
      assert.deepEqual(prepared.path, []);
      assert.equal(prepared.kind, "object");
      assert.equal(prepared.generated, false);
      assert.equal(prepared.document.id, prepared.iri);
      assert.equal(prepared.document.attributedTo, ACTOR_IRI);
      assert.deepEqual(prepared.document.bcc, NOTE.bcc);
      assert.deepEqual(
        prepared.root.addressing.map(({ property, iri }: Input) => [
          property,
          iri,
        ]),
        [
          ["to", PUBLIC_IRI],
          ["bcc", "https://remote.example/users/blind"],
        ],
      );
      const added = new Map<string, unknown>(
        preview.changes
          .filter(({ changeType }: Input) => changeType === "DocumentAddition")
          .map(({ path, after }: Input) => [JSON.stringify(path), after]),
      );
      assert.equal(added.get('["id"]'), prepared.iri);
      assert.equal(added.get('["published"]'), prepared.document.published);

      const commit = await api.commit(value, preview.token);
      assert.equal(commit.resultType, "LocalCreateCommit");
      const [saved] = commit.resources;
      assert.equal(saved.iri, prepared.iri);
      assert.equal(saved.resource.iri, prepared.iri);
      assert.equal(
        saved.resource.id,
        globalId("Resource", prepared.uuid as string),
      );
      assert.deepEqual(saved.revision.document, prepared.document);
      // The Note, and the blind recipient registered as a reference.
      assert.deepEqual(await counts(harness.db), [
        before[0]! + 2,
        before[1]! + 1,
        before[2]! + 2,
        before[3],
        before[4],
      ]);
    });
  });

  it("saves a standalone Like", async () => {
    await withTestHarness(async (harness) => {
      const api = await client(harness);
      await seedLocalActor(harness.db);
      const { preview, commit } = await save(
        api,
        input({ "@context": AS, type: "Like", object: LIKED }, [
          { path: [], kind: "activity" },
        ]),
      );
      const [prepared] = preview.resources;
      assert.equal(prepared.kind, "activity");
      assert.equal(prepared.document.actor, ACTOR_IRI);
      assert.deepEqual(
        prepared.root.relations.map(({ property, iri }: Input) => [
          property,
          iri,
        ]),
        [
          ["actor", ACTOR_IRI],
          ["object", LIKED],
        ],
      );
      assert.equal(commit.resources[0].kind, "activity");
      assert.equal(await harness.db.$count(schema.collectionItems), 0);
      assert.equal(await harness.db.$count(schema.activityDeliveries), 0);
    });
  });

  it("saves a Create with a new nested object, children first", async () => {
    await withTestHarness(async (harness) => {
      const api = await client(harness);
      await seedLocalActor(harness.db);
      const { preview, commit } = await save(
        api,
        input(
          {
            "@context": AS,
            type: "Create",
            object: { type: "Note", content: "Hello" },
          },
          [
            { path: [], kind: "activity" },
            { path: ["object"], kind: "object", representation: "embedded" },
          ],
        ),
      );
      assert.deepEqual(
        preview.resources.map(({ path, kind }: Input) => [path, kind]),
        [
          [["object"], "object"],
          [[], "activity"],
        ],
      );
      const [note, create] = commit.resources;
      assert.equal(create.revision.document.object.id, note.iri);
      assert.equal(await harness.db.$count(schema.collectionItems), 0);
      assert.equal(await harness.db.$count(schema.activityDeliveries), 0);
    });
  });

  it("saves extension values and reads them back through revisions", async () => {
    await withTestHarness(async (harness) => {
      const api = await client(harness);
      await seedLocalActor(harness.db);
      const document = {
        "@context": [AS, { mood: "https://example.com/ns#mood" }],
        type: "Note",
        content: "x",
        mood: { feeling: "happy", level: 3 },
      };
      const { preview, commit } = await save(api, input(document));
      assert.ok(
        preview.diagnostics.some(
          ({ reason, severity }: Input) =>
            reason === "extension_property_unchecked" && severity === "warning",
        ),
      );
      const body = await api.query(REVISION, {
        id: commit.resources[0].revision.id,
      });
      assert.deepEqual(body.data?.node.document.mood, document.mood);
      assert.deepEqual(body.data?.node.root.extensions, [
        { key: "mood", value: document.mood },
      ]);
    });
  });

  it("tells unsupported forms, server-owned conflicts, remote identities, and unavailable sources apart", async () => {
    await withTestHarness(async (harness) => {
      const api = await client(harness);
      await seedLocalActor(harness.db);
      const failures = [
        [
          input({
            "@context": [
              AS,
              { recipients: { "@id": "as:to", "@type": "@id" } },
            ],
            type: "Note",
            content: "x",
            to: ["https://remote.example/a"],
            recipients: [PUBLIC_IRI],
          }),
          "invalid_document",
          [["unsupported_value_form", ["to"]]],
        ],
        [
          input({ ...NOTE, attributedTo: "https://remote.example/users/bob" }),
          "invalid_document",
          [["server_owned_field_conflict", ["attributedTo"]]],
        ],
        // A Create may not carry a Note attributed to someone else that DrFed
        // does not know (ADR 0002).
        [
          input(
            {
              "@context": AS,
              type: "Create",
              object: {
                type: "Note",
                attributedTo: "https://remote.example/users/bob",
                content: "forged",
              },
            },
            [{ path: [], kind: "activity" }],
          ),
          "invalid_document",
          [["unauthorized_remote_identity", ["object", "attributedTo"]]],
        ],
        [
          input(
            {
              "@context": AS,
              type: "Like",
              object: { type: "Note", id: LIKED, content: "x" },
            },
            [{ path: [], kind: "activity" }],
            {
              sources: [
                {
                  path: ["object"],
                  revisionId: globalId("ResourceRevision", uuidV7()),
                },
              ],
            },
          ),
          "source_unavailable",
          [["source_unavailable", ["object"]]],
        ],
      ] as const;
      for (const [value, code, diagnostics] of failures) {
        const outcome = await api.preview(value);
        assert.equal(outcome.resultType, "LocalWriteFailure");
        assert.equal(outcome.code, code);
        assert.deepEqual(
          outcome.diagnostics
            .filter(({ reason }: Input) => reason === diagnostics[0][0])
            .map(({ reason, path }: Input) => [reason, path]),
          diagnostics,
        );
      }
    });
  });

  it("refuses a changed input, a stale token, and a revoked membership, saving nothing", async () => {
    await withTestHarness(async (harness) => {
      const api = await client(harness);
      await seedLocalActor(harness.db);
      const value = input(
        {
          "@context": AS,
          type: "Create",
          object: { type: "Note", content: "Hello" },
        },
        [
          { path: [], kind: "activity" },
          { path: ["object"], kind: "object", representation: "reference" },
        ],
      );
      const preview = await api.preview(value);
      const before = await counts(harness.db);
      const changed = {
        ...value,
        document: { ...(value.document as Input), summary: "changed" },
      };
      for (const [attempt, token] of [
        [changed, preview.token],
        [value, `${preview.token}x`],
      ] as const) {
        const outcome = await api.commit(attempt, token);
        assert.equal(outcome.code, "stale_preview");
      }
      await harness.db.delete(schema.instanceMembers);
      const revoked = await api.commit(value, preview.token);
      assert.equal(revoked.code, "not_instance_member");
      // Neither the activity nor its nested object was saved.
      assert.deepEqual(await counts(harness.db), before);
    });
  });

  it("names why the actor cannot be written as", async () => {
    await withTestHarness(async (harness) => {
      const api = await client(harness);
      await seedLocalActor(harness.db);
      await seedRemoteActor(harness.db);
      for (const [actorId, code] of [
        [globalId("Actor", uuidV7()), "actor_not_found"],
        [globalId("Actor", remoteActorId), "actor_not_local"],
      ] as const) {
        const outcome = await api.preview(input(NOTE, undefined, { actorId }));
        assert.equal(outcome.code, code);
      }
    });
  });

  it("refuses malformed Relay IDs and IDs of other types", async () => {
    await withTestHarness(async (harness) => {
      const api = await client(harness);
      await seedLocalActor(harness.db);
      const cases = [
        [{ actorId: "not a global ID" }, "actorId"],
        [{ actorId: globalId("Resource", localActorId) }, "actorId"],
        [
          {
            sources: [
              { path: ["object"], revisionId: globalId("Resource", uuidV7()) },
            ],
          },
          "sources[0].revisionId",
        ],
      ] as const;
      for (const [extra, field] of cases) {
        const outcome = await api.preview(input(NOTE, undefined, extra));
        assert.equal(outcome.code, "invalid_request");
        assert.ok((outcome.message as string).startsWith(field));
      }
    });
  });

  it("checks existing source revisions on preview and again on commit", async () => {
    await withTestHarness(async (harness) => {
      const { db } = harness;
      const api = await client(harness);
      await seedLocalActor(db);
      const workspace = await seedWorkspace(db);
      const note = await receivePrivateNote(db, workspace);
      const value = input(
        {
          "@context": AS,
          type: "Like",
          object: note.embedded,
          to: [PUBLIC_IRI],
        },
        [{ path: [], kind: "activity" }],
        {
          sources: [
            {
              path: ["object"],
              revisionId: globalId("ResourceRevision", note.revisionId),
            },
          ],
        },
      );
      // The revision exists, but only members of workspace B may read it.
      const refused = await api.preview(value);
      assert.equal(refused.code, "source_unavailable");
      assert.deepEqual(
        refused.diagnostics.map(({ path }: Input) => path),
        [["object"]],
      );
      await db.insert(schema.instanceMembers).values({
        accountId,
        instanceId: workspace,
        accepted: created,
        created,
      });
      const preview = await api.preview(value);
      assert.equal(preview.resultType, "LocalCreatePreview", preview.message);
      // The membership that let the preview read it is gone by the commit.
      await db
        .delete(schema.instanceMembers)
        .where(
          and(
            eq(schema.instanceMembers.accountId, accountId),
            eq(schema.instanceMembers.instanceId, workspace),
          ),
        );
      const before = await counts(db);
      const commit = await api.commit(value, preview.token);
      assert.equal(commit.code, "source_unavailable");
      assert.deepEqual(await counts(db), before);
    });
  });

  it("records a readable source revision on the saved revision", async () => {
    await withTestHarness(async (harness) => {
      const api = await client(harness);
      await seedLocalActor(harness.db);
      const { commit: saved } = await save(
        api,
        input({ "@context": AS, type: "Note", content: "x", to: [PUBLIC_IRI] }),
      );
      const { revision } = saved.resources[0];
      const { "@context": _, ...embedded } = revision.document;
      const { commit } = await save(
        api,
        input(
          { "@context": AS, type: "Like", object: embedded },
          [{ path: [], kind: "activity" }],
          { sources: [{ path: ["object"], revisionId: revision.id }] },
        ),
      );
      const body = await api.query(SOURCE, {
        id: commit.resources[0].revision.id,
      });
      assert.deepEqual(
        body.data?.node.root.relations
          .filter(({ property }: Input) => property === "object")
          .map(({ node }: Input) => (node as Input).source),
        [{ relation: "snapshot", revision: { id: revision.id } }],
      );
    });
  });

  it("refuses a token another server issued", async () => {
    await withTestHarness(async (harness) => {
      const auth = await seedAuthenticatedLocalInstance(harness.db);
      const api = await client(harness, auth);
      await seedLocalActor(harness.db);
      const value = input(NOTE);
      const preview = await api.preview(value);
      const other = createYogaServer(harness.db, harness.federation, {
        mailer: harness.mailer,
        rootOrigin: new URL("https://drfed.org"),
        loginOrigins: new Set(["https://drfed.test"]),
      });
      const headers = new Headers(auth.headers);
      headers.set("content-type", "application/json");
      const response = await other.fetch(ENDPOINT, {
        method: "POST",
        headers,
        body: JSON.stringify({
          query: COMMIT,
          variables: { input: value, token: preview.token },
        }),
      });
      const body = (await response.json()) as Body;
      assert.equal(body.data?.commitLocalCreate.code, "stale_preview");
      // The server that issued it still accepts it.
      const commit = await api.commit(value, preview.token);
      assert.equal(commit.resultType, "LocalCreateCommit", commit.message);
    });
  });

  it("shares one key among contexts built without one, apart from servers", async () => {
    await withTestHarness(async (harness) => {
      const auth = await seedAuthenticatedLocalInstance(harness.db);
      await seedLocalActor(harness.db);
      const account = await harness.db.query.accounts.findFirst({
        where: { id: accountId },
      });
      const session = await harness.db.query.sessions.findFirst({
        where: { id: sessionId },
      });
      assert.ok(account != null && session != null);
      // Each request gets a context of its own, built by hand without a key.
      const execute = async (source: string, variableValues: Input) => {
        const contextValue: UserContext = {
          request: new Request(ENDPOINT, { method: "POST" }),
          db: harness.db,
          mailer: harness.mailer,
          emailFrom: "noreply@drfed.org",
          loginOrigins: new Set(["https://drfed.test"]),
          rootOrigin: new URL("https://drfed.org"),
          federation: harness.federation,
          session,
          account,
        };
        const body = await graphql({
          schema: graphqlSchema,
          source,
          variableValues,
          contextValue,
        });
        assert.equal(body.errors, undefined, JSON.stringify(body.errors));
        return body.data as Record<string, any>;
      };
      const value = input(NOTE);
      const { previewLocalCreate: preview } = await execute(PREVIEW, {
        input: value,
      });
      assert.equal(preview.resultType, "LocalCreatePreview", preview.message);
      const { previewLocalCreate: unused } = await execute(PREVIEW, {
        input: value,
      });
      const { commitLocalCreate: commit } = await execute(COMMIT, {
        input: value,
        token: preview.token,
      });
      assert.equal(commit.resultType, "LocalCreateCommit", commit.message);
      // A server keeps a key of its own, so it accepts none of their tokens.
      const api = await client(harness, auth);
      const refused = await api.commit(value, unused.token);
      assert.equal(refused.code, "stale_preview");
    });
  });

  it("refuses to replay a nested Create, saving nothing more", async () => {
    await withTestHarness(async (harness) => {
      const api = await client(harness);
      await seedLocalActor(harness.db);
      const value = input(
        {
          "@context": AS,
          type: "Create",
          object: { type: "Note", content: "Hello" },
        },
        [
          { path: [], kind: "activity" },
          { path: ["object"], kind: "object", representation: "embedded" },
        ],
      );
      const { preview } = await save(api, value);
      const before = await counts(harness.db);
      const replay = await api.commit(value, preview.token);
      assert.equal(replay.code, "resource_conflict");
      assert.deepEqual(await counts(harness.db), before);
    });
  });

  it("requires authentication", async () => {
    await withTestHarness(async (harness) => {
      await seedLocalActor(harness.db);
      const api = await client(harness, {});
      const body = await api.query(PREVIEW, { input: input(NOTE) });
      assert.ok(body.errors != null && body.errors.length > 0);
      assert.equal(body.data?.previewLocalCreate ?? null, null);
    });
  });
});
