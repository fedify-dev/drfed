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
import {
  A,
  type RouteDefinition,
  type RouteSectionProps,
  query,
  revalidate,
  useSearchParams,
} from "@solidjs/router";
import { fetchQuery, graphql } from "relay-runtime";
import { ErrorBoundary, For, Show, Suspense, createSignal } from "solid-js";
import {
  createPreloadedQuery,
  loadQuery,
  useRelayEnvironment,
} from "solid-relay";

import { ActorCard } from "~/components/ActorCard.tsx";
import { CopyButton } from "~/components/CopyButton.tsx";
import {
  InstanceActivityLog,
  LinkedInstanceDelivery,
} from "~/components/InstanceActivityLog.tsx";
import { InstanceObjectSearch } from "~/components/InstanceObjectSearch.tsx";
import {
  InstanceResources,
  resourceView,
  resourceViews,
} from "~/components/InstanceResources.tsx";
import { LoadingIndicator } from "~/components/LoadingIndicator.tsx";

import type { InstanceDetailQuery } from "./__generated__/InstanceDetailQuery.graphql.ts";

import styles from "~/styles/instance.module.css";

// Temp Query to show first 100.
const instanceDetailQuery = graphql`
  query InstanceDetailQuery($slug: String!) {
    localInstanceBySlug(slug: $slug) @catch(to: RESULT) {
      id
      slug
      instance {
        ...ActivityLogTimeline_instance
        id
        host
        url
        actors(first: 100) {
          totalCount
          edges {
            node {
              ...ActorCard_actor
            }
          }
        }
      }
    }
  }
`;

/**
 * The federation endpoints worth linking to from an instance's page.
 *
 * Built from the origin the server reports rather than from the host name
 * alone, so that a development instance links to the port it is actually
 * served on instead of an `https:` URL that answers nowhere.
 * @param origin The instance's absolute origin.
 * @returns The endpoints, in the order they are shown.
 */
function endpoints(origin: string): { label: string; url: string }[] {
  return [
    { label: "NodeInfo", url: `${origin}/nodeinfo/2.1` },
    { label: "WebFinger", url: `${origin}/.well-known/webfinger` },
    { label: "Shared inbox", url: `${origin}/inbox` },
  ];
}

const loadInstanceDetailQuery = query(
  (slug: string) =>
    loadQuery<InstanceDetailQuery>(
      useRelayEnvironment()(),
      instanceDetailQuery,
      { slug },
    ),
  "InstanceDetailQuery",
);

export const route = {
  preload({ params }) {
    if (params.slug === undefined) {
      throw new Error("Missing slug route parameter.");
    }

    return loadInstanceDetailQuery(params.slug);
  },
} satisfies RouteDefinition;

export default function InstanceDetailPage(props: RouteSectionProps) {
  const environment = useRelayEnvironment();
  const [retrying, setRetrying] = createSignal(false);
  // A failed response is stored like any other, and the preload's
  // store-or-network policy would hand it back without a request.  Fetch
  // the instance again first, so that the preload reads the new response.
  const retry = async (reset: () => void) => {
    const { slug } = props.params;
    if (slug !== undefined) {
      setRetrying(true);
      try {
        await fetchQuery<InstanceDetailQuery>(
          environment(),
          instanceDetailQuery,
          { slug },
          { fetchPolicy: "network-only" },
        ).toPromise();
      } catch {
        // The preload reports the failure again.
      } finally {
        setRetrying(false);
      }
      void revalidate(loadInstanceDetailQuery.keyFor(slug));
    }
    reset();
  };
  return (
    <ErrorBoundary
      fallback={(_, reset) => (
        <main class={styles.page}>
          <A class={styles.backLink} href="/workspace">
            ← All instances
          </A>
          <p role="alert">
            Could not load the instance.{" "}
            <button
              type="button"
              disabled={retrying()}
              onClick={() => void retry(reset)}
            >
              {retrying() ? "Retrying…" : "Retry"}
            </button>
          </p>
        </main>
      )}
    >
      <Suspense fallback={<LoadingIndicator label="Loading instance…" />}>
        <InstanceDetail slug={props.params.slug} />
      </Suspense>
    </ErrorBoundary>
  );
}

function InstanceDetail(props: { slug: string | undefined }) {
  const data = createPreloadedQuery<InstanceDetailQuery>(
    instanceDetailQuery,
    () => {
      if (props.slug === undefined) {
        throw new Error("Missing slug route parameter.");
      }
      return loadInstanceDetailQuery(props.slug);
    },
  );
  const [search, setSearch] = useSearchParams();
  const activeView = () => resourceView(search.view);
  const local = () => {
    const result = data()?.localInstanceBySlug;
    if (result?.ok === false) {
      const forbidden =
        result.errors.length > 0 &&
        result.errors.every(
          (error) =>
            typeof error === "object" &&
            error !== null &&
            "extensions" in error &&
            typeof error.extensions === "object" &&
            error.extensions !== null &&
            "code" in error.extensions &&
            error.extensions.code === "FORBIDDEN",
        );
      if (!forbidden) throw new Error("Could not load the instance.");
    }
    return result?.ok === true ? result.value : undefined;
  };
  const instanceData = () => local()?.instance;

  return (
    <Show
      when={instanceData()}
      fallback={
        <main class={styles.page}>
          <A class={styles.backLink} href="/workspace">
            <span aria-hidden="true">←</span> All instances
          </A>
          <p>
            {data()?.localInstanceBySlug.ok === false
              ? "You do not have access to this instance."
              : "Instance not found."}
          </p>
        </main>
      }
    >
      {(instance) => (
        <main class={styles.page}>
          <Title>{instance().host} — DrFed</Title>

          <A class={styles.backLink} href="/workspace">
            <span aria-hidden="true">←</span> All instances
          </A>

          <header class={styles.header}>
            <h1>{instance().host}</h1>
          </header>

          <Show
            when={typeof search.delivery === "string" && search.delivery}
            keyed
          >
            {(id) => (
              <Show when={local()?.slug} keyed>
                {(slug) => <LinkedInstanceDelivery slug={slug} id={id} />}
              </Show>
            )}
          </Show>

          <section class={styles.toolbar}>
            <A
              class={styles.createButton}
              href={`/workspace/create/${instance().id}/objects`}
            >
              <span aria-hidden="true">＋</span>
              Object
            </A>
            <A
              class={styles.createButton}
              href={`/workspace/create/${instance().id}/actors`}
            >
              <span aria-hidden="true">＋</span>
              Actor
            </A>
            <A
              class={styles.createButton}
              href={`/workspace/create/${instance().id}/raw`}
            >
              <span aria-hidden="true">＋</span>
              Raw JSON
            </A>
          </section>

          <section class={styles.details} aria-labelledby="connection-title">
            <div>
              <p class={styles.sectionLabel}>Connection record</p>
              <h2 id="connection-title">Federation endpoints</h2>
            </div>
            <dl class={styles.endpointList}>
              <For each={endpoints(instance().url)}>
                {({ label, url }) => (
                  <div>
                    <dt>{label}</dt>
                    <dd>
                      <a href={url}>{url}</a>
                      <CopyButton value={url} label={label} />
                    </dd>
                  </div>
                )}
              </For>
            </dl>
          </section>

          <section class={styles.details} aria-labelledby="resources-title">
            <h2 id="resources-title">Resources</h2>
            <fieldset class={styles.resourceViews} aria-label="Resource kind">
              <For each={resourceViews}>
                {(view) => (
                  <button
                    type="button"
                    class={styles.resourceButton}
                    aria-pressed={activeView() === view}
                    onClick={() => {
                      setSearch({ view });
                    }}
                  >
                    {view[0]?.toUpperCase()}
                    {view.slice(1)}
                  </button>
                )}
              </For>
            </fieldset>
            <Show when={local()} keyed>
              {(workspace) => (
                <Show when={activeView()} keyed>
                  {(view) => (
                    <InstanceResources
                      id={workspace.id}
                      slug={workspace.slug}
                      view={view}
                    />
                  )}
                </Show>
              )}
            </Show>
          </section>

          <Show when={local()?.slug} keyed>
            {(slug) => <InstanceObjectSearch slug={slug} view={activeView()} />}
          </Show>

          <section class={styles.actors} aria-labelledby="actors-title">
            <header class={styles.sectionHeader}>
              <div>
                <p class={styles.sectionLabel}>Local identities</p>
                <h2 id="actors-title">Actors</h2>
              </div>
              <p>{instance().actors.totalCount} registered</p>
            </header>
            <div class={styles.actorList}>
              <For each={instance().actors.edges}>
                {(edge) => <ActorCard $actor={edge.node} />}
              </For>
            </div>
          </section>
          <InstanceActivityLog $instance={instance()} />
        </main>
      )}
    </Show>
  );
}
