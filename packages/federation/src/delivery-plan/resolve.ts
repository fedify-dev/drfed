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

// Targets are resolved one at a time, so that the budgets stop the traversal
// at the same place every time.
// oxlint-disable no-await-in-loop
import type { NewUnresolvedTarget } from "@drfed/models/delivery-plan";
import type { UnresolvedTargetReason } from "@drfed/models/schema";
import type { Context } from "@fedify/fedify";
import {
  Object as APObject,
  Collection,
  CollectionPage,
  isActor,
} from "@fedify/vocab";
import { type DocumentLoader, FetchError } from "@fedify/vocab-runtime";

import { describeError } from "../activity-delivery/queue.ts";
import type { WritingActor } from "../local-write/actor.ts";
import { instanceUrl } from "../origin.ts";
import { DocumentTooLargeError, withSizeLimit } from "./document-limit.ts";
import { isRecipientIri } from "./targets.ts";
import type {
  ActorInboxes,
  DeliveryPlanEnvironment,
  PlanOptions,
  Resolution,
  ResolvedCollection,
  ResolvedRecipient,
  Target,
} from "./types.ts";

/**
 * How many collections and pages one plan may traverse.  A target's own
 * document is fetched before its type is known, so it is charged after the
 * fetch, and only if it is a collection; every page is charged before its
 * request.
 */
const MAXIMUM_COLLECTION_REQUESTS = 64;
/**
 * How many actors one plan may look at, and how many items of one collection
 * it reads.
 */
const MAXIMUM_RECIPIENTS = 1000;
/** The compacted keys a collection or a page lists its items under. */
const ITEM_KEYS = ["items", "orderedItems"] as const;
/**
 * The largest `totalItems` kept as declared.  ActivityStreams defines
 * `totalItems` as `xsd:nonNegativeInteger`, which has no upper bound, so a
 * larger integer is valid by the vocabulary.  The bound is the largest value
 * the `integer` column `declared_total_items` and a GraphQL `Int`, a 32-bit
 * signed integer, can hold, the limit `collections.total_items` and
 * `Collection.declaredTotalItems` already have.  A valid but larger value is
 * therefore shown as not declared; a negative, fractional, or non-numeric
 * value is not a count at all.
 */
const MAXIMUM_DECLARED_TOTAL_ITEMS = 2_147_483_647;
/**
 * The schemes of an inbox an activity can be delivered to.  ActivityPub
 * delivers by an HTTP POST, and `http:` is kept for local development servers.
 */
const DELIVERABLE_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:"]);

interface Failure {
  readonly reason: UnresolvedTargetReason;
  readonly statusCode?: number | null;
  readonly error?: string | null;
}

interface Members {
  readonly members: readonly string[];
  /** Why the traversal stopped before the end of the collection. */
  readonly failure?: Failure;
}

type Lookup =
  | {
      readonly kind: "actor";
      readonly actorIri: string;
      readonly inboxes: ActorInboxes;
    }
  | {
      readonly kind: "collection";
      /** The `totalItems` the collection declares of itself, if any. */
      readonly declaredTotalItems: number | null;
      readonly load: () => Promise<Members>;
    }
  | ({ readonly kind: "unresolved" } & Failure);

class BudgetExceededError extends Error {
  constructor() {
    super(
      `The plan reached its ${MAXIMUM_COLLECTION_REQUESTS} collection requests.`,
    );
    this.name = "BudgetExceededError";
  }
}

const LIMIT_EXCEEDED: Failure = { reason: "limit_exceeded" };

/**
 * Tells what a failed fetch says of its target.
 * @returns The reason it is unresolved.
 */
export function classifyFailure(error: unknown): Failure {
  if (error instanceof BudgetExceededError) return LIMIT_EXCEEDED;
  if (error instanceof DocumentTooLargeError) {
    return { ...LIMIT_EXCEEDED, error: describeError(error) };
  }
  const statusCode =
    error instanceof FetchError ? (error.response?.status ?? null) : null;
  const reason =
    statusCode === 401 || statusCode === 403
      ? "access_denied"
      : statusCode === 404 || statusCode === 410
        ? "not_found"
        : "fetch_failed";
  return { reason, statusCode, error: describeError(error) };
}

const unresolved = (failure: Failure): Lookup => ({
  kind: "unresolved",
  ...failure,
});

/**
 * Spells a URL as Fedify does when it delivers to it, so that a destination
 * matches the inbox of the message Fedify makes, and two spellings of one
 * inbox are one destination.
 * @param value The URL as stored or fetched.
 * @returns The URL's canonical spelling, or null when it is missing or not an
 *          HTTP(S) URL.
 */
const inboxUrlOf = (value: string | null | undefined): string | null => {
  const url = value == null ? null : URL.parse(value);
  return url != null && DELIVERABLE_PROTOCOLS.has(url.protocol)
    ? url.href
    : null;
};

/**
 * Keeps both inboxes of an actor that are HTTP(S) URLs, so that which one it
 * is delivered through can be chosen once every way it was reached is known.
 * ActivityPub requires an actor to have its own inbox and makes the shared one
 * optional, so an actor without a usable inbox of its own is unresolved even
 * when it declares a shared inbox.
 * @param actorIri The actor.
 * @param inboxUrl The actor's own inbox.
 * @param sharedInbox The actor's shared inbox.
 * @returns The actor and its inboxes, or why it has none to deliver to.
 */
const actorLookup = (
  actorIri: string,
  inboxUrl: string | null | undefined,
  sharedInbox: string | null | undefined,
): Lookup => {
  const own = inboxUrlOf(inboxUrl);
  if (own == null) {
    return unresolved({
      reason: "no_inbox",
      error:
        inboxUrl == null
          ? "The actor declares no inbox."
          : `The inbox ${inboxUrl} is not an HTTP(S) URL.`,
    });
  }
  return {
    kind: "actor",
    actorIri,
    inboxes: { inboxUrl: own, sharedInboxUrl: inboxUrlOf(sharedInbox) },
  };
};

/**
 * Reads the `totalItems` a collection declares as a count.
 * @param value The `totalItems` as Fedify read it, unchecked.
 * @returns The count, or null when the value is not an integer from 0 to
 *          {@link MAXIMUM_DECLARED_TOTAL_ITEMS}.
 */
const declaredCount = (value: unknown): number | null =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= MAXIMUM_DECLARED_TOTAL_ITEMS
    ? value
    : null;

const sharedInboxOf = (document: unknown): string | null => {
  const endpoints = (document as { endpoints?: unknown } | null)?.endpoints;
  const shared = (endpoints as { sharedInbox?: unknown } | null | undefined)
    ?.sharedInbox;
  return typeof shared === "string" ? shared : null;
};

const asIri = (urls: readonly URL[]): string[] => urls.map(({ href }) => href);

const valuesOf = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : value == null ? [] : [value];

const hasNoId = (item: unknown): boolean =>
  typeof item === "object" &&
  item != null &&
  !("id" in item) &&
  !("@id" in item);

/**
 * Counts the items of a collection or a page that are embedded without an
 * `id`, which `itemIds` leaves out, from its compacted document.  It makes no
 * request, so it spends no budget.
 * @returns How many items have no `id`.
 */
async function countItemsWithoutId(
  collection: Collection,
  contextLoader: DocumentLoader,
): Promise<number> {
  const document = (await collection.toJsonLd({
    format: "compact",
    contextLoader,
  })) as Record<string, unknown>;
  return ITEM_KEYS.flatMap((key) => valuesOf(document[key])).filter(hasNoId)
    .length;
}

/**
 * Why a collection that lists items without an `id` cannot be enumerated:
 * those items name no one to deliver to.
 * @returns The failure, with how many items have no `id`.
 */
const itemsWithoutId = (count: number): Failure => ({
  reason: "not_enumerable",
  error:
    count === 1
      ? "1 item of the collection has no ID."
      : `${count} items of the collection have no ID.`,
});

/**
 * Binds a signal into every load of a document loader, so that an abort also
 * stops the loads Fedify makes through it, which pass no signal of their own.
 * @returns The loader, bound to the signal if there is one.
 */
const withSignal = (
  load: DocumentLoader,
  signal: AbortSignal | undefined,
): DocumentLoader =>
  signal == null
    ? load
    : async (url, options) => {
        signal.throwIfAborted();
        return await load(url, { ...options, signal });
      };

/**
 * Resolves the targets of a plan into recipients, reading stored actors and
 * local collections without a request, and fetching the rest with the
 * sender's key.  Nothing fetched is stored.  Each recipient keeps its own
 * inbox and the shared inbox it declares, and the collections that listed
 * it; `groupDestinations()` chooses between the inboxes.  A stored local
 * actor declares the shared inbox of its instance, as it does when served.
 * @param options The signal that stops the resolution; when it aborts, the
 *                returned promise rejects with its reason, and no failed
 *                fetch is taken for an unresolved target.
 * @returns The recipients, the collections traversed, and what is unresolved.
 */
export async function resolveTargets(
  env: DeliveryPlanEnvironment,
  sender: WritingActor,
  targets: readonly Target[],
  options: Pick<PlanOptions, "signal"> = {},
): Promise<Resolution> {
  const { db } = env;
  const { signal } = options;
  const ctx: Context<unknown> = env.federation.createContext(
    sender.origin,
    undefined,
  );
  const loader = withSignal(
    withSizeLimit(await ctx.getDocumentLoader({ identifier: sender.id })),
    signal,
  );
  const contextLoader = withSignal(ctx.contextLoader, signal);
  let requests = 0;
  const spend = () => {
    if (requests >= MAXIMUM_COLLECTION_REQUESTS) {
      throw new BudgetExceededError();
    }
    requests += 1;
  };
  const counted: DocumentLoader = async (url, loadOptions) => {
    spend();
    return await loader(url, loadOptions);
  };
  const lookups = new Map<string, Lookup>();
  const memberships = new Map<string, Members>();
  const actors = new Set<string>();
  const recipients: ResolvedRecipient[] = [];
  const failures: NewUnresolvedTarget[] = [];

  /**
   * Reads the items of a collection and of the pages from its `first`.  A
   * page that is itself a target or a member is a collection of its own
   * items, as in Fedify's `traverseCollection()`, so its `next` is not
   * followed.  Items embedded without an `id` name no one, so a collection
   * that lists any is not enumerable; such an item that is a collection is
   * not read in place.  At most {@link MAXIMUM_RECIPIENTS} items are kept,
   * and items or pages left after them leave the collection unresolved, as
   * a local collection is.  A failure met earlier, such as a limit, is told
   * instead.
   * @returns The members, and why reading stopped before the end.
   */
  async function traverse(collection: Collection): Promise<Members> {
    const members: string[] = [];
    /** @returns Whether items were left out, past the limit. */
    const take = (items: readonly string[]): boolean => {
      const room = MAXIMUM_RECIPIENTS - members.length;
      members.push(...items.slice(0, room));
      return items.length > room;
    };
    const full = () => members.length >= MAXIMUM_RECIPIENTS;
    const pageOptions = { documentLoader: counted, contextLoader };
    const pages = new Set<string>(
      [collection.id, collection.firstId].flatMap((url) =>
        url == null ? [] : [url.href],
      ),
    );
    let paged = false;
    try {
      // Pages left after the limit stay unread.
      if (
        take(asIri(collection.itemIds)) ||
        (full() && collection.firstId != null)
      ) {
        return { members, failure: LIMIT_EXCEEDED };
      }
      let withoutId = await countItemsWithoutId(collection, contextLoader);
      let page: CollectionPage | null = await collection.getFirst(pageOptions);
      while (page != null) {
        paged = true;
        if (page.id != null) pages.add(page.id.href);
        if (take(asIri(page.itemIds))) {
          return { members, failure: LIMIT_EXCEEDED };
        }
        withoutId += await countItemsWithoutId(page, contextLoader);
        const next = page.nextId?.href;
        // The last page, or one already read: nothing is left to read.
        if (next == null || pages.has(next)) break;
        if (full()) return { members, failure: LIMIT_EXCEEDED };
        pages.add(next);
        signal?.throwIfAborted();
        page = await page.getNext(pageOptions);
      }
      if (withoutId > 0) return { members, failure: itemsWithoutId(withoutId) };
    } catch (error) {
      // An abort stops the plan; it says nothing of the collection.
      signal?.throwIfAborted();
      return { members, failure: classifyFailure(error) };
    }
    const declared = declaredCount(collection.totalItems);
    const hidden =
      members.length === 0 && (declared == null ? !paged : declared > 0);
    return hidden
      ? { members, failure: { reason: "not_enumerable" } }
      : { members };
  }

  /**
   * Tells the shared inbox a local actor declares when it is served: that of
   * its instance, as Fedify composes it for the instance's origin.
   * @param host The stored authority of the actor's instance.
   * @returns The shared inbox, or null when the host does not parse.
   */
  const localSharedInbox = (host: string): string | null =>
    URL.canParse(`${env.rootOrigin.protocol}//${host}`)
      ? env.federation
          .createContext(instanceUrl(env.rootOrigin, host, "/"), undefined)
          .getInboxUri().href
      : null;

  async function localLookup(iri: string): Promise<Lookup | null> {
    const resource = await db.query.resources.findFirst({
      where: { iri },
      with: {
        actor: { with: { instance: true } },
        collection: true,
      },
    });
    if (resource?.actor != null) {
      const { actor } = resource;
      if (actor.deleted != null) return unresolved({ reason: "not_found" });
      // A local actor is stored without the document it is served as.
      const shared =
        actor.localId == null
          ? sharedInboxOf(actor.document)
          : localSharedInbox(actor.instance!.host);
      return actorLookup(iri, actor.inboxUrl, shared);
    }
    const ownerId = resource?.collection?.ownerActorId;
    if (ownerId == null) return null;
    const owner = await db.query.actors.findFirst({
      where: { id: ownerId },
      columns: { localId: true, deleted: true },
    });
    if (owner?.localId == null) return null;
    if (owner.deleted != null) return unresolved({ reason: "not_found" });
    return {
      kind: "collection",
      // What a local collection holds is read from its items, not declared.
      declaredTotalItems: null,
      async load() {
        // One row past the limit tells whether any is left unread.
        const items = await db.query.collectionItems.findMany({
          where: { collectionId: resource!.id },
          orderBy: { position: "asc", itemId: "asc" },
          with: { item: { columns: { iri: true } } },
          limit: MAXIMUM_RECIPIENTS + 1,
        });
        const members = items
          .slice(0, MAXIMUM_RECIPIENTS)
          .map(({ item }) => item!.iri);
        return items.length > MAXIMUM_RECIPIENTS
          ? { members, failure: LIMIT_EXCEEDED }
          : { members };
      },
    };
  }

  async function remoteLookup(iri: string): Promise<Lookup> {
    try {
      // Not `counted`: the type is unknown until fetched, and only a
      // collection is charged to the request budget, below.
      const { document, documentUrl } = await loader(iri);
      const object = await APObject.fromJsonLd(document, {
        documentLoader: loader,
        contextLoader,
        baseUrl: new URL(documentUrl),
      });
      // A document speaks only for the origin that served it.
      if (
        object.id != null &&
        object.id.origin !== new URL(documentUrl).origin
      ) {
        return unresolved({
          reason: "unsupported_type",
          error: `The fetched object names ${object.id.href} of another origin.`,
        });
      }
      if (isActor(object)) {
        return actorLookup(
          object.id?.href ?? iri,
          object.inboxId?.href,
          object.endpoints?.sharedInbox?.href,
        );
      }
      if (object instanceof Collection) {
        spend();
        // The parsed document is let go once its members are kept, so that a
        // plan does not hold every collection it read until it ends.
        let unread: Collection | null = object;
        return {
          kind: "collection",
          // A page's `totalItems` counts the collection it is part of.
          declaredTotalItems:
            object instanceof CollectionPage
              ? null
              : declaredCount(object.totalItems),
          async load() {
            const collection = unread;
            // `expand()` keeps the members, so a collection is read once.
            if (collection == null) throw new Error("It was already read.");
            unread = null;
            return await traverse(collection);
          },
        };
      }
      return unresolved({ reason: "unsupported_type" });
    } catch (error) {
      // An abort stops the plan; it says nothing of the target.
      signal?.throwIfAborted();
      return unresolved(classifyFailure(error));
    }
  }

  /** @returns The lookup, or the limit when no more actors may be looked at. */
  async function lookup(iri: string): Promise<Lookup> {
    signal?.throwIfAborted();
    const known = lookups.get(iri);
    if (known != null) return known;
    if (actors.size >= MAXIMUM_RECIPIENTS) return unresolved(LIMIT_EXCEEDED);
    const found = (await localLookup(iri)) ?? (await remoteLookup(iri));
    if (found.kind !== "collection") actors.add(iri);
    lookups.set(iri, found);
    return found;
  }

  const fail = (iri: string, failure: Failure, via: string | null) => {
    failures.push({
      iri,
      reason: failure.reason,
      statusCode: failure.statusCode ?? null,
      error: failure.error ?? null,
      addressedDirectly: via == null,
      viaCollectionIris: via == null ? [] : [via],
    });
  };

  /**
   * Expands one IRI, reached through the named collection `via`, or named
   * itself when `via` is null.
   * @param listedBy The collection whose items listed it; null when it is
   *                 named itself.
   * @returns Whether every collection under it was traversed to its end.
   */
  async function expand(
    iri: string,
    via: string | null,
    listedBy: string | null,
    visited: Set<string>,
    found: Set<string>,
  ): Promise<boolean> {
    signal?.throwIfAborted();
    const target = await lookup(iri);
    if (target.kind === "unresolved") {
      fail(iri, target, via);
      return target.reason !== "limit_exceeded";
    }
    if (target.kind === "actor") {
      if (!isRecipientIri(target.actorIri, sender.iri)) return true;
      found.add(target.actorIri);
      recipients.push({
        actorIri: target.actorIri,
        inboxes: target.inboxes,
        addressedDirectly: via == null,
        collectionIris: via == null ? [] : [via],
        listedByIris: listedBy == null ? [] : [listedBy],
      });
      return true;
    }
    if (visited.has(iri)) return true;
    visited.add(iri);
    let membership = memberships.get(iri);
    if (membership == null) {
      membership = await target.load();
      memberships.set(iri, membership);
    }
    // A collection that is named is recorded as what its members came through.
    const outermost = via ?? iri;
    let complete = true;
    for (const member of membership.members) {
      if (!isRecipientIri(member, sender.iri)) continue;
      if (!lookups.has(member) && actors.size >= MAXIMUM_RECIPIENTS) {
        fail(iri, LIMIT_EXCEEDED, via);
        return false;
      }
      complete =
        (await expand(member, outermost, iri, visited, found)) && complete;
    }
    if (membership.failure != null) {
      fail(iri, membership.failure, via);
      return false;
    }
    return complete;
  }

  const collections: ResolvedCollection[] = [];
  for (const { iri } of targets) {
    const found = new Set<string>();
    const complete = await expand(iri, null, null, new Set(), found);
    const named = lookups.get(iri);
    const membership = memberships.get(iri);
    if (complete && named?.kind === "collection" && membership != null) {
      collections.push({
        collectionIri: iri,
        recipientCount: found.size,
        // Every item read counts once, whether it names a recipient or not.
        itemCount: new Set(membership.members).size,
        declaredTotalItems: named.declaredTotalItems,
      });
    }
  }
  return { recipients, collections, unresolved: failures };
}
