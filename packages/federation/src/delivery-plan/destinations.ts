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

import type {
  NewPlanDestination,
  NewUnresolvedTarget,
} from "@drfed/models/delivery-plan";

import type { ActorInboxes, Audience, ResolvedRecipient } from "./types.ts";

/** The inbox a recipient is delivered through. */
export interface ChosenInbox {
  readonly inboxUrl: string;
  readonly viaSharedInbox: boolean;
}

const union = (left: readonly string[], right: readonly string[]): string[] =>
  [...new Set([...left, ...right])].toSorted();

/**
 * Merges every way each actor was reached.  The inboxes are those of the
 * first way, and the rest is the union of every way.
 * @param recipients Each way a recipient was reached.
 * @returns One entry per actor.
 */
export function mergeRecipients(
  recipients: readonly ResolvedRecipient[],
): ResolvedRecipient[] {
  const merged = new Map<string, ResolvedRecipient>();
  for (const recipient of recipients) {
    const known = merged.get(recipient.actorIri);
    merged.set(recipient.actorIri, {
      ...(known ?? recipient),
      addressedDirectly:
        known?.addressedDirectly === true || recipient.addressedDirectly,
      collectionIris: union(
        known?.collectionIris ?? [],
        recipient.collectionIris,
      ),
      listedByIris: union(known?.listedByIris ?? [], recipient.listedByIris),
    });
  }
  return [...merged.values()];
}

/**
 * Tells whether the delivered document shows a receiving server that an
 * actor is a recipient: the document names the actor in `to`, `cc`, or
 * `audience`, or the actor was listed by the sender's followers collection
 * and the document names that collection there.  Public names no one.
 * @param audience What the delivered document shows.
 * @param recipient Every way the actor was reached, merged.
 * @returns Whether the actor is visible to a receiving server.
 */
export const isVisibleRecipient = (
  { visibleIris, followersIri }: Audience,
  { actorIri, listedByIris }: ResolvedRecipient,
): boolean =>
  visibleIris.has(actorIri) ||
  (followersIri != null &&
    visibleIris.has(followersIri) &&
    listedByIris.includes(followersIri));

/**
 * Chooses the inbox an actor is delivered through.  A server that receives
 * at a shared inbox finds the recipients in the document alone, so the
 * shared inbox is used only for an actor the document shows, and the actor's
 * own inbox otherwise.  An actor whose own inbox is not a URL has only its
 * shared inbox.
 * @param inboxes The actor's own and shared inboxes.
 * @param visible Whether the delivered document shows the actor.
 * @returns The inbox, and whether it is the shared one.
 */
export const chooseInbox = (
  inboxes: ActorInboxes,
  visible: boolean,
): ChosenInbox => {
  if (inboxes.inboxUrl == null) {
    return { inboxUrl: inboxes.sharedInboxUrl, viaSharedInbox: true };
  }
  return visible && inboxes.sharedInboxUrl != null
    ? { inboxUrl: inboxes.sharedInboxUrl, viaSharedInbox: true }
    : { inboxUrl: inboxes.inboxUrl, viaSharedInbox: false };
};

/**
 * Groups recipients by the inbox they are delivered through, chosen once
 * every way each actor was reached is known.
 * @param recipients Each way a recipient was reached.
 * @param audience What the delivered document shows.
 * @returns One destination per inbox, each actor in only one.
 */
export function groupDestinations(
  recipients: readonly ResolvedRecipient[],
  audience: Audience,
): NewPlanDestination[] {
  const routed = mergeRecipients(recipients).map((recipient) => ({
    recipient,
    ...chooseInbox(recipient.inboxes, isVisibleRecipient(audience, recipient)),
  }));
  return Array.from(
    Map.groupBy(routed, ({ inboxUrl }) => inboxUrl),
    ([inboxUrl, group]) => ({
      inboxUrl,
      recipients: group.map(
        ({
          viaSharedInbox,
          recipient: { actorIri, addressedDirectly, collectionIris },
        }) => ({ actorIri, addressedDirectly, viaSharedInbox, collectionIris }),
      ),
    }),
  );
}

/**
 * Merges every way each unresolved target was named.
 * @returns One entry per IRI, with the first reason found.
 */
export function mergeUnresolved(
  unresolved: readonly NewUnresolvedTarget[],
): NewUnresolvedTarget[] {
  const merged = new Map<string, NewUnresolvedTarget>();
  for (const target of unresolved) {
    const known = merged.get(target.iri);
    merged.set(target.iri, {
      ...(known ?? target),
      addressedDirectly:
        known?.addressedDirectly === true || target.addressedDirectly,
      viaCollectionIris: union(
        known?.viaCollectionIris ?? [],
        target.viaCollectionIris,
      ),
    });
  }
  return [...merged.values()];
}
