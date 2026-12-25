import { invoke } from '@tauri-apps/api/core';
import type { editor } from 'monaco-editor';

const pending = new Map<string, Promise<void>>();
const paths = new WeakMap<editor.ITextModel, string>();

export function modelPath(model: editor.ITextModel) {
  return paths.get(model) ?? model.uri.fsPath;
}

export function documentReady(path: string) {
  return pending.get(path);
}

let focusVersion = 0;
export async function syncActiveEditors(active: string | null, other: string | null) {
  const version = ++focusVersion;
  const visible = [...new Set([active, other].filter((id): id is string => !!id))];
  await Promise.all(visible.map(documentReady));
  if (version === focusVersion) {
    await invoke('active_editors_changed', { uri: active ?? '', visible });
    return version === focusVersion;
  }
  return false;
}

function enqueue(path: string, command: string, args: Record<string, unknown>) {
  const previous = pending.get(path) ?? Promise.resolve();
  const task = previous
    .then(() => invoke<void>(command, args))
    .catch((error) => console.warn(`[Editor] ${command} failed for ${path}:`, error))
    .finally(() => {
      if (pending.get(path) === task) pending.delete(path);
    });
  pending.set(path, task);
}

export function syncDocument(path: string, model: editor.ITextModel, dirty: boolean) {
  paths.set(model, path);
  enqueue(path, 'register_text_document', {
    text: model.getValue(),
    document: {
      uri: path,
      language_id: model.getLanguageId(),
      version: model.getVersionId(),
      line_count: model.getLineCount(),
      is_untitled: false,
      is_dirty: dirty,
    },
  });

  const listener = model.onDidChangeContent((event) => {
    const contentChanges = event.changes.map(({ range, rangeOffset, rangeLength, text }) => ({
      range: {
        start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
        end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
      },
      range_offset: rangeOffset,
      range_length: rangeLength,
      text,
    }));
    enqueue(path, 'update_text_document', { uri: path, version: event.versionId, contentChanges });
  });

  return {
    saved: () => enqueue(path, 'mark_document_saved', { uri: path }),
    dispose() {
      paths.delete(model);
      listener.dispose();
      enqueue(path, 'unregister_text_document', { uri: path });
    },
  };
}
