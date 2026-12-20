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

import { instanceHost } from "@drfed/federation/origin";
import { schema } from "@drfed/models";
import { isValidSlug } from "@drfed/models/slug";
import { type Uuid, uuidV7 as uuid } from "@drfed/models/uuid";
import { DrizzleQueryError } from "drizzle-orm";
import { eq } from "drizzle-orm/sql/expressions";
import { GraphQLError } from "graphql";

import { ActivityDelivery } from "./activity-delivery/entry.ts";
import builder, { type DrFedObjectRef } from "./builder.ts";
import { InstanceResourceFilter } from "./instance-resource-filter.ts";
import {
  InstanceResourceConnection,
  InstanceResourceEvidence,
  resolveInstanceResource,
  resolveInstanceResourceByIri,
  resolveInstanceResourceEvidence,
  resolveInstanceResources,
  resolveInstanceResourcesByIds,
} from "./instance-resources.ts";
import { Resource } from "./resource.ts";
import { ObjectSearchConnection, resolveObjectSearch } from "./search-entry.ts";
import { SearchExpressionInput } from "./search-expression-transport.ts";

const InstanceRef = builder.drizzleNode("instances", {
  name: "Instance",
  description: "Represents an `Instance` in the DrFed platform.",
  id: {
    column(instance) {
      return instance.id;
    },
    description: "The unique identifier of the `Instance`.",
  },
  fields: (t) => ({
    uuid: t.expose("id", {
      type: "UUID",
    }),
    host: t.exposeString("host"),
    url: t.string({
      description:
        "The absolute origin the `Instance` is served at, e.g. " +
        "`https://foo-bar.drfed.net`.  Local instances follow this " +
        "deployment's root origin, so a development deployment yields an " +
        "`http:` URL carrying its port; remote instances are always `https:`.",
      resolve(instance, _args, ctx) {
        // Built by concatenation rather than through `URL`, so that a host
        // which is not a parseable authority yields a useless string instead
        // of throwing in the middle of a query.
        const scheme =
          instance.localId == null ? "https:" : ctx.rootOrigin.protocol;
        return `${scheme}//${instance.host}`;
      },
    }),
    created: t.expose("created", {
      type: "DateTime",
      description: "The creation date/time of the `Instance`.",
    }),
    nodeInfoUrl: t.exposeString("nodeInfoUrl", {
      nullable: true,
    }),
    software: t.exposeString("software", {
      nullable: true,
    }),
    softwareVersion: t.exposeString("softwareVersion", {
      nullable: true,
    }),
  }),
});

export const Instance: DrFedObjectRef = InstanceRef;

function localInstanceScopes(localInstance: {
  id: typeof schema.localInstances.$inferSelect.id;
}) {
  return {
    $any: { admin: true, localInstanceMember: localInstance.id },
  } as const;
}

// Ownership and delivery receipts use Instance.id, not LocalInstance.id.
const backingInstance = {
  with: { instance: { columns: { id: true } } },
} as const;
const emptyResourceConnection = {
  edges: [],
  totalCount: 0,
  pageInfo: {
    hasNextPage: false,
    hasPreviousPage: false,
    startCursor: null,
    endCursor: null,
  },
};

const LocalInstanceRef = builder.drizzleNode("localInstances", {
  name: "LocalInstance",
  description:
    "Represents a `LocalInstance`, i.e., an `Instance` hosted by this DrFed " +
    "deployment.  Only accepted members of the `Instance` it backs, and " +
    "site administrators, can read it, because it carries operational " +
    "details such as the expiry date and the actor quota.",
  authScopes: localInstanceScopes,
  // Check the scopes on the type itself rather than only on each field.
  // Without this, a selection that touches no scoped field still resolves, so
  // `node(id: $id) { __typename }` would answer `"LocalInstance"` to a viewer
  // who may not read one.  Note this closes the data channel only: the
  // presence of the authorization error still tells such a viewer that the ID
  // resolves to an existing `LocalInstance`, since an unknown ID yields a
  // plain `null` with no error.  That residual signal is accepted, as it is
  // for slugs, and it additionally requires already knowing a UUID.
  runScopesOnType: true,
  id: {
    column(instance) {
      return instance.id;
    },
    description: "The unique identifier of the `LocalInstance`.",
  },
  fields: (t) => ({
    uuid: t.expose("id", {
      type: "UUID",
      description: "The UUID of the `LocalInstance`.",
    }),
    slug: t.exposeString("slug"),
    expires: t.expose("expires", {
      type: "DateTime",
      description: "The expire date of the instance.",
    }),
    maxActors: t.exposeInt("maxActors"),
    resource: t.field({
      type: Resource,
      nullable: true,
      description:
        "A readable resource associated with this instance, or null if it is unknown, unreadable, or outside this instance.",
      select: backingInstance,
      args: { id: t.arg.globalID({ for: Resource, required: true }) },
      resolve: (local, { id }, ctx) =>
        local.instance == null
          ? null
          : resolveInstanceResource(ctx, local.instance.id, id.id),
    }),
    resourceByIri: t.field({
      type: Resource,
      nullable: true,
      description:
        "Looks up an exact IRI among readable resources associated with this instance. Does not fetch the IRI.",
      select: backingInstance,
      args: { iri: t.arg({ type: "IRI", required: true }) },
      resolve: (local, { iri }, ctx) =>
        local.instance == null
          ? null
          : resolveInstanceResourceByIri(ctx, local.instance.id, iri),
    }),
    resourceEvidence: t.field({
      type: InstanceResourceEvidence,
      nullable: true,
      description:
        "Local ownership and the latest readable inbound observation for an associated resource.",
      select: backingInstance,
      args: { id: t.arg.globalID({ for: Resource, required: true }) },
      resolve: (local, { id }, ctx) =>
        local.instance == null
          ? null
          : resolveInstanceResourceEvidence(ctx, local.instance.id, id.id),
    }),
    activityDelivery: t.field({
      type: ActivityDelivery,
      nullable: true,
      description:
        "A delivery recorded by this instance, or null if it is absent or outside this instance.",
      select: backingInstance,
      args: { id: t.arg.globalID({ for: ActivityDelivery, required: true }) },
      async resolve(local, { id }, ctx) {
        if (local.instance == null) return null;
        return (
          (await ctx.db.query.activityDeliveries.findFirst({
            // Pothos refuses an ID that is not a UUID, as the deliveries' ID
            // column is, before this resolver runs.
            where: { id: id.id as Uuid, instanceId: local.instance.id },
            with: { instance: { columns: { localId: true } } },
          })) ?? null
        );
      },
    }),
    resourcesByIds: t.field({
      type: [Resource],
      description:
        "Up to 100 resource IDs to resolve in this instance. Unknown, unreadable, and out-of-scope resources are omitted.",
      select: backingInstance,
      args: { ids: t.arg.globalIDList({ for: Resource, required: true }) },
      resolve: (local, { ids }, ctx) =>
        local.instance == null
          ? []
          : resolveInstanceResourcesByIds(
              ctx,
              local.instance.id,
              ids.map(({ id }) => id),
            ),
    }),
    ...Object.fromEntries(
      (
        [
          ["activities", "activity"],
          ["objects", "object"],
          ["collections", "collection"],
        ] as const
      ).map(([field, kind]) => [
        field,
        t.field({
          type: InstanceResourceConnection,
          description: `Readable ${field} associated with this instance, newest DrFed registration first. This is not publication or observation order.`,
          select: backingInstance,
          args: {
            first: t.arg.int(),
            after: t.arg.string(),
            filter: t.arg({ type: InstanceResourceFilter }),
          },
          resolve: (local, args, ctx, info) =>
            local.instance == null
              ? emptyResourceConnection
              : resolveInstanceResources(
                  ctx,
                  local.instance.id,
                  kind,
                  args,
                  info,
                ),
        }),
      ]),
    ),
    searchObjects: t.field({
      type: ObjectSearchConnection,
      description:
        "Searches readable object revisions observed by this instance at the given cutoff.",
      select: backingInstance,
      args: {
        expression: t.arg({ type: SearchExpressionInput, required: true }),
        asOf: t.arg({ type: "DateTime", required: true }),
        first: t.arg.int(),
        after: t.arg.string(),
      },
      resolve: (local, args, ctx, info) =>
        local.instance == null
          ? emptyResourceConnection
          : resolveObjectSearch(ctx, local.instance.id, args, info),
    }),
  }),
});

export const LocalInstance: DrFedObjectRef = LocalInstanceRef;

builder.drizzleObjectField(InstanceRef, "localInstance", (t) =>
  t.relation("localInstance", {
    nullable: true,
    description:
      "The `LocalInstance` backing the `Instance` when it is hosted by " +
      "this DrFed deployment.  `null` if the `Instance` is remote, i.e., " +
      "hosted by another server on the fediverse.",
  }),
);

builder.drizzleObjectField(LocalInstanceRef, "instance", (t) =>
  t.relation("instance", {
    nullable: true,
    description:
      "The `Instance` this `LocalInstance` backs, which carries the " +
      "federation-facing data such as the host name.",
  }),
);

function instanceLookupForbidden(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: "FORBIDDEN" } });
}

builder.queryFields((t) => ({
  localInstanceBySlug: t.drizzleField({
    type: LocalInstanceRef,
    nullable: true,
    description:
      "Get a `LocalInstance` by its slug.  Returns `null` if no " +
      "`LocalInstance` has the given slug.",
    authScopes: { authenticated: true },
    unauthorizedError: (_root, _args, _ctx, _info, { message }) =>
      instanceLookupForbidden(message),
    args: {
      slug: t.arg({
        type: "String",
        required: true,
        description:
          "The slug of the `LocalInstance` to retrieve, i.e., the label " +
          "that forms the first part of its host name.",
      }),
    },
    async resolve(query, _root, { slug }, ctx) {
      const instance = await ctx.db.query.localInstances.findFirst(
        query({ where: { slug }, columns: { id: true } }),
      );
      if (instance !== undefined) {
        // Use the same type scopes, but tag denials for the browser lookup.
        await builder.runAuthScopes(ctx, localInstanceScopes(instance), () =>
          instanceLookupForbidden(
            "Not authorized to read fields for LocalInstance",
          ),
        );
      }
      return instance;
    },
  }),
}));

export const CreateInstanceErrorType = builder.enumType(
  "CreateInstanceErrorType",
  {
    values: ["InvalidSlug", "SlugAlreadyTaken", "TooManyInstances"] as const,
  },
);

interface CreateInstanceError {
  readonly type: typeof CreateInstanceErrorType.$inferType;
  readonly message: string;
}

export const CreateInstanceErrorRef = builder.objectRef<CreateInstanceError>(
  "CreateInstanceError",
);

CreateInstanceErrorRef.implement({
  description:
    "Represents an error that occurred while creating an `Instance`.",
  fields: (t) => ({
    type: t.expose("type", {
      type: CreateInstanceErrorType,
      description:
        "The type of the error.  Use this for programmatic error handling.",
    }),
    message: t.exposeString("message", {
      description:
        "A human-readable message describing the error.  " +
        "Don't use this for programmatic error handling, " +
        "use the `type` field instead.",
    }),
  }),
});

export const CreateInstanceResult = builder.unionType("CreateInstanceResult", {
  types: [InstanceRef, CreateInstanceErrorRef],
  resolveType(value) {
    if ("message" in value) return CreateInstanceErrorRef;
    return InstanceRef;
  },
});

builder.mutationFields((t) => ({
  createInstance: t.field({
    type: CreateInstanceResult,
    description: "Create an instance.",
    authScopes: { authenticated: true },
    args: {
      slug: t.arg({
        type: "String",
        required: true,
        description:
          "A unique instance slug, which becomes the leftmost label of the " +
          "instance's domain name, e.g. `slug` in `slug.example.com`.",
      }),
    },
    async resolve(_query, { slug }, ctx) {
      if (ctx.account == null) {
        // Note that the following error is not expected to be thrown,
        // because the `authScopes` option above should prevent this resolver
        throw new Error("You must be authenticated to create an instance.");
      }
      const { account } = ctx;
      // Checked here rather than left to the database constraint, which
      // surfaces as an unhandled query error.  The second half catches what
      // the shape rules cannot: an `xn--` label that is not decodable
      // Punycode composes a host this runtime refuses to parse, and an
      // instance nothing can address is worse than a rejected slug.  Whether
      // a label decodes is answered by the runtime's own ICU, so it is asked
      // of the composed host here rather than baked into `isValidSlug()`,
      // which every deployment has to agree on.
      // Composed as a string, not through `instanceOrigin()`, which builds a
      // `URL` and would throw here rather than answer.
      const host = instanceHost(ctx.rootOrigin, slug);
      if (!isValidSlug(slug)) {
        return {
          type: "InvalidSlug" as const,
          message:
            `The slug ${JSON.stringify(slug)} is not usable as a ` +
            "domain name label.  It must be 4 to 63 characters of lowercase " +
            "letters, digits and hyphens, and start and end with a letter " +
            "or a digit.",
        };
      }
      if (!URL.canParse(`${ctx.rootOrigin.protocol}//${host}`)) {
        // Reached by a slug that satisfies every rule above, so it needs its
        // own message: the shape text would name conditions this slug meets.
        return {
          type: "InvalidSlug" as const,
          message:
            `The slug ${JSON.stringify(slug)} composes the host name ` +
            `${JSON.stringify(host)}, which this server cannot parse.  A ` +
            "slug beginning with `xn--` has to be decodable Punycode.",
        };
      }
      let tooManyInstances = false;
      try {
        return await ctx.db.transaction(async (tx) => {
          const [local] = await tx
            .insert(schema.localInstances)
            .values({
              id: uuid(),
              slug,
              expires: Temporal.Now.instant().add({ hours: YEAR_BY_HOURS }),
            })
            .returning();
          if (local == null) {
            throw new Error("Failed to create local instance.");
          }
          const [instance] = await tx
            .insert(schema.instances)
            .values({ id: uuid(), localId: local.id, host })
            .returning();
          if (instance == null) throw new Error("Failed to create instance.");
          await tx.insert(schema.instanceMembers).values({
            instanceId: instance.id,
            accountId: account.id,
            accepted: Temporal.Now.instant(),
          });
          const instances = await tx.$count(
            schema.instanceMembers,
            eq(schema.instanceMembers.accountId, account.id),
          );
          if (instances > account.maxInstances) {
            tooManyInstances = true;
            tx.rollback();
          }
          return instance;
        });
      } catch (e) {
        if (tooManyInstances) {
          return {
            type: "TooManyInstances" as const,
            message: `You have reached the maximum number of instances (${account.maxInstances}).`,
          };
        }
        if (
          e instanceof DrizzleQueryError &&
          e.cause != null &&
          "constraint" in e.cause &&
          e.cause.constraint === "local_instances_slug_key"
        ) {
          return {
            message: `The slug ${JSON.stringify(slug)} is already taken.`,
            type: "SlugAlreadyTaken" as const,
          };
        }
        throw e;
      }
    },
  }),
}));

const YEAR_BY_HOURS = 8760;
