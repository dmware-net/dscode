import { EventEmitter } from 'events';
import { ExtensionHostBridge } from '../bridge';
import { Diagnostic, LanguagesAPI } from '../api/languages';
import { Range } from '../api/textDocument';
import { Uri } from '../api/uri';
import { CommandsAPI } from '../api/commands';

function setup() {
  const bridge = Object.assign(new EventEmitter(), {send: jest.fn().mockResolvedValue(undefined)});
  const transport = bridge as unknown as ExtensionHostBridge;
  return {bridge, languages: new LanguagesAPI(transport), commands: new CommandsAPI(transport)};
}

test('diagnostic batches merge by URI and clearing one collection preserves the others', () => {
  const {bridge, languages} = setup();
  const first = languages.createDiagnosticCollection('lint');
  const second = languages.createDiagnosticCollection('lint');
  const uri = Uri.file('example.ts');
  const issue = new Diagnostic(new Range(0, 0, 0, 2), 'test');
  const changed = jest.fn();
  languages.onDidChangeDiagnostics(changed);
  first.set([[uri, [issue]], [uri, [issue]]]);
  second.set(uri, [issue]);
  expect(languages.getDiagnostics(uri)).toHaveLength(3);
  first.dispose();
  expect(languages.getDiagnostics()).toEqual([[uri, [issue]]]);
  expect(bridge.send).toHaveBeenLastCalledWith('updateDiagnostics', {uri: uri.fsPath, diagnostics: [issue]});
  second.clear();
  expect(changed).toHaveBeenCalledTimes(4);
  expect(bridge.send).toHaveBeenLastCalledWith('clearDiagnostics', {uri: uri.fsPath, diagnostics: []});
});

test('file selectors and trigger characters restrict provider dispatch', async () => {
  const {bridge, languages} = setup();
  const provideCompletionItems = jest.fn().mockReturnValue([{label: 'item'}]);
  const provider = languages.registerCompletionItemProvider(['javascript', {language: 'typescript', pattern: '**/*.ts'}],
    {provideCompletionItems}, '.');
  const provide = (uri: string, triggerCharacter: string) => new Promise(resolve => bridge.emit('provideCompletion', {
    languageId: 'typescript', document: {uri, text: 'test'}, context: {triggerCharacter},
  }, resolve));
  expect(await provide('src/test.js', '.')).toEqual({items: []});
  expect(await provide('src/test.ts', ':')).toEqual({items: []});
  expect(await provide('src/test.ts', '.')).toEqual({items: [{label: 'item'}]});
  provider.dispose();
  expect(await provide('src/test.ts', '.')).toEqual({items: []});
  expect(provideCompletionItems).toHaveBeenCalledTimes(1);
});

test('concurrent extension activations retain their own command owners', async () => {
  const {bridge, commands} = setup();
  let ready!: () => void;
  const gate = new Promise<void>(resolve => {ready = resolve;});
  const first = commands.runWithExtension('first', async () => {
    await gate;
    commands.registerCommand('first.run', jest.fn());
  });
  await commands.runWithExtension('second', async () => {
    ready();
    await first;
    commands.registerCommand('second.run', jest.fn());
  });
  expect(bridge.send.mock.calls.map(([, payload]) => payload.owner)).toEqual(['first', 'second']);
});
