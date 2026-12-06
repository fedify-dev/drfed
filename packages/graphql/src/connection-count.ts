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

import {
  GraphQLIncludeDirective,
  type GraphQLResolveInfo,
  GraphQLSkipDirective,
  Kind,
  type SelectionSetNode,
  getDirectiveValues,
} from "graphql";

/** @returns Whether the connection selection requests its total count. */
export function selectsTotalCount(info: GraphQLResolveInfo): boolean {
  const visited = new Set<string>();

  function includesCount(set: SelectionSetNode | undefined): boolean {
    return (
      set?.selections.some((selection) => {
        if (
          getDirectiveValues(
            GraphQLSkipDirective,
            selection,
            info.variableValues,
          )?.if === true ||
          getDirectiveValues(
            GraphQLIncludeDirective,
            selection,
            info.variableValues,
          )?.if === false
        ) {
          return false;
        }
        switch (selection.kind) {
          case Kind.FIELD:
            return selection.name.value === "totalCount";
          case Kind.INLINE_FRAGMENT:
            return includesCount(selection.selectionSet);
          case Kind.FRAGMENT_SPREAD: {
            const name = selection.name.value;
            if (visited.has(name)) return false;
            visited.add(name);
            return includesCount(info.fragments[name]?.selectionSet);
          }
          default:
            return false;
        }
      }) ?? false
    );
  }

  return info.fieldNodes.some((node) => includesCount(node.selectionSet));
}
