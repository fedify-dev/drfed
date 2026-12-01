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

import {
  type ResourceRevision,
  resourceRevisions,
  revisionExpansions,
} from "@drfed/models/schema";
import { compileExpression } from "@drfed/models/search-query-compiler";
import type { Uuid } from "@drfed/models/uuid";
import type { CheckedExpression } from "@drfed/search-query";
import { and, count, desc, eq, sql } from "drizzle-orm";

import { type Viewer, selectReadableAsOfObjects } from "./readable.ts";

interface SearchPosition {
  readonly observed: Temporal.Instant;
  readonly resourceId: Uuid;
}

interface SearchHit extends SearchPosition {
  readonly revision: ResourceRevision;
}

interface SearchPage {
  readonly first: number;
  /** A position from a previous page of the same instance, cutoff, and query. */
  readonly after?: SearchPosition;
}

/**
 * Searches the selected, readable object snapshots. This helper accepts a
 * checked expression and is not registered as a GraphQL field.
 * @returns Matching revisions, pagination lookahead, and an on-demand count
 * of all authorized matches before pagination.
 */
export async function searchObjectsAsOf(
  viewer: Viewer,
  instanceId: Uuid,
  asOf: Temporal.Instant,
  expression: CheckedExpression,
  { first, after }: SearchPage,
): Promise<{
  hits: SearchHit[];
  hasNextPage: boolean;
  totalCount: () => Promise<number>;
}> {
  const selected = selectReadableAsOfObjects(viewer, instanceId, asOf);
  const matched = viewer.db
    .select({
      id: selected.id,
      resourceId: selected.resourceId,
      observed: selected.observed,
    })
    .from(selected)
    .innerJoin(
      revisionExpansions,
      eq(revisionExpansions.revisionId, selected.id),
    )
    .where(
      and(
        eq(selected.kind, "snapshot"),
        eq(revisionExpansions.outcome, "expanded"),
        compileExpression(expression, revisionExpansions.document),
      ),
    )
    .as("matched_objects");
  const rows = await viewer.db
    .select({
      resourceId: matched.resourceId,
      revision: resourceRevisions,
      observed: sql<Temporal.Instant>`${matched.observed}`.mapWith(
        resourceRevisions.created,
      ),
    })
    .from(matched)
    .innerJoin(resourceRevisions, eq(resourceRevisions.id, matched.id))
    .where(
      after == null
        ? undefined
        : sql`(${matched.observed}, ${matched.resourceId}) <
            (${after.observed.toString()}::timestamptz, ${after.resourceId}::uuid)`,
    )
    .orderBy(desc(matched.observed), desc(matched.resourceId))
    .limit(first + 1);
  async function countMatches(): Promise<number> {
    const [row] = await viewer.db.select({ total: count() }).from(matched);
    return row?.total ?? 0;
  }
  let total: Promise<number> | undefined;
  return {
    hits: rows.slice(0, first),
    hasNextPage: rows.length > first,
    totalCount: () => (total ??= countMatches()),
  };
}
