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
import { For, Show } from "solid-js";
import { createFragment } from "solid-relay";

import { actorLabel } from "~/label.ts";
import { type InstanceSearchParams, instanceResourceHref } from "~/resource.ts";

import type { InstanceCollectionDetail_collection$key } from "./__generated__/InstanceCollectionDetail_collection.graphql.ts";

import styles from "~/styles/resource.module.css";

/**
 * Shows a collection's typed details: its owner and its readable members.
 * For a collection without revisions, such as an actor's managed
 * `followers` or `outbox`, this is all there is to show.
 * @returns The owner, the member count, and the first 20 members.
 */
export function InstanceCollectionDetail(props: {
  $collection: InstanceCollectionDetail_collection$key;
  slug: string;
  view: string;
  objectSearch: InstanceSearchParams;
}) {
  const collection = createFragment(
    graphql`
      fragment InstanceCollectionDetail_collection on Collection
      @throwOnFieldError {
        type
        owner {
          id
          handle
          iri
        }
        totalCount
        items(first: 20) {
          edges {
            node {
              id
              iri
              detail {
                ... on Actor @alias(as: "actor") {
                  id
                  handle
                  iri
                }
              }
            }
          }
        }
      }
    `,
    () => props.$collection,
  );
  return (
    <Show when={collection()}>
      {(data) => (
        <div>
          <p>
            {data().type} with no saved revisions.{" "}
            <Show
              when={data().owner}
              fallback={<>Its owner is not available.</>}
            >
              {(owner) => (
                <>
                  Owned by{" "}
                  <A href={`/actor/${encodeURIComponent(owner().id)}`}>
                    {actorLabel(owner())}
                  </A>
                  .
                </>
              )}
            </Show>
          </p>
          <Show
            when={data().totalCount > 0}
            fallback={
              <p class={styles.empty}>No readable members are stored.</p>
            }
          >
            <p>
              {data().totalCount} readable{" "}
              {data().totalCount === 1 ? "member" : "members"}
              <Show when={data().totalCount > data().items.edges.length}>
                ; the first {data().items.edges.length} are listed
              </Show>
              .
            </p>
            <ul>
              <For each={data().items.edges}>
                {({ node }) => (
                  <li>
                    <Show
                      when={node.detail?.actor}
                      fallback={
                        <A
                          href={instanceResourceHref(
                            props.slug,
                            node.id,
                            props.view,
                            undefined,
                            props.objectSearch,
                          )}
                        >
                          {node.iri}
                        </A>
                      }
                    >
                      {(actor) => (
                        <A href={`/actor/${encodeURIComponent(actor().id)}`}>
                          {actorLabel(actor())}
                        </A>
                      )}
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </div>
      )}
    </Show>
  );
}
