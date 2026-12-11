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

// Keep the viewers' requests in a fixed order.
// oxlint-disable no-await-in-loop

import type { SeededCase } from "../case.mts";
import { type GraphqlRequest, type Member, globalId } from "../environment.mts";

const NODE = "type iri source { relation status revision { sequence } }";
const RELATION =
  "path representation resource { currentRevision { sequence } }";
const QUERY = `query($id: ID!) { node(id: $id) { ... on Resource {
  iri kind
  currentRevision { sequence kind capture interpreted root {
    ${NODE} relations { ${RELATION} node {
      ${NODE} relations { ${RELATION} node {
        ${NODE}
      } }
    } }
  } }
  revisions(first: 50) { edges { node { sequence kind capture } } }
  deliveryPlans { edges { node {
    status destinations { totalCount } unresolvedTargets { totalCount }
    resolvedCollections {
      collectionIri recipientCount itemCount declaredTotalItems
    }
  } } }
  dispatch { deliveryCounts {
    reserved queued sent failed permanentlyFailed abandoned
  } }
} } }`;

/** Who reads the seeded data, by a label for the report. */
export interface Viewer {
  readonly label: string;
  readonly member: Member | null;
}

/** What one viewer read of a resource: the node, or the errors. */
export interface View {
  readonly viewer: string;
  // oxlint-disable-next-line typescript/no-explicit-any
  readonly node?: Record<string, any> | null;
  readonly errors?: readonly unknown[];
}

/** A seeded resource with what every viewer read of it. */
export interface ResourceReport {
  readonly label: string;
  readonly globalId: string;
  readonly iri: string;
  readonly views: readonly View[];
}

/** A seeded case with what every viewer read of its resources. */
export interface CaseReport {
  readonly number: number;
  readonly key: string;
  readonly title: string;
  readonly resources: readonly ResourceReport[];
}

/**
 * Reads every seeded resource as every viewer through GraphQL.
 * @returns The report of every case.
 */
export async function collectReport(
  graphql: GraphqlRequest,
  viewers: readonly Viewer[],
  cases: readonly SeededCase[],
): Promise<CaseReport[]> {
  const reports: CaseReport[] = [];
  for (const { number, key, title, resources } of cases) {
    const resourceReports: ResourceReport[] = [];
    for (const { label, id, iri } of resources) {
      const resourceId = globalId("Resource", id);
      const views: View[] = [];
      for (const viewer of viewers) {
        const body = await graphql(viewer.member, QUERY, { id: resourceId });
        views.push(
          body.errors == null
            ? { viewer: viewer.label, node: body.data?.node ?? null }
            : { viewer: viewer.label, errors: body.errors },
        );
      }
      resourceReports.push({ label, globalId: resourceId, iri, views });
    }
    reports.push({ number, key, title, resources: resourceReports });
  }
  return reports;
}

/**
 * Lists the GraphQL errors in a report.
 * @returns One entry for every view that failed.
 */
export function reportErrors(reports: readonly CaseReport[]): {
  key: string;
  label: string;
  viewer: string;
  errors: readonly unknown[];
}[] {
  return reports.flatMap(({ key, resources }) =>
    resources.flatMap(({ label, views }) =>
      views.flatMap(({ viewer, errors }) =>
        errors == null ? [] : [{ key, label, viewer, errors }],
      ),
    ),
  );
}
