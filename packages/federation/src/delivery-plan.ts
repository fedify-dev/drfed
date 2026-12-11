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

export { cancelDeliveryPlan, planDelivery } from "./delivery-plan/plan.ts";
export { confirmDeliveryPlan } from "./delivery-plan/send.ts";
export { deliverDispatch, recoverDispatches } from "./delivery-plan/deliver.ts";
export { listWaitingDeliveries } from "./activity-delivery/queue.ts";
export { resolveTargets } from "./delivery-plan/resolve.ts";
export { documentTargets, overrideTargets } from "./delivery-plan/targets.ts";
export {
  groupDestinations,
  mergeRecipients,
  mergeUnresolved,
} from "./delivery-plan/destinations.ts";
export {
  type RawProperty,
  rawProperties,
  withExtensionProperties,
  withoutUndefinedTerms,
} from "./delivery-plan/extensions.ts";
export type {
  ConfirmRequest,
  DeliveryPlanEnvironment,
  DeliveryPlanError,
  DeliveryPlanErrorCode,
  DispatchOutcome,
  PlanAccessOptions,
  PlanOptions,
  PlanOutcome,
  PlanRequest,
  Resolution,
  ResolvedCollection,
  ResolvedRecipient,
  Target,
} from "./delivery-plan/types.ts";
