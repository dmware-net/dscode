import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { disposeLiveProviders, registerLiveProvider } from './live-providers';
import { publishExtensionDiagnostics } from './monaco-conversions';

const {providers, markers, model} = vi.hoisted(() => ({
  providers: new Map<string, any>(),
  markers: vi.fn(),
  model: {
    uri: {fsPath: 'example.ex', path: 'example.ex'},
    getVersionId: vi.fn(() => 5), getLanguageId: () => 'example', isDisposed: () => false,
  },
}));

vi.mock('@tauri-apps/api/core', () => ({invoke: vi.fn()}));
vi.mock('monaco-editor', () => {
  const register = (key: string) => (_selector: unknown, provider: unknown) => {
    providers.set(key, provider);
    return {dispose: () => providers.delete(key)};
  };
  return {
    Uri: {file: (path: string) => ({path})},
    MarkerSeverity: {Error: 8, Warning: 4, Info: 2, Hint: 1},
    editor: {getModel: () => model, setModelMarkers: markers, registerCommand: register('command')},
    languages: {
      registerRenameProvider: register('rename'),
      registerCodeActionProvider: register('codeAction'),
      registerSignatureHelpProvider: register('signatureHelp'),
      registerSelectionRangeProvider: register('selectionRange'),
    },
  };
});

const token = {isCancellationRequested: false};
const position = {lineNumber: 2, column: 4};
const range = {start: {line: 1, character: 1}, end: {line: 1, character: 3}};
const converted = {startLineNumber: 2, startColumn: 2, endLineNumber: 2, endColumn: 4};
const edit = [{path: 'example.ex'}, [{range, newText: 'renamed'}]];

afterEach(() => {
  disposeLiveProviders();
  publishExtensionDiagnostics('', []);
  vi.clearAllMocks();
  model.getVersionId.mockReturnValue(5);
});

it('uses a document version for rename and refuses partial multi-file edits', async () => {
  registerLiveProvider('rename', 'example', []);
  const provider = providers.get('rename');
  vi.mocked(invoke).mockResolvedValueOnce({edits: [edit]});
  const applied = await provider.provideRenameEdits(model, position, 'renamed', token);
  expect(invoke).toHaveBeenCalledWith('invoke_language_provider', {
    uri: 'example.ex', languageId: 'example', method: 'provideRename',
    arguments: {newName: 'renamed', position: {line: 1, character: 3}},
  });
  expect(applied.edits).toEqual([{resource: model.uri, versionId: 5, textEdit: {range: converted, text: 'renamed'}}]);
  vi.mocked(invoke).mockResolvedValueOnce({edits: [edit, [{path: 'other.ex'}, []]]});
  const rejected = await provider.provideRenameEdits(model, position, 'renamed', token);
  expect(rejected.rejectReason).toBeTruthy();
  expect(rejected.edits).toEqual([]);
});

it('merges signature triggers and drops results superseded by typing', async () => {
  registerLiveProvider('signatureHelp', 'example', ['(']);
  registerLiveProvider('signatureHelp', '*', [','], [')']);
  const provider = providers.get('signatureHelp');
  expect(provider.signatureHelpTriggerCharacters).toEqual(['(', ',']);
  expect(provider.signatureHelpRetriggerCharacters).toEqual([')']);
  vi.mocked(invoke).mockImplementationOnce(async () => {
    model.getVersionId.mockReturnValue(6);
    return {signatures: []};
  });
  expect(await provider.provideSignatureHelp(model, position, token, {})).toBeUndefined();
});

it('converts diagnostics into quick fix context and returns a Monaco edit', async () => {
  registerLiveProvider('codeAction', 'example', []);
  const context = {markers: [{...converted, message: 'problem', severity: 8}], only: 'quickfix', trigger: 1};
  vi.mocked(invoke).mockResolvedValueOnce({actions: [{title: 'Fix', edit: [edit]}]});
  const result = await providers.get('codeAction').provideCodeActions(model, converted, context, token);
  expect(vi.mocked(invoke).mock.calls[0][1]).toMatchObject({
    arguments: {diagnostics: [{severity: 0, message: 'problem', range}], only: 'quickfix', triggerKind: 1},
  });
  expect(result.actions[0].edit.edits[0].textEdit.range).toEqual(converted);
});

it('keeps nested selection ranges in order', async () => {
  registerLiveProvider('selectionRange', 'example', []);
  const parent = {start: {line: 0, character: 0}, end: range.end};
  vi.mocked(invoke).mockResolvedValueOnce([{range, parent: {range: parent}}]);
  const result = await providers.get('selectionRange').provideSelectionRanges(model, [position], token);
  expect(result).toEqual([[{range: converted}, {range: {...converted, startLineNumber: 1, startColumn: 1}}]]);
});

it('maps extension severity zero to a Monaco error and clears the marker', () => {
  publishExtensionDiagnostics('example.ex', [{severity: 0, message: 'problem', range}]);
  expect(markers).toHaveBeenCalledWith(model, 'extension-host', [expect.objectContaining({...converted, severity: 8})]);
  publishExtensionDiagnostics('example.ex', []);
  expect(markers).toHaveBeenLastCalledWith(model, 'extension-host', []);
});
