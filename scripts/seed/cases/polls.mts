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

import { type CaseRun, type SeedCase, labelled } from "../case.mts";
import { ACTIVITY } from "../writers/local.mts";

const editedSingleChoicePoll: CaseRun = async ({ writer }) => {
  const [poll, create] = await writer.saveAll(
    {
      type: "Create",
      object: {
        type: "Question",
        name: "Which day should we meet?",
        oneOf: [
          { type: "Note", name: "Monday" },
          { type: "Note", name: "Tuesday" },
        ],
        closed: false,
      },
    },
    [
      { path: ["object"], kind: "object", representation: "embedded" },
      ...ACTIVITY,
    ],
  );
  if (poll == null || create == null) throw new Error("Missing a resource.");
  await writer.edit(poll.id, {
    oneOf: [
      { type: "Note", name: "Monday" },
      { type: "Note", name: "Wednesday" },
    ],
    closed: "2026-11-20T12:00:00Z",
  });
  return [labelled("Question", poll), labelled("Create", create)];
};

const multipleChoicePoll: CaseRun = async ({ writer }) => {
  const poll = await writer.save({
    type: "Question",
    name: "Which days are you available?",
    anyOf: [
      { type: "Note", name: "Thursday" },
      { type: "Note", name: "Friday" },
    ],
  });
  return [labelled("Question", poll)];
};

/** Polls, single-choice and multiple-choice. */
export const POLL_CASES: readonly SeedCase[] = [
  {
    key: "edited-single-choice-poll",
    title: "An edited single-choice poll and its original Create snapshot",
    run: editedSingleChoicePoll,
  },
  {
    key: "multiple-choice-poll",
    title: "A standalone multiple-choice poll",
    run: multipleChoicePoll,
  },
];
