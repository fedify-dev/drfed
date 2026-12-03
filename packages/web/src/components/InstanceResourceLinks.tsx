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

import { fetchQuery, graphql } from "relay-runtime";
import {
  type ParentProps,
  createContext,
  createSignal,
  onCleanup,
} from "solid-js";
import { useRelayEnvironment } from "solid-relay";

import { type InstanceSearchParams, instanceResourceHref } from "~/resource.ts";

import type { InstanceResourceLinksQuery } from "./__generated__/InstanceResourceLinksQuery.graphql.ts";

interface LinkScope {
  readonly register: (id: string) => void;
  readonly href: (id: string, sequence?: number) => string | undefined;
}

export const InstanceResourceLinkScope = createContext<LinkScope>();

const linksQuery = graphql`
  query InstanceResourceLinksQuery($slug: String!, $ids: [ID!]!)
  @throwOnFieldError {
    localInstanceBySlug(slug: $slug) {
      resourcesByIds(ids: $ids) {
        id
      }
    }
  }
`;

/** @returns A document viewer boundary that checks related links in batches. */
export function InstanceResourceLinks(
  props: ParentProps<{
    slug: string;
    view: string;
    objectSearch: InstanceSearchParams;
  }>,
) {
  const environment = useRelayEnvironment();
  const [inScope, setInScope] = createSignal<ReadonlySet<string>>(new Set());
  const requested = new Set<string>();
  const pending: string[] = [];
  const subscriptions = new Set<{ unsubscribe: () => void }>();
  let disposed = false;
  function flush() {
    if (disposed) return;
    while (pending.length > 0) {
      const ids = pending.splice(0, 100);
      let current: { unsubscribe: () => void } | undefined;
      const release = () => {
        if (current !== undefined) subscriptions.delete(current);
      };
      fetchQuery<InstanceResourceLinksQuery>(environment(), linksQuery, {
        slug: props.slug,
        ids,
      }).subscribe({
        start(subscription) {
          current = subscription;
          subscriptions.add(subscription);
        },
        next(data) {
          const matches = data.localInstanceBySlug?.resourcesByIds ?? [];
          setInScope(
            (previous) =>
              new Set([...previous, ...matches.map(({ id }) => id)]),
          );
        },
        // A failed lookup leaves the external/plain reference in place.
        error: release,
        complete: release,
      });
    }
  }
  onCleanup(() => {
    disposed = true;
    for (const subscription of subscriptions) subscription.unsubscribe();
  });
  return (
    <InstanceResourceLinkScope.Provider
      value={{
        register(id) {
          if (disposed || requested.has(id)) return;
          requested.add(id);
          pending.push(id);
          if (pending.length === 1) queueMicrotask(flush);
        },
        href: (id, sequence) =>
          inScope().has(id)
            ? instanceResourceHref(
                props.slug,
                id,
                props.view,
                sequence,
                props.objectSearch,
              )
            : undefined,
      }}
    >
      {props.children}
    </InstanceResourceLinkScope.Provider>
  );
}
