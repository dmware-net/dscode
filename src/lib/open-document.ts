import { invoke } from '@tauri-apps/api/core';
import { get } from 'svelte/store';
import { tick } from 'svelte';
import { editorStore } from '../stores/editor';

const loading = new Map<string, Promise<[string, string]>>();
let request = 0;

export async function openDocument(path: string, position?: { line: number; column: number; match: string }) {
  const id = ++request;
  if (get(editorStore).openFiles.has(path)) {
    editorStore.switchTab(path);
  } else {
    let pending = loading.get(path);
    if (!pending) {
      pending = Promise.all([
        invoke<string>('read_file', { path }),
        invoke<string>('get_file_language', { path }),
      ]).finally(() => loading.delete(path));
      loading.set(path, pending);
    }
    const [content, language] = await pending;
    if (id !== request) return false;
    editorStore.openFile(path, content, language);
  }
  await tick();
  if (id !== request || get(editorStore).activeTabId !== path) return false;
  if (position) editorStore.navigateToLine(position.line, position.column, position.match.length);
  return true;
}
