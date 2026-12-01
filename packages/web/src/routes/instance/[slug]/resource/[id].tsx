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
import { ErrorBoundary, Show, Suspense } from "solid-js";
import { createLazyLoadQuery } from "solid-relay";

import { CopyButton } from "~/components/CopyButton.tsx";
import { resourceView } from "~/components/InstanceResources.tsx";
import { LoadingIndicator } from "~/components/LoadingIndicator.tsx";
import { ResourceRevision } from "~/components/ResourceRevision.tsx";
import { ResourceTimelineEntries } from "~/components/ResourceTimeline.tsx";
import { WORDING, instanceResourceHref, parseSequence } from "~/resource.ts";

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
    localInstanceBySlug(slug: $slug) {
      resource(id: $id) {
        id
        iri
        currentRevision {
          sequence
        }
        revisions(first: 20) {
          pageInfo {
            hasNextPage
          }
          edges {
            node {
              sequence
              kind
              capture
              backfilled
              created
            }
          }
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
  const [search] = useSearchParams<{ view?: string; revision?: string }>();
  const slug = () => props.params.slug ?? "";
  const view = () => resourceView(search.view);
  return (
    <main class={styles.page}>
      <Title>Resource — DrFed</Title>
      <A
        class={styles.backLink}
        href={`/instance/${encodeURIComponent(slug())}?view=${view()}`}
      >
        ← Instance resources
      </A>
      <Show when={props.params.id} keyed>
        {(id) => (
          <ErrorBoundary
            fallback={<p role="alert">Unable to load this resource.</p>}
          >
            <Suspense fallback={<LoadingIndicator label="Loading resource…" />}>
              <ScopedHistory
                slug={slug()}
                id={id}
                view={view()}
                revision={search.revision}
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
    instanceResourceHref(props.slug, props.id, props.view, revision);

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
            <div class={styles.railLayout}>
              <section class={styles.panel}>
                <h2>History</h2>
                <Show
                  when={resource().revisions.edges.length > 0}
                  fallback={<p>No revisions to show</p>}
                >
                  <ResourceTimelineEntries
                    revisions={resource().revisions.edges.map(
                      ({ node }) => node,
                    )}
                    head={head()}
                    selected={selected()?.sequence}
                    complete={!resource().revisions.pageInfo.hasNextPage}
                    href={href}
                  />
                </Show>
              </section>
              <section class={styles.panel}>
                <Show
                  when={selected()}
                  fallback={
                    <Show when={props.revision !== undefined}>
                      <p class={styles.notice}>
                        {WORDING.missingRevision}{" "}
                        <A href={href()}>{WORDING.showLatest}</A>
                      </p>
                    </Show>
                  }
                >
                  {(revision) => (
                    <ResourceRevision
                      $revision={revision()}
                      head={revision().sequence === head()}
                    />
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
