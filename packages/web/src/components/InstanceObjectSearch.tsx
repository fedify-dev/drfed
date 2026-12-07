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

import { toGraphQLInput } from "@drfed/graphql/search-expression-wire";
import { queryParser } from "@drfed/search-query";
import { A, useSearchParams } from "@solidjs/router";
import { graphql } from "relay-runtime";
import {
  ErrorBoundary,
  For,
  Show,
  Suspense,
  createEffect,
  createSignal,
  on,
} from "solid-js";
import {
  type PreloadedQuery,
  createPreloadedQuery,
  createQueryLoader,
} from "solid-relay";

import {
  INSTANCE_QUERY_PARAM,
  type InstanceSearchParams,
  instanceResourceHref,
} from "~/resource.ts";

import type { InstanceObjectSearchQuery } from "./__generated__/InstanceObjectSearchQuery.graphql.ts";
import { LoadingIndicator } from "./LoadingIndicator.tsx";

import styles from "~/styles/instance.module.css";

const searchQuery = graphql`
  query InstanceObjectSearchQuery(
    $slug: String!
    $asOf: DateTime!
    $expression: SearchExpressionInput!
  ) @throwOnFieldError {
    localInstanceBySlug(slug: $slug) {
      searchObjects(expression: $expression, asOf: $asOf, first: 20) {
        pageInfo {
          hasNextPage
        }
        edges {
          node {
            revision {
              sequence
              resource {
                id
                iri
              }
            }
          }
        }
      }
    }
  }
`;

/** @returns A plain query form and links to exact matched revisions. */
export function InstanceObjectSearch(props: { slug: string; view: string }) {
  const [search, setSearch] = useSearchParams<InstanceSearchParams>();
  const [reference, load, dispose] =
    createQueryLoader<InstanceObjectSearchQuery>(searchQuery);
  const [draft, setDraft] = createSignal("");
  const [syntaxError, setSyntaxError] = createSignal<string>();
  const text = () => {
    const query = search[INSTANCE_QUERY_PARAM];
    return typeof query === "string" ? query : "";
  };
  const cutoff = () => search.asOf;

  createEffect(
    on([text, cutoff, () => props.slug], ([query, asOf, slug]) => {
      setDraft(query);
      setSyntaxError();
      dispose();
      if (query.trim() === "") return;

      const parsed = queryParser.run(query);
      if (parsed.isError) {
        setSyntaxError(parsed.error);
        return;
      }
      if (asOf === undefined) {
        // A link with only q starts a new search. Pin its cutoff in place.
        setSearch({ asOf: new Date().toISOString() }, { replace: true });
        return;
      }
      const instant = typeof asOf === "string" ? new Date(asOf) : undefined;
      if (
        instant === undefined ||
        !Number.isFinite(instant.getTime()) ||
        instant.toISOString() !== asOf
      ) {
        setSyntaxError(
          "Invalid search cutoff. Submit the query to search again.",
        );
        return;
      }
      load({
        slug,
        asOf: instant.toISOString(),
        expression: toGraphQLInput(parsed.result),
      });
    }),
  );

  function submit(event: SubmitEvent) {
    event.preventDefault();
    const query = draft();
    if (query.trim() === "") {
      setSyntaxError("Enter a search query.");
      return;
    }
    const parsed = queryParser.run(query);
    if (parsed.isError) {
      setSyntaxError(parsed.error);
      return;
    }
    // Solid Router merges these values via URLSearchParams, preserving view.
    setSearch({
      [INSTANCE_QUERY_PARAM]: query,
      asOf: new Date().toISOString(),
    });
  }

  function clear() {
    setDraft("");
    setSyntaxError();
    setSearch({ [INSTANCE_QUERY_PARAM]: undefined, asOf: undefined });
  }

  return (
    <section class={styles.details} aria-labelledby="object-search-title">
      <h2 id="object-search-title">Search objects</h2>
      <form onSubmit={submit}>
        <div class={styles.searchForm}>
          <label>
            Search expression
            <input
              id="object-search-query"
              name="query"
              type="search"
              value={draft()}
              onInput={(event) => setDraft(event.currentTarget.value)}
              placeholder={
                '.<https://www.w3.org/ns/activitystreams#content> ~= "hello"'
              }
              aria-invalid={syntaxError() !== undefined}
              aria-describedby={
                syntaxError() === undefined
                  ? "object-search-help"
                  : "object-search-help object-search-error"
              }
            />
          </label>
          <button type="submit" class={styles.resourceButton}>
            Search
          </button>
          <Show when={text() !== ""}>
            <button type="button" class={styles.resourceButton} onClick={clear}>
              Clear
            </button>
          </Show>
        </div>
        <p id="object-search-help">
          Searches object revisions as of the time you submit.
        </p>
        <Show when={syntaxError()}>
          <p id="object-search-error" role="alert">
            {syntaxError()}
          </p>
        </Show>
      </form>
      <Show when={reference()} keyed>
        {(query) => (
          <ErrorBoundary
            fallback={
              <p role="alert">
                Could not search objects. Try submitting again.
              </p>
            }
          >
            <Suspense
              fallback={<LoadingIndicator label="Searching objects…" />}
            >
              <SearchResults
                query={query}
                slug={props.slug}
                view={props.view}
                objectSearch={search}
              />
            </Suspense>
          </ErrorBoundary>
        )}
      </Show>
    </section>
  );
}

function SearchResults(props: {
  query: PreloadedQuery<InstanceObjectSearchQuery>;
  slug: string;
  view: string;
  objectSearch: InstanceSearchParams;
}) {
  const data = createPreloadedQuery(searchQuery, () => props.query);
  return (
    <Show
      when={data()?.localInstanceBySlug?.searchObjects}
      fallback={<p>Instance not found.</p>}
    >
      {(results) => (
        <Show
          when={results().edges.length > 0}
          fallback={<p>No objects matched.</p>}
        >
          <ul class={styles.resourceList} aria-label="Search results">
            <For each={results().edges}>
              {({ node: { revision } }) => (
                <li>
                  <A
                    href={instanceResourceHref(
                      props.slug,
                      revision.resource.id,
                      props.view,
                      revision.sequence,
                      props.objectSearch,
                    )}
                  >
                    {revision.resource.iri} — revision {revision.sequence}
                  </A>
                </li>
              )}
            </For>
          </ul>
          <Show when={results().pageInfo.hasNextPage}>
            <p>
              Showing the first 20 matches. Narrow your query to see other
              results.
            </p>
          </Show>
        </Show>
      )}
    </Show>
  );
}
