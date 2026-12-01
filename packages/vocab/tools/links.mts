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

/**
 * Resolution of the link references in the catalog's Markdown descriptions
 * against the shared link list, *src/links.yaml*.  A description links only
 * through a label of that list, and the build appends to it the definitions
 * of the labels it uses, so that each description is CommonMark that renders
 * on its own.
 */
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";

/** The shared link list: URLs keyed by link label. */
export type Links = Readonly<Record<string, string>>;

/** A label of the shared link list, as written there, and its URL. */
interface Link {
  readonly label: string;
  readonly url: string;
}

/** The shared link list keyed by the identifiers CommonMark matches. */
export type LinkIndex = ReadonlyMap<string, Link>;

/** A Markdown text whose link references were resolved. */
export interface LinkedText {
  /** The text followed by the definitions of the labels it uses. */
  readonly text: string;
  /** The identifiers of the labels the text uses, in order of first use. */
  readonly identifiers: readonly string[];
  /** What keeps the text from linking only through the shared list. */
  readonly failures: readonly string[];
}

// A character escape or a bracket; a bracket left in text that CommonMark
// did not read as part of a link is a reference to an undefined label or a
// literal bracket written without an escape.
const BRACKET = /\\[\s\S]|[[\]]/gu;

/**
 * Normalizes a link label the way CommonMark matches labels: whitespace
 * collapsed and trimmed, and case folded.
 * @param label A link label.
 * @returns The identifier that the label matches by.
 */
export const identifierOf = (label: string): string =>
  label
    .replace(/[\t\n\r ]+/gu, " ")
    .replace(/^ | $/gu, "")
    .toLowerCase()
    .toUpperCase()
    .toLowerCase();

/**
 * Indexes the shared link list by identifier.
 * @param links The shared link list.
 * @returns The index, and a failure for each label that matches the same
 *   identifier as an earlier one.
 */
export const indexLinks = (
  links: Links,
): { readonly index: LinkIndex; readonly failures: readonly string[] } => {
  const pairs = Object.entries(links).map(
    ([label, url]) => [identifierOf(label), { label, url }] as const,
  );
  const index: LinkIndex = new Map(pairs.toReversed());
  const failures = pairs
    .filter(([identifier, link]) => index.get(identifier) !== link)
    .map(
      ([identifier, { label }]) =>
        `${label}: the same label as ${index.get(identifier)?.label}`,
    );
  return { index, failures };
};

const definitionOf = ({ label, url }: Link): string => `[${label}]: <${url}>`;

const descendantsOf = (node: Nodes): readonly Nodes[] => [
  node,
  ...("children" in node ? node.children.flatMap(descendantsOf) : []),
];

const hasBareBracket = (source: string): boolean =>
  [...source.matchAll(BRACKET)].some(([match]) => match.length === 1);

/**
 * Describes a node of a description that links other than through a label of
 * the shared link list.
 * @param node A node that starts within the description.
 * @param source The description's text that the node spans.
 * @returns A description of the failure, or `undefined` for a node that is
 *   not one.
 */
const failureOf = (node: Nodes, source: string): string | undefined =>
  node.type === "definition"
    ? `defines the label [${node.label}] itself instead of in links.yaml`
    : node.type === "link"
      ? `links to ${node.url} instead of through a label of links.yaml`
      : node.type === "text" && hasBareBracket(source)
        ? `has a label links.yaml does not list, or a bracket to escape: ${source}`
        : undefined;

/**
 * Resolves the link references of a Markdown text against the shared link
 * list.
 * @param text A Markdown text.
 * @param index The shared link list, indexed by `indexLinks()`.
 * @returns The text with the definitions of the labels it uses appended,
 *   those labels, and what keeps the text from linking only through them.
 */
export const linkText = (text: string, index: LinkIndex): LinkedText => {
  const definitions = [...index.values()].map(definitionOf).join("\n");
  // The definitions come after the text, so that the offsets of its nodes
  // are those of the text and a node past it is one of the definitions.
  const nodes = descendantsOf(fromMarkdown(`${text}\n\n${definitions}\n`))
    .map((node) => ({
      node,
      start: node.position?.start.offset ?? text.length,
      end: node.position?.end.offset ?? text.length,
    }))
    .filter(({ start }) => start < text.length);
  const identifiers = [
    ...new Set(
      nodes.flatMap(({ node }) =>
        node.type === "linkReference" || node.type === "imageReference"
          ? [node.identifier]
          : [],
      ),
    ),
  ];
  const failures = nodes.flatMap(({ node, start, end }) => {
    const failure = failureOf(node, text.slice(start, end));
    return failure === undefined ? [] : [failure];
  });
  const used = identifiers.flatMap((identifier) => {
    const link = index.get(identifier);
    return link === undefined ? [] : [definitionOf(link)];
  });
  return {
    text: used.length === 0 ? text : `${text}\n\n${used.join("\n")}`,
    identifiers,
    failures,
  };
};
