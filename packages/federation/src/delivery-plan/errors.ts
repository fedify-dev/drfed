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

import type { DeliveryPlan } from "@drfed/models/schema";
import { type Uuid, areUuidsEqual } from "@drfed/models/uuid";

import type { LocalWriteError, WritePrincipal } from "../local-write/types.ts";
import type {
  DeliveryPlanError,
  DeliveryPlanErrorCode,
  PlanAccessOptions,
} from "./types.ts";

const MESSAGES = {
  invalid_request: "The request is malformed.",
  activity_not_found: "No readable stored activity has the ID.",
  override_target_unavailable: "An override target is not available.",
  parameter_limit_exceeded:
    "The override names more targets than the database driver can look up " +
    "at once; planning stopped without storing a plan.",
  unsendable_document: "The activity's document cannot be sent.",
  plan_not_found: "No readable delivery plan has the ID.",
  not_plan_author: "Only the account that made the plan may use it.",
  plan_canceled: "The plan was canceled.",
  plan_superseded: "A newer plan of the activity superseded this one.",
  plan_started: "The plan was already confirmed.",
  already_dispatched: "The activity already has a dispatch.",
  idempotency_key_reused: "The idempotency key was used for another plan.",
  unresolved_targets:
    "The plan has unresolved targets; confirm sending to the resolved subset.",
  concurrent_write:
    "A concurrent request got in the way; send the same request again.",
} as const satisfies Partial<Record<DeliveryPlanErrorCode, string>>;

export const planError = (
  code: keyof typeof MESSAGES,
  dispatchId?: Uuid,
): DeliveryPlanError => ({
  code,
  message: MESSAGES[code],
  ...(dispatchId == null ? {} : { dispatchId }),
});

/**
 * Why a plan that is no longer pending cannot be used.
 * @returns The failure of its status.
 */
export const statusError = (
  status: Exclude<DeliveryPlan["status"], "pending">,
  dispatchId?: Uuid,
): DeliveryPlanError =>
  status === "started"
    ? planError("plan_started", dispatchId)
    : planError(status === "canceled" ? "plan_canceled" : "plan_superseded");

/**
 * Why the principal may not send or cancel a plan another account made.  A
 * principal who may not read the plan learns no more than of a plan that
 * does not exist.
 * @param plan The plan.
 * @param principal Who sends or cancels it.
 * @param options Whether the principal may read the plan.
 * @returns The failure, or null for the plan's author, whatever the author
 *          may read.
 */
export async function authorError(
  plan: DeliveryPlan,
  principal: WritePrincipal,
  options: PlanAccessOptions,
): Promise<DeliveryPlanError | null> {
  if (areUuidsEqual(plan.accountId, principal.accountId)) return null;
  const readable = (await options.readablePlan?.(plan)) ?? true;
  return planError(readable ? "not_plan_author" : "plan_not_found");
}

/**
 * The refusal of {@link findWritingActor} as a delivery plan failure.
 * @returns The same code and message.
 */
export const actorError = ({
  type,
  message,
}: LocalWriteError): DeliveryPlanError => ({
  // `findWritingActor()` refuses with the codes about actors only.
  code: type as DeliveryPlanErrorCode,
  message,
});

const UNIQUE_VIOLATION = "23505";
const DEADLOCK_DETECTED = "40P01";

function* causes(error: unknown): Generator<object> {
  for (
    let cause: unknown = error;
    cause != null && typeof cause === "object";
    cause = "cause" in cause ? cause.cause : undefined
  ) {
    yield cause;
  }
}

/** @returns Whether the database refused the unique constraint. */
export const violates = (error: unknown, constraint: string): boolean =>
  causes(error).some(
    (cause) =>
      "code" in cause &&
      cause.code === UNIQUE_VIOLATION &&
      (("constraint" in cause && cause.constraint === constraint) ||
        ("constraint_name" in cause && cause.constraint_name === constraint)),
  );

/** @returns Whether the database broke a deadlock with this transaction. */
export const isDeadlock = (error: unknown): boolean =>
  causes(error).some(
    (cause) => "code" in cause && cause.code === DEADLOCK_DETECTED,
  );
