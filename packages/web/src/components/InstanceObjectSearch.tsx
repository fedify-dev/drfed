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
import { A } from "@solidjs/router";
import { graphql } from "relay-runtime";
import { ErrorBoundary, For, Show, Suspense, createSignal } from "solid-js";
import {
  type PreloadedQuery,
  createPreloadedQuery,
  createQueryLoader,
} from "solid-relay";

import { instanceResourceHref } from "~/resource.ts";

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
  const [reference, load, dispose] =
    createQueryLoader<InstanceObjectSearchQuery>(searchQuery);
  const [syntaxError, setSyntaxError] = createSignal<string>();

  function submit(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault();
    const text = new FormData(event.currentTarget).get("query");
    if (typeof text !== "string" || text.trim() === "") {
      dispose();
      setSyntaxError("Enter a search query.");
      return;
    }
    const parsed = queryParser.run(text);
    if (parsed.isError) {
      dispose();
      setSyntaxError(parsed.error);
      return;
    }
    setSyntaxError();
    load({
      slug: props.slug,
      asOf: new Date().toISOString(),
      expression: toGraphQLInput(parsed.result),
    });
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
