import { expect, it, vi } from 'vitest';
import type { editor } from 'monaco-editor';
import { applyEditorEdit } from './extension-edits';

function fixture() {
  const model = {
    uri: {fsPath: 'live.ts'}, getVersionId: () => 4, pushEOL: vi.fn(),
    validateRange: (r: {endColumn: number}) => ({...r, endColumn: Math.min(9, r.endColumn)}),
  };
  const insert = vi.fn();
  const instance = {
    getModel: () => model, getRawOptions: () => ({}), pushUndoStop: vi.fn(),
    getContribution: () => ({insert}), setSelections: vi.fn(), executeEdits: vi.fn(() => true),
  };
  return {instance, model, insert, editor: instance as unknown as editor.ICodeEditor};
}

const range = {start: {line: 0, character: 2}, end: {line: 0, character: 5}};
const request = {uri: 'live.ts', version: 4, edits: [{range, newText: 'x'}]};

it('applies an extension edit to Monaco as an undoable operation', () => {
  const {editor, instance, model} = fixture();
  expect(applyEditorEdit(editor, {...request, endOfLine: 2})).toBe(true);
  expect(instance.executeEdits).toHaveBeenCalledWith('extension', [{
    range: {startLineNumber: 1, startColumn: 3, endLineNumber: 1, endColumn: 6}, text: 'x',
  }]);
  expect(model.pushEOL).toHaveBeenCalledWith(1);
  expect(instance.pushUndoStop).toHaveBeenCalledTimes(2);
});

it('rejects stale, overlapping and out-of-bounds edits before mutation', () => {
  const {editor, instance} = fixture();
  expect(applyEditorEdit(editor, {...request, version: 3})).toBe(false);
  expect(applyEditorEdit(editor, {...request, uri: 'other.ts'})).toBe(false);
  expect(applyEditorEdit(editor, {...request, edits: [...request.edits, ...request.edits]})).toBe(false);
  expect(() => applyEditorEdit(editor, {...request, edits: [{
    range: {...range, end: {line: 0, character: 20}}, newText: '',
  }]})).toThrow();
  expect(instance.executeEdits).not.toHaveBeenCalled();
});

it('keeps snippet tab stops and adjusts insertion coordinates', () => {
  const {editor, instance, insert} = fixture();
  const snippet = '${1:name}($0)';
  expect(applyEditorEdit(editor, {uri: 'live.ts', version: 4, snippet, location: range.start})).toBe(true);
  expect(instance.setSelections).toHaveBeenCalledWith([{
    selectionStartLineNumber: 1, selectionStartColumn: 3, positionLineNumber: 1, positionColumn: 3,
  }]);
  expect(insert).toHaveBeenCalledWith(snippet);
});
