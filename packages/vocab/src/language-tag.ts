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
import type { KnownLanguageTag } from "./known-language-tags.ts";

export {
  KNOWN_LANGUAGE_TAGS,
  type KnownLanguageTag,
  type KnownLocalizedText,
} from "./known-language-tags.ts";

declare const languageTag: unique symbol;

/**
 * A language tag that {@link parseLanguageTag} or {@link isLanguageTag} has
 * vouched for, whether or not it is one of the known tags.
 */
export type ParsedLanguageTag = string & { readonly [languageTag]: true };

/**
 * A language tag in the form {@link parseLanguageTag} gives: the base name of
 * its minimized locale, such as `en` for `en-US` and `zh-TW` for `zh-Hant-TW`.
 * A known tag may be written as a literal; any other tag has to come from
 * {@link parseLanguageTag} or {@link isLanguageTag}.  The form follows the
 * likely subtags of the runtime's locale data, so another runtime version may
 * minimize a tag differently.
 */
export type LanguageTag = KnownLanguageTag | ParsedLanguageTag;

/**
 * Reduces a language tag to the base name of its minimized locale, dropping
 * the subtags its likely subtags imply and any extensions.
 * @param value A language tag in any case, such as `EN-us`.
 * @returns The minimized tag, such as `en`, or `null` when the runtime's
 *   locale parser does not accept the value, such as `fr_CA` or a
 *   grandfathered tag like `i-klingon`.
 */
export const parseLanguageTag = (value: string): LanguageTag | null => {
  try {
    return new Intl.Locale(value).minimize().baseName as LanguageTag;
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
};

/**
 * Tells whether a value is already a language tag in the form
 * {@link parseLanguageTag} gives.
 * @param value Any value.
 * @returns Whether the value is a string that parsing leaves unchanged.
 */
export const isLanguageTag = (value: unknown): value is LanguageTag =>
  typeof value === "string" && parseLanguageTag(value) === value;
