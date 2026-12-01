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
  readonly includeTotalCount?: boolean;
  /** A position from a previous page of the same instance, cutoff, and query. */
  readonly after?: SearchPosition;
}

/**
 * Searches the selected, readable object snapshots. This helper accepts a
 * checked expression and is not registered as a GraphQL field.
 * @returns Matching revisions, pagination lookahead, and, if requested, the
 * count before pagination from the same database snapshot.
 */
export async function searchObjectsAsOf(
  viewer: Viewer,
  instanceId: Uuid,
  asOf: Temporal.Instant,
  expression: CheckedExpression,
  { first, after, includeTotalCount = false }: SearchPage,
): Promise<{
  hits: SearchHit[];
  hasNextPage: boolean;
  totalCount?: number;
}> {
  const selected = selectReadableAsOfObjects(viewer, instanceId, asOf);
  const matched = viewer.db.$with("matched_objects").as(
    viewer.db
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
      ),
  );
  const page = viewer.db
    .select({
      id: matched.id,
      resourceId: matched.resourceId,
      observed: matched.observed,
    })
    .from(matched)
    .where(
      after == null
        ? undefined
        : sql`(${matched.observed}, ${matched.resourceId}) <
            (${after.observed.toString()}::timestamptz, ${after.resourceId}::uuid)`,
    )
    .orderBy(desc(matched.observed), desc(matched.resourceId))
    .limit(first + 1)
    .as("object_search_page");
  const fields = {
    revision: resourceRevisions,
    observed: sql<Temporal.Instant>`${page.observed}`.mapWith(
      resourceRevisions.created,
    ),
  };
  const order = [desc(page.observed), desc(page.resourceId)] as const;
  let hits: SearchHit[];
  let totalCount: number | undefined;
  if (includeTotalCount) {
    const totals = viewer.db
      .select({ total: count().as("total") })
      .from(matched)
      .as("object_search_totals");
    // Anchor on the count so an empty page still returns the total. Both
    // reads share a statement snapshot and the same authorized match set.
    const rows = await viewer.db
      .with(matched)
      .select({ ...fields, total: totals.total })
      .from(totals)
      .leftJoin(page, sql`true`)
      .leftJoin(resourceRevisions, eq(resourceRevisions.id, page.id))
      .orderBy(...order);
    totalCount = rows[0]?.total ?? 0;
    hits = rows.flatMap(({ revision, observed }) =>
      revision == null
        ? []
        : [{ revision, observed, resourceId: revision.resourceId }],
    );
  } else {
    const rows = await viewer.db
      .with(matched)
      .select(fields)
      .from(page)
      .innerJoin(resourceRevisions, eq(resourceRevisions.id, page.id))
      .orderBy(...order);
    hits = rows.map(({ revision, observed }) => ({
      revision,
      observed,
      resourceId: revision.resourceId,
    }));
  }
  return {
    hits: hits.slice(0, first),
    hasNextPage: hits.length > first,
    ...(totalCount === undefined ? {} : { totalCount }),
  };
}
