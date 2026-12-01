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

import { createHash } from "node:crypto";

import { type Uuid, validateUuid } from "@drfed/models/uuid";
import { PothosValidationError } from "@pothos/core";
import {
  GraphQLIncludeDirective,
  type GraphQLResolveInfo,
  GraphQLSkipDirective,
  Kind,
  type SelectionSetNode,
  getDirectiveValues,
} from "graphql";

import builder, { type UserContext } from "./builder.ts";
import { ResourceRevision } from "./revision.ts";
import { fromGraphQLInput } from "./search-expression-transport.ts";
import { toGraphQLInput } from "./search-expression-wire.ts";
import { searchObjectsAsOf } from "./search-objects.ts";

type Hit = Awaited<ReturnType<typeof searchObjectsAsOf>>["hits"][number];

const SearchHit = builder.objectRef<Hit>("ObjectSearchHit").implement({
  fields: (t) => ({
    revision: t.field({
      type: ResourceRevision,
      description: "The exact historical revision that matched the search.",
      resolve: (hit) => hit.revision,
    }),
  }),
});

export const ObjectSearchConnection = builder.connectionObject<
  typeof SearchHit,
  { totalCount: number | undefined },
  false,
  false
>({
  name: "ObjectSearchConnection",
  type: SearchHit,
  edgesNullable: false,
  nodeNullable: false,
  fields: (t) => ({
    totalCount: t.int({
      description:
        "The number of readable objects that match before pagination.",
      resolve(connection) {
        if (connection.totalCount === undefined) {
          throw new Error("Object search count was not selected");
        }
        return connection.totalCount;
      },
    }),
  }),
});

const cursorTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:[0-5]\d(?:\.\d{1,6})?Z$/u;

function parseCursor(cursor: string, scope: string) {
  // Cursor contents are untrusted. Authorization is still applied by search.
  const invalid = new PothosValidationError("Invalid object search cursor.");
  if (cursor.length > 256) throw invalid;
  const bytes = Buffer.from(cursor, "base64url");
  if (bytes.toString("base64url") !== cursor) throw invalid;
  let decoded: unknown;
  try {
    decoded = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw invalid;
  }
  if (!Array.isArray(decoded) || decoded.length !== 3) throw invalid;
  const [tag, time, resourceId] = decoded;
  if (
    tag !== scope ||
    typeof time !== "string" ||
    !cursorTime.test(time) ||
    time.startsWith("0000-") ||
    !validateUuid(resourceId)
  ) {
    throw invalid;
  }
  try {
    return { observed: Temporal.Instant.from(time), resourceId };
  } catch {
    throw invalid;
  }
}

interface SearchArguments {
  expression: Parameters<typeof fromGraphQLInput>[0];
  asOf: Temporal.Instant;
  first?: number | null | undefined;
  after?: string | null | undefined;
}

function selectsTotalCount(info: GraphQLResolveInfo): boolean {
  const visited = new Set<string>();

  function includesCount(set: SelectionSetNode | undefined): boolean {
    return (
      set?.selections.some((selection) => {
        if (
          getDirectiveValues(
            GraphQLSkipDirective,
            selection,
            info.variableValues,
          )?.if === true ||
          getDirectiveValues(
            GraphQLIncludeDirective,
            selection,
            info.variableValues,
          )?.if === false
        ) {
          return false;
        }
        switch (selection.kind) {
          case Kind.FIELD:
            return selection.name.value === "totalCount";
          case Kind.INLINE_FRAGMENT:
            return includesCount(selection.selectionSet);
          case Kind.FRAGMENT_SPREAD: {
            const name = selection.name.value;
            if (visited.has(name)) return false;
            visited.add(name);
            return includesCount(info.fragments[name]?.selectionSet);
          }
          default:
            return false;
        }
      }) ?? false
    );
  }

  return info.fieldNodes.some((node) => includesCount(node.selectionSet));
}

/**
 * Resolves a forward page under the parent instance's authorization scopes.
 * @param ctx The viewer and database.
 * @param instanceId The authorized parent instance's ID.
 * @param args The coerced GraphQL arguments.
 * @param info The connection selection, including fragments and directives.
 * @returns Matching revisions, pagination information, and an on-demand count.
 */
export async function resolveObjectSearch(
  ctx: UserContext,
  instanceId: Uuid,
  args: SearchArguments,
  info: GraphQLResolveInfo,
) {
  const expression = fromGraphQLInput(args.expression);
  const first = args.first ?? 20;
  if (first < 0 || first > 100) {
    throw new PothosValidationError(
      "Object search first must be between 0 and 100.",
    );
  }
  const scope = createHash("sha256")
    .update(
      JSON.stringify([
        instanceId,
        args.asOf.toString(),
        toGraphQLInput(expression),
      ]),
    )
    .digest("base64url");
  const after = args.after == null ? undefined : parseCursor(args.after, scope);
  const { hits, hasNextPage, totalCount } = await searchObjectsAsOf(
    ctx,
    instanceId,
    args.asOf,
    expression,
    {
      first,
      includeTotalCount: selectsTotalCount(info),
      ...(after === undefined ? {} : { after }),
    },
  );
  const edges = hits.map((node) => ({
    node,
    cursor: Buffer.from(
      JSON.stringify([scope, node.observed.toString(), node.resourceId]),
    ).toString("base64url"),
  }));
  return {
    edges,
    totalCount,
    pageInfo: {
      hasNextPage,
      hasPreviousPage: false,
      startCursor: edges[0]?.cursor ?? null,
      endCursor: edges.at(-1)?.cursor ?? null,
    },
  };
}
