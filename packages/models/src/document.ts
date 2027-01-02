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

import { MIMEType } from "node:util";

import {
  type $EntityType,
  Object as APObject,
  Accept,
  Activity,
  Add,
  Announce,
  Application,
  Arrive,
  Article,
  Block,
  Collection,
  CollectionPage,
  Create,
  Delete,
  Dislike,
  Flag,
  Follow,
  Group,
  Ignore,
  IntransitiveActivity,
  Invite,
  Join,
  Leave,
  Like,
  Link,
  Listen,
  Mention,
  Move,
  Note,
  Offer,
  OrderedCollection,
  OrderedCollectionPage,
  Organization,
  Person,
  Question,
  Read,
  Reject,
  Remove,
  Service,
  TentativeAccept,
  TentativeReject,
  Travel,
  Undo,
  Update,
  View,
  getEntityTypeById,
} from "@fedify/vocab";
import { preloadedContexts } from "@fedify/vocab-runtime";

/** The source property names and zero-based indexes leading to a finding. */
export type FieldPath = readonly (string | number)[];

export type DiagnosticCategory =
  | "vocabulary"
  | "authority"
  | "support"
  | "compatibility";

export type DiagnosticSeverity = "error" | "warning";

/** Stable classifications; human-readable diagnostic messages may change. */
export const DIAGNOSTIC_REASONS = {
  invalid_document_root: { category: "vocabulary", severity: "error" },
  non_json_value: { category: "vocabulary", severity: "error" },
  invalid_value_shape: { category: "vocabulary", severity: "error" },
  invalid_iri: { category: "vocabulary", severity: "error" },
  invalid_datetime: { category: "vocabulary", severity: "error" },
  invalid_multiplicity: { category: "vocabulary", severity: "error" },
  mutually_exclusive_properties: { category: "vocabulary", severity: "error" },
  property_not_applicable: { category: "vocabulary", severity: "error" },
  invalid_context: { category: "vocabulary", severity: "error" },
  unauthorized_local_identity: { category: "authority", severity: "error" },
  unauthorized_remote_identity: { category: "authority", severity: "error" },
  unknown_remote_resource: { category: "authority", severity: "error" },
  server_owned_field_conflict: { category: "authority", severity: "error" },
  source_unavailable: { category: "authority", severity: "error" },
  context_unavailable_offline: { category: "support", severity: "error" },
  unsupported_context_form: { category: "support", severity: "error" },
  unsupported_type: { category: "support", severity: "error" },
  unsupported_property: { category: "support", severity: "error" },
  unsupported_value_form: { category: "support", severity: "error" },
  processing_limit_exceeded: { category: "support", severity: "error" },
  diagnostic_limit_reached: { category: "support", severity: "error" },
  implicit_activitystreams_context: {
    category: "compatibility",
    severity: "warning",
  },
  extension_property_unchecked: {
    category: "compatibility",
    severity: "warning",
  },
  empty_property_list: { category: "compatibility", severity: "warning" },
  absent_identifier: { category: "compatibility", severity: "warning" },
  poll_choices_not_list: { category: "compatibility", severity: "warning" },
  poll_choice_reference: { category: "compatibility", severity: "warning" },
} as const satisfies Record<
  string,
  {
    readonly category: DiagnosticCategory;
    readonly severity: DiagnosticSeverity;
  }
>;

export type DiagnosticReason = keyof typeof DIAGNOSTIC_REASONS;

export interface Diagnostic {
  readonly reason: DiagnosticReason;
  readonly category: DiagnosticCategory;
  readonly severity: DiagnosticSeverity;
  readonly path: FieldPath;
  readonly message: string;
}

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** A proposed transformation; validation never applies it to the input. */
export type NormalizationChange =
  | {
      readonly operation: "add";
      readonly reason: string;
      readonly path: FieldPath;
      readonly after: JsonValue;
      readonly message: string;
    }
  | {
      readonly operation: "replace";
      readonly reason: string;
      readonly path: FieldPath;
      readonly before: JsonValue;
      readonly after: JsonValue;
      readonly message: string;
    }
  | {
      readonly operation: "remove";
      readonly reason: string;
      readonly path: FieldPath;
      readonly before: JsonValue;
      readonly message: string;
    };

export interface DocumentValidationResult {
  /** Whether checks finished, including a definite invalid-input conclusion. */
  readonly complete: boolean;
  readonly diagnostics: readonly Diagnostic[];
  readonly normalizedDocument?: { readonly [key: string]: JsonValue };
  readonly changes: readonly NormalizationChange[];
}

/**
 * Why server code denies a path.  The remote reasons follow ADR 0006: an
 * identity on another host in a document DrFed does not know, and an
 * embedded remote `id` that is not a resource DrFed knows.
 */
export type AuthorityReason =
  | "unauthorized_local_identity"
  | "unauthorized_remote_identity"
  | "unknown_remote_resource";

const AUTHORITY_MESSAGES: Readonly<Record<AuthorityReason, string>> = {
  unauthorized_local_identity:
    "The server denied use of this local identity for the requested operation.",
  unauthorized_remote_identity:
    "This identity is on another server; it may be used only in a document DrFed already knows.",
  unknown_remote_resource:
    "DrFed does not know this remote resource, so it cannot be embedded.",
};

/** A permission outcome established by server code, not by document content. */
export interface DocumentAuthority {
  readonly allowed: boolean;
  /** Original document location; use [] for an operation-level denial. */
  readonly path: FieldPath;
  /** Why a denied path is denied; `unauthorized_local_identity` if omitted. */
  readonly reason?: AuthorityReason;
}

/** An authoritative creation value allocated by the caller, never the editor. */
export interface ServerOwnedField {
  /** Source path to id, actor, attributedTo, published, or updated. */
  readonly path: FieldPath;
  readonly value: string;
}

/** Trusted server inputs; these options must not be accepted from a client. */
export interface DocumentPreparationOptions {
  /** At least one explicit outcome is required; omission never means allowed. */
  readonly authority: readonly [DocumentAuthority, ...DocumentAuthority[]];
  readonly serverOwnedFields: readonly ServerOwnedField[];
}

const ACTIVITY_STREAMS_CONTEXT = "https://www.w3.org/ns/activitystreams";
const MAXIMUM_DIAGNOSTICS = 100;
const MAXIMUM_PATH_DEPTH = 64;
const IRI_SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:/iu;
const ACTOR_TYPES = [Application, Group, Organization, Person, Service];
/** The ActivityStreams properties that address a document's recipients. */
export const ADDRESSING_PROPERTIES = [
  "to",
  "cc",
  "bto",
  "bcc",
  "audience",
] as const;
// AS2 vocabulary Object properties that do not also apply to Link.
const OBJECT_ONLY_PROPERTIES: ReadonlySet<string> = new Set([
  "attachment",
  "attributedTo",
  "audience",
  "content",
  "contentMap",
  "context",
  "endTime",
  "generator",
  "icon",
  "image",
  "inReplyTo",
  "location",
  "published",
  "replies",
  "startTime",
  "summary",
  "summaryMap",
  "tag",
  "updated",
  "url",
  "to",
  "bto",
  "cc",
  "bcc",
  "duration",
]);

type Report = (
  reason: DiagnosticReason,
  path: FieldPath,
  message: string,
) => void;

type VocabularyType = $EntityType | typeof Link | typeof Mention;

// Unsupported custom types by Fedify are not in this checker's coverage.
const IMPLEMENTED_TYPES: ReadonlySet<VocabularyType> = new Set<VocabularyType>([
  Note,
  APObject,
  Article,
  Application,
  Group,
  Organization,
  Person,
  Service,
  Collection,
  OrderedCollection,
  CollectionPage,
  OrderedCollectionPage,
  Link,
  Mention,
  Activity,
  Like,
  Create,
  Undo,
  Accept,
  Follow,
  IntransitiveActivity,
  Arrive,
  Travel,
  Add,
  Announce,
  Block,
  Delete,
  Dislike,
  Flag,
  Ignore,
  Invite,
  Join,
  Leave,
  Listen,
  Move,
  Offer,
  Question,
  Read,
  Reject,
  Remove,
  TentativeAccept,
  TentativeReject,
  Update,
  View,
]);

// Objects with these keywords are values or lists, not JSON-LD node objects.
const VALUE_OBJECT_KEYWORDS: ReadonlySet<string> = new Set([
  "@value",
  "@list",
  "@set",
]);

const IDENTIFIER_PROPERTIES: ReadonlySet<string> = new Set([
  "id",
  "actor",
  "object",
  "target",
  "origin",
  "result",
  "instrument",
  "attributedTo",
  "location",
  "preview",
  ...ADDRESSING_PROPERTIES,
  "items",
  "orderedItems",
  "oneOf",
  "anyOf",
  "current",
  "first",
  "last",
  "partOf",
  "next",
  "prev",
  "inbox",
  "outbox",
  "following",
  "followers",
  "liked",
  "href",
]);

// A node object has one of each.
const FUNCTIONAL_REFERENCES = ["id", "href"] as const;

// Owns diagnostic collection and completion state for one validation call.
function createReporter() {
  const diagnostics: Diagnostic[] = [];
  let complete = true;
  let truncated = false;

  const report: Report = (reason, path, message) => {
    if (truncated) return;
    if (diagnostics.length === MAXIMUM_DIAGNOSTICS) {
      complete = false;
      truncated = true;
      diagnostics[MAXIMUM_DIAGNOSTICS - 1] = {
        reason: "diagnostic_limit_reached",
        ...DIAGNOSTIC_REASONS.diagnostic_limit_reached,
        path: [],
        message: "Further diagnostics were omitted.",
      };
      return;
    }
    const classification = DIAGNOSTIC_REASONS[reason];
    if (classification.category === "support") complete = false;
    diagnostics.push({ reason, ...classification, path, message });
  };

  return {
    report,
    isFull: () => truncated,
    result: (): DocumentValidationResult => ({
      complete,
      diagnostics,
      changes: [],
    }),
  };
}

function readDocument(
  document: unknown,
  path: FieldPath,
  report: Report,
): Record<string, unknown> | undefined {
  if (!isJsonValueShape(document)) {
    report("non_json_value", path, "Expected a JSON value.");
    return undefined;
  }
  if (
    document == null ||
    typeof document !== "object" ||
    Array.isArray(document)
  ) {
    report("invalid_document_root", path, "Expected a document object.");
    return undefined;
  }
  const prototype: unknown = Object.getPrototypeOf(document);
  if (prototype !== Object.prototype && prototype !== null) {
    report("non_json_value", path, "Expected a plain JSON data object.");
    return undefined;
  }
  const keys = Reflect.ownKeys(document);
  if (keys.some((key) => typeof key !== "string")) {
    report(
      "non_json_value",
      path,
      "JSON objects cannot have symbol properties.",
    );
    return undefined;
  }
  const descriptors = Object.getOwnPropertyDescriptors(document);
  const values: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(descriptors).sort()) {
    const descriptor = descriptors[key]!;
    if (!("value" in descriptor) || !descriptor.enumerable) {
      report(
        "non_json_value",
        [...path, key],
        "Expected an enumerable data property.",
      );
      return undefined;
    }
    const value: unknown = descriptor.value;
    if (!isJsonValueShape(value)) {
      report("non_json_value", [...path, key], "Expected a JSON value.");
      return undefined;
    }
    values[key] = value;
  }
  return values;
}

// This checks only the immediate JSON shape. Supported nested values are read
// separately through readDocument() or visitList(), without invoking accessors.
function isJsonValueShape(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "object" ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function hasInvalidIriCharacters(value: string): boolean {
  const hasControlOrSpace = Array.from(value).some((character) => {
    const point = character.codePointAt(0)!;
    return point <= 0x20 || (point >= 0x7f && point <= 0x9f);
  });
  return (
    !value.isWellFormed() ||
    hasControlOrSpace ||
    /[<>"{}|\\^`]/u.test(value) ||
    /%(?![\da-f]{2})/iu.test(value)
  );
}

// Reports reference-rule failures without owning the diagnostic collection.
function checkReference(
  value: unknown,
  path: FieldPath,
  report: Report,
  context?: DocumentContext,
): void {
  if (value === null) return;
  if (typeof value !== "string") {
    if (typeof value === "object") {
      report(
        "unsupported_value_form",
        path,
        "Embedded values are not checked yet.",
      );
    } else {
      report(
        "invalid_value_shape",
        path,
        "Expected a resource reference, embedded object, or allowed list.",
      );
    }
    return;
  }
  const iri = context == null ? value : expandIdentifier(value, context);
  if (
    hasInvalidIriCharacters(value) ||
    (iri !== value && hasInvalidIriCharacters(iri))
  ) {
    report(
      "invalid_iri",
      path,
      "Expected a syntactically valid IRI reference.",
    );
  } else if (!IRI_SCHEME_PATTERN.test(iri)) {
    report(
      "unsupported_value_form",
      path,
      "Relative references need a base-IRI policy.",
    );
  } else if (!URL.canParse(iri)) {
    report(
      "unsupported_value_form",
      path,
      iri === value
        ? "This IRI cannot be represented by the current URL parser."
        : "The expanded IRI cannot be represented by the current URL parser.",
    );
  }
}

// Applies the current list-entry policy, independently of list traversal.
function checkReferenceEntry(
  value: unknown,
  path: FieldPath,
  report: Report,
  check: typeof checkReference,
): void {
  if (value === null) return;
  if (!isJsonValueShape(value)) {
    report("non_json_value", path, "Expected a JSON value.");
  } else if (Array.isArray(value)) {
    report("unsupported_value_form", path, "Nested lists are not checked yet.");
  } else {
    check(value, path, report);
  }
}

// Visits data entries safely and constructs paths, without reference rules.
function visitList(
  values: readonly unknown[],
  path: FieldPath,
  report: Report,
  visit: (value: unknown, path: FieldPath) => void,
): void {
  if (Reflect.ownKeys(values).length > values.length + 1) {
    report(
      "non_json_value",
      path,
      "Expected a JSON array without extra properties.",
    );
    return;
  }
  for (let index = 0; index < values.length; index += 1) {
    const entryPath = [...path, index];
    const descriptor = Object.getOwnPropertyDescriptor(values, index);
    if (
      descriptor == null ||
      !("value" in descriptor) ||
      !descriptor.enumerable
    ) {
      report(
        "non_json_value",
        entryPath,
        "Expected an enumerable array entry.",
      );
      continue;
    }
    const entry: unknown = descriptor.value;
    visit(entry, entryPath);
  }
}

// Coordinates reference rules with traversal and reporting.
function checkReferenceValues(
  value: unknown,
  path: FieldPath,
  report: Report,
  check: typeof checkReference = checkReference,
  schedule: (work: () => void) => void = (work) => work(),
): void {
  if (!Array.isArray(value)) {
    schedule(() => check(value, path, report));
    return;
  }
  if (value.length === 0) {
    report(
      "unsupported_value_form",
      path,
      "Empty lists are not supported in this value position.",
    );
    return;
  }
  visitList(
    value,
    path,
    (reason, entryPath, message) =>
      schedule(() => report(reason, entryPath, message)),
    (entry, entryPath) => {
      schedule(() => checkReferenceEntry(entry, entryPath, report, check));
    },
  );
}

function checkSingleReference(
  value: unknown,
  path: FieldPath,
  report: Report,
  check: typeof checkReference,
  schedule: (work: () => void) => void,
): void {
  checkSingleValue(
    value,
    path,
    (reason, entryPath, message) =>
      schedule(() => report(reason, entryPath, message)),
    (entry, entryPath) => schedule(() => check(entry, entryPath, report)),
  );
}

interface ContextTerm {
  readonly iri: string;
  readonly type?: string | undefined;
  readonly container?: string | undefined;
  readonly prefix: boolean;
}

interface DocumentContext {
  readonly terms: ReadonlyMap<string, ContextTerm>;
}

function sameContextTerm(
  actual: ContextTerm | undefined,
  expected: ContextTerm,
): boolean {
  return (
    actual != null &&
    actual.iri === expected.iri &&
    actual.type === expected.type &&
    actual.container === expected.container &&
    actual.prefix === expected.prefix
  );
}

function isSupportedContextUri(value: string): boolean {
  // URL parsing alone accepts characters that JSON-LD IRI mappings forbid.
  return (
    IRI_SCHEME_PATTERN.test(value) &&
    !Array.from(value).some((character) => {
      const point = character.codePointAt(0)!;
      return (
        point <= 0x20 ||
        (point >= 0x7f && point <= 0x9f) ||
        '<>"{}|\\^`'.includes(character)
      );
    }) &&
    URL.canParse(value)
  );
}

// Resolve only explicit terms, defined prefixes, keywords, and absolute IRIs.
// This profile deliberately does not implement general JSON-LD expansion.
function resolveTerm(
  value: string,
  terms: ReadonlyMap<string, ContextTerm>,
  pending?: ReadonlySet<string>,
): string | undefined {
  if (value === "@id" || value === "@type") return value;
  if (pending?.has(value)) return undefined;
  const term = terms.get(value);
  if (term != null) return term.iri;
  const colon = value.indexOf(":");
  // A blank node identifier is no IRI, whatever term "_" names.
  if (colon < 0 || value.startsWith("_:")) return undefined;
  if (pending?.has(value.slice(0, colon))) return undefined;
  const prefix = terms.get(value.slice(0, colon));
  if (prefix?.prefix) {
    const expanded = prefix.iri + value.slice(colon + 1);
    return isSupportedContextUri(expanded) ? expanded : undefined;
  }
  return isSupportedContextUri(value) ? value : undefined;
}

function readContextTerm(
  definition: unknown,
  path: FieldPath,
  terms: ReadonlyMap<string, ContextTerm>,
  report: Report,
  pending: ReadonlySet<string>,
): ContextTerm | undefined {
  let values: Record<string, unknown>;
  if (typeof definition === "string") values = { "@id": definition };
  else if (
    definition !== null &&
    typeof definition === "object" &&
    !Array.isArray(definition)
  ) {
    const record = readDocument(definition, path, report);
    if (record == null) return undefined;
    values = record;
  } else {
    report(
      definition === null ? "unsupported_context_form" : "invalid_context",
      path,
      "Only string and simple term definitions are supported.",
    );
    return undefined;
  }
  if (
    Object.keys(values).some(
      (key) => !["@id", "@type", "@container", "@prefix"].includes(key),
    )
  ) {
    report(
      "unsupported_context_form",
      path,
      "Scoped contexts, reverse properties, and complex term definitions are not supported.",
    );
    return undefined;
  }
  const id = values["@id"];
  if (id === undefined) {
    report(
      "unsupported_context_form",
      path,
      "Inline term definitions require an explicit @id in this profile.",
    );
    return undefined;
  }
  if (typeof id !== "string") {
    report("invalid_context", path, "Expected a string @id mapping.");
    return undefined;
  }
  if (/^[#/.]/u.test(id) || id.startsWith("_:")) {
    report(
      "unsupported_context_form",
      path,
      "Relative and blank-node term mappings are outside the supported profile.",
    );
    return undefined;
  }
  if (id.startsWith("@") && !["@id", "@type"].includes(id)) {
    report(
      "unsupported_context_form",
      path,
      "This keyword alias is outside the supported profile.",
    );
    return undefined;
  }
  return resolveContextTerm(
    id,
    values,
    typeof definition === "string",
    path,
    terms,
    report,
    pending,
  );
}

function resolveContextTerm(
  id: string,
  values: Record<string, unknown>,
  implicitPrefix: boolean,
  path: FieldPath,
  terms: ReadonlyMap<string, ContextTerm>,
  report: Report,
  pending: ReadonlySet<string>,
): ContextTerm | undefined {
  const iri = resolveTerm(id, terms, pending);
  if (iri == null) return undefined;
  if (iri.startsWith("@") && Object.keys(values).some((key) => key !== "@id")) {
    report(
      "unsupported_context_form",
      path,
      "Keyword aliases with additional coercion or container options are not supported.",
    );
    return undefined;
  }
  const type = values["@type"];
  if (typeof type === "string" && type.startsWith("@") && type !== "@id") {
    report(
      "unsupported_context_form",
      path,
      "This type coercion is outside the supported profile.",
    );
    return undefined;
  }
  const expandedType =
    typeof type === "string" ? resolveTerm(type, terms, pending) : undefined;
  if (type !== undefined && expandedType === undefined) return undefined;
  const container = values["@container"];
  if (container === "@language" && type !== undefined) {
    report(
      "unsupported_context_form",
      path,
      "Language containers with type coercion are not supported.",
    );
    return undefined;
  }
  if (
    container !== undefined &&
    container !== "@language" &&
    container !== "@list"
  ) {
    report(
      "unsupported_context_form",
      path,
      "This container form is not supported.",
    );
    return undefined;
  }
  if (
    values["@prefix"] !== undefined &&
    typeof values["@prefix"] !== "boolean"
  ) {
    report("invalid_context", path, "Expected a boolean @prefix flag.");
    return undefined;
  }
  return {
    iri,
    type: expandedType,
    container,
    prefix:
      values["@prefix"] === true || (implicitPrefix && /[#/:]$/u.test(iri)),
  };
}

function applyContextTerms(
  values: Record<string, unknown>,
  path: FieldPath,
  terms: Map<string, ContextTerm>,
  report: Report,
  protectedTerms?: ReadonlyMap<string, ContextTerm>,
): boolean {
  let valid = true;
  const localReport: Report = (...args) => {
    valid = false;
    report(...args);
  };
  const pending = new Set(Object.keys(values));
  for (const name of pending) terms.delete(name);
  while (pending.size > 0) {
    if (!valid) return false;
    let resolved = false;
    for (const name of pending) {
      const fieldPath = [...path, name];
      if (name.length === 0) {
        localReport(
          "invalid_context",
          fieldPath,
          "A context term cannot be empty.",
        );
        continue;
      }
      if (name.includes(":")) {
        localReport(
          "unsupported_context_form",
          fieldPath,
          "IRI-shaped term definitions are outside the supported inline profile.",
        );
        continue;
      }
      if (name.startsWith("@")) {
        if (
          protectedTerms == null &&
          name === "@vocab" &&
          values[name] === "_:"
        ) {
          pending.delete(name);
        } else {
          localReport(
            "unsupported_context_form",
            fieldPath,
            "This context directive is outside the supported profile.",
          );
        }
        continue;
      }
      const term = readContextTerm(
        values[name],
        fieldPath,
        terms,
        localReport,
        pending,
      );
      if (term == null) continue;
      const original = protectedTerms?.get(name);
      if (original != null && !sameContextTerm(term, original)) {
        localReport(
          "unsupported_context_form",
          fieldPath,
          "The standard ActivityStreams context cannot be overridden.",
        );
        continue;
      }
      terms.set(name, term);
      pending.delete(name);
      resolved = true;
    }
    if (!resolved && pending.size > 0 && valid) {
      for (const name of pending) {
        localReport(
          "invalid_context",
          [...path, name],
          "The term has an unresolved or cyclic IRI mapping.",
        );
      }
    }
  }
  return valid;
}

interface ContextTables {
  readonly bundledContexts: ReadonlyMap<
    string,
    ReadonlyMap<string, ContextTerm>
  >;
  readonly standardTerms: ReadonlyMap<string, ContextTerm>;
  readonly standardContext: DocumentContext;
}

let contextTables: ContextTables | undefined;

// Interpret dependency contexts lazily so a profile mismatch cannot break import.
function getContextTables(): ContextTables {
  if (contextTables != null) return contextTables;
  // Bundled availability is not blanket admission to this bounded profile.
  const bundledContexts = new Map<string, ReadonlyMap<string, ContextTerm>>();
  for (const url of [
    ACTIVITY_STREAMS_CONTEXT,
    "https://w3id.org/security/v1",
  ]) {
    const document = preloadedContexts[url] as {
      "@context": Record<string, unknown>;
    };
    const terms = new Map<string, ContextTerm>();
    applyContextTerms(
      document["@context"],
      [],
      terms,
      (_reason, _path, message) => {
        throw new Error(message);
      },
    );
    bundledContexts.set(url, terms);
  }
  const standardTerms = bundledContexts.get(ACTIVITY_STREAMS_CONTEXT)!;
  // Publish the cache only after all definitions have been interpreted.
  contextTables = {
    bundledContexts,
    standardTerms,
    standardContext: { terms: standardTerms },
  };
  return contextTables;
}

function applyContextEntry(
  value: unknown,
  path: FieldPath,
  terms: Map<string, ContextTerm>,
  report: Report,
): boolean {
  const { bundledContexts, standardTerms } = getContextTables();
  if (typeof value === "string") {
    const url =
      value === "http://www.w3.org/ns/activitystreams"
        ? ACTIVITY_STREAMS_CONTEXT
        : value;
    const bundled = bundledContexts.get(url);
    if (bundled == null) {
      report(
        "context_unavailable_offline",
        path,
        "This context is outside the offline allowlist.",
      );
      return false;
    }
    for (const [name, term] of bundled) terms.set(name, term);
    return true;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    report(
      value === null || Array.isArray(value)
        ? "unsupported_context_form"
        : "invalid_context",
      path,
      "Expected an allowlisted context or a simple inline context.",
    );
    return false;
  }
  const definitions = readDocument(value, path, report);
  return (
    definitions != null &&
    applyContextTerms(definitions, path, terms, report, standardTerms)
  );
}

// Each child gets its parent's understood context; overrides never affect siblings.
function checkContext(
  values: Record<string, unknown>,
  path: FieldPath,
  report: Report,
  inherited?: DocumentContext,
): DocumentContext | undefined {
  const { standardContext, standardTerms } = getContextTables();
  if (!Object.hasOwn(values, "@context")) {
    if (inherited != null) return inherited;
    report(
      "implicit_activitystreams_context",
      [...path, "@context"],
      "Assuming the ActivityStreams context for this document.",
    );
    return standardContext;
  }
  const terms = new Map(inherited?.terms);
  let valid = true;
  const localReport: Report = (...args) => {
    valid = false;
    report(...args);
  };
  const context = values["@context"];
  const contextPath = [...path, "@context"];
  if (Array.isArray(context)) {
    visitList(context, contextPath, localReport, (entry, entryPath) => {
      if (!applyContextEntry(entry, entryPath, terms, localReport)) {
        valid = false;
      }
    });
  } else if (!applyContextEntry(context, contextPath, terms, localReport)) {
    valid = false;
  }
  if (!valid) return undefined;
  // Require the standard vocabulary, rather than inferring AS from arbitrary terms.
  if (
    ![...standardTerms].every(([name, term]) =>
      sameContextTerm(terms.get(name), term),
    )
  ) {
    report(
      "unsupported_context_form",
      contextPath,
      "The context must include the standard ActivityStreams vocabulary.",
    );
    return undefined;
  }
  return { terms };
}

interface SourceProperty {
  readonly source: string;
  readonly name?: string;
  readonly iri?: string;
  readonly compatible: boolean;
}

// Retain one entry per source field. Aliases are never merged or re-serialized.
function resolveProperty(
  source: string,
  context: DocumentContext,
): SourceProperty {
  const { standardTerms } = getContextTables();
  const term = context.terms.get(source);
  const iri = term?.iri ?? resolveTerm(source, context.terms);
  for (const [name, standard] of standardTerms) {
    if (iri !== standard.iri || term?.container !== standard.container) {
      continue;
    }
    return {
      source,
      name,
      iri: standard.iri,
      compatible: term?.type === standard.type,
    };
  }
  if (iri === "@id") {
    return { source, name: "id", iri: "@id", compatible: true };
  }
  if (iri === "@type") {
    return { source, name: "type", iri: "@type", compatible: true };
  }
  return { source, ...(iri == null ? {} : { iri }), compatible: false };
}

function isOpaqueExtension(field: SourceProperty): boolean {
  const { standardTerms } = getContextTables();
  return (
    !field.source.startsWith("@") &&
    !field.iri?.startsWith("@") &&
    !Array.from(standardTerms.values()).some((term) => term.iri === field.iri)
  );
}

function isTypeCombination(value: unknown): boolean {
  if (!Array.isArray(value) || value.length <= 1) return false;
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);
    if (
      descriptor == null ||
      !("value" in descriptor) ||
      typeof descriptor.value !== "string"
    ) {
      return false;
    }
  }
  return true;
}

function checkType(
  value: unknown,
  path: FieldPath,
  report: Report,
  context: DocumentContext,
): VocabularyType | undefined {
  const typeIri =
    typeof value === "string" ? resolveTerm(value, context.terms) : undefined;
  let Type: VocabularyType | undefined;
  if (typeIri != null) {
    Type = getEntityTypeById(typeIri);
    // Link classes are exported separately from Fedify's entity registry.
    if (typeIri === Link.typeId.href) Type = Link;
    else if (typeIri === Mention.typeId.href) Type = Mention;
  }
  if (Type == null || !IMPLEMENTED_TYPES.has(Type)) {
    const reason = Array.isArray(value)
      ? "unsupported_value_form"
      : value == null || typeof value === "string"
        ? "unsupported_type"
        : "invalid_value_shape";
    report(
      reason,
      path,
      isTypeCombination(value)
        ? "Type combinations are not supported. Provide a single supported type."
        : Array.isArray(value)
          ? "Type arrays are not supported. Provide a single type string."
          : "This type is not supported by the checker yet.",
    );
    return undefined;
  }

  return Type;
}

function isTypeOrSubtype(Type: VocabularyType, Base: VocabularyType): boolean {
  return Type === Base || Type.prototype instanceof Base;
}

function checkEmbeddedFedifyRange(
  Type: VocabularyType,
  expected: readonly VocabularyType[] | undefined,
  path: FieldPath,
  report: Report,
): void {
  if (expected?.every((Expected) => !isTypeOrSubtype(Type, Expected))) {
    report(
      "unsupported_value_form",
      path,
      `Fedify cannot preserve this embedded type for this property. Use ${expected.map((Expected) => Expected.name).join(", ")} or an IRI reference.`,
    );
  }
}

function getEmbeddedFedifyRange(
  property: string,
  collectionRange: readonly VocabularyType[] | undefined,
): readonly VocabularyType[] | undefined {
  if (property === "actor" || property === "attributedTo") return ACTOR_TYPES;
  if (isQuestionChoice(property)) return [APObject];
  return collectionRange?.filter((Expected) => Expected !== Link);
}

function getReferenceRange(
  property: string,
  collectionRange: readonly VocabularyType[] | undefined,
): readonly VocabularyType[] | undefined {
  if (isQuestionChoice(property)) return [APObject, Link];
  return collectionRange;
}

function isQuestionChoice(
  property: string | undefined,
): property is "oneOf" | "anyOf" {
  return property === "oneOf" || property === "anyOf";
}

function conflictingChoiceSources(
  Type: VocabularyType,
  fields: readonly SourceProperty[],
  values: Record<string, unknown>,
): ReadonlySet<string> {
  if (!isTypeOrSubtype(Type, Question)) return new Set();
  const choices: Record<"oneOf" | "anyOf", string[]> = {
    oneOf: [],
    anyOf: [],
  };
  for (const { name, compatible, source } of fields) {
    if (
      compatible &&
      isQuestionChoice(name) &&
      countValues(values[source]) > 0
    ) {
      choices[name].push(source);
    }
  }
  return new Set(
    choices.oneOf.length > 0 && choices.anyOf.length > 0
      ? [...choices.oneOf, ...choices.anyOf]
      : [],
  );
}

function checkDocumentType(
  values: Record<string, unknown>,
  fields: readonly SourceProperty[],
  path: FieldPath,
  context: DocumentContext,
  report: Report,
): VocabularyType | undefined {
  const types = fields.filter(({ name }) => name === "type");
  if (types.length > 1) {
    for (const field of types) {
      report(
        "unsupported_value_form",
        [...path, field.source],
        "Multiple type declarations are not supported. Provide a single type field.",
      );
    }
    return undefined;
  }
  const source = types[0]?.source ?? "type";
  return checkType(values[source], [...path, source], report, context);
}

// Collection navigation and actor collection links each identify one resource.
function getCollectionRange(
  Type: VocabularyType,
  property: string,
): readonly VocabularyType[] | undefined {
  if (isTypeOrSubtype(Type, Collection)) {
    if (["current", "first", "last"].includes(property)) {
      return [CollectionPage, Link];
    }
  }
  if (isTypeOrSubtype(Type, CollectionPage)) {
    if (property === "partOf") return [Collection, Link];
    if (["next", "prev"].includes(property)) return [CollectionPage, Link];
  }
  const actor = ACTOR_TYPES.some((Actor) => isTypeOrSubtype(Type, Actor));
  if (actor) {
    if (["inbox", "outbox"].includes(property)) {
      return [OrderedCollection, OrderedCollectionPage];
    }
    if (["following", "followers", "liked"].includes(property)) {
      return [Collection];
    }
  }
  return undefined;
}

function isFunctionalProperty(Type: VocabularyType, property: string): boolean {
  if (["id", "mediaType"].includes(property)) return true;
  if (isTypeOrSubtype(Type, Question) && property === "closed") return true;
  if (getCollectionRange(Type, property) != null) return true;
  if (isTypeOrSubtype(Type, Link)) {
    return ["href", "height", "width", "hreflang"].includes(property);
  }
  if (["published", "updated", "startTime", "endTime"].includes(property)) {
    return true;
  }
  if (isTypeOrSubtype(Type, Collection) && property === "totalItems") {
    return true;
  }
  return (
    isTypeOrSubtype(Type, OrderedCollectionPage) && property === "startIndex"
  );
}

// Count original data slots without reading accessors; the value checks report
// sparse/accessor entries separately. Null entries do not contribute a value.
function countValues(value: unknown): number {
  if (!Array.isArray(value)) return value === null ? 0 : 1;
  let count = 0;
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);
    if (
      descriptor != null &&
      "value" in descriptor &&
      descriptor.value !== null
    ) {
      count += 1;
    }
  }
  return count;
}

function findMultipleAliases(
  Type: VocabularyType,
  fields: readonly SourceProperty[],
  values: Record<string, unknown>,
): ReadonlySet<string> {
  const groups = new Map<string, string[]>();
  for (const field of fields) {
    if (
      field.name == null ||
      field.iri == null ||
      !isFunctionalProperty(Type, field.name)
    ) {
      continue;
    }
    if (countValues(values[field.source]) === 0) continue;
    const group = groups.get(field.iri) ?? [];
    group.push(field.source);
    groups.set(field.iri, group);
  }
  const multiple = new Set<string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const source of group) {
      // The existing functional-array check reports its own multiplicity.
      if (countValues(values[source]) <= 1) multiple.add(source);
    }
  }
  return multiple;
}

function checkFieldMultiplicity(
  field: SourceProperty,
  path: FieldPath,
  report: Report,
  conflictingChoice: boolean,
  multipleAliases: ReadonlySet<string>,
): void {
  if (conflictingChoice) {
    report(
      "mutually_exclusive_properties",
      path,
      "Use either oneOf or anyOf, but not both.",
    );
  }
  if (!multipleAliases.has(field.source)) return;
  if (field.name === "closed") {
    report(
      "unsupported_value_form",
      path,
      "DrFed supports one closing value across all aliases.",
    );
  } else {
    report(
      "invalid_multiplicity",
      path,
      "Multiple aliases supply values for one functional property.",
    );
  }
}

function checkNonNegativeInteger(
  value: unknown,
  path: FieldPath,
  report: Report,
): void {
  if (value === null) return;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    report("invalid_value_shape", path, "Expected a non-negative integer.");
  }
}

// Functional properties count non-null values but retain source array indexes.
function checkSingleValue(
  value: unknown,
  path: FieldPath,
  report: Report,
  check: typeof checkReference,
  multiplicityReason:
    | "invalid_multiplicity"
    | "unsupported_value_form" = "invalid_multiplicity",
): void {
  if (!Array.isArray(value)) {
    check(value, path, report);
    return;
  }
  if (value.length === 0) {
    report(
      "unsupported_value_form",
      path,
      "Empty lists are not supported in this value position.",
    );
    return;
  }
  const entries: { value: unknown; path: FieldPath }[] = [];
  visitList(value, path, report, (entry, entryPath) => {
    if (entry !== null) entries.push({ value: entry, path: entryPath });
  });
  if (entries.length > 1) {
    report(multiplicityReason, path, "Expected at most one non-null value.");
  }
  for (const entry of entries) {
    checkReferenceEntry(entry.value, entry.path, report, check);
  }
}

function checkLanguageTag(
  value: unknown,
  path: FieldPath,
  report: Report,
): void {
  if (
    typeof value !== "string" ||
    !/^[a-z]{1,8}(?:-[a-z\d]{1,8})*$/iu.test(value)
  ) {
    report("invalid_value_shape", path, "Expected a language tag.");
    return;
  }
  try {
    void new Intl.Locale(value);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    report(
      "unsupported_value_form",
      path,
      "This language tag is outside the current locale parser's support.",
    );
  }
}

function checkText(
  value: unknown,
  path: FieldPath,
  report: Report,
  plain: boolean,
): void {
  if (value === null) return;
  if (typeof value === "string") {
    if (plain && /<(?:[a-z][^>]*>|\/[a-z][^>]*>|!--)/iu.test(value)) {
      report(
        "invalid_value_shape",
        path,
        "Names must be plain text without HTML markup.",
      );
    }
    return;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    report("invalid_value_shape", path, "Expected text.");
    return;
  }
  const values = readDocument(value, path, report);
  if (values == null) return;
  if (!Object.hasOwn(values, "@value")) {
    report(
      "unsupported_value_form",
      path,
      "Use a language-map property or an explicit @value object for localized text.",
    );
    return;
  }
  for (const key of Object.keys(values).sort()) {
    const fieldPath = [...path, key];
    if (key === "@value") {
      if (typeof values[key] === "string") {
        checkText(values[key], fieldPath, report, plain);
      } else {
        report("invalid_value_shape", fieldPath, "Expected a text value.");
      }
    } else if (key === "@language") {
      checkLanguageTag(values[key], fieldPath, report);
    } else {
      report(
        "unsupported_value_form",
        fieldPath,
        "This text-value attribute is not supported yet.",
      );
    }
  }
}

function checkLanguageMap(
  value: unknown,
  path: FieldPath,
  report: Report,
  plain: boolean,
): void {
  if (value === null) return;
  if (typeof value !== "object" || Array.isArray(value)) {
    report("invalid_value_shape", path, "Expected a language map.");
    return;
  }
  const values = readDocument(value, path, report);
  if (values == null) return;
  for (const language of Object.keys(values).sort()) {
    const fieldPath = [...path, language];
    checkLanguageTag(language, fieldPath, report);
    if (values[language] === null) continue;
    if (typeof values[language] === "string") {
      checkText(values[language], fieldPath, report, plain);
    } else {
      report(
        "invalid_value_shape",
        fieldPath,
        "Expected a language-map string.",
      );
    }
  }
}

function checkDateTime(value: unknown, path: FieldPath, report: Report): void {
  if (value === null) return;
  if (typeof value !== "string") {
    report("invalid_value_shape", path, "Expected a date-time string.");
    return;
  }
  // AS2 permits omitted seconds, but requires an offset and uppercase T/Z.
  const match =
    /^(?<minute>\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?<second>:\d{2})?(?<fraction>\.\d+)?(?<offset>Z|[+-]\d{2}:\d{2})$/u.exec(
      value,
    );
  if (match == null) {
    report(
      "invalid_datetime",
      path,
      "Expected an ActivityStreams date-time with a timezone.",
    );
    return;
  }
  const { minute, second, fraction, offset } = match.groups!;
  // Check calendar components separately from representation support.
  try {
    void Temporal.Instant.from(`${minute}${second ?? ":00"}${offset}`);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    report(
      "invalid_datetime",
      path,
      "Expected a valid calendar date, time, and offset.",
    );
    return;
  }
  if (second === ":60") {
    report(
      "unsupported_value_form",
      path,
      "Leap-second timestamps are not checked by the current date-time parser.",
    );
    return;
  }
  // Native Temporal can be more permissive than Fedify's parser. Require
  // explicit seconds and nanosecond precision before parsing the original.
  if (second == null) {
    report(
      "unsupported_value_form",
      path,
      fraction != null
        ? "ActivityStreams permits fractions without seconds, but Fedify requires explicit seconds before a fractional component."
        : "ActivityStreams permits omitted seconds, but Fedify requires explicit seconds, such as 12:34:00Z.",
    );
    return;
  }
  if (fraction != null && fraction.length > 10) {
    report(
      "unsupported_value_form",
      path,
      "Fractional seconds exceeding nine digits cannot be preserved through Fedify parsing; provide at most nine fractional digits.",
    );
    return;
  }
  try {
    void Temporal.Instant.from(value);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    report(
      "unsupported_value_form",
      path,
      "This date-time matches the ActivityStreams format, but cannot be parsed as an instant without rewriting; provide a timestamp such as 2024-01-01T12:34:00Z.",
    );
  }
}

function checkQuestionClosed(
  value: unknown,
  path: FieldPath,
  report: Report,
): void {
  if (value === null || typeof value === "boolean") return;
  if (
    (typeof value === "object" && !Array.isArray(value)) ||
    (typeof value === "string" && IRI_SCHEME_PATTERN.test(value))
  ) {
    report(
      "unsupported_value_form",
      path,
      "Fedify supports boolean or date-time closing conditions, not resource values.",
    );
  } else {
    checkDateTime(value, path, report);
  }
}

// Share coverage classification with empty-array omission admission.
function getCommonPropertyKind(
  Type: VocabularyType,
  property: string,
):
  | "text"
  | "languageMap"
  | "datetime"
  | "id"
  | "mediaType"
  | "closed"
  | undefined {
  if (isTypeOrSubtype(Type, Question) && property === "closed") return "closed";
  const object = isTypeOrSubtype(Type, APObject);
  const actor = ACTOR_TYPES.some((Actor) => isTypeOrSubtype(Type, Actor));
  const textProperties = object ? ["name", "summary", "content"] : ["name"];
  if (actor) textProperties.push("preferredUsername");
  if (textProperties.includes(property)) return "text";
  if (
    textProperties.some(
      (name) => property === `${name}Map` && name !== "preferredUsername",
    )
  ) {
    return "languageMap";
  }
  if (
    object &&
    ["published", "updated", "startTime", "endTime"].includes(property)
  ) {
    return "datetime";
  }
  if (property === "id" || property === "mediaType") return property;
  return undefined;
}

// Scalar/common properties share checks; embedded references use the work stack.
function checkCommonProperty(
  kind: ReturnType<typeof getCommonPropertyKind>,
  property: string,
  value: unknown,
  path: FieldPath,
  report: Report,
  identifierContext?: DocumentContext,
): boolean {
  if (kind === "text") {
    checkReferenceValues(value, path, report, (entry, entryPath) =>
      checkText(entry, entryPath, report, property === "name"),
    );
  } else if (kind === "languageMap") {
    checkLanguageMap(value, path, report, property === "nameMap");
  } else if (kind === "datetime") {
    checkSingleValue(value, path, report, checkDateTime);
  } else if (kind === "closed") {
    checkSingleValue(
      value,
      path,
      report,
      checkQuestionClosed,
      "unsupported_value_form",
    );
  } else if (kind === "id") {
    if (typeof value !== "string") {
      report("invalid_value_shape", path, "Expected an IRI identifier string.");
    } else {
      checkReference(value, path, report, identifierContext);
    }
  } else if (kind === "mediaType") {
    checkSingleValue(value, path, report, (entry, entryPath) =>
      checkLinkProperty(property, entry, entryPath, report),
    );
  } else {
    // Null is absent even when this vocabulary property has no value rules yet.
    return value === null;
  }
  return true;
}

function proposePropertyOmission(
  value: unknown,
  path: FieldPath,
  report: Report,
  changes: NormalizationChange[],
  identifier: boolean,
): boolean {
  const emptyArray = Array.isArray(value) && value.length === 0;
  if (!emptyArray && !identifier) return false;
  if (value !== null && !Array.isArray(value)) return false;
  let safe = true;
  let absent = true;
  if (Array.isArray(value)) {
    visitList(
      value,
      path,
      (...args) => {
        safe = false;
        report(...args);
      },
      (entry) => {
        if (entry !== null) absent = false;
      },
    );
  }
  if (!safe) return true;
  if (!absent) return false;
  report(
    emptyArray ? "empty_property_list" : "absent_identifier",
    path,
    emptyArray
      ? "ActivityStreams represents empty property arrays by omission or null; the preview omits this property."
      : "This identifier is absent; the preview omits it so Fedify receives no non-string identifier.",
  );
  changes.push({
    operation: "remove",
    reason: emptyArray ? "omit_empty_property_list" : "omit_absent_identifier",
    path,
    before: value as JsonValue,
    message: emptyArray
      ? "Omit an empty property array from the wire representation."
      : "Omit an absent identifier from the wire representation.",
  });
  return true;
}

function checkLinkRelation(
  value: unknown,
  path: FieldPath,
  report: Report,
): void {
  if (value === null) return;
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    Array.from(value).some(
      (character) =>
        character.charCodeAt(0) <= 0x20 ||
        character.charCodeAt(0) === 0x7f ||
        character === ",",
    )
  ) {
    report(
      "invalid_value_shape",
      path,
      "Expected a relation token or absolute IRI without whitespace or commas.",
    );
  } else if (IRI_SCHEME_PATTERN.test(value)) {
    checkReference(value, path, report);
  } else if (!/^[a-z][a-z\d.-]*$/iu.test(value)) {
    report(
      "invalid_value_shape",
      path,
      "Expected a relation token or absolute IRI.",
    );
  }
}

// Link metadata uses lexical checks without rewriting the original values.
function checkLinkProperty(
  property: string,
  value: unknown,
  path: FieldPath,
  report: Report,
): void {
  if (property === "rel") {
    checkReferenceValues(value, path, report, checkLinkRelation);
    return;
  }
  if (value === null) return;
  if (typeof value !== "string") {
    report("invalid_value_shape", path, "Expected a string.");
    return;
  }
  if (property === "href") {
    checkReference(value, path, report);
  } else if (property === "mediaType") {
    try {
      void new MIMEType(value);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      report("invalid_value_shape", path, "Expected a MIME media type.");
    }
  } else {
    checkLanguageTag(value, path, report);
  }
}

// The keyword a key stands for: itself, or the keyword a term aliases.  A
// context the checker does not read aliases nothing it knows of.
function keywordOf(
  key: string,
  context: DocumentContext | null | undefined,
): string | undefined {
  if (key.startsWith("@")) return key;
  const iri = context?.terms.get(key)?.iri;
  return iri?.startsWith("@") === true ? iri : undefined;
}

function isNodeObject(
  values: Record<string, unknown>,
  context: DocumentContext | null,
): boolean {
  return !Object.keys(values).some((key) =>
    VALUE_OBJECT_KEYWORDS.has(keywordOf(key, context) ?? ""),
  );
}

// The context an extension object is described with as a node object: none
// for a value or a list, or null for one with properties as well, or for a
// value that is an object but no JSON literal, which are no valid JSON-LD
// and cannot be read.
function nodeContext(
  values: Record<string, unknown>,
  context: DocumentContext | null | undefined,
): DocumentContext | null | undefined {
  if (context === undefined || isNodeObject(values, context)) return context;
  return Object.keys(values).some((key) => {
    const keyword = keywordOf(key, context);
    const value = values[key];
    // A value is a scalar unless it is a JSON literal.
    return (
      keyword == null ||
      (keyword === "@value" &&
        value !== null &&
        typeof value === "object" &&
        !isJsonLiteral(values, context))
    );
  })
    ? null
    : undefined;
}

// Whether a value object holds a JSON literal, however its keywords are
// spelled.
function isJsonLiteral(
  values: Record<string, unknown>,
  context: DocumentContext | null | undefined,
): boolean {
  return Object.keys(values).some((key) => {
    if (keywordOf(key, context) !== "@type") return false;
    const type = values[key];
    // Read a list entry without evaluating an accessor.
    return (
      type === "@json" ||
      (Array.isArray(type) &&
        type.length === 1 &&
        Object.getOwnPropertyDescriptor(type, 0)?.value === "@json")
    );
  });
}

// The context a value of an extension object is described with: none for a
// context definition, for the value of a value object, which is a scalar or
// a JSON literal, or for a language map, none of which holds node objects.
// A key with a @language container holds a language map only as an object.
function extensionChildContext(
  key: string,
  value: unknown,
  context: DocumentContext | null | undefined,
): DocumentContext | null | undefined {
  return key === "@context" ||
    keywordOf(key, context) === "@value" ||
    (context?.terms.get(key)?.container === "@language" && isLanguageMap(value))
    ? undefined
    : context;
}

function isLanguageMap(value: unknown): boolean {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Check the keywords of an extension object, and tell whether it holds a
// JSON literal, however its keywords are spelled.
function checkJsonLiteral(
  values: Record<string, unknown>,
  path: FieldPath,
  report: Report,
  context: DocumentContext | null | undefined,
): boolean {
  const literal = checkExtensionKeywords(values, path, report);
  return literal || isJsonLiteral(values, context);
}

// The context an extension object is read with: none when it is not
// described, or null within a context of its own, which is not read.
function extensionContext(
  values: Record<string, unknown>,
  context: DocumentContext | null | undefined,
): DocumentContext | null | undefined {
  return context !== undefined && Object.hasOwn(values, "@context")
    ? null
    : context;
}

// Check explicit keyword shapes, without expanding contexts or keyword aliases.
// Return whether @value contains literal JSON rather than nested JSON-LD.
function checkExtensionKeywords(
  values: Record<string, unknown>,
  path: FieldPath,
  report: Report,
): boolean {
  if (Object.hasOwn(values, "@id") && typeof values["@id"] !== "string") {
    report(
      "invalid_value_shape",
      [...path, "@id"],
      "Expected a string JSON-LD identifier.",
    );
  }
  let jsonLiteral = values["@type"] === "@json";
  if (Object.hasOwn(values, "@type")) {
    const type = values["@type"];
    if (Array.isArray(type)) {
      visitList(type, [...path, "@type"], report, (entry, entryPath) => {
        if (typeof entry !== "string") {
          report(
            "invalid_value_shape",
            entryPath,
            "Expected a JSON-LD type string.",
          );
        }
        if (type.length === 1 && entry === "@json") jsonLiteral = true;
      });
    } else if (typeof type !== "string") {
      report(
        "invalid_value_shape",
        [...path, "@type"],
        "Expected a JSON-LD type string or array of strings.",
      );
    }
  }
  if (Object.hasOwn(values, "@value") && values["@language"] != null) {
    if (typeof values["@language"] !== "string") {
      report(
        "invalid_value_shape",
        [...path, "@language"],
        "Expected a string language tag or null.",
      );
    }
    if (values["@value"] !== null && typeof values["@value"] !== "string") {
      report(
        "invalid_value_shape",
        [...path, "@value"],
        "A JSON-LD language-tagged value must have a string @value or null absence.",
      );
    }
  }
  return jsonLiteral;
}

function getInapplicableProperties(Type: VocabularyType): ReadonlySet<string> {
  const properties = new Set(
    isTypeOrSubtype(Type, Link) ? OBJECT_ONLY_PROPERTIES : [],
  );
  if (!isTypeOrSubtype(Type, Question)) {
    properties.add("oneOf");
    properties.add("anyOf");
    properties.add("closed");
  }
  return properties;
}

function checkInapplicableProperty(
  property: string,
  value: unknown,
  path: FieldPath,
  report: Report,
): void {
  if (value === null) return;
  if (
    (isQuestionChoice(property) || property === "closed") &&
    Array.isArray(value) &&
    value.length > 0
  ) {
    // Null-only poll lists are absent. Use the shared list checks so that
    // malformed entries still receive diagnostics at their source paths.
    let hasValue = false;
    checkReferenceValues(value, path, report, () => {
      hasValue = true;
    });
    if (!hasValue) return;
  }
  report(
    "property_not_applicable",
    path,
    "This property does not apply to this document's type.",
  );
}

function checkPathDepth(path: FieldPath, report: Report): boolean {
  if (path.length <= MAXIMUM_PATH_DEPTH) return true;
  report(
    "processing_limit_exceeded",
    path,
    `Nesting exceeds the supported limit of ${MAXIMUM_PATH_DEPTH} path segments.`,
  );
  return false;
}

function checkDocumentValue(
  rootDocument: unknown,
  rootPath: FieldPath,
  reporter: ReturnType<typeof createReporter>,
  changes: NormalizationChange[],
  onDocument?: (
    values: Record<string, unknown>,
    path: FieldPath,
    context: DocumentContext,
    Type: VocabularyType,
    fields: readonly SourceProperty[],
  ) => void,
  onUnavailableDocument: (path: FieldPath) => void = () => undefined,
  onExtensionNode?: (
    values: Record<string, unknown>,
    path: FieldPath,
    context: DocumentContext | null,
  ) => void,
): void {
  const { report, isFull } = reporter;
  const pending: (() => void)[] = [];
  const ancestors = new WeakSet<object>();

  // Check JSON safety and selected explicit keyword shapes. This is not full
  // JSON-LD validation; extension semantics and nested contexts remain unchecked.
  // Given the context it inherits, report each node object outside JSON
  // literals with that context, or with null within a context of its own.
  function checkExtension(
    value: unknown,
    path: FieldPath,
    keywords = true,
    context?: DocumentContext | null,
  ): void {
    if (!checkPathDepth(path, report)) return;
    if (!isJsonValueShape(value)) {
      report("non_json_value", path, "Expected a JSON value.");
      return;
    }
    if (value === null || typeof value !== "object") return;
    if (ancestors.has(value)) {
      report("non_json_value", path, "JSON documents cannot contain cycles.");
      return;
    }
    ancestors.add(value);
    pending.push(() => ancestors.delete(value));
    const children: (() => void)[] = [];
    if (Array.isArray(value)) {
      visitList(value, path, report, (entry, entryPath) => {
        children.push(() =>
          checkExtension(entry, entryPath, keywords, context),
        );
      });
    } else {
      const values = readDocument(value, path, report);
      if (values != null) {
        const own = extensionContext(values, context);
        const jsonLiteral =
          keywords && checkJsonLiteral(values, path, report, own);
        const node = nodeContext(values, own);
        if (keywords && node !== undefined) {
          onExtensionNode?.(values, path, node);
        }
        for (const key of Object.keys(values)) {
          const childKeywords = keywords && !(jsonLiteral && key === "@value");
          children.push(() =>
            checkExtension(
              values[key],
              [...path, key],
              childKeywords,
              extensionChildContext(key, values[key], own),
            ),
          );
        }
      }
    }
    for (const child of children.reverse()) pending.push(child);
  }

  function checkDocument(
    document: unknown,
    path: FieldPath,
    inherited?: DocumentContext,
    expectedTypes?: readonly VocabularyType[],
    fedifyTypes?: readonly VocabularyType[],
    embeddedAsChoice?: boolean,
  ): void {
    if (!checkPathDepth(path, report)) {
      onUnavailableDocument(path);
      return;
    }
    if (
      document !== null &&
      typeof document === "object" &&
      ancestors.has(document)
    ) {
      report("non_json_value", path, "JSON documents cannot contain cycles.");
      onUnavailableDocument(path);
      return;
    }
    const values = readDocument(document, path, report);
    if (values == null) {
      onUnavailableDocument(path);
      return;
    }
    const sourceDocument = document as object;
    const context = checkContext(values, path, report, inherited);
    if (context == null) {
      onUnavailableDocument(path);
      return;
    }
    const fields = Object.keys(values)
      .filter((source) => source !== "@context")
      .sort()
      .map((source) => resolveProperty(source, context));
    const Type = checkDocumentType(values, fields, path, context, report);
    if (Type == null) {
      onUnavailableDocument(path);
      return;
    }
    if (expectedTypes?.every((Expected) => !isTypeOrSubtype(Type, Expected))) {
      report(
        "invalid_value_shape",
        path,
        "The embedded type is outside this property's collection range.",
      );
      onUnavailableDocument(path);
      return;
    }
    checkEmbeddedFedifyRange(Type, fedifyTypes, path, report);
    onDocument?.(values, path, context, Type, fields);
    const isObject = isTypeOrSubtype(Type, APObject);
    const isLink = isTypeOrSubtype(Type, Link);
    const isActivity = isTypeOrSubtype(Type, Activity);
    const isIntransitive = isTypeOrSubtype(Type, IntransitiveActivity);
    const isCollection = isTypeOrSubtype(Type, Collection);
    const isOrderedPage = isTypeOrSubtype(Type, OrderedCollectionPage);
    const linkProperties = isLink
      ? ["href", "mediaType", "hreflang", "rel"]
      : [];
    const integerProperties = isLink
      ? ["height", "width"]
      : isOrderedPage
        ? ["totalItems", "startIndex"]
        : isCollection
          ? ["totalItems"]
          : [];
    const referenceProperties = ["preview", "oneOf", "anyOf"];
    if (isObject) {
      referenceProperties.push(
        "attributedTo",
        "location",
        ...ADDRESSING_PROPERTIES,
      );
    }
    if (isActivity) {
      referenceProperties.push(
        "actor",
        "object",
        "target",
        "origin",
        "result",
        "instrument",
      );
    }
    if (isCollection) referenceProperties.push("items", "orderedItems");
    const omittableProperties = new Set([
      ...integerProperties,
      ...linkProperties,
      ...referenceProperties,
    ]);
    const multipleAliases = findMultipleAliases(Type, fields, values);
    const inapplicableProperties = getInapplicableProperties(Type);
    const conflictingChoices = conflictingChoiceSources(Type, fields, values);
    // One warning of each kind is enough to guide the author, even when a
    // poll has many choices or aliases.
    const choiceWarnings = new Set<DiagnosticReason>();

    ancestors.add(sourceDocument);
    pending.push(() => {
      ancestors.delete(sourceDocument);
    });
    // LIFO work preserves the same depth-first, sorted-property order.
    for (const field of fields
      .filter(({ name }) => name !== "type")
      .reverse()) {
      const { source, name: key } = field;
      const intransitiveObject = isIntransitive && key === "object";
      const isChoice = isQuestionChoice(key);
      const conflictingChoice = conflictingChoices.has(source);
      pending.push(() => {
        const value = values[source];
        const fieldPath = [...path, source];
        if (key == null) {
          if (isOpaqueExtension(field)) {
            report(
              "extension_property_unchecked",
              fieldPath,
              "This custom property's data is preserved; its semantics were not checked.",
            );
            checkExtension(
              value,
              fieldPath,
              true,
              extensionChildContext(source, value, context),
            );
            return;
          }
          report(
            "unsupported_property",
            fieldPath,
            "This property is outside the checker's Fedify vocabulary coverage.",
          );
          return;
        }
        if (!field.compatible) {
          report(
            "unsupported_value_form",
            fieldPath,
            "This spelling's type coercion differs from the supported vocabulary term.",
          );
          return;
        }
        if (inapplicableProperties.has(key)) {
          checkInapplicableProperty(key, value, fieldPath, report);
          return;
        }
        checkFieldMultiplicity(
          field,
          fieldPath,
          report,
          conflictingChoice,
          multipleAliases,
        );
        const collectionRange = getCollectionRange(Type, key);
        const commonKind = getCommonPropertyKind(Type, key);
        const supported =
          omittableProperties.has(key) ||
          collectionRange != null ||
          commonKind != null;
        // Preview omission of empty supported arrays and absent identifiers.
        if (
          supported &&
          proposePropertyOmission(
            value,
            fieldPath,
            report,
            changes,
            commonKind === "id",
          )
        ) {
          return;
        }
        if (integerProperties.includes(key)) {
          checkSingleValue(value, fieldPath, report, checkNonNegativeInteger);
        } else if (linkProperties.includes(key)) {
          if (key === "rel") {
            checkLinkProperty(key, value, fieldPath, report);
          } else {
            checkSingleValue(value, fieldPath, report, (entry, entryPath) =>
              checkLinkProperty(key, entry, entryPath, report),
            );
          }
        } else if (
          checkCommonProperty(
            commonKind,
            key,
            value,
            fieldPath,
            report,
            embeddedAsChoice ? context : undefined,
          )
        ) {
          // Common properties and null absence were checked above.
        } else if (intransitiveObject) {
          checkReferenceValues(value, fieldPath, report, (entry, entryPath) => {
            if (entry !== null) {
              report(
                "property_not_applicable",
                entryPath,
                "The object property does not apply to intransitive activities.",
              );
            }
          });
        } else if (
          referenceProperties.includes(key) ||
          collectionRange != null
        ) {
          const checks: (() => void)[] = [];
          const checkValues =
            collectionRange == null
              ? checkReferenceValues
              : checkSingleReference;
          checkValues(
            value,
            fieldPath,
            report,
            (entry, entryPath) => {
              if (
                entry !== null &&
                typeof entry === "object" &&
                !Array.isArray(entry)
              ) {
                if (
                  isChoice &&
                  !conflictingChoice &&
                  !choiceWarnings.has("poll_choices_not_list") &&
                  !Array.isArray(value)
                ) {
                  choiceWarnings.add("poll_choices_not_list");
                  report(
                    "poll_choices_not_list",
                    entryPath,
                    "Mastodon expects a list of choices, even for one choice.",
                  );
                }
                // AS ranges can be wider than Fedify's typed decoders. Keep
                // vocabulary errors distinct from unsupported embedded forms.
                checkDocument(
                  entry,
                  entryPath,
                  context,
                  getReferenceRange(key, collectionRange),
                  getEmbeddedFedifyRange(key, collectionRange),
                  isChoice,
                );
              } else if (isChoice && typeof entry === "string") {
                let validReference = true;
                checkReference(
                  entry,
                  entryPath,
                  (reason, diagnosticPath, message) => {
                    validReference = false;
                    report(reason, diagnosticPath, message);
                  },
                  context,
                );
                if (
                  validReference &&
                  !conflictingChoice &&
                  !choiceWarnings.has("poll_choice_reference")
                ) {
                  choiceWarnings.add("poll_choice_reference");
                  report(
                    "poll_choice_reference",
                    entryPath,
                    "Mastodon expects embedded choices and may not read this IRI reference.",
                  );
                }
              } else {
                checkReference(entry, entryPath, report);
              }
            },
            (check) => checks.push(check),
          );
          for (const check of checks.reverse()) pending.push(check);
        } else {
          report(
            "unsupported_property",
            fieldPath,
            "This property is not checked by the initial implementation.",
          );
        }
      });
    }
  }

  checkDocument(rootDocument, rootPath);
  while (pending.length > 0 && !isFull()) {
    pending.pop()!();
  }
}

// Clone checked JSON iteratively so a deeply nested preview cannot overflow
// the JavaScript call stack or share mutable containers with the input.
function createPreview(
  document: { [key: string]: JsonValue },
  changes: readonly NormalizationChange[],
): { [key: string]: JsonValue } {
  const root: { [key: string]: JsonValue } = {};
  const pending = [
    {
      source: document as object,
      target: root as { [key: string]: JsonValue },
    },
  ];
  while (pending.length > 0) {
    const { source, target } = pending.pop()!;
    for (const [key, value] of Object.entries(source)) {
      let copy = value as JsonValue;
      if (value !== null && typeof value === "object") {
        // Each JSON occurrence has its own path and proposed field values.
        copy = Array.isArray(value) ? [] : {};
        pending.push({
          source: value,
          target: copy as { [key: string]: JsonValue },
        });
      }
      Object.defineProperty(target, key, {
        value: copy,
        writable: true,
        configurable: true,
        enumerable: true,
      });
    }
  }
  for (const change of changes) {
    let parent = root;
    for (const key of change.path.slice(0, -1)) {
      parent = parent[key] as { [key: string]: JsonValue };
    }
    const key = change.path.at(-1)!;
    if (change.operation === "remove") delete parent[key];
    else {
      Object.defineProperty(parent, key, {
        value: change.after,
        writable: true,
        configurable: true,
        enumerable: true,
      });
    }
  }
  return root;
}

/**
 * Checks the implemented Activity Vocabulary types, including nested
 * activity objects, without network access or writes. Embedded objects inherit
 * the parent's context. Collections add member, count, and navigation checks.
 * Question adds exclusive/inclusive choices and boolean/date-time closing
 * conditions to shared intransitive rules.
 *
 * Supports allowlisted bundled contexts and simple inline aliases/prefixes,
 * single types, id, string content,
 * attribution/location and activity actor, object, target, origin, result,
 * and instrument values. These can be IRI references or supported
 * embedded types, singly or in flat lists. Empty supported property arrays
 * receive omission previews. Intransitive activities
 * reject a non-null object property. Other forms produce
 * support diagnostics and `complete: false`. This is not a permission check,
 * a Fedify parsability check, or full ActivityStreams validation.
 * The input must be plain JSON data, not a Proxy.
 * Context interpretation is bounded and synchronous. Unknown
 * custom properties are preserved as opaque JSON with warnings. Complex
 * contexts remain unsupported; input is never expanded.
 * Null list entries mean absence. Functional properties accept at most one
 * non-null value, preserving array-index paths. Common text/language maps,
 * timestamps, actor preferredUsername, and addressing are checked.
 * @returns Findings at original-input paths, with an explicit omission preview
 * for empty supported property arrays and absent identifiers only when validation
 * completes without errors.
 */
export function validateDocument(document: unknown): DocumentValidationResult {
  const reporter = createReporter();
  const changes: NormalizationChange[] = [];
  checkDocumentValue(document, [], reporter, changes);
  const result = reporter.result();
  if (
    !result.complete ||
    result.diagnostics.some(({ severity }) => severity === "error") ||
    changes.length === 0
  ) {
    return result;
  }
  const preview = createPreview(
    document as { [key: string]: JsonValue },
    changes,
  );
  const checked = validateDocument(preview);
  reportPreviewDiagnostics(result, checked, reporter.report);
  const previewResult = reporter.result();
  if (
    !checked.complete ||
    !previewResult.complete ||
    previewResult.diagnostics.some(({ severity }) => severity === "error")
  ) {
    return {
      ...previewResult,
      complete: checked.complete && previewResult.complete,
    };
  }
  return { ...previewResult, changes, normalizedDocument: preview };
}

// Preview checks retain source diagnostics without repeating unchanged findings.
function reportPreviewDiagnostics(
  original: DocumentValidationResult,
  checked: DocumentValidationResult,
  report: Report,
): void {
  for (const diagnostic of checked.diagnostics) {
    if (
      !original.diagnostics.some(
        (existing) =>
          existing.reason === diagnostic.reason &&
          JSON.stringify(existing.path) === JSON.stringify(diagnostic.path),
      )
    ) {
      report(diagnostic.reason, diagnostic.path, diagnostic.message);
    }
  }
}

interface PreparationTarget {
  readonly values: Record<string, unknown>;
  readonly context: DocumentContext;
}

// #152 supplies these options after its own permission checks and allocation.
// TypeErrors identify caller mistakes; document problems use diagnostics.
// Validating option shapes does not authenticate their source.
function checkPreparationOptions(options: DocumentPreparationOptions): void {
  const validPath = (path: FieldPath) =>
    Array.isArray(path) &&
    path.every(
      (part) =>
        typeof part === "string" ||
        (typeof part === "number" && Number.isSafeInteger(part) && part >= 0),
    );
  if (
    options == null ||
    !Array.isArray(options.authority) ||
    options.authority.length === 0 ||
    options.authority.some(
      (outcome) =>
        outcome == null ||
        typeof outcome.allowed !== "boolean" ||
        !validPath(outcome.path) ||
        (outcome.reason !== undefined &&
          !Object.hasOwn(AUTHORITY_MESSAGES, outcome.reason)),
    ) ||
    !Array.isArray(options.serverOwnedFields) ||
    options.serverOwnedFields.some(
      (field) =>
        field == null ||
        !validPath(field.path) ||
        typeof field.path.at(-1) !== "string" ||
        typeof field.value !== "string",
    )
  ) {
    throw new TypeError(
      "Expected explicit trusted authority outcomes and server-owned fields.",
    );
  }
}

// Inspect source paths without executing accessors, even on invalid documents.
function isMissingPreparationParent(
  document: unknown,
  path: FieldPath,
): boolean {
  let value = document;
  for (const part of path) {
    if (value === null || typeof value !== "object") return true;
    const descriptor = Object.getOwnPropertyDescriptor(value, part);
    if (descriptor == null) return true;
    if (!("value" in descriptor)) return false;
    ({ value } = descriptor);
  }
  return false;
}

function checkServerOwnedFields(
  document: unknown,
  fields: readonly ServerOwnedField[],
  targets: ReadonlyMap<string, PreparationTarget>,
  unavailable: readonly FieldPath[],
  truncated: boolean,
): { field: ServerOwnedField; target: PreparationTarget; property: string }[] {
  const seen = new Set<string>();
  const checked = [];
  for (const field of fields) {
    const parent = field.path.slice(0, -1);
    if (isMissingPreparationParent(document, parent)) {
      throw new TypeError("Server-owned field parent path does not exist.");
    }
    const target = targets.get(JSON.stringify(parent));
    if (target == null) {
      // A failed type/context check cannot establish semantic target identity.
      const blocked = unavailable.some((path) =>
        path.every((part, index) => parent[index] === part),
      );
      if (blocked || truncated) {
        const source = field.path.at(-1) as string;
        const { standardContext } = getContextTables();
        if (resolveProperty(source, standardContext).name != null) {
          checkServerOwnedField(field, standardContext, seen);
        }
        continue;
      }
      throw new TypeError(
        "Server-owned field parents must be existing supported documents, not references or opaque data.",
      );
    }
    const property = checkServerOwnedField(field, target.context, seen);
    checked.push({ field, target, property });
  }
  return checked;
}

// Validate caller configuration before document errors can stop preparation.
function checkServerOwnedField(
  field: ServerOwnedField,
  context: DocumentContext,
  seen: Set<string>,
): string {
  const parentPath = field.path.slice(0, -1);
  const source = field.path.at(-1) as string;
  const resolved = resolveProperty(source, context);
  const property = resolved.name;
  if (
    !resolved.compatible ||
    property == null ||
    !["id", "actor", "attributedTo", "published", "updated"].includes(property)
  ) {
    throw new TypeError(
      "Server-owned fields must identify a supported identity or timestamp property.",
    );
  }
  const identity = JSON.stringify([...parentPath, property]);
  if (seen.has(identity)) {
    throw new TypeError(
      "Specify each server-owned semantic field only once, including aliases.",
    );
  }
  seen.add(identity);
  const invalidServerValue: Report = () => {
    throw new TypeError(`Invalid server-owned value for ${property}.`);
  };
  if (property === "published" || property === "updated") {
    checkDateTime(field.value, field.path, invalidServerValue);
  } else {
    checkReference(field.value, field.path, invalidServerValue);
  }
  return property;
}

// Compare a checked server-owned value without rewriting a submitted claim.
function proposeServerField(
  field: ServerOwnedField,
  target: PreparationTarget,
  property: string,
  report: Report,
  changes: NormalizationChange[],
): void {
  const parentPath = field.path.slice(0, -1);
  const source = field.path.at(-1) as string;
  const aliases = Object.keys(target.values).filter(
    (key) => resolveProperty(key, target.context).name === property,
  );
  const supplied = aliases.flatMap((key) => {
    const value = target.values[key];
    const path = [...parentPath, key];
    if (Array.isArray(value)) {
      return value.flatMap((entry, index) =>
        entry === null ? [] : [{ entry, path: [...path, index] }],
      );
    }
    return value === null ? [] : [{ entry: value, path }];
  });
  if (supplied.length > 0) {
    if (supplied.length !== 1 || supplied[0]!.entry !== field.value) {
      for (const suppliedValue of supplied) {
        report(
          "server_owned_field_conflict",
          suppliedValue.path,
          "This field must match the server-owned value for this creation operation.",
        );
      }
    }
    return;
  }
  // Prefer the requested source spelling even when another null alias exists.
  const key = Object.hasOwn(target.values, source)
    ? source
    : (aliases[0] ?? source);
  const path = [...parentPath, key];
  // Replace an omission at this source path with the authoritative proposal.
  const omission = changes.findIndex(
    (change) =>
      change.operation === "remove" &&
      (change.reason === "omit_empty_property_list" ||
        change.reason === "omit_absent_identifier") &&
      JSON.stringify(change.path) === JSON.stringify(path),
  );
  if (omission >= 0) changes.splice(omission, 1);
  const common = {
    reason: "assign_server_owned_field",
    path,
    after: field.value,
    message: `Use the server-proposed ${property} for this creation operation.`,
  };
  changes.push(
    Object.hasOwn(target.values, key)
      ? {
          ...common,
          operation: "replace",
          before: target.values[key] as JsonValue,
        }
      : { ...common, operation: "add" },
  );
}

/**
 * Prepares a creation preview against trusted server values and permission
 * outcomes. Does not determine authorization, allocate values, or persist.
 *
 * Integration boundary: https://github.com/fedify-dev/drfed/issues/152
 * The write operation constructs options from trusted server state, not client
 * JSON. It must check every local write, including nested creations, and recheck
 * permissions at commit. This preview is not an authorization token. The caller
 * also owns keeping committed IDs/timestamps consistent with the shown preview.
 * Merely referencing or embedding an actor/resource does not request a write.
 *
 * Paths identify original source locations; owned-field aliases are resolved
 * within the supported context profile. Matching singleton values are retained;
 * absent/null values receive explicit additions/replacements. Conflicts block
 * the preview. Throws TypeError for invalid trusted options/target paths.
 * @returns Original-input diagnostics and any explicit creation preview changes.
 */
export function prepareDocument(
  document: unknown,
  options: DocumentPreparationOptions,
): DocumentValidationResult {
  checkPreparationOptions(options);
  const reporter = createReporter();
  const changes: NormalizationChange[] = [];
  const requested = new Set(
    options.serverOwnedFields.map(({ path }) =>
      JSON.stringify(path.slice(0, -1)),
    ),
  );
  const targets = new Map<string, PreparationTarget>();
  const unavailable: FieldPath[] = [];
  // Use only documents reached by vocabulary traversal: arbitrary extension
  // objects and unresolved IRI references must not become local write targets.
  checkDocumentValue(
    document,
    [],
    reporter,
    changes,
    (values, path, context) => {
      const key = JSON.stringify(path);
      if (requested.has(key)) targets.set(key, { values, context });
    },
    (path) => unavailable.push(path),
  );
  const structural = reporter.result();
  const checkedFields = checkServerOwnedFields(
    document,
    options.serverOwnedFields,
    targets,
    unavailable,
    structural.diagnostics.some(
      ({ reason }) => reason === "diagnostic_limit_reached",
    ),
  );
  for (const outcome of options.authority) {
    if (!outcome.allowed) {
      const reason = outcome.reason ?? "unauthorized_local_identity";
      reporter.report(reason, [...outcome.path], AUTHORITY_MESSAGES[reason]);
    }
  }
  let result = reporter.result();
  if (
    !result.complete ||
    result.diagnostics.some(({ severity }) => severity === "error")
  ) {
    return result;
  }
  for (const { field, target, property } of checkedFields) {
    proposeServerField(field, target, property, reporter.report, changes);
  }
  result = reporter.result();
  if (
    !result.complete ||
    result.diagnostics.some(({ severity }) => severity === "error") ||
    changes.length === 0
  ) {
    return result;
  }
  // Warnings describe the final server-owned replacement, not an omission.
  const replacedPaths = new Set(
    changes
      .filter((change) => change.operation === "replace")
      .map(({ path }) => JSON.stringify(path)),
  );
  const preview = createPreview(
    document as { [key: string]: JsonValue },
    changes,
  );
  const checked = validateDocument(preview);
  // Trusted values can still be inapplicable to the target's vocabulary type.
  // Retain original warnings (e.g. empty arrays) without duplicating them.
  reportPreviewDiagnostics(result, checked, reporter.report);
  result = reporter.result();
  if (
    !checked.complete ||
    !result.complete ||
    result.diagnostics.some(({ severity }) => severity === "error")
  ) {
    return { ...result, complete: checked.complete && result.complete };
  }
  return {
    ...result,
    diagnostics: result.diagnostics.map((diagnostic) =>
      (diagnostic.reason === "empty_property_list" ||
        diagnostic.reason === "absent_identifier") &&
      replacedPaths.has(JSON.stringify(diagnostic.path))
        ? {
            ...diagnostic,
            message:
              "This absent value is replaced by the trusted server-owned value in the preview.",
          }
        : diagnostic,
    ),
    changes,
    normalizedDocument: preview,
  };
}

/** The vocabulary category of a described document. */
export type DocumentNodeKind =
  | "activity"
  | "actor"
  | "collection"
  | "link"
  | "object";

/** One document reached by vocabulary traversal, as the checker read it. */
export interface DocumentNode {
  /** Source path of the document; `[]` is the root. */
  readonly path: FieldPath;
  /**
   * The standard name of the property that embeds the document, whatever
   * its source spelling; absent for the root.
   */
  readonly property?: string;
  /** The ActivityStreams type IRI, such as `…/activitystreams#Note`. */
  readonly type: string;
  readonly kind: DocumentNodeKind;
  /**
   * Standard property names, including `id` and `type`, mapped to the source
   * keys that supply them, in source key order.  Custom extension keys are
   * not listed.
   */
  readonly properties: ReadonlyMap<string, readonly string[]>;
  /**
   * The source keys of the document's own custom extension properties, whose
   * values are preserved as opaque JSON, sorted by key.  Together with
   * the keys in `properties` and `@context`, they are all of its keys.
   */
  readonly extensionProperties: readonly string[];
  /**
   * String IRI references held by this document's own reference properties
   * (`id`, `actor`, `object`, addressing, `href`, and so on), with compact
   * IRIs expanded through the context's prefixes.  Values inside embedded
   * documents belong to those documents' nodes.
   */
  readonly identifiers: readonly DocumentIdentifier[];
  /**
   * The JSON-LD node objects inside this document's own opaque extension
   * values, at any depth, in traversal order.
   */
  readonly extensions: readonly ExtensionNode[];
}

/**
 * A JSON-LD node object inside an opaque extension value.  The checker does
 * not read it as a vocabulary document, but a JSON-LD processor reads its
 * keys with the context it inherits, so its standard properties are named
 * as a described document's are, whatever their type coercion.
 */
export interface ExtensionNode {
  /** Source path of the node object. */
  readonly path: FieldPath;
  /**
   * The standard name of the property that holds the node object in another
   * one, whatever its source spelling; absent directly under an extension
   * property.
   */
  readonly property?: string;
  /** The path of the node object whose `property` holds this one. */
  readonly parent?: FieldPath;
  /**
   * Whether the checker cannot read all of the node object: it, or one
   * around it in the extension value, has a `@context` of its own, which the
   * checker does not read, or a reference property holds something other
   * than absolute IRIs, a blank node identifier as its `id`, and node
   * objects, such as a value object, a language map, a string the
   * property's alias does not coerce to an IRI, a relative reference or a
   * blank node identifier, or it has more than one `id` or `href`, or a node
   * object as one, or it nests properties with `@nest` or reverses them with
   * `@reverse`, or its `id` is used elsewhere in the document, as the `id` of
   * another node object or a reference outside its own properties, so that
   * it is not read apart; a `Link` whose `href` is its own `id` is read.  An
   * uninterpreted node object has no properties, identifiers or types when
   * its context is unread.
   */
  readonly uninterpreted: boolean;
  /**
   * Standard property names mapped to the source keys that supply them,
   * matched by IRI whatever their type coercion or container.
   */
  readonly properties: ReadonlyMap<string, readonly string[]>;
  /**
   * Source keys of the node object that are neither standard properties nor
   * JSON-LD keywords.
   */
  readonly extensionProperties: readonly string[];
  /**
   * String IRI references held by the node object's own standard
   * properties, through arrays and `@set` or `@list` objects, with compact
   * IRIs expanded through the context's prefixes.
   */
  readonly identifiers: readonly DocumentIdentifier[];
  /** The type IRIs, with terms and compact IRIs expanded. */
  readonly types: readonly string[];
  /**
   * The vocabulary category of its types the checker knows: `link` if one
   * is a link type, or else that of the first.
   */
  readonly kind?: DocumentNodeKind;
}

/** One IRI reference as written and as the context resolves it. */
export interface DocumentIdentifier {
  /** The standard property name, such as `actor` or `to`. */
  readonly property: string;
  /** Source path of the value, including its list index if any. */
  readonly path: FieldPath;
  /** The value as written. */
  readonly value: string;
  /** The value with a compact IRI prefix expanded. */
  readonly iri: string;
}

// IRI values expand compact IRIs through prefixes only; JSON-LD applies terms
// to property names and types, not to node identifiers.
function expandIdentifier(value: string, context: DocumentContext): string {
  const colon = value.indexOf(":");
  // A blank node identifier is no compact IRI, whatever prefix "_" names.
  if (
    colon <= 0 ||
    value.startsWith("//", colon + 1) ||
    value.startsWith("_:")
  ) {
    return value;
  }
  const prefix = context.terms.get(value.slice(0, colon));
  // Like resolveTerm(), only terms flagged as prefixes expand compact IRIs.
  if (prefix?.prefix !== true || prefix.iri.startsWith("@")) return value;
  return prefix.iri + value.slice(colon + 1);
}

function nodeKind(Type: VocabularyType): DocumentNodeKind {
  if (isTypeOrSubtype(Type, Link)) return "link";
  if (isTypeOrSubtype(Type, Activity)) return "activity";
  if (ACTOR_TYPES.some((Actor) => isTypeOrSubtype(Type, Actor))) return "actor";
  if (isTypeOrSubtype(Type, Collection)) return "collection";
  return "object";
}

// Name the standard properties of a document or node object, and the IRI
// references they hold, as read with the context it is interpreted with.
function describeProperties(
  values: Record<string, unknown>,
  path: FieldPath,
  fields: readonly SourceProperty[],
  context: DocumentContext,
): Pick<DocumentNode, "properties" | "identifiers"> {
  const properties = new Map<string, string[]>();
  const identifiers: DocumentIdentifier[] = [];
  for (const { source, name } of fields) {
    if (name == null) continue;
    const sources = properties.get(name) ?? [];
    sources.push(source);
    properties.set(name, sources);
    if (!IDENTIFIER_PROPERTIES.has(name)) continue;
    const value = values[source];
    const entries: [unknown, FieldPath][] = Array.isArray(value)
      ? value.map((entry, index) => [entry, [...path, source, index]])
      : [[value, [...path, source]]];
    for (const [entry, entryPath] of entries) {
      if (typeof entry !== "string") continue;
      identifiers.push({
        property: name,
        path: entryPath,
        value: entry,
        iri: expandIdentifier(entry, context),
      });
    }
  }
  return { properties, identifiers };
}

// The standard name of an extension node object's key, matched by IRI
// whatever its container, as a JSON-LD processor reads it, and whether its
// strings are coerced as the standard property's are.
function extensionProperty(
  source: string,
  context: DocumentContext,
): { readonly name: string; readonly compatible: boolean } | undefined {
  const { name, iri, compatible } = resolveProperty(source, context);
  if (name != null) return { name, compatible };
  if (iri == null) return undefined;
  const type = context.terms.get(source)?.type;
  for (const [standard, term] of getContextTables().standardTerms) {
    if (term.iri === iri) {
      return { name: standard, compatible: term.type === type };
    }
  }
  return undefined;
}

// References must be absolute IRIs, or blank node identifiers, which name
// no resource; relative ones need a base-IRI policy.
const isReadableReference = (value: string): boolean =>
  value.startsWith("_:") ||
  (/^[a-z][a-z\d+.-]*:/iu.test(value) && URL.canParse(value));

function typeKind(iri: string): DocumentNodeKind | undefined {
  const Type =
    iri === Link.typeId.href
      ? Link
      : iri === Mention.typeId.href
        ? Mention
        : getEntityTypeById(iri);
  return Type == null ? undefined : nodeKind(Type);
}

// The entries of a value, through arrays and @set or @list objects.  One
// with a @context of its own is an entry itself, as its values are unread.
function valueEntries(
  value: unknown,
  path: FieldPath,
  context: DocumentContext,
): [unknown, FieldPath][] {
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) =>
      valueEntries(entry, [...path, index], context),
    );
  }
  if (value !== null && typeof value === "object") {
    const values = value as Record<string, unknown>;
    if (Object.hasOwn(values, "@context")) return [[value, path]];
    const wrapper = Object.keys(values).find((key) => {
      const keyword = keywordOf(key, context);
      return keyword === "@set" || keyword === "@list";
    });
    if (wrapper != null) {
      return valueEntries(values[wrapper], [...path, wrapper], context);
    }
  }
  return [[value, path]];
}

// What a node object in an extension value holds, as read so far.
interface ExtensionReading {
  readonly identifiers: DocumentIdentifier[];
  readonly types: string[];
  readonly children: [FieldPath, string][];
}

// Read one entry of a standard property of a node object in an extension
// value, and tell false when it is what the checker cannot read as a
// reference.
function readExtensionEntry(
  entry: unknown,
  path: FieldPath,
  property: { readonly name: string; readonly compatible: boolean },
  context: DocumentContext,
  reading: ExtensionReading,
): boolean {
  const { name, compatible } = property;
  const reference = IDENTIFIER_PROPERTIES.has(name);
  if (typeof entry === "string") {
    if (name === "type") {
      reading.types.push(
        context.terms.get(entry)?.iri ?? expandIdentifier(entry, context),
      );
      return true;
    }
    if (!reference) return true;
    const iri = expandIdentifier(entry, context);
    // A literal or a relative reference names no resource the checker can
    // tell, nor does a blank node but as an id: elsewhere, it may name a
    // node object defined apart from the one that refers to it.
    if (!compatible || !isReadableReference(iri)) return false;
    // It is still listed, so that identity checks follow it.
    reading.identifiers.push({ property: name, path, value: entry, iri });
    return !iri.startsWith("_:") || name === "id";
  }
  // Null stands for no value.
  if (entry === null) return true;
  if (typeof entry !== "object") return !reference;
  if (isNodeObject(entry as Record<string, unknown>, context)) {
    reading.children.push([path, name]);
    return true;
  }
  return !reference;
}

// Tell whether an id or href has more than one value, or a node object.
function hasAmbiguousReference(reading: ExtensionReading): boolean {
  return FUNCTIONAL_REFERENCES.some(
    (name) =>
      reading.identifiers.filter(({ property }) => property === name).length >
        1 || reading.children.some(([, property]) => property === name),
  );
}

// Describe a node object in an extension value, with the node objects its
// standard properties hold and the names of those properties.
function describeExtensionNode(
  values: Record<string, unknown>,
  path: FieldPath,
  context: DocumentContext | null,
): {
  readonly node: ExtensionNode;
  readonly children: readonly (readonly [FieldPath, string])[];
} {
  if (context == null) {
    return {
      node: {
        path,
        uninterpreted: true,
        properties: new Map(),
        extensionProperties: [],
        identifiers: [],
        types: [],
      },
      children: [],
    };
  }
  const properties = new Map<string, string[]>();
  const extensionProperties: string[] = [];
  const reading: ExtensionReading = {
    identifiers: [],
    types: [],
    children: [],
  };
  let readable = true;
  for (const source of Object.keys(values).sort()) {
    // Nested properties belong to the node object around them, and reverse
    // ones make other node objects the subjects; neither is read that way.
    const keyword = keywordOf(source, context);
    if (keyword === "@nest" || keyword === "@reverse") readable = false;
    const property = extensionProperty(source, context);
    if (property == null) {
      if (keyword == null) extensionProperties.push(source);
      continue;
    }
    const { name } = property;
    properties.set(name, [...(properties.get(name) ?? []), source]);
    // A language map holds strings in languages, not references.
    if (
      context.terms.get(source)?.container === "@language" &&
      isLanguageMap(values[source])
    ) {
      if (IDENTIFIER_PROPERTIES.has(name) && values[source] != null) {
        readable = false;
      }
      continue;
    }
    for (const [entry, entryPath] of valueEntries(
      values[source],
      [...path, source],
      context,
    )) {
      if (!readExtensionEntry(entry, entryPath, property, context, reading)) {
        readable = false;
      }
    }
  }
  const { identifiers, types, children } = reading;
  const kinds = types.map(typeKind).filter((kind) => kind != null);
  const kind = kinds.includes("link") ? "link" : kinds[0];
  return {
    node: {
      path,
      uninterpreted: !readable || hasAmbiguousReference(reading),
      properties,
      extensionProperties,
      identifiers,
      types,
      ...(kind == null ? {} : { kind }),
    },
    children,
  };
}

// Find the objects in the language maps of a document's or a node object's
// keys, which hold strings in languages: an object there is no valid
// JSON-LD, and is not read.
function languageMapObjects(
  values: Record<string, unknown>,
  path: FieldPath,
  context: DocumentContext,
): FieldPath[] {
  return Object.keys(values).flatMap((source) => {
    if (context.terms.get(source)?.container !== "@language") return [];
    const map = values[source];
    if (!isLanguageMap(map)) return [];
    return Object.entries(map as Record<string, unknown>).flatMap(
      ([language, entry]) => {
        const entries: [unknown, FieldPath][] = Array.isArray(entry)
          ? entry.map((item, index) => [
              item,
              [...path, source, language, index],
            ])
          : [[entry, [...path, source, language]]];
        return entries
          .filter(([item]) => item !== null && typeof item === "object")
          .map(([, itemPath]) => itemPath);
      },
    );
  });
}

// Name the property of its parent that embeds each value, which sits at
// [...parent, key] or [...parent, key, index].
function nameEmbeddingProperties<
  T extends Pick<DocumentNode, "path" | "properties" | "property">,
>(nodes: readonly T[]): T[] {
  const byPath = new Map(
    nodes.map((node) => [JSON.stringify(node.path), node]),
  );
  return nodes.map((node) => {
    for (const length of [node.path.length - 1, node.path.length - 2]) {
      const parent = byPath.get(JSON.stringify(node.path.slice(0, length)));
      const key = node.path[length];
      if (parent == null || typeof key !== "string") continue;
      if (
        length < node.path.length - 1 &&
        typeof node.path.at(-1) !== "number"
      ) {
        continue;
      }
      for (const [name, sources] of parent.properties) {
        if (sources.includes(key)) return { ...node, property: name };
      }
    }
    return node;
  });
}

/**
 * Describes the vocabulary documents the checker reads, so that write paths
 * interpret aliases, full-IRI keys, and keyword aliases exactly as
 * validation did, instead of matching literal key spellings.  Opaque
 * extension values are not read as vocabulary documents, but the JSON-LD
 * node objects in them are described as extensions of the document that
 * holds them.
 * @returns The root and every embedded document in traversal order, or
 *          `null` unless validation completes without errors.
 */
export function describeDocument(
  document: unknown,
): readonly DocumentNode[] | null {
  const reporter = createReporter();
  const visited: {
    readonly values: Record<string, unknown>;
    readonly path: FieldPath;
    readonly context: DocumentContext;
    readonly Type: VocabularyType;
    readonly fields: readonly SourceProperty[];
  }[] = [];
  const extensions: {
    readonly values: Record<string, unknown>;
    readonly path: FieldPath;
    readonly context: DocumentContext | null;
  }[] = [];
  checkDocumentValue(
    document,
    [],
    reporter,
    [],
    (values, path, context, Type, fields) => {
      visited.push({ values, path, context, Type, fields });
    },
    undefined,
    (values, path, context) => {
      extensions.push({ values, path, context });
    },
  );
  const result = reporter.result();
  if (
    !result.complete ||
    result.diagnostics.some(({ severity }) => severity === "error")
  ) {
    return null;
  }
  // Read values only now: validation has rejected sparse arrays, accessors,
  // and other non-JSON shapes without evaluating them.
  const documents = visited.map(({ values, path, context, Type, fields }) => ({
    path,
    type: Type.typeId.href,
    kind: nodeKind(Type),
    ...describeProperties(
      values,
      path,
      fields.filter(({ compatible }) => compatible),
      context,
    ),
    // Validation has reported any other unnamed key as an error.
    extensionProperties: fields
      .filter(({ name }) => name == null)
      .map(({ source }) => source),
  }));
  const described = [
    ...extensions.map(({ values, path, context }) =>
      describeExtensionNode(values, path, context),
    ),
    ...[...visited, ...extensions].flatMap(({ values, path, context }) =>
      context == null
        ? []
        : languageMapObjects(values, path, context).map((object) =>
            describeExtensionNode({}, object, null),
          ),
    ),
  ];
  const holders = new Map(
    described.flatMap(({ node, children }) =>
      children.map(([path, property]) => [
        JSON.stringify(path),
        { property, parent: node.path },
      ]),
    ),
  );
  // Node objects that share an id are one node, and one whose id another
  // value refers to says more of what that value names, so a node object
  // whose id is used elsewhere in the document is not read apart from it.
  // Its own properties, such as a Link's href naming its own id, name no
  // other node to join.
  const uses = Map.groupBy(
    [...documents, ...described.map(({ node }) => node)].flatMap(
      ({ identifiers }) => identifiers,
    ),
    ({ iri }) => iri,
  );
  const extensionNodes = described.map(({ node }): ExtensionNode => {
    const id = node.identifiers.find(({ property }) => property === "id");
    // Every use of its id in its own properties is among the uses; counting
    // keeps this linear in a long list of them.
    const joined =
      id != null &&
      (uses.get(id.iri)?.length ?? 0) >
        node.identifiers.filter(({ iri }) => iri === id.iri).length;
    return {
      ...node,
      ...holders.get(JSON.stringify(node.path)),
      ...(joined ? { uninterpreted: true } : {}),
    };
  });
  const owners = new Map(
    visited.map(({ path }): [string, ExtensionNode[]] => [
      JSON.stringify(path),
      [],
    ]),
  );
  for (const node of extensionNodes) {
    // A node object belongs to the closest document around it.
    for (let length = node.path.length - 1; length >= 0; length -= 1) {
      const owner = owners.get(JSON.stringify(node.path.slice(0, length)));
      if (owner == null) continue;
      owner.push(node);
      break;
    }
  }
  return nameEmbeddingProperties(
    documents.map(
      (node): DocumentNode => ({
        ...node,
        extensions: owners.get(JSON.stringify(node.path)) ?? [],
      }),
    ),
  );
}
