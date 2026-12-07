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

import assert from "node:assert/strict";

import { type Database, schema } from "@drfed/models";
// oxlint-disable no-underscore-dangle
import type { Uuid } from "@drfed/models/uuid";
import { describe, it } from "@logtape/testing-node/autoload";
import { DrizzleQueryError } from "drizzle-orm";

import { hashSecret } from "./auth/hash.ts";
import { withTestHarness } from "./harness.test.ts";

const accepted = Temporal.Instant.from("2026-06-24T00:00:00.000Z");
const created = Temporal.Instant.from("2026-06-24T00:00:00.000Z");
const expires = Temporal.Instant.from("2026-07-24T00:00:00.000Z");
const ok = 200;
const defaultMaxActors = 10;

const accountId = "00000000-0000-4000-8000-000000000001";
const memberId = "00000000-0000-4000-8000-000000000002";
const pendingMemberId = "00000000-0000-4000-8000-000000000003";
const instanceId = "00000000-0000-4000-8000-000000000101";
const localInstanceId = "00000000-0000-4000-8000-000000000103";
const otherInstanceId = "00000000-0000-4000-8000-000000000104";
const otherLocalInstanceId = "00000000-0000-4000-8000-000000000105";
const localInstanceNodeId = btoa(`LocalInstance:${localInstanceId}`);
const instanceNodeId = btoa(`Instance:${instanceId}`);
const duplicateRemoteInstanceId = "00000000-0000-4000-8000-000000000102";
const sessionId = "00000000-0000-4000-8000-000000000201";
const otherSessionId = "00000000-0000-4000-8000-000000000202";
const strangerId = "00000000-0000-4000-8000-000000000004";
const siteAdminId = "00000000-0000-4000-8000-000000000005";
const accessToken = "test-access-token";
const otherAccessToken = "other-access-token";

const remoteInstanceQuery = `
  query RemoteInstance($uuid: UUID!) {
    accountByUuid(uuid: $uuid) {
      instances {
        edges {
          node {
            uuid
            host
          }
        }
      }
    }
  }
`;

const remoteInstanceUrlQuery = `
  query RemoteInstanceUrl($uuid: UUID!) {
    accountByUuid(uuid: $uuid) {
      instances {
        edges {
          node {
            host
            url
          }
        }
      }
    }
  }
`;

const localInstanceQuery = `
  query LocalInstance($uuid: UUID!) {
    accountByUuid(uuid: $uuid) {
      instances {
        edges {
          node {
            host
            localInstance {
              uuid
              slug
              expires
              maxActors
            }
          }
        }
      }
    }
  }
`;

const localInstanceBySlugQuery = `
  query LocalInstanceBySlug($slug: String!) {
    localInstanceBySlug(slug: $slug) {
      uuid
      slug
      expires
      maxActors
      instance {
        uuid
        host
      }
    }
  }
`;

const localInstanceNodeQuery = `
  query LocalInstanceNode($id: ID!) {
    node(id: $id) {
      __typename
      ... on LocalInstance {
        uuid
        slug
      }
    }
  }
`;

const instanceNodeQuery = `
  query InstanceNode($id: ID!) {
    node(id: $id) {
      ... on Instance {
        host
        localInstance {
          slug
        }
      }
    }
  }
`;

const localInstanceNodesQuery = `
  query LocalInstanceNodes($ids: [ID!]!) {
    nodes(ids: $ids) {
      __typename
    }
  }
`;

const localInstanceTypenameQuery = `
  query LocalInstanceTypename($id: ID!) {
    node(id: $id) {
      __typename
    }
  }
`;

const instanceMembersQuery = `
  query InstanceMembers($uuid: UUID!) {
    accountByUuid(uuid: $uuid) {
      instances {
        edges {
          node {
            members {
              totalCount
              edges {
                created
                accepted
                admin
                node {
                  uuid
                  email
                  name
                }
              }
            }
          }
        }
      }
    }
  }
`;

const instanceMembersResponse = {
  data: {
    accountByUuid: {
      instances: {
        edges: [
          {
            node: {
              members: {
                totalCount: 2,
                edges: [
                  {
                    created: created.toString(),
                    accepted: accepted.toString(),
                    admin: false,
                    node: {
                      uuid: memberId,
                      email: null,
                      name: "Member",
                    },
                  },
                  {
                    created: created.toString(),
                    accepted: accepted.toString(),
                    admin: true,
                    node: {
                      uuid: accountId,
                      email: "owner@example.com",
                      name: "Owner",
                    },
                  },
                ],
              },
            },
          },
        ],
      },
    },
  },
};

describe("Instance.members", () => {
  it("returns the instance's accepted members", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedInstanceMembers(db);
      const auth = await createSession(db);

      const response = await post(
        { query: instanceMembersQuery, variables: { uuid: accountId } },
        auth,
      );

      assert.equal(response.status, ok);
      const body = await response.json();
      // The viewer reads their own email but not a fellow member's; the
      // authorization error is confined to that one field.
      assert.deepEqual(body.data, instanceMembersResponse.data);
      assert.equal(body.errors.length, 1);
      assert.equal(
        body.errors[0].message,
        "Not authorized to resolve Account.email",
      );
    });
  });
});

const createInstanceMutation = `
  mutation CreateInstance($slug: String!) {
    createInstance(slug: $slug) {
      __typename
      ... on Instance {
        uuid
        host
        url
      }
      ... on CreateInstanceError {
        type
        message
      }
    }
  }
`;

describe("Mutation.createInstance", () => {
  it("exposes the instance's absolute origin", async () => {
    await withTestHarness(async ({ db, post }) => {
      const auth = await authenticate(db);
      const response = await post(
        { query: createInstanceMutation, variables: { slug: "my-instance" } },
        auth,
      );

      assert.equal(response.status, ok);
      const body = await response.json();
      assert.equal(body.errors, undefined);
      assert.equal(
        body.data.createInstance.url,
        "https://my-instance.drfed.org",
      );
    });
  });

  it("gives a development instance an http URL carrying its port", async () => {
    // The frontend links to an instance's endpoints from this field, so it
    // has to name somewhere that actually answers.
    await withTestHarness(async ({ db, post }) => {
      const auth = await authenticate(db);
      const response = await post(
        { query: createInstanceMutation, variables: { slug: "my-instance" } },
        auth,
      );

      assert.equal(response.status, ok);
      const body = await response.json();
      assert.equal(body.errors, undefined);
      assert.equal(
        body.data.createInstance.url,
        "http://my-instance.drfed.localhost:8888",
      );
    }, new URL("http://drfed.localhost:8888"));
  });

  it("carries the root origin's port into the instance host", async () => {
    // A development deployment is reached on a non-default port, and the host
    // has to include it: that authority is what Fedify's `Context.host`
    // reports, and the federation dispatchers look the instance up by it.
    await withTestHarness(async ({ db, post }) => {
      const auth = await authenticate(db);
      const response = await post(
        { query: createInstanceMutation, variables: { slug: "my-instance" } },
        auth,
      );

      assert.equal(response.status, ok);
      const body = await response.json();
      assert.equal(body.errors, undefined);
      assert.equal(
        body.data.createInstance.host,
        "my-instance.drfed.localhost:8888",
      );
    }, new URL("http://drfed.localhost:8888"));
  });

  it("rejects a slug that is not a usable domain name label", async () => {
    // The database constraint would reject these too, but as an unhandled
    // query error rather than one of the results the mutation declares.
    await withTestHarness(async ({ db, post }) => {
      const auth = await authenticate(db);
      const slugs = ["-foo", "foo-", "abc", "Foo-bar", "ab--cd"];
      const results = await Promise.all(
        slugs.map(async (slug) => {
          const response = await post(
            { query: createInstanceMutation, variables: { slug } },
            auth,
          );
          return { slug, status: response.status, body: await response.json() };
        }),
      );
      for (const { slug, status, body } of results) {
        assert.equal(status, ok, slug);
        assert.equal(body.errors, undefined, slug);
        assert.equal(
          body.data.createInstance.__typename,
          "CreateInstanceError",
          slug,
        );
        assert.equal(body.data.createInstance.type, "InvalidSlug", slug);
      }
      // Nothing was created along the way.
      assert.equal((await db.select().from(schema.instances)).length, 0);
    });
  });

  it("refuses a slug whose composed host this runtime cannot parse", async () => {
    // `xn--a` carries the A-label prefix without being decodable Punycode.
    // Whether that composes a parseable host is answered by the runtime's own
    // ICU, so the expectation is taken from the same source the guard reads
    // rather than hardcoded; the point is that the two agree.
    const slug = "xn--a";
    const parses = URL.canParse(`https://${slug}.drfed.org`);
    await withTestHarness(async ({ db, post }) => {
      const auth = await authenticate(db);
      const response = await post(
        { query: createInstanceMutation, variables: { slug } },
        auth,
      );

      assert.equal(response.status, ok);
      const body = await response.json();
      assert.equal(body.errors, undefined);
      if (parses) {
        assert.equal(body.data.createInstance.__typename, "Instance");
        assert.equal(body.data.createInstance.host, `${slug}.drfed.org`);
        return;
      }
      assert.equal(body.data.createInstance.__typename, "CreateInstanceError");
      assert.equal(body.data.createInstance.type, "InvalidSlug");
      // The message has to describe the condition that actually failed, not
      // the shape rules this slug satisfies.
      assert.match(body.data.createInstance.message, /cannot parse/u);
      assert.equal((await db.select().from(schema.instances)).length, 0);
    });
  });

  it("accepts a decodable xn-- slug", async () => {
    // `xn--3e0b707e` is the Punycode encoding of `한국`; DrFed exists to debug
    // federation, and IDN host names are one of the things that break it.
    await withTestHarness(async ({ db, post }) => {
      const auth = await authenticate(db);
      const response = await post(
        { query: createInstanceMutation, variables: { slug: "xn--3e0b707e" } },
        auth,
      );
      assert.equal(response.status, ok);
      const body = await response.json();
      assert.equal(body.errors, undefined);
      assert.equal(body.data.createInstance.__typename, "Instance");
      assert.equal(body.data.createInstance.host, "xn--3e0b707e.drfed.org");
    });
  });

  it("creates an instance and adds the viewer as a member", async () => {
    await withTestHarness(async ({ db, post }) => {
      const auth = await authenticate(db);

      const response = await post(
        { query: createInstanceMutation, variables: { slug: "my-instance" } },
        auth,
      );

      assert.equal(response.status, ok);
      const body = await response.json();
      assert.equal(body.errors, undefined);
      assert.equal(body.data.createInstance.__typename, "Instance");
      assert.equal(body.data.createInstance.host, "my-instance.drfed.org");
      assert.equal(typeof body.data.createInstance.uuid, "string");

      const instances = await db.select().from(schema.instances);
      assert.equal(instances.length, 1);
      const instance = instances[0]!;
      assert.equal(typeof instance.localId, "string");
      const local = await db.query.localInstances.findFirst({
        where: { id: instance.localId! },
      });
      assert.equal(local?.slug, "my-instance");

      const members = await db.select().from(schema.instanceMembers);
      assert.equal(members.length, 1);
      assert.equal(members[0]?.accountId, accountId);
      assert.equal(members[0]?.instanceId, instances[0]?.id);
      assert.ok(members[0]?.accepted instanceof Temporal.Instant);
    });
  });

  it("fails when the viewer reaches the maximum number of instances", async () => {
    await withTestHarness(async ({ db, post }) => {
      const auth = await authenticate(db, 1);

      const first = await post(
        {
          query: createInstanceMutation,
          variables: { slug: "first-instance" },
        },
        auth,
      );
      assert.equal(first.status, ok);
      assert.equal(
        (await first.json()).data.createInstance.__typename,
        "Instance",
      );

      const second = await post(
        {
          query: createInstanceMutation,
          variables: { slug: "second-instance" },
        },
        auth,
      );
      assert.equal(second.status, ok);
      const body = await second.json();
      assert.equal(body.errors, undefined);
      assert.equal(body.data.createInstance.__typename, "CreateInstanceError");
      assert.equal(body.data.createInstance.type, "TooManyInstances");

      // The failed creation is rolled back, so only the first instance remains.
      const instances = await db.select().from(schema.instances);
      assert.equal(instances.length, 1);
    });
  });

  it("fails when the slug is already taken", async () => {
    await withTestHarness(async ({ db, post }) => {
      const auth = await authenticate(db);

      const first = await post(
        { query: createInstanceMutation, variables: { slug: "taken-slug" } },
        auth,
      );
      assert.equal(first.status, ok);
      assert.equal(
        (await first.json()).data.createInstance.__typename,
        "Instance",
      );

      const second = await post(
        { query: createInstanceMutation, variables: { slug: "taken-slug" } },
        auth,
      );
      assert.equal(second.status, ok);
      const body = await second.json();
      assert.equal(body.errors, undefined);
      assert.equal(body.data.createInstance.__typename, "CreateInstanceError");
      assert.equal(body.data.createInstance.type, "SlugAlreadyTaken");

      const instances = await db.select().from(schema.instances);
      assert.equal(instances.length, 1);
    });
  });
});

describe("Instance.localInstance", () => {
  it("returns the `LocalInstance` backing a local `Instance`", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedInstanceMembers(db);
      const auth = await createSession(db);

      const response = await post(
        { query: localInstanceQuery, variables: { uuid: accountId } },
        auth,
      );

      assert.equal(response.status, ok);
      assert.deepEqual(await response.json(), {
        data: {
          accountByUuid: {
            instances: {
              edges: [
                {
                  node: {
                    host: "test-instance.drfed.org",
                    localInstance: {
                      uuid: localInstanceId,
                      slug: "test-instance",
                      expires: expires.toString(),
                      maxActors: defaultMaxActors,
                    },
                  },
                },
              ],
            },
          },
        },
      });
    });
  });

  it("returns null for a remote `Instance`", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedRemoteInstance(db);
      const auth = await createSession(db);

      const response = await post(
        { query: localInstanceQuery, variables: { uuid: accountId } },
        auth,
      );

      assert.equal(response.status, ok);
      assert.deepEqual(await response.json(), {
        data: {
          accountByUuid: {
            instances: {
              edges: [
                {
                  node: {
                    host: "remote.example.com",
                    localInstance: null,
                  },
                },
              ],
            },
          },
        },
      });
    });
  });
});

describe("Query.localInstanceBySlug", () => {
  it("returns the `LocalInstance` with the given slug", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedInstanceMembers(db);
      const auth = await createSession(db);

      const response = await post(
        {
          query: localInstanceBySlugQuery,
          variables: { slug: "test-instance" },
        },
        auth,
      );

      assert.equal(response.status, ok);
      assert.deepEqual(await response.json(), {
        data: {
          localInstanceBySlug: {
            uuid: localInstanceId,
            slug: "test-instance",
            expires: expires.toString(),
            maxActors: defaultMaxActors,
            instance: {
              uuid: instanceId,
              host: "test-instance.drfed.org",
            },
          },
        },
      });
    });
  });

  it("returns null when no `LocalInstance` has the slug", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedInstanceMembers(db);
      const auth = await createSession(db);

      const response = await post(
        {
          query: localInstanceBySlugQuery,
          variables: { slug: "no-such-instance" },
        },
        auth,
      );

      assert.equal(response.status, ok);
      assert.deepEqual(await response.json(), {
        data: { localInstanceBySlug: null },
      });
    });
  });

  it("denies the field to an unauthenticated viewer", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedInstanceMembers(db);

      const response = await post({
        query: localInstanceBySlugQuery,
        variables: { slug: "test-instance" },
      });

      assert.equal(response.status, ok);
      const body = await response.json();
      assert.equal(body.data.localInstanceBySlug, null);
      assert.equal(body.errors.length, 1);
      assert.equal(
        body.errors[0].message,
        "Not authorized to resolve Query.localInstanceBySlug",
      );
      assert.equal(body.errors[0].extensions?.code, "FORBIDDEN");
      assert.deepEqual(body.errors[0].path, ["localInstanceBySlug"]);
    });
  });
});

describe("LocalInstance authorization", () => {
  it("denies `Instance.localInstance` to an unauthenticated viewer", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedInstanceMembers(db);

      // `Instance` carries no scope, so an anonymous viewer still reaches it
      // through `node(id:)`; only `localInstance` is denied.
      const response = await post({
        query: instanceNodeQuery,
        variables: { id: instanceNodeId },
      });

      assert.equal(response.status, ok);
      const body = await response.json();
      // The field is nullable, so it absorbs the error and the rest of the
      // `Instance` still resolves.
      assert.equal(body.data.node.localInstance, null);
      assert.equal(body.data.node.host, "test-instance.drfed.org");
      assert.equal(body.errors.length, 1);
      assert.equal(
        body.errors[0].message,
        "Not authorized to read fields for LocalInstance",
      );
    });
  });

  it("denies `node(id:)` on a `LocalInstance` to an unauthenticated viewer", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedInstanceMembers(db);

      const response = await post({
        query: localInstanceNodeQuery,
        variables: { id: localInstanceNodeId },
      });

      assert.equal(response.status, ok);
      const body = await response.json();
      assert.equal(body.data.node, null);
      assert.equal(body.errors.length, 1);
      assert.equal(
        body.errors[0].message,
        "Not authorized to read fields for LocalInstance",
      );
    });
  });

  it("hides a `LocalInstance` from an unauthenticated `__typename` probe", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedInstanceMembers(db);

      const response = await post({
        query: localInstanceTypenameQuery,
        variables: { id: localInstanceNodeId },
      });

      assert.equal(response.status, ok);
      const body = await response.json();
      // `runScopesOnType` is what keeps `__typename` out of the response: a
      // selection of only `__typename` touches no scoped field, so without it
      // `data.node.__typename` would come back as `"LocalInstance"`.  The
      // error below still reveals that the ID resolves to something; only the
      // data channel is closed here.
      assert.equal(body.data.node, null);
      assert.equal(body.errors.length, 1);
      assert.equal(
        body.errors[0].message,
        "Not authorized to read fields for LocalInstance",
      );
    });
  });

  it("denies a logged-in viewer who is not a member", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedInstanceMembers(db);
      await db.insert(schema.accounts).values({
        id: strangerId,
        email: "stranger@example.com",
        name: "Stranger",
        created,
      });
      const auth = await createSession(db, {
        id: otherSessionId,
        account: strangerId,
        token: otherAccessToken,
      });

      const response = await post(
        {
          query: localInstanceNodeQuery,
          variables: { id: localInstanceNodeId },
        },
        auth,
      );

      assert.equal(response.status, ok);
      const body = await response.json();
      assert.equal(body.data.node, null);
      assert.equal(
        body.errors[0].message,
        "Not authorized to read fields for LocalInstance",
      );
    });
  });

  it("denies a member who has not accepted the invitation yet", async () => {
    await withTestHarness(async ({ db, post }) => {
      // `seedInstanceMembers` seeds this account with `accepted: null`.
      await seedInstanceMembers(db);
      const auth = await createSession(db, {
        id: otherSessionId,
        account: pendingMemberId,
        token: otherAccessToken,
      });

      const response = await post(
        {
          query: localInstanceNodeQuery,
          variables: { id: localInstanceNodeId },
        },
        auth,
      );

      assert.equal(response.status, ok);
      const body = await response.json();
      assert.equal(body.data.node, null);
      assert.equal(
        body.errors[0].message,
        "Not authorized to read fields for LocalInstance",
      );
    });
  });

  it("allows a site administrator who is not a member", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedInstanceMembers(db);
      await db.insert(schema.accounts).values({
        id: siteAdminId,
        email: "admin@example.com",
        name: "Site Admin",
        admin: true,
        created,
      });
      const auth = await createSession(db, {
        id: otherSessionId,
        account: siteAdminId,
        token: otherAccessToken,
      });

      const response = await post(
        {
          query: localInstanceNodeQuery,
          variables: { id: localInstanceNodeId },
        },
        auth,
      );

      assert.equal(response.status, ok);
      assert.deepEqual(await response.json(), {
        data: {
          node: {
            __typename: "LocalInstance",
            uuid: localInstanceId,
            slug: "test-instance",
          },
        },
      });
    });
  });

  it("denies `nodes(ids:)` to a logged-in non-member", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedInstanceMembers(db);
      await db.insert(schema.accounts).values({
        id: strangerId,
        email: "stranger@example.com",
        name: "Stranger",
        created,
      });
      const auth = await createSession(db, {
        id: otherSessionId,
        account: strangerId,
        token: otherAccessToken,
      });

      const response = await post(
        {
          query: localInstanceNodesQuery,
          variables: { ids: [localInstanceNodeId] },
        },
        auth,
      );

      assert.equal(response.status, ok);
      const body = await response.json();
      assert.deepEqual(body.data.nodes, [null]);
      assert.equal(
        body.errors[0].message,
        "Not authorized to read fields for LocalInstance",
      );
    });
  });

  it("tags slug lookup denials without changing global node denials", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedInstanceMembers(db);
      await db.insert(schema.accounts).values({
        id: strangerId,
        email: "stranger@example.com",
        name: "Stranger",
        created,
      });
      const auth = await createSession(db, {
        id: otherSessionId,
        account: strangerId,
        token: otherAccessToken,
      });

      // Authentication passes; the lookup still checks instance membership.
      const response = await post(
        {
          query: localInstanceBySlugQuery,
          variables: { slug: "test-instance" },
        },
        auth,
      );

      assert.equal(response.status, ok);
      const body = await response.json();
      assert.equal(body.data.localInstanceBySlug, null);
      assert.equal(
        body.errors[0].message,
        "Not authorized to read fields for LocalInstance",
      );
      assert.equal(body.errors[0].extensions?.code, "FORBIDDEN");
      const nodeResponse = await post(
        {
          query: localInstanceNodeQuery,
          variables: { id: localInstanceNodeId },
        },
        auth,
      );
      const nodeBody = await nodeResponse.json();
      assert.equal(nodeBody.data.node, null);
      assert.equal(nodeBody.errors[0].message, body.errors[0].message);
      assert.notEqual(nodeBody.errors[0].extensions?.code, "FORBIDDEN");
    });
  });

  it("denies a viewer who is a member of a different `Instance`", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedInstanceMembers(db);
      await db.insert(schema.accounts).values({
        id: strangerId,
        email: "stranger@example.com",
        name: "Stranger",
        created,
      });
      // An accepted membership somewhere else must not grant access here; this
      // is what pins the `instances.localId` condition in the predicate.
      await db.insert(schema.localInstances).values({
        id: otherLocalInstanceId,
        slug: "other-instance",
        expires,
      });
      await db.insert(schema.instances).values({
        id: otherInstanceId,
        localId: otherLocalInstanceId,
        created,
        host: "other-instance.drfed.org",
      });
      await db.insert(schema.instanceMembers).values({
        accountId: strangerId,
        instanceId: otherInstanceId,
        accepted,
        created,
      });
      const auth = await createSession(db, {
        id: otherSessionId,
        account: strangerId,
        token: otherAccessToken,
      });

      const response = await post(
        {
          query: localInstanceNodeQuery,
          variables: { id: localInstanceNodeId },
        },
        auth,
      );

      assert.equal(response.status, ok);
      const body = await response.json();
      assert.equal(body.data.node, null);
      assert.equal(
        body.errors[0].message,
        "Not authorized to read fields for LocalInstance",
      );
    });
  });

  it("allows an accepted member of the backing `Instance`", async () => {
    await withTestHarness(async ({ db, post }) => {
      // `memberId` is an accepted member with `admin: false`, unlike the owner
      // `accountId`, so this cannot pass by way of the per-instance admin flag.
      await seedInstanceMembers(db);
      const auth = await createSession(db, {
        id: otherSessionId,
        account: memberId,
        token: otherAccessToken,
      });

      const response = await post(
        {
          query: localInstanceNodeQuery,
          variables: { id: localInstanceNodeId },
        },
        auth,
      );

      assert.equal(response.status, ok);
      assert.deepEqual(await response.json(), {
        data: {
          node: {
            __typename: "LocalInstance",
            uuid: localInstanceId,
            slug: "test-instance",
          },
        },
      });
    });
  });
});

describe("Remote instance", () => {
  it("gives a remote instance an https URL", async () => {
    // A remote host is reached over HTTPS whatever scheme this deployment
    // happens to serve itself on, so the root origin must not leak into it.
    await withTestHarness(async ({ db, post }) => {
      await seedRemoteInstance(db);
      const auth = await createSession(db);

      const response = await post(
        { query: remoteInstanceUrlQuery, variables: { uuid: accountId } },
        auth,
      );

      assert.equal(response.status, ok);
      const body = await response.json();
      assert.equal(body.errors, undefined);
      const [edge] = body.data.accountByUuid.instances.edges;
      assert.equal(edge.node.url, "https://remote.example.com");
    }, new URL("http://drfed.localhost:8888"));
  });

  it("returns a created remote instance", async () => {
    await withTestHarness(async ({ db, post }) => {
      await seedRemoteInstance(db);
      const auth = await createSession(db);

      const response = await post(
        { query: remoteInstanceQuery, variables: { uuid: accountId } },
        auth,
      );

      assert.equal(response.status, ok);
      assert.deepEqual(await response.json(), {
        data: {
          accountByUuid: {
            instances: {
              edges: [
                {
                  node: {
                    uuid: instanceId,
                    host: "remote.example.com",
                  },
                },
              ],
            },
          },
        },
      });
    });
  });

  it("requires a unique host", async () => {
    await withTestHarness(async ({ db }) => {
      await seedRemoteInstance(db);

      await assert.rejects(
        db.insert(schema.instances).values({
          id: duplicateRemoteInstanceId,
          host: "remote.example.com",
        }),
        (error: unknown) =>
          error instanceof DrizzleQueryError &&
          error.cause != null &&
          "constraint" in error.cause &&
          error.cause.constraint === "instances_host_key",
      );
    });
  });
});

/**
 * Seeds an account and an authenticated session, then returns the request
 * options carrying the session's bearer token.
 *
 * @param db The database to seed.
 * @param maxInstances The account's instance quota.  Omit to use the schema
 *                     default.
 * @returns Request options with an `Authorization` header for {@link post}.
 */
async function authenticate(
  db: Database,
  maxInstances?: number,
): Promise<RequestInit> {
  await db.insert(schema.accounts).values({
    id: accountId,
    email: "owner@example.com",
    name: "Owner",
    ...(maxInstances == null ? {} : { maxInstances }),
    created,
  });
  return createSession(db);
}

/**
 * Opens an authenticated session for an already-seeded account, then returns
 * the request options carrying the session's bearer token.  Use this instead
 * of {@link authenticate} when the account already exists, e.g. after
 * {@link seedInstanceMembers}.
 *
 * @param db The database to seed.
 * @param options The session id, account id, and bearer token to use.  Each
 *                defaults to the instance owner's.
 * @returns Request options with an `Authorization` header for {@link post}.
 */
async function createSession(
  db: Database,
  options: { id?: Uuid; account?: Uuid; token?: string } = {},
): Promise<RequestInit> {
  const { id = sessionId, account = accountId, token = accessToken } = options;
  await db.insert(schema.sessions).values({
    id,
    accountId: account,
    tokenHash: await hashSecret(token),
  });
  return { headers: { authorization: `Bearer ${token}` } };
}

async function seedInstanceMembers(db: Database): Promise<void> {
  await db.insert(schema.accounts).values([
    {
      id: accountId,
      email: "owner@example.com",
      name: "Owner",
      admin: false,
      created,
    },
    {
      id: memberId,
      email: "member@example.com",
      name: "Member",
      admin: false,
      created,
    },
    {
      id: pendingMemberId,
      email: "pending@example.com",
      name: "Pending",
      admin: false,
      created,
    },
  ]);
  await db.insert(schema.localInstances).values({
    id: localInstanceId,
    slug: "test-instance",
    expires,
  });
  await db.insert(schema.instances).values({
    id: instanceId,
    localId: localInstanceId,
    created,
    host: "test-instance.drfed.org",
  });
  await db.insert(schema.instanceMembers).values([
    {
      accountId,
      instanceId,
      admin: true,
      accepted,
      created,
    },
    {
      accountId: memberId,
      instanceId,
      admin: false,
      accepted,
      created,
    },
    {
      accountId: pendingMemberId,
      instanceId,
      admin: false,
      accepted: null,
      created,
    },
  ]);
}

async function seedRemoteInstance(db: Database): Promise<void> {
  await db.insert(schema.accounts).values({
    id: accountId,
    email: "owner@example.com",
    name: "Owner",
    created,
  });
  await db.insert(schema.instances).values({
    id: instanceId,
    created,
    host: "remote.example.com",
  });
  await db.insert(schema.instanceMembers).values({
    accountId,
    instanceId,
    accepted,
    created,
  });
}
