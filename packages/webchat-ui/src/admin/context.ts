// What every field of the settings page reaches for (§26.9).

import type { FieldProblem, RefTarget, SettingChange } from "@muxeon/config/browser";
import { createContext, useContext } from "react";
import type { Draft, Result, ServerSettings } from "./model";

export interface Editor {
  readonly settings: ServerSettings;
  readonly draft: Draft;
  /** The configuration the draft would give. */
  readonly result: Result;
  readonly expert: boolean;
  /** From the server's check; the field's own shape is checked as one types. */
  readonly problems: readonly FieldProblem[];
  readonly notes: readonly FieldProblem[];
  /** Nothing can be written now — no runtime file, or a change is on its way. */
  readonly locked: boolean;
  edit(...changes: readonly SettingChange[]): void;
  /** Takes the draft's own edits of a value back, leaving what is stored. */
  forget(address: string): void;
  putSecret(name: string, value: string): void;
  killOnApply(agent: string, kill: boolean): void;
  /** Names a reference may take. */
  options(target: RefTarget): readonly string[];
  /** Opens a section, or one record of it. */
  open(section: string, record?: string): void;
}

export const EditorContext = createContext<Editor | undefined>(undefined);

export function useEditor(): Editor {
  const editor = useContext(EditorContext);
  if (editor === undefined) throw new Error("a settings field outside the settings page");
  return editor;
}
