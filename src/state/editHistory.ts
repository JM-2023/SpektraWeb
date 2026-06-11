import type { Sidecar } from '@shared/sidecar';

export const HISTORY_LIMIT = 256;
export type EditSnapshot = Omit<Sidecar, 'raw' | 'schemaVersion' | 'decoder' | 'state' | 'solvedEV'>;
export interface UndoEntry {
  edit: EditSnapshot;
  label: string;
  time: number;
}
export interface EditHistory {
  undo: UndoEntry[];
  redo: UndoEntry[];
  earlier: boolean;
}

// MacHistoryPageModel.click selects first. A second click on that row within half a second jumps.
export function historyClick(previous:{index:number;time:number}|null,index:number,time:number) {
  return {index,time,go:previous?.index===index && time-previous.time<500};
}

export function snapshot(edit: Sidecar): EditSnapshot {
  const { raw, schemaVersion, decoder, state, solvedEV, ...settings } = edit;
  return settings;
}

export function appendStep(history: EditHistory, edit: Sidecar, label: string): EditHistory {
  return {
    undo: [...history.undo.slice(1 - HISTORY_LIMIT), { edit: snapshot(edit), label, time: Date.now() }],
    redo: [],
    earlier: history.earlier || history.undo.length === HISTORY_LIMIT,
  };
}

/** Sidecar and history are committed as a single IndexedDB value. Ordinary sidecar readers see only the edit. */
export function splitHistory(value: unknown): { edit: unknown; history: EditHistory } {
  const empty = { undo: [], redo: [], earlier: false };
  if (!value || typeof value !== 'object' || !('webEditHistory' in value)) return { edit: value, history: empty };
  const { webEditHistory, ...edit } = value;
  const h = webEditHistory as Partial<EditHistory> | null;
  if (!h || !Array.isArray(h.undo) || !Array.isArray(h.redo) || h.undo.length + h.redo.length > HISTORY_LIMIT) return { edit, history: empty };
  if (![...h.undo, ...h.redo].every(e => e && typeof e.label === 'string' && Number.isFinite(e.time) &&
      e.edit?.geometry && e.edit.params && e.edit.adjustments && e.edit.decode)) return { edit, history: empty };
  return { edit, history: { undo: h.undo, redo: h.redo, earlier: !!h.earlier } };
}

/** Snapshot at one position without issuing intermediate render requests while jumping through history. */
export function moveToStep(history: EditHistory, current: Sidecar, target: number) {
  const undo = [...history.undo], redo = [...history.redo];
  let edit = snapshot(current);
  while (undo.length > target && undo.length) {
    const entry = undo.pop()!;
    redo.push({ ...entry, edit });
    edit = entry.edit;
  }
  while (undo.length < target && redo.length) {
    const entry = redo.pop()!;
    undo.push({ ...entry, edit });
    edit = entry.edit;
  }
  return { undo, redo, edit };
}
