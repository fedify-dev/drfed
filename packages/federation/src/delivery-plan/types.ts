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

import type { Database } from "@drfed/models";
import type { NewUnresolvedTarget } from "@drfed/models/delivery-plan";
import type { ActivityDispatch, DeliveryPlan } from "@drfed/models/schema";
import type { Uuid } from "@drfed/models/uuid";
import type { Federation } from "@fedify/fedify";

import type { LocalWriteErrorType } from "../local-write/types.ts";

export interface DeliveryPlanEnvironment {
  readonly db: Database;
  readonly federation: Federation<unknown>;
  readonly rootOrigin: URL;
}

export interface PlanRequest {
  readonly activityId: Uuid;
  /** Replaces document addressing for this plan; the document stays. */
  readonly override?: {
    readonly actorIds: readonly Uuid[];
    readonly collectionIds: readonly Uuid[];
    readonly includeFollowers: boolean;
  } | null;
}

export interface PlanOptions {
  /**
   * Finds the override's resources that may not be delivery targets of the
   * sender: those the principal may not read, and those that are not
   * available to the sender's instance.  Without it, every stored resource
   * of the right kind is available.
   */
  readonly unavailableTargets?: (
    ids: readonly Uuid[],
    sender: { readonly instanceId: Uuid },
  ) => Promise<ReadonlySet<Uuid>>;
  /**
   * Finds the revisions among IDs that the principal may not read.  It is
   * given the activity's current revision before the document is read, and
   * an activity whose current revision the principal may not read fails as
   * one that does not exist does, with `activity_not_found`, so that the
   * failure tells nothing about it.  Without it, every revision is readable.
   */
  readonly unreadableRevisions?: (
    ids: readonly Uuid[],
  ) => Promise<ReadonlySet<Uuid>>;
  /**
   * Stops planning, as when the server shuts down.  An abort seen before the
   * plan is written, up to the moment the transaction that stores it holds
   * the activity's pending plan, makes `planDelivery()` reject with the
   * signal's reason; then nothing is stored and no pending plan is
   * superseded.  An abort after that point is the same as a lost response:
   * the plan is stored.
   */
  readonly signal?: AbortSignal | undefined;
}

/** Options of the operations on a stored plan: sending and cancelling it. */
export interface PlanAccessOptions {
  /**
   * Whether the principal may read the plan.  It is asked only when the
   * principal did not make the plan: one who may not read it fails as if
   * there were no plan, with `plan_not_found`, and one who may fails with
   * `not_plan_author`.  The plan's author is never asked about, so that an
   * author whose permission is gone learns why.  Without it, every plan is
   * readable.
   */
  readonly readablePlan?: (plan: DeliveryPlan) => Promise<boolean>;
}

export interface ConfirmRequest {
  readonly planId: Uuid;
  readonly idempotencyKey: Uuid;
  readonly proceedWithResolvedSubset: boolean;
}

/** An IRI that addressing or an override names. */
export interface Target {
  readonly iri: string;
}

/**
 * The inboxes of an actor, in their canonical spellings: its own, which
 * ActivityPub requires of every actor, and the shared one it may declare.
 */
export interface ActorInboxes {
  readonly inboxUrl: string;
  readonly sharedInboxUrl: string | null;
}

/**
 * What the delivered document shows a receiving server of its recipients.
 * A server that receives at a shared inbox decides whom the activity is for
 * from these alone, since `bto` and `bcc` are removed before sending.
 */
export interface Audience {
  /** The IRIs the document names in `to`, `cc`, and `audience`. */
  readonly visibleIris: ReadonlySet<string>;
  /** The sender's followers collection, if it has one. */
  readonly followersIri: string | null;
}

/** One way a recipient was reached, or every way once merged. */
export interface ResolvedRecipient {
  readonly actorIri: string;
  readonly inboxes: ActorInboxes;
  readonly addressedDirectly: boolean;
  /** The named collections it was reached through. */
  readonly collectionIris: readonly string[];
  /**
   * The collections whose items listed it, nested ones included; empty when
   * it was only named itself.
   */
  readonly listedByIris: readonly string[];
}

/** A named collection traversed to its end. */
export interface ResolvedCollection {
  readonly collectionIri: string;
  /** The distinct recipients reached through it, nested collections too. */
  readonly recipientCount: number;
  /**
   * The distinct items read from its own items and its pages, before the
   * sender and Public are left out and before nested collections are read,
   * including those that did not resolve.
   */
  readonly itemCount: number;
  /**
   * The `totalItems` its document declares; null when it declares none or
   * declares a value that is not a count from 0 to 2147483647, for a local
   * collection, and for a page, whose `totalItems` counts the collection it
   * is part of.
   */
  readonly declaredTotalItems: number | null;
}

export interface Resolution {
  /** One entry per actor, with every way it was reached. */
  readonly recipients: readonly ResolvedRecipient[];
  /** The named collections traversed to their end. */
  readonly collections: readonly ResolvedCollection[];
  /**
   * What could not be resolved, one entry per IRI with every way it was
   * named and the first failure found.  A collection that does not list its
   * members, or lists some without an IRI, is `not_enumerable`.
   */
  readonly unresolved: readonly NewUnresolvedTarget[];
}

export type DeliveryPlanErrorCode =
  | Extract<
      LocalWriteErrorType,
      | "actor_not_found"
      | "actor_not_local"
      | "actor_deleted"
      | "instance_expired"
      | "not_instance_member"
      | "membership_pending"
      | "invalid_instance_host"
      | "concurrent_write"
    >
  | "invalid_request"
  | "activity_not_found"
  | "override_target_unavailable"
  | "parameter_limit_exceeded"
  | "unsendable_document"
  | "plan_not_found"
  | "not_plan_author"
  | "plan_canceled"
  | "plan_superseded"
  | "plan_started"
  | "already_dispatched"
  | "idempotency_key_reused"
  | "unresolved_targets";

export interface DeliveryPlanError {
  readonly code: DeliveryPlanErrorCode;
  /** For people; use `code` for decisions. */
  readonly message: string;
  /** The existing dispatch, for `plan_started` and `already_dispatched`. */
  readonly dispatchId?: Uuid;
}

export type PlanOutcome =
  | { readonly ok: true; readonly plan: DeliveryPlan }
  | { readonly ok: false; readonly error: DeliveryPlanError };

export type DispatchOutcome =
  | {
      readonly ok: true;
      readonly dispatch: ActivityDispatch;
      /** Whether this request reserved it, rather than an earlier one. */
      readonly reserved: boolean;
    }
  | { readonly ok: false; readonly error: DeliveryPlanError };
