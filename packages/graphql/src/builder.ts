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

import { type Database, normalizeEmail, relations } from "@drfed/models";
import { type Account, type Session, instances } from "@drfed/models/schema";
import type { Uuid } from "@drfed/models/uuid";
import type { AbsoluteIri } from "@drfed/search-query";
import type { Federation } from "@fedify/fedify";
import { Template } from "@fedify/uri-template";
import SchemaBuilder, { type ObjectRef } from "@pothos/core";
import DrizzlePlugin from "@pothos/plugin-drizzle";
import ErrorsPlugin from "@pothos/plugin-errors";
import RelayPlugin from "@pothos/plugin-relay";
import ScopeAuthPlugin from "@pothos/plugin-scope-auth";
import type { Transport } from "@upyo/core";
import { getTableConfig } from "drizzle-orm/pg-core";
import { eq } from "drizzle-orm/sql/expressions";
import { GraphQLScalarType, Kind } from "graphql";
import { JSONResolver, URLResolver, UUIDResolver } from "graphql-scalars";

import OperationsPlugin, { type OperationTracker } from "./operations.ts";
import {
  hideUnreadableNodes,
  memberInstances,
  owningResourceOf,
} from "./readable.ts";

/**
 * The context data for the GraphQL server, which includes the incoming request
 * object and any additional information needed for processing GraphQL queries
 * and mutations.
 */
export interface ServerContext {
  /** Combined request and runtime shutdown cancellation for active work. */
  readonly operationSignal?: AbortSignal | undefined;

  /**
   * Runtime shutdown cancellation alone, for work that a cancelled request
   * does not stop.
   */
  readonly shutdownSignal?: AbortSignal | undefined;

  /** Optional runtime owner for work that survives HTTP cancellation. */
  readonly trackOperation?: OperationTracker | undefined;

  /**
   * The incoming HTTP request.
   */
  readonly request: Request;

  /**
   * The database instance.
   */
  readonly db: Database;

  /**
   * Email sending services.
   */
  readonly mailer: Transport;

  /**
   * The address login mail is sent from.
   */
  readonly emailFrom: string;

  /**
   * Origins for login.
   */
  readonly loginOrigins: ReadonlySet<string>;

  /**
   * The root origin of this deployment, which every instance's subdomain is
   * derived from.  It is always equal to its own origin, i.e. it carries no
   * path, query or credentials.
   */
  readonly rootOrigin: URL;

  /**
   * The federation instance.
   */
  readonly federation: Federation<unknown>;

  /**
   * Loads the HMAC-SHA256 key that signs local write preview tokens.  The key
   * is never sent anywhere: the server signs a preview's token and verifies
   * it on commit, so a restart makes outstanding previews stale.
   * `createYogaServer()` makes one per server on first use.  A context built
   * without it, such as one passed to `execute()` with the exported schema,
   * shares one key made once per process.
   */
  readonly previewKey?: (() => Promise<CryptoKey>) | undefined;
}

/**
 * The user-related context data for the GraphQL server, which include every
 * field from the {@link ServerContext}.
 */
export interface UserContext extends ServerContext {
  /**
   * Session information.
   */
  readonly session?: Session;

  /**
   * Current viewer.
   */
  readonly account?: Account;
}

export interface SchemaTypes {
  Context: UserContext;
  Scalars: {
    JSON: { Input: unknown; Output: unknown };
    IRI: { Input: AbsoluteIri; Output: AbsoluteIri };
    SearchInstant: { Input: Temporal.Instant; Output: Temporal.Instant };
    DateTime: {
      Input: Temporal.Instant;
      Output: Temporal.Instant;
    };
    Email: {
      Input: string;
      Output: string;
    };
    UUID: {
      Input: Uuid;
      Output: Uuid;
    };
    URITemplate: {
      Input: Template;
      Output: Template;
    };
    URL: {
      Input: string;
      Output: string;
    };
  };
  DefaultFieldNullability: false;
  DrizzleRelations: typeof relations;
  AuthScopes: {
    authenticated: boolean;
    admin: boolean;
    /**
     * Whether the viewer is an accepted member of the `Instance` backed by
     * the `LocalInstance` with the given UUID.
     */
    localInstanceMember: Uuid;
    /**
     * Whether the viewer is the `Account` with the given UUID.
     */
    accountSelf: Uuid;
  };
}

export type DrFedSchemaTypes =
  PothosSchemaTypes.ExtendDefaultTypes<SchemaTypes>;

export type DrFedObjectRef<Shape = unknown, Parent = Shape> = ObjectRef<
  DrFedSchemaTypes,
  Shape,
  Parent
>;

/**
 * The GraphQL schema builder.
 */
export const builder = new SchemaBuilder<SchemaTypes>({
  defaultFieldNullability: false,
  drizzle: {
    client(ctx) {
      return ctx.db;
    },
    getTableConfig,
    relations,
  },
  plugins: [
    OperationsPlugin,
    DrizzlePlugin,
    RelayPlugin,
    ErrorsPlugin,
    ScopeAuthPlugin,
  ],
  errors: { defaultTypes: [] },
  relay: {
    nodeQueryOptions: {
      resolve: async (_, { id }, ctx, __, resolveNode) => {
        const [node] = await hideHiddenNodes(
          ctx,
          [id],
          [await resolveNode(id)],
        );
        return node;
      },
    },
    nodesQueryOptions: {
      resolve: async (_, { ids }, ctx, __, resolveNodes) =>
        await hideHiddenNodes(ctx, ids, await resolveNodes(ids)),
    },
  },
  scopeAuth: {
    authorizeOnSubscribe: true,
    authScopes(context) {
      return {
        authenticated: Boolean(context.session),
        admin: Boolean(context.account?.admin),
        localInstanceMember(localInstanceId) {
          return isLocalInstanceMember(context, localInstanceId);
        },
        accountSelf(accountId) {
          return context.account?.id === accountId;
        },
      };
    },
  },
});

const isDeleted = (node: unknown): boolean =>
  node != null &&
  typeof node === "object" &&
  "deleted" in node &&
  node.deleted != null;

// Relations whose deletion hides the node: an object's or activity's
// author, or a collection's owner.
const OWNER_RELATIONS = ["actor", "ownerActor"] as const;

const filterDeleted = (node: unknown): unknown =>
  isDeleted(node) ||
  (node != null &&
    typeof node === "object" &&
    OWNER_RELATIONS.some((key) =>
      isDeleted((node as Record<string, unknown>)[key]),
    ))
    ? null
    : node;

const RESOURCE_TYPENAME = "Resource";

// A node that belongs to a resource, such as a revision, is hidden by its own
// readability, by hideUnreadableNodes(); its own deletion time, as that of a
// whiteout, tells of the history it records and hides nothing.  A `Resource`
// node, which shares its ID with the typed node of the same resource, is
// told apart by the typename its global ID names.
const hideHiddenNodes = (
  context: UserContext,
  ids: readonly { readonly typename: string }[],
  nodes: readonly unknown[],
): Promise<unknown[]> =>
  hideUnreadableNodes(
    context,
    nodes.map((node) =>
      owningResourceOf(node) == null ? filterDeleted(node) : node,
    ),
    ids.map(({ typename }) => typename === RESOURCE_TYPENAME),
  );

/**
 * Determines whether the viewer is an accepted member of the `Instance` that
 * the given `LocalInstance` backs.  Pending members, i.e. those who have been
 * invited but have not accepted yet, do not count.
 *
 * Pothos caches scope results per request by scope name and parameter, so this
 * runs at most once per `LocalInstance` per request.
 *
 * @param context The request context, whose `account` is the viewer.
 * @param localInstanceId The UUID of the `LocalInstance` to check.
 * @returns Whether the viewer is an accepted member.
 */
async function isLocalInstanceMember(
  context: UserContext,
  localInstanceId: Uuid,
): Promise<boolean> {
  const { account } = context;
  if (account == null) return false;
  const rows = await memberInstances(
    context.db,
    account.id,
    eq(instances.localId, localInstanceId),
  ).limit(1);
  return rows.length > 0;
}

builder.scalarType("DateTime", {
  description: "An ISO 8601 instant preserving sub-millisecond precision.",
  serialize(value) {
    if (!(value instanceof Temporal.Instant)) {
      throw new TypeError("Expected a Temporal.Instant.");
    }
    return value.toString();
  },
  parseValue(value) {
    if (typeof value !== "string") {
      throw new TypeError("Expected an instant string.");
    }
    return Temporal.Instant.from(value);
  },
  parseLiteral(node) {
    if (node.kind !== Kind.STRING) {
      throw new TypeError("Expected an instant string.");
    }
    return Temporal.Instant.from(node.value);
  },
});
builder.addScalarType(
  "URL",
  new GraphQLScalarType({
    ...URLResolver.toConfig(),
    serialize(value) {
      URLResolver.serialize(value);
      return String(value);
    },
    // Validate URLs while preserving the caller's exact spelling.
    parseValue(value) {
      URLResolver.parseValue(value);
      return String(value);
    },
    parseLiteral(node, variables) {
      URLResolver.parseLiteral(node, variables);
      if (node.kind !== Kind.STRING) {
        throw new TypeError("Expected a URL string.");
      }
      return node.value;
    },
  }),
);
builder.addScalarType("JSON", JSONResolver);

builder.scalarType("Email", {
  parseValue: (v) => normalizeEmail(String(v)),
  serialize: (v) => normalizeEmail(v),
});

builder.addScalarType("UUID", UUIDResolver);

builder.scalarType("URITemplate", {
  parseValue(v) {
    if (v instanceof Template) {
      return v;
    }
    return Template.parse(String(v));
  },
  serialize(v) {
    return v.toString();
  },
});

export const Node = builder.nodeInterfaceRef();

export default builder;
