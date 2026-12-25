import type { editor } from 'monaco-editor';
import { modelPath } from './document-sync';
import type { Range } from './language-features/types';

type Point = Range['start'];
export interface EditorEdit {
  uri: string;
  version: number;
  edits?: {range: Range; newText: string}[];
  endOfLine?: 1 | 2;
  snippet?: string;
  location?: Point | Range | (Point | Range)[];
}

export function applyEditorEdit(instance: editor.ICodeEditor | null, request: EditorEdit) {
  const model = instance?.getModel();
  if (!instance || !model || modelPath(model) !== request.uri || model.getVersionId() !== request.version ||
      instance.getRawOptions().readOnly) return false;

  function convert({start, end}: Range) {
    const range = {
      startLineNumber: start.line + 1, startColumn: start.character + 1,
      endLineNumber: end.line + 1, endColumn: end.character + 1,
    };
    const valid = model!.validateRange(range);
    if (!Object.values(range).every(Number.isInteger) ||
        valid.startLineNumber !== range.startLineNumber || valid.startColumn !== range.startColumn ||
        valid.endLineNumber !== range.endLineNumber || valid.endColumn !== range.endColumn) {
      throw new Error('Invalid extension edit range');
    }
    return range;
  }

  if (typeof request.snippet === 'string') {
    const controller = instance.getContribution('snippetController2') as unknown as {insert(value: string): void} | null;
    if (!controller) return false;
    if (request.location) {
      const locations = Array.isArray(request.location) ? request.location : [request.location];
      if (!locations.length) return false;
      instance.setSelections(locations.map(loc => {
        const r = convert('start' in loc ? loc : {start: loc, end: loc});
        return {selectionStartLineNumber: r.startLineNumber, selectionStartColumn: r.startColumn,
          positionLineNumber: r.endLineNumber, positionColumn: r.endColumn};
      }));
    }
    controller.insert(request.snippet);
    return true;
  }

  if (!Array.isArray(request.edits) || (request.endOfLine !== undefined && ![1, 2].includes(request.endOfLine))) return false;
  const edits = request.edits.map(edit => {
    if (typeof edit.newText !== 'string') throw new Error('Invalid extension edit text');
    return {range: convert(edit.range), text: edit.newText};
  });
  const ordered = edits.slice().sort((a, b) => a.range.startLineNumber - b.range.startLineNumber ||
    a.range.startColumn - b.range.startColumn || a.range.endLineNumber - b.range.endLineNumber ||
    a.range.endColumn - b.range.endColumn);
  for (let i = 1; i < ordered.length; i++) {
    const a = ordered[i - 1].range;
    const b = ordered[i].range;
    if (a.endLineNumber > b.startLineNumber ||
        (a.endLineNumber === b.startLineNumber && a.endColumn > b.startColumn)) return false;
  }
  instance.pushUndoStop();
  try {
    if (edits.length && !instance.executeEdits('extension', edits)) return false;
    if (request.endOfLine) model.pushEOL(request.endOfLine === 1 ? 0 : 1);
    return true;
  } finally {
    instance.pushUndoStop();
  }
}
