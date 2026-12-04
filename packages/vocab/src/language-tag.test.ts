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
  KNOWN_LANGUAGE_TAGS,
  type KnownLanguageTag,
  type KnownLocalizedText,
  type LanguageTag,
  isLanguageTag,
  parseLanguageTag,
} from "@drfed/vocab/language-tag";

describe("parseLanguageTag()", () => {
  it("minimizes a tag to its base name", () => {
    for (const [value, tag] of [
      ["en", "en"],
      ["en-US", "en"],
      ["EN-us", "en"],
      ["zh-Hant-TW", "zh-TW"],
      ["zh-Hans-CN", "zh"],
      ["sr-Latn", "sr-Latn"],
      ["fr-CA", "fr-CA"],
      ["de-CH-1996", "de-CH-1996"],
      ["en-u-ca-gregory", "en"],
    ] as const) {
      assert.equal(parseLanguageTag(value), tag, value);
    }
  });

  it("returns null for a value the locale parser rejects", () => {
    for (const value of ["", "fr_CA", "i-klingon", "x-drfed", "en-"]) {
      assert.equal(parseLanguageTag(value), null, value);
    }
  });
});

describe("isLanguageTag()", () => {
  it("accepts a tag that parsing leaves unchanged", () => {
    for (const value of ["en", "ko", "zh-TW", "fr-CA", "de-CH-1996"]) {
      assert.ok(isLanguageTag(value), value);
    }
  });

  it("rejects a tag that parsing changes or rejects", () => {
    for (const value of ["en-US", "fr-ca", "zh-Hant-TW", "fr_CA", "x-drfed"]) {
      assert.ok(!isLanguageTag(value), value);
    }
  });

  it("rejects a value that is not a string", () => {
    for (const value of [null, undefined, 1, ["en"], { en: "en" }]) {
      assert.ok(!isLanguageTag(value), String(value));
    }
  });
});

describe("KNOWN_LANGUAGE_TAGS", () => {
  it("lists each tag once, sorted", () => {
    assert.deepEqual(
      [...new Set(KNOWN_LANGUAGE_TAGS)].sort(),
      KNOWN_LANGUAGE_TAGS,
    );
  });

  it("lists only tags that parsing leaves unchanged", () => {
    for (const tag of KNOWN_LANGUAGE_TAGS) assert.ok(isLanguageTag(tag), tag);
  });

  it("describes exactly its tags in KnownLocalizedText", () => {
    // Fails to type-check if the list and the interface ever differ.
    const same: [keyof KnownLocalizedText] extends [KnownLanguageTag]
      ? [KnownLanguageTag] extends [keyof KnownLocalizedText]
        ? true
        : false
      : false = true;
    assert.ok(same);
  });

  it("types its tags as language tags without parsing", () => {
    const tag: LanguageTag = "ko";
    assert.ok(KNOWN_LANGUAGE_TAGS.includes(tag));
  });
});
