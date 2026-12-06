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

import { graphql } from "relay-runtime";
import { ErrorBoundary, Show, Suspense } from "solid-js";
import { createLazyLoadQuery } from "solid-relay";

import type { ActivityLogTimeline_instance$key } from "./__generated__/ActivityLogTimeline_instance.graphql.ts";
import type { InstanceActivityLogObservationQuery } from "./__generated__/InstanceActivityLogObservationQuery.graphql.ts";
import { ActivityLogBox } from "./ActivityLogBox.tsx";
import { ActivityLogTimeline } from "./ActivityLogTimeline.tsx";
import { LoadingIndicator } from "./LoadingIndicator.tsx";

/**
 * Displays the instance's incoming and outgoing delivery logs.
 * @returns The activity log section with a shared chronological timeline.
 */
export function InstanceActivityLog(props: {
  $instance: ActivityLogTimeline_instance$key;
}) {
  return (
    <section aria-labelledby="activity-log-title">
      <h2 id="activity-log-title">Activity log</h2>
      <ErrorBoundary
        fallback={
          <p>
            Activity logs could not be loaded. Access requires instance
            membership or administrator permissions.
          </p>
        }
      >
        <ActivityLogTimeline $instance={props.$instance} />
      </ErrorBoundary>
    </section>
  );
}

/** @returns A linked delivery, without searching through the paginated activity log. */
function InstanceDeliveryObservation(props: { slug: string; id: string }) {
  const data = createLazyLoadQuery<InstanceActivityLogObservationQuery>(
    graphql`
      query InstanceActivityLogObservationQuery($slug: String!, $id: ID!)
      @throwOnFieldError {
        localInstanceBySlug(slug: $slug) {
          activityDelivery(id: $id) {
            ...ActivityLogBox_log
          }
        }
      }
    `,
    () => ({ slug: props.slug, id: props.id }),
  );
  return (
    <Show
      when={data()?.localInstanceBySlug?.activityDelivery}
      fallback={<p>Delivery not found in this instance.</p>}
    >
      {(delivery) => <ActivityLogBox $log={delivery()} />}
    </Show>
  );
}

/** @returns A separate panel for an explicitly linked activity observation. */
export function LinkedInstanceDelivery(props: { slug: string; id: string }) {
  return (
    <section
      id="delivery-observation"
      aria-labelledby="delivery-observation-title"
    >
      <h2 id="delivery-observation-title">Delivery observation</h2>
      <ErrorBoundary
        fallback={<p role="alert">Could not load this delivery observation.</p>}
      >
        <Suspense fallback={<LoadingIndicator label="Loading delivery…" />}>
          <InstanceDeliveryObservation slug={props.slug} id={props.id} />
        </Suspense>
      </ErrorBoundary>
    </section>
  );
}
