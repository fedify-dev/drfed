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

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  AbsoluteIri,
  type CheckedExpression,
  type Expression,
  checkExpression,
  createPropertyPath,
} from "@drfed/search-query";

// RFC 3987 §3.2.1 gives this IRI and its distinct percent-encoded URI spelling.
const internationalIri = "http://www.example.org/Dürst";

function property() {
  const iri = AbsoluteIri.parse(internationalIri);
  assert.ok(iri != null);
  return iri;
}

function pathForContent() {
  const path = createPropertyPath([property()]);
  assert.ok(path != null);
  return path;
}

describe("checked expression constructors", () => {
  it("keeps the exact spelling of Unicode and Fedify portable IRIs", () => {
    for (const spelling of [internationalIri, "ap://did:key:z6Mkabc/actor"]) {
      assert.equal(AbsoluteIri.parse(spelling)?.value, spelling);
    }
    for (const invalid of [
      "/relative",
      "_:blank",
      "https://example.test/%zz",
      " https://example.test/ ",
    ]) {
      assert.equal(AbsoluteIri.parse(invalid), undefined);
    }
  });

  it("requires a nonempty immutable path", () => {
    const iri = property();
    assert.equal(createPropertyPath([]), undefined);
    const source = [iri];
    const path = createPropertyPath(source);
    source.pop();
    assert.deepEqual(path, [iri]);
    assert.ok(Object.isFrozen(path));
  });

  it("returns an immutable tree with concrete instants and legal operands", () => {
    const instant = Temporal.Instant.from(
      "2026-11-24T09:00:00.123456789+09:00",
    );
    const comparison = {
      kind: "comparison",
      path: pathForContent(),
      operator: "ge",
      value: { kind: "time", value: instant },
    } satisfies Expression;
    const checked = checkExpression({ kind: "not", operand: comparison });
    if (!checked.ok) assert.fail(checked.error);
    const { tree } = checked.expression;
    assert.deepEqual(tree, { kind: "not", operand: comparison });
    assert.ok(tree.kind === "not" && tree.operand.kind === "comparison");
    const { operand } = tree;
    assert.ok(operand.value.kind === "time");
    assert.ok(operand.value.value.equals(instant));
    assert.notStrictEqual(operand.value.value, instant);
    assert.ok(Object.isFrozen(operand.value.value));
    assert.ok(Object.isFrozen(operand.path));
    assert.ok(Object.isFrozen(checked.expression));
    assert.ok(Object.isFrozen(tree));
    assert.ok(Object.isFrozen(operand));
    assert.ok(Object.isFrozen(operand.value));
    comparison.value.value = Temporal.Instant.fromEpochMilliseconds(0);
    assert.ok(operand.value.value.equals(instant));
  });

  it("requires checking again after copying or changing a tree", () => {
    const result = checkExpression({
      kind: "comparison",
      path: pathForContent(),
      operator: "contains",
      value: { kind: "string", value: "original" },
    });
    if (!result.ok) assert.fail(result.error);
    const { expression } = result;
    assert.ok(expression.tree.kind === "comparison");
    const edited = {
      ...expression.tree,
      operator: "contains",
      value: { kind: "string", value: "\0" },
    } as const satisfies Expression;
    // @ts-expect-error Spreading a wrapper cannot copy its private field.
    const copied: CheckedExpression = { ...expression, tree: edited };
    assert.notEqual(copied, expression);
    // @ts-expect-error The edited tree is not a checked wrapper.
    const unchecked: CheckedExpression = edited;
    assert.equal(unchecked, edited);
    assert.equal(checkExpression(edited).ok, false);
  });

  it("rejects text that cannot be bound to SQL verbatim", () => {
    for (const value of ["a\u0000b", "\ud800"]) {
      const result = checkExpression({
        kind: "comparison",
        path: pathForContent(),
        operator: "contains",
        value: { kind: "string", value },
      });
      assert.equal(result.ok, false);
    }
  });

  it("bounds trees constructed without the text parser", () => {
    const leaf = {
      kind: "comparison",
      path: pathForContent(),
      operator: "eq",
      value: { kind: "string", value: "x" },
    } as const;
    let expression: Expression = leaf;
    for (let level = 1; level < 32; level += 1) {
      expression = { kind: "not", operand: expression };
    }
    assert.equal(checkExpression(expression).ok, true);
    const tooDeep = checkExpression({ kind: "not", operand: expression });
    assert.equal(tooDeep.ok, false);
    if (!tooDeep.ok) assert.match(tooDeep.error, /depth/iu);

    const tooLarge = checkExpression({
      ...leaf,
      value: { kind: "string", value: "한".repeat(1500) },
    });
    assert.equal(tooLarge.ok, false);
    if (!tooLarge.ok) assert.match(tooLarge.error, /bytes|budget/iu);
  });
});
