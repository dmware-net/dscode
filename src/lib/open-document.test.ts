import { get } from 'svelte/store';
import { expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { editorStore } from '../stores/editor';
import { openDocument } from './open-document';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

it('shares reads, ignores stale opens and reuses edited documents', async () => {
  let finish!: (text: string) => void;
  const calls = vi.mocked(invoke);
  calls.mockImplementation(async (cmd, args) => {
    if (cmd === 'get_file_language') return 'typescript';
    if ((args as { path: string }).path === 'slow') {
      return new Promise<string>((resolve) => { finish = resolve; });
    }
    return 'loaded';
  });
  const first = openDocument('slow');
  const duplicate = openDocument('slow');
  expect(calls).toHaveBeenCalledTimes(2);
  await openDocument('fast');
  finish('late');
  expect(await first).toBe(false);
  expect(await duplicate).toBe(false);
  const state = get(editorStore);
  expect(state.activeTabId).toBe('fast');
  const file = state.openFiles.get('fast')!;
  editorStore.markDirty(file);
  await openDocument('fast');
  expect(calls).toHaveBeenCalledTimes(4);
  expect(file.state).toBe('Dirty');
  editorStore.closeTab('fast', true);
});
