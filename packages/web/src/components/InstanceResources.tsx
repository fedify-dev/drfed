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

import { A } from "@solidjs/router";
import { graphql } from "relay-runtime";
import { ErrorBoundary, For, Show, Suspense, createSignal } from "solid-js";
import { createLazyLoadQuery, createPaginationFragment } from "solid-relay";

import { instanceResourceHref } from "~/resource.ts";

import type { InstanceResourcesActivities_instance$key } from "./__generated__/InstanceResourcesActivities_instance.graphql.ts";
import type { InstanceResourcesCollections_instance$key } from "./__generated__/InstanceResourcesCollections_instance.graphql.ts";
import type { InstanceResourcesObjects_instance$key } from "./__generated__/InstanceResourcesObjects_instance.graphql.ts";
import type { InstanceResourcesQuery } from "./__generated__/InstanceResourcesQuery.graphql.ts";
import { LoadingIndicator } from "./LoadingIndicator.tsx";

import styles from "~/styles/instance.module.css";

export const resourceViews = ["activities", "objects", "collections"] as const;
type ResourceView = (typeof resourceViews)[number];

/** @returns The supported view named by the URL, or the default view. */
export function resourceView(value: unknown): ResourceView {
  return resourceViews.find((view) => view === value) ?? "activities";
}

const pageSize = 20;

/** @returns The selected resource list, with its own loading and error states. */
export function InstanceResources(props: {
  id: string;
  slug: string;
  view: ResourceView;
}) {
  const [fetchKey, setFetchKey] = createSignal(0);
  return (
    <ErrorBoundary
      fallback={(_, reset) => (
        <p role="alert">
          Could not load {props.view}.{" "}
          <button
            type="button"
            class={styles.resourceButton}
            onClick={() => {
              setFetchKey((key) => key + 1);
              reset();
            }}
          >
            Retry
          </button>
        </p>
      )}
    >
      <Suspense
        fallback={<LoadingIndicator label={`Loading ${props.view}…`} />}
      >
        <SelectedResources
          id={props.id}
          slug={props.slug}
          view={props.view}
          fetchKey={fetchKey()}
        />
      </Suspense>
    </ErrorBoundary>
  );
}

function SelectedResources(props: {
  id: string;
  slug: string;
  view: ResourceView;
  fetchKey: number;
}) {
  const data = createLazyLoadQuery<InstanceResourcesQuery>(
    graphql`
      query InstanceResourcesQuery(
        $id: ID!
        $activities: Boolean!
        $objects: Boolean!
        $collections: Boolean!
      ) @throwOnFieldError {
        node(id: $id) {
          ... on LocalInstance @alias(as: "instance") {
            ...InstanceResourcesActivities_instance
              @include(if: $activities)
              @alias(as: "activitiesView")
            ...InstanceResourcesObjects_instance
              @include(if: $objects)
              @alias(as: "objectsView")
            ...InstanceResourcesCollections_instance
              @include(if: $collections)
              @alias(as: "collectionsView")
          }
        }
      }
    `,
    () => ({
      id: props.id,
      activities: props.view === "activities",
      objects: props.view === "objects",
      collections: props.view === "collections",
    }),
    {
      fetchPolicy: () =>
        props.fetchKey === 0 ? "store-or-network" : "network-only",
    },
  );
  return (
    <Show when={data()?.node?.instance} fallback={<p>Instance not found.</p>}>
      {(instance) => (
        <>
          <Show when={instance().activitiesView}>
            {(view) => <Activities instance={view()} slug={props.slug} />}
          </Show>
          <Show when={instance().objectsView}>
            {(view) => <Objects instance={view()} slug={props.slug} />}
          </Show>
          <Show when={instance().collectionsView}>
            {(view) => <Collections instance={view()} slug={props.slug} />}
          </Show>
        </>
      )}
    </Show>
  );
}

function Activities(props: {
  instance: InstanceResourcesActivities_instance$key;
  slug: string;
}) {
  const page = createPaginationFragment(
    graphql`
      fragment InstanceResourcesActivities_instance on LocalInstance
      @throwOnFieldError
      @argumentDefinitions(
        count: { type: "Int", defaultValue: 20 }
        cursor: { type: "String" }
      )
      @refetchable(queryName: "InstanceResourcesActivitiesPaginationQuery") {
        activities(first: $count, after: $cursor)
          @connection(key: "InstanceResourcesActivities_activities") {
          edges {
            node {
              id
              iri
            }
          }
        }
      }
    `,
    () => props.instance,
  );
  return (
    <ResourceRows
      view="activities"
      slug={props.slug}
      page={page}
      edges={page()?.activities.edges ?? []}
    />
  );
}

function Objects(props: {
  instance: InstanceResourcesObjects_instance$key;
  slug: string;
}) {
  const page = createPaginationFragment(
    graphql`
      fragment InstanceResourcesObjects_instance on LocalInstance
      @throwOnFieldError
      @argumentDefinitions(
        count: { type: "Int", defaultValue: 20 }
        cursor: { type: "String" }
      )
      @refetchable(queryName: "InstanceResourcesObjectsPaginationQuery") {
        objects(first: $count, after: $cursor)
          @connection(key: "InstanceResourcesObjects_objects") {
          edges {
            node {
              id
              iri
            }
          }
        }
      }
    `,
    () => props.instance,
  );
  return (
    <ResourceRows
      view="objects"
      slug={props.slug}
      page={page}
      edges={page()?.objects.edges ?? []}
    />
  );
}

function Collections(props: {
  instance: InstanceResourcesCollections_instance$key;
  slug: string;
}) {
  const page = createPaginationFragment(
    graphql`
      fragment InstanceResourcesCollections_instance on LocalInstance
      @throwOnFieldError
      @argumentDefinitions(
        count: { type: "Int", defaultValue: 20 }
        cursor: { type: "String" }
      )
      @refetchable(queryName: "InstanceResourcesCollectionsPaginationQuery") {
        collections(first: $count, after: $cursor)
          @connection(key: "InstanceResourcesCollections_collections") {
          edges {
            node {
              id
              iri
            }
          }
        }
      }
    `,
    () => props.instance,
  );
  return (
    <ResourceRows
      view="collections"
      slug={props.slug}
      page={page}
      edges={page()?.collections.edges ?? []}
    />
  );
}

function ResourceRows(props: {
  slug: string;
  view: ResourceView;
  edges: readonly { node: { id: string; iri: string } }[];
  page: {
    hasNext: boolean;
    isLoadingNext: boolean;
    loadNext: (
      count: number,
      options: { onComplete: (error: Error | null) => void },
    ) => unknown;
  };
}) {
  const [failed, setFailed] = createSignal(false);
  function loadMore() {
    if (!props.page.hasNext || props.page.isLoadingNext) return;
    setFailed(false);
    props.page.loadNext(pageSize, {
      onComplete: (error) => {
        setFailed(Boolean(error));
      },
    });
  }
  return (
    <>
      <Show
        when={props.edges.length > 0}
        fallback={<p>No {props.view} yet.</p>}
      >
        <ul class={styles.resourceList}>
          <For each={props.edges}>
            {({ node }) => (
              <li>
                <A href={instanceResourceHref(props.slug, node.id, props.view)}>
                  {node.iri}
                </A>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={failed()}>
        <p role="alert">
          Could not load more {props.view}.{" "}
          <button
            type="button"
            class={styles.resourceButton}
            onClick={loadMore}
          >
            Retry
          </button>
        </p>
      </Show>
      <Show when={props.page.isLoadingNext}>
        <LoadingIndicator label={`Loading more ${props.view}…`} />
      </Show>
      <Show when={props.page.hasNext && !props.page.isLoadingNext && !failed()}>
        <button type="button" class={styles.resourceButton} onClick={loadMore}>
          Load more {props.view}
        </button>
      </Show>
    </>
  );
}
