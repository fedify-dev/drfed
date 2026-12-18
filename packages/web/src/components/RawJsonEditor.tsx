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

import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import {
  type Diagnostic,
  lintGutter,
  lintKeymap,
  setDiagnostics,
} from "@codemirror/lint";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { createEffect, onCleanup, onMount, untrack } from "solid-js";

import type { RawDiagnostic } from "~/raw-json.ts";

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
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: untrack(() => props.initialText),
        extensions: [
          lineNumbers(),
          history(),
          json(),
          lintGutter(),
          EditorView.lineWrapping,
          keymap.of([...defaultKeymap, ...historyKeymap, ...lintKeymap]),
          EditorView.contentAttributes.of({ "aria-label": label }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChange(update.state.doc.toString());
          }),
        ],
      }),
    });
    let destroyed = false;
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
