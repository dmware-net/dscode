import * as monaco from 'monaco-editor';
import { invoke } from '@tauri-apps/api/core';
import { documentReady, modelPath } from '../document-sync';
import { convertDocumentSymbol, convertRangeToMonaco } from './monaco-conversions';
import type { Range } from './types';
import { extensionCommands } from '../contracts/commands';

const registrations = new Map<string, monaco.IDisposable>();
const triggers = new Map<string, Set<string>>();
const languages = new Map<string, Set<string>>();

export function disposeLiveProviders() {
  registrations.forEach(disposable => disposable.dispose());
  registrations.clear();
  triggers.clear();
  languages.clear();
}

async function request<T>(model: monaco.editor.ITextModel, token: monaco.CancellationToken,
  feature: string, position?: monaco.Position, args = {}) {
  const version = model.getVersionId();
  const uri = modelPath(model);
  const languageId = model.getLanguageId();
  const stale = () => token.isCancellationRequested || model.isDisposed() ||
    version !== model.getVersionId() || languageId !== model.getLanguageId();
  await documentReady(uri);
  if (stale()) return;
  const result = feature.startsWith('provide') || feature === 'prepareRename'
    ? await invoke<T>('invoke_language_provider', {
      uri, languageId, method: feature, arguments: {...args, ...(position && {position: point(position)})},
    })
    : await invoke<T>(`invoke_${feature}_provider`, {
    uri, languageId, ...args,
    ...(position && {line: position.lineNumber - 1, character: position.column - 1}),
  });
  if (!stale()) return result;
}

function point(position: monaco.IPosition) {
  return {line: position.lineNumber - 1, character: position.column - 1};
}

function rangeOf(range: monaco.IRange) {
  return {
    start: {line: range.startLineNumber - 1, character: range.startColumn - 1},
    end: {line: range.endLineNumber - 1, character: range.endColumn - 1},
  };
}

type Edit = {range: Range; newText: string};
type Entries = [{path: string}, Edit[]][];
type Action = {
  title: string; kind?: string; isPreferred?: boolean; edit?: Entries;
  command?: {command: string; arguments?: unknown[]}; disabled?: string;
};
type SelectionNode = {range: Range; parent?: SelectionNode};

function textEdit(edit: Edit) {
  return {range: convertRangeToMonaco(edit.range), text: edit.newText};
}

function workspaceEdit(model: monaco.editor.ITextModel, entries: Entries) {
  const edits: monaco.languages.IWorkspaceTextEdit[] = [];
  for (const [uri, changes] of entries) {
    if (uri.path !== modelPath(model) && uri.path !== model.uri.path) return;
    for (const change of changes) {
      edits.push({resource: model.uri, versionId: model.getVersionId(), textEdit: textEdit(change)});
    }
  }
  return {edits};
}

const completionKinds = [
  'Text', 'Method', 'Function', 'Constructor', 'Field', 'Variable', 'Class', 'Interface',
  'Module', 'Property', 'Unit', 'Value', 'Enum', 'Keyword', 'Snippet', 'Color', 'File',
  'Reference', 'Folder', 'EnumMember', 'Constant', 'Struct', 'Event', 'Operator', 'TypeParameter',
] as const;

interface Location {
  uri: string | {fsPath: string};
  range: Range;
}

function location(item: Location) {
  const path = typeof item.uri === 'string' ? item.uri : item.uri.fsPath;
  return {uri: path.startsWith('file:') ? monaco.Uri.parse(path) : monaco.Uri.file(path), range: convertRangeToMonaco(item.range)};
}

export function registerLiveProvider(feature: string, language: string, characters: string[], retriggers: string[] = []) {
  const key = feature;
  const selectors = languages.get(key) ?? new Set<string>();
  const all = triggers.get(key) ?? new Set<string>();
  const repeat = triggers.get(`${key}:repeat`) ?? new Set<string>();
  if (selectors.has(language) && characters.every(c => all.has(c)) && retriggers.every(c => repeat.has(c))) return;
  selectors.add(language);
  languages.set(key, selectors);
  characters.forEach(c => all.add(c));
  triggers.set(key, all);
  retriggers.forEach(c => repeat.add(c));
  triggers.set(`${key}:repeat`, repeat);
  registrations.get(key)?.dispose();
  const api = monaco.languages;
  const selector = [...selectors].map(language => ({language, scheme: 'file'}));
  const navigate = async (model: monaco.editor.ITextModel, position: monaco.Position, token: monaco.CancellationToken) =>
    (await request<Location[]>(model, token, `provide${feature[0].toUpperCase()}${feature.slice(1)}`, position))?.map(location);
  switch (feature) {
    case 'implementation':
      registrations.set(key, api.registerImplementationProvider(selector, {provideImplementation: navigate}));
      break;
    case 'declaration':
      registrations.set(key, api.registerDeclarationProvider(selector, {provideDeclaration: navigate}));
      break;
    case 'typeDefinition':
      registrations.set(key, api.registerTypeDefinitionProvider(selector, {provideTypeDefinition: navigate}));
      break;
    case 'signatureHelp':
      registrations.set(key, api.registerSignatureHelpProvider(selector, {
        signatureHelpTriggerCharacters: [...all],
        signatureHelpRetriggerCharacters: [...repeat],
        async provideSignatureHelp(model, position, token, context) {
          const value = await request<monaco.languages.SignatureHelp>(model, token, 'provideSignatureHelp', position, {context});
          if (value) return {value, dispose() {}};
        },
      }));
      break;
    case 'documentHighlight':
      registrations.set(key, api.registerDocumentHighlightProvider(selector, {
        async provideDocumentHighlights(model, position, token) {
          const items = await request<{range: Range; kind?: number}[]>(model, token, 'provideDocumentHighlights', position);
          return items?.map(item => ({range: convertRangeToMonaco(item.range), kind: item.kind}));
        },
      }));
      break;
    case 'foldingRange':
      registrations.set(key, api.registerFoldingRangeProvider(selector, {
        async provideFoldingRanges(model, context, token) {
          const items = await request<{start: number; end: number; kind?: number}[]>(model, token, 'provideFoldingRanges', undefined, {context});
          const kinds = [undefined, api.FoldingRangeKind.Comment, api.FoldingRangeKind.Imports, api.FoldingRangeKind.Region];
          return items?.map(item => ({start: item.start + 1, end: item.end + 1, kind: kinds[item.kind ?? 0]}));
        },
      }));
      break;
    case 'selectionRange':
      registrations.set(key, api.registerSelectionRangeProvider(selector, {
        async provideSelectionRanges(model, positions, token) {
          const items = await request<SelectionNode[]>(model, token, 'provideSelectionRanges', undefined, {positions: positions.map(point)});
          if (items?.length !== positions.length) return;
          return items.map(item => {
            const ranges = [];
            for (let node: SelectionNode | undefined = item; node; node = node.parent) {
              ranges.push({range: convertRangeToMonaco(node.range)});
            }
            return ranges;
          });
        },
      }));
      break;
    case 'rangeFormatting':
      registrations.set(key, api.registerDocumentRangeFormattingEditProvider(selector, {
        async provideDocumentRangeFormattingEdits(model, range, options, token) {
          return (await request<Edit[]>(model, token, 'provideRangeFormatting', undefined, {range: rangeOf(range), options}))?.map(textEdit);
        },
      }));
      break;
    case 'onTypeFormatting':
      registrations.set(key, api.registerOnTypeFormattingEditProvider(selector, {
        autoFormatTriggerCharacters: [...all],
        async provideOnTypeFormattingEdits(model, position, ch, options, token) {
          return (await request<Edit[]>(model, token, 'provideOnTypeFormatting', position, {ch, options}))?.map(textEdit);
        },
      }));
      break;
    case 'rename':
      registrations.set(key, api.registerRenameProvider(selector, {
        async resolveRenameLocation(model, position, token) {
          const result = await request<Range & {range?: Range; placeholder?: string; rejectReason?: string}>(model, token, 'prepareRename', position);
          if (!result) return;
          if (result.rejectReason) return {range: monaco.Range.fromPositions(position), text: '', rejectReason: result.rejectReason};
          const range = convertRangeToMonaco(result.range ?? result);
          return {range, text: result.placeholder ?? model.getValueInRange(range)};
        },
        async provideRenameEdits(model, position, newName, token) {
          const result = await request<{edits?: Entries; rejectReason?: string}>(model, token, 'provideRename', position, {newName});
          if (!result) return;
          const edit = result.edits && workspaceEdit(model, result.edits);
          return edit ?? {edits: [], rejectReason: result.rejectReason ?? 'Rename requires changes outside this document.'};
        },
      }));
      break;
    case 'codeAction':
      if (!registrations.has('actionCommand')) {
        registrations.set('actionCommand', monaco.editor.registerCommand('dscode.extensionAction', (_, id, args) =>
          extensionCommands.executeCommand(id, args)));
      }
      registrations.set(key, api.registerCodeActionProvider(selector, {
        async provideCodeActions(model, range, context, token) {
          const diagnostics = context.markers.map(m => ({
            range: rangeOf(m), message: m.message, source: m.source,
            code: typeof m.code === 'string' ? m.code : m.code?.value,
            severity: [8, 4, 2, 1].indexOf(m.severity),
          }));
          const result = await request<{actions: Action[]}>(model, token, 'provideCodeActions', undefined, {
            range: rangeOf(range), diagnostics, only: context.only, triggerKind: context.trigger,
          });
          if (!result) return;
          const actions: monaco.languages.CodeAction[] = [];
          for (const action of result.actions) {
            const edit = action.edit && workspaceEdit(model, action.edit);
            if ((action.edit && !edit) || (!edit && !action.command)) continue;
            const command = action.command && {
              id: 'dscode.extensionAction', title: action.title,
              arguments: [action.command.command, action.command.arguments ?? []],
            };
            actions.push({...action, edit, command});
          }
          return {actions, dispose() {}};
        },
      }));
      break;
    case 'completion': {
      registrations.set(key, api.registerCompletionItemProvider(selector, {
        triggerCharacters: [...all],
        async provideCompletionItems(model, position, context, token) {
          const items = await request<any[]>(model, token, 'completion', position, {triggerCharacter: context.triggerCharacter});
          if (!items) return;
          const word = model.getWordUntilPosition(position);
          const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, position.column);
          return {suggestions: items.map(item => ({
            label: item.label, detail: item.detail, documentation: item.documentation,
            kind: api.CompletionItemKind[completionKinds[item.kind] ?? 'Text'],
            filterText: item.filterText, sortText: item.sortText, preselect: item.preselect,
            additionalTextEdits: item.additionalTextEdits?.map(textEdit),
            insertText: item.insertText?.value ?? item.insertText ?? item.label.label ?? item.label,
            insertTextRules: item.insertText?.value ? api.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
            range: item.range?.start ? convertRangeToMonaco(item.range) : range,
          }))};
        },
      }));
      break;
    }
    case 'hover':
      registrations.set(key, api.registerHoverProvider(selector, {
        async provideHover(model, position, token) {
          const result = await request<{contents: any; range?: Range}>(model, token, 'hover', position);
          if (!result) return;
          const contents = Array.isArray(result.contents) ? result.contents : [result.contents];
          return { contents: contents.map(value => typeof value === 'string' ? {value} : value),
            range: result.range ? convertRangeToMonaco(result.range) : undefined };
        },
      }));
      break;
    case 'definition':
      registrations.set(key, api.registerDefinitionProvider(selector, {
        async provideDefinition(model, position, token) {
          const result = await request<{definitions: Location[]}>(model, token, 'definition', position);
          return result?.definitions.map(location);
        },
      }));
      break;
    case 'references':
      registrations.set(key, api.registerReferenceProvider(selector, {
        async provideReferences(model, position, context, token) {
          return (await request<Location[]>(model, token, 'references', position, context))?.map(location);
        },
      }));
      break;
    case 'documentSymbol':
      registrations.set(key, api.registerDocumentSymbolProvider(selector, {
        async provideDocumentSymbols(model, token) {
          return (await request<unknown[]>(model, token, 'document_symbols'))?.map(convertDocumentSymbol);
        },
      }));
      break;
    case 'formatting':
      registrations.set(key, api.registerDocumentFormattingEditProvider(selector, {
        async provideDocumentFormattingEdits(model, options, token) {
          const edits = await request<{range: Range; newText: string}[]>(model, token, 'document_formatting', undefined, options);
          return edits?.map(edit => ({range: convertRangeToMonaco(edit.range), text: edit.newText}));
        },
      }));
      break;
  }
}
