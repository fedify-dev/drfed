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
// oxlint-disable import/no-unassigned-import
import "./account.ts";
import "./instance.ts";
import "./auth/entry.ts";
import "./actor.ts";
import "./object.ts";
import "./revision.ts";
import "./local-write.ts";
import "./activity-delivery/entry.ts";
import "./activity-delivery/plan.ts";
import "./key.ts";
import builder from "./builder.ts";

builder.queryType({});
builder.mutationType({});

export const schema = builder.toSchema();
