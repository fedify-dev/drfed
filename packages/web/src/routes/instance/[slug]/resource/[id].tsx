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

import { Title } from "@solidjs/meta";
import { A, type RouteSectionProps, useSearchParams } from "@solidjs/router";
import { graphql } from "relay-runtime";
import {
  ErrorBoundary,
  For,
  Show,
  Suspense,
  createMemo,
  createSignal,
} from "solid-js";
import { createLazyLoadQuery, createPaginationFragment } from "solid-relay";

import { CopyButton } from "~/components/CopyButton.tsx";
import { InstanceCollectionDetail } from "~/components/InstanceCollectionDetail.tsx";
import { InstanceResourceLinks } from "~/components/InstanceResourceLinks.tsx";
import { resourceView } from "~/components/InstanceResources.tsx";
import { LoadingIndicator } from "~/components/LoadingIndicator.tsx";
import { ResourceRevision } from "~/components/ResourceRevision.tsx";
import { ResourceTimelineEntries } from "~/components/ResourceTimeline.tsx";
import {
  type InstanceSearchParams,
  WORDING,
  instanceBrowseParams,
  instanceResourceHref,
  parseSequence,
} from "~/resource.ts";

import type { InstanceResourceHistory_query$key } from "./__generated__/InstanceResourceHistory_query.graphql.ts";
import type { InstanceResourcePageQuery } from "./__generated__/InstanceResourcePageQuery.graphql.ts";

import styles from "~/styles/resource.module.css";

const resourceQuery = graphql`
  query InstanceResourcePageQuery(
    $slug: String!
    $id: ID!
    $sequence: Int!
    $latest: Boolean!
    $exact: Boolean!
  ) @throwOnFieldError {
    ...InstanceResourceHistory_query @arguments(slug: $slug, id: $id)
    localInstanceBySlug(slug: $slug) {
      resourceEvidence(id: $id) {
        ownedLocally
        latestObservation {
          deliveryId
          sequence
        }
        outboundDeliveries {
          totalCount
          recent {
            id
            inboxUrl
            status
            created
          }
        }
      }
      resource(id: $id) {
        id
        iri
        detail {
          ... on Collection @alias(as: "collection") {
            ...InstanceCollectionDetail_collection
          }
        }
        currentRevision {
          sequence
        }
        latest: revisions(first: 1) @include(if: $latest) {
          edges {
            node {
              sequence
              ...ResourceRevision_revision
            }
          }
        }
        revision(sequence: $sequence) @include(if: $exact) {
          sequence
          ...ResourceRevision_revision
        }
      }
    }
  }
`;

export default function InstanceResourcePage(props: RouteSectionProps) {
  const [search] = useSearchParams<
    InstanceSearchParams & { view?: string; revision?: string }
  >();
  const slug = () => props.params.slug ?? "";
  const view = () => resourceView(search.view);
  const target = createMemo(() => {
    const { id } = props.params;
    return id === undefined ? undefined : { id, slug: slug() };
  });
  return (
    <main class={styles.page}>
      <Title>Resource — DrFed</Title>
      <A
        class={styles.backLink}
        href={`/instance/${encodeURIComponent(slug())}?${instanceBrowseParams(view(), search)}`}
      >
        ← Instance resources
      </A>
      <Show when={target()} keyed>
        {(resource) => (
          <ErrorBoundary
            fallback={<p role="alert">Unable to load this resource.</p>}
          >
            <Suspense fallback={<LoadingIndicator label="Loading resource…" />}>
              <ScopedHistory
                slug={resource.slug}
                id={resource.id}
                view={view()}
                revision={search.revision}
                objectSearch={search}
              />
            </Suspense>
          </ErrorBoundary>
        )}
      </Show>
    </main>
  );
}

function ScopedHistory(props: {
  slug: string;
  id: string;
  view: string;
  revision: string | undefined;
  objectSearch: InstanceSearchParams;
}) {
  const sequence = () =>
    props.revision === undefined ? undefined : parseSequence(props.revision);
  const data = createLazyLoadQuery<InstanceResourcePageQuery>(
    resourceQuery,
    () => ({
      slug: props.slug,
      id: props.id,
      sequence: sequence() ?? 1,
      latest: props.revision === undefined,
      exact: sequence() !== undefined,
    }),
  );
  const href = (revision?: number) =>
    instanceResourceHref(
      props.slug,
      props.id,
      props.view,
      revision,
      props.objectSearch,
    );
  const deliveryHref = (delivery: string) => {
    const params = instanceBrowseParams(props.view, props.objectSearch);
    params.set("delivery", delivery);
    return `/instance/${encodeURIComponent(props.slug)}?${params}#delivery-observation`;
  };
  const evidence = () => data()?.localInstanceBySlug?.resourceEvidence;

  return (
    <Show
      when={data()?.localInstanceBySlug?.resource}
      fallback={<p>Resource not found in this instance.</p>}
    >
      {(resource) => {
        const selected = () =>
          props.revision === undefined
            ? resource().latest?.edges[0]?.node
            : resource().revision;
        const head = () => resource().currentRevision?.sequence;
        return (
          <>
            <Title>{resource().iri} — DrFed</Title>
            <header class={styles.header}>
              <h1>{resource().iri}</h1>
              <CopyButton value={resource().iri} label="resource IRI" />
            </header>
            <Show when={evidence()}>
              {(association) => (
                <div>
                  <Show when={association().ownedLocally}>
                    <p>Owned by a local actor on this instance.</p>
                  </Show>
                  <Show when={association().latestObservation}>
                    {(observation) => (
                      <p>
                        Received by this instance.{" "}
                        <A href={deliveryHref(observation().deliveryId)}>
                          View the latest inbound delivery
                        </A>
                        {" · "}
                        <A href={href(observation().sequence)}>
                          Revision {observation().sequence} preserved by that
                          delivery
                        </A>
                      </p>
                    )}
                  </Show>
                  <Show when={association().outboundDeliveries}>
                    {(sent) => (
                      <Show
                        when={sent().totalCount > 0}
                        fallback={
                          <p>
                            No deliveries of this activity from this instance
                            are recorded.
                          </p>
                        }
                      >
                        <p>
                          Sent by this instance in {sent().totalCount}{" "}
                          {sent().totalCount === 1 ? "delivery" : "deliveries"}
                          <Show when={sent().totalCount > sent().recent.length}>
                            ; the latest {sent().recent.length} are listed
                          </Show>
                          .
                        </p>
                        <ul>
                          <For each={sent().recent}>
                            {(delivery) => (
                              <li>
                                <A href={deliveryHref(delivery.id)}>
                                  {delivery.inboxUrl}
                                </A>
                                {" · "}
                                {delivery.status}
                                {" · "}
                                <time dateTime={delivery.created}>
                                  {delivery.created}
                                </time>
                              </li>
                            )}
                          </For>
                        </ul>
                      </Show>
                    )}
                  </Show>
                </div>
              )}
            </Show>
            <div class={styles.railLayout}>
              <section class={styles.panel}>
                <h2>History</h2>
                <Show when={data()}>
                  {(root) => (
                    <InstanceResourceHistory
                      $query={root()}
                      selected={selected()?.sequence}
                      href={href}
                    />
                  )}
                </Show>
              </section>
              <section class={styles.panel}>
                <Show
                  when={selected()}
                  keyed
                  fallback={
                    <Show
                      when={props.revision !== undefined}
                      fallback={
                        <Show when={resource().detail?.collection}>
                          {(collection) => (
                            <InstanceCollectionDetail
                              $collection={collection()}
                              slug={props.slug}
                              view={props.view}
                              objectSearch={props.objectSearch}
                            />
                          )}
                        </Show>
                      }
                    >
                      <p class={styles.notice}>
                        {WORDING.missingRevision}{" "}
                        <A href={href()}>{WORDING.showLatest}</A>
                      </p>
                    </Show>
                  }
                >
                  {(revision) => (
                    <InstanceResourceLinks
                      slug={props.slug}
                      view={props.view}
                      objectSearch={props.objectSearch}
                    >
                      <ResourceRevision
                        $revision={revision}
                        head={revision.sequence === head()}
                      />
                    </InstanceResourceLinks>
                  )}
                </Show>
              </section>
            </div>
          </>
        );
      }}
    </Show>
  );
}

function InstanceResourceHistory(props: {
  $query: InstanceResourceHistory_query$key;
  selected: number | undefined;
  href: (sequence: number) => string;
}) {
  const page = createPaginationFragment(
    // Starting at Query keeps the instance lookup in Relay's refetch.
    graphql`
      fragment InstanceResourceHistory_query on Query
      @throwOnFieldError
      @argumentDefinitions(
        slug: { type: "String!" }
        id: { type: "ID!" }
        count: { type: "Int", defaultValue: 20 }
        cursor: { type: "String" }
      )
      @refetchable(queryName: "InstanceResourceHistoryPaginationQuery") {
        localInstanceBySlug(slug: $slug) {
          resource(id: $id) {
            currentRevision {
              sequence
            }
            revisions(first: $count, after: $cursor)
              @connection(key: "InstanceResourceHistory_revisions") {
              edges {
                node {
                  id
                  sequence
                  kind
                  capture
                  backfilled
                  created
                }
              }
            }
          }
        }
      }
    `,
    () => props.$query,
  );
  const [failed, setFailed] = createSignal(false);
  function loadOlder() {
    if (!page.hasNext || page.isLoadingNext) return;
    setFailed(false);
    page.loadNext(20, {
      onComplete(error) {
        if (error) setFailed(true);
      },
    });
  }
  return (
    <Show when={page()?.localInstanceBySlug?.resource}>
      {(resource) => (
        <>
          <Show
            when={resource().revisions.edges.length > 0}
            fallback={<p>No saved revisions.</p>}
          >
            <ResourceTimelineEntries
              revisions={resource().revisions.edges.map(({ node }) => node)}
              head={resource().currentRevision?.sequence}
              selected={props.selected}
              complete={!page.hasNext}
              href={props.href}
            />
          </Show>
          <Show when={page.isLoadingNext}>
            <LoadingIndicator label="Loading older revisions…" />
          </Show>
          <Show when={failed()}>
            <p role="alert">Could not load older revisions.</p>
          </Show>
          <Show when={page.hasNext && !page.isLoadingNext}>
            <button type="button" class={styles.loadMore} onClick={loadOlder}>
              {failed() ? "Retry" : "Load older revisions"}
            </button>
          </Show>
        </>
      )}
    </Show>
  );
}
