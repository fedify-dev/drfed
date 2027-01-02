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
  defaultKeymap,
  history,
  historyKeymap,
  isolateHistory,
} from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import {
  type Diagnostic,
  lintGutter,
  lintKeymap,
  setDiagnostics,
} from "@codemirror/lint";
import { Annotation, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { createEffect, onCleanup, onMount, untrack } from "solid-js";

import { type RawDiagnostic, formatRawJson } from "~/raw-json.ts";

import styles from "~/styles/raw.module.css";

export interface RawJsonEditorProps {
  /** The text the editor starts with; later changes to it are ignored. */
  readonly initialText: string;
  /** The accessible name of the editing area. */
  readonly label: string;
  /** Findings about the current text, shown at their ranges. */
  readonly diagnostics: readonly RawDiagnostic[];
  /** Called with the whole text after every change. */
  readonly onChange: (text: string) => void;
  /** Called after a paste whose leading byte order mark was removed. */
  readonly onByteOrderMarkRemoved: () => void;
  /** Called once the editor is mounted, with what the page may ask of it. */
  readonly onReady: (editor: RawJsonEditorHandle) => void;
}

/** What the page can ask of a mounted editor. */
export interface RawJsonEditorHandle {
  /**
   * Reindents the text in one undoable edit.  Returns false, changing
   * nothing, when the text is not valid JSON.
   */
  readonly format: () => boolean;
}

const toDiagnostics = (
  findings: readonly RawDiagnostic[],
  length: number,
): Diagnostic[] =>
  findings.map((finding) => ({
    from: Math.min(finding.range[0], length),
    to: Math.min(finding.range[1], length),
    severity: finding.severity,
    source: finding.source,
    message: finding.message,
  }));

const byteOrderMarkRemoved = Annotation.define<boolean>();

// Formatting rewrites only whitespace between tokens; see formatRawJson().
const formatDocument = (view: EditorView): boolean => {
  const text = view.state.doc.toString();
  const formatted = formatRawJson(text);
  if (formatted === undefined) return false;
  if (formatted !== text) {
    view.dispatch({
      changes: { from: 0, to: text.length, insert: formatted },
      annotations: isolateHistory.of("full"),
      userEvent: "input.format",
      scrollIntoView: true,
    });
  }
  return true;
};

// CodeMirror's own theme assumes a light page, which leaves a black caret
// and a light gutter in dark mode, so the editor takes the page's colors.
// The content and the gutters fill the box, so that a click anywhere in it
// lands in the editor rather than on an empty area below the last line.
// The box draws the focus ring, since it clips the editor's own outline.
const editorTheme: Extension = EditorView.theme({
  "&": { color: "var(--ink)", backgroundColor: "var(--surface-2)" },
  "&.cm-focused": { outline: "none" },
  ".cm-content": { caretColor: "var(--ink)" },
  ".cm-content, .cm-gutter": { minHeight: "20rem" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--ink)" },
  ".cm-gutters": {
    backgroundColor: "var(--surface-2)",
    color: "var(--ink-faint)",
    borderRight: "1px solid var(--line)",
  },
  ".cm-activeLineGutter": { backgroundColor: "transparent" },
});

const jsonHighlighting: Extension = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.propertyName, color: "var(--accent-strong)" },
    { tag: tags.string, color: "var(--success)" },
    { tag: tags.number, color: "var(--warning)" },
    { tag: [tags.bool, tags.null], color: "var(--accent)" },
    {
      tag: [tags.separator, tags.brace, tags.squareBracket],
      color: "var(--ink-soft)",
    },
  ]),
);

// A byte order mark that leads pasted text is an artifact of copying from a
// file.  Removing it in the paste's own transaction lets one undo restore
// the text before the paste.  Only a paste is changed: a mark typed or
// dropped in stays, and so does one inside the pasted text.
const removePastedByteOrderMark: Extension = EditorState.transactionFilter.of(
  (transaction) => {
    if (!transaction.isUserEvent("input.paste")) return transaction;
    const removals: { from: number; to: number }[] = [];
    transaction.changes.iterChanges((_fromA, _toA, fromB, _toB, inserted) => {
      if (fromB === 0 && inserted.sliceString(0, 1) === "\uFEFF") {
        removals.push({ from: fromB, to: fromB + 1 });
      }
    });
    if (removals.length === 0) return transaction;
    return [
      transaction,
      {
        changes: removals,
        sequential: true,
        annotations: [byteOrderMarkRemoved.of(true), isolateHistory.of("full")],
      },
    ];
  },
);

/**
 * A CodeMirror editor for raw JSON.  It owns no parsing or validation: the
 * page reads the text it reports and passes back what to show on it.
 * `EditorView` needs a DOM, so load this component on the client only.
 * @param props The editor's properties.
 * @returns The element the editor mounts in.
 */
export default function RawJsonEditor(props: RawJsonEditorProps) {
  let parent: HTMLDivElement | undefined;
  onMount(() => {
    if (parent === undefined) return;
    const label = untrack(() => props.label);
    const onChange = untrack(() => props.onChange);
    const onByteOrderMarkRemoved = untrack(() => props.onByteOrderMarkRemoved);
    const onReady = untrack(() => props.onReady);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: untrack(() => props.initialText),
        extensions: [
          lineNumbers(),
          history(),
          json(),
          jsonHighlighting,
          editorTheme,
          lintGutter(),
          removePastedByteOrderMark,
          EditorView.lineWrapping,
          keymap.of([
            {
              key: "Shift-Alt-f",
              // Handled even when the text is not valid JSON, so that the
              // keys never type a character instead.
              run: (target) => {
                formatDocument(target);
                return true;
              },
            },
            ...defaultKeymap,
            ...historyKeymap,
            ...lintKeymap,
          ]),
          EditorView.contentAttributes.of({ "aria-label": label }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChange(update.state.doc.toString());
            if (
              update.transactions.some(
                (transaction) =>
                  transaction.annotation(byteOrderMarkRemoved) === true,
              )
            ) {
              onByteOrderMarkRemoved();
            }
          }),
        ],
      }),
    });
    let destroyed = false;
    onReady({
      format: () => {
        if (destroyed) return false;
        const formatted = formatDocument(view);
        // A button press leaves the focus on the button; return it to the
        // text so that the next key, such as undo, goes to the editor.
        view.focus();
        return formatted;
      },
    });
    createEffect(() => {
      const current = props.diagnostics;
      // The page computes findings from onChange, which runs inside an editor
      // update, and an update cannot dispatch another.
      queueMicrotask(() => {
        if (destroyed) return;
        const findings = toDiagnostics(current, view.state.doc.length);
        view.dispatch(setDiagnostics(view.state, findings));
      });
    });
    onCleanup(() => {
      destroyed = true;
      view.destroy();
    });
  });
  return (
    <div
      ref={(element) => {
        parent = element;
      }}
      class={styles.editor}
    />
  );
}
