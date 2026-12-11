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

import type { SeedCase } from "../case.mts";
import { ACCESS_CASES } from "./access.mts";
import { DEPTH_CASES } from "./depth.mts";
import { DOCUMENT_CASES } from "./documents.mts";
import { LINK_CASES } from "./links.mts";
import { PLAN_CASES } from "./plans.mts";
import { POLL_CASES } from "./polls.mts";
import { SOURCE_CASES } from "./sources.mts";

/** Every case the seed runs, in order; the report numbers them in this order. */
export const CASES: readonly SeedCase[] = [
  ...DOCUMENT_CASES,
  ...SOURCE_CASES,
  ...ACCESS_CASES,
  ...LINK_CASES,
  ...DEPTH_CASES,
  ...POLL_CASES,
  ...PLAN_CASES,
];
