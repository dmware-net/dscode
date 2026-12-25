import 'fake-indexeddb/auto';
import { get } from 'svelte/store';
import { expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { editorStore } from '../stores/editor';
import { workspaceStore } from '../stores/workspace';
import { startRecovery } from './recovery';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

it('recovers drafts, active split and pinned tabs without writing to disk', async () => {
  const calls = vi.mocked(invoke);
  calls.mockImplementation(async (command) => command === 'read_directory' ? [] : 'disk version');
  const stop = await startRecovery();
  workspaceStore.setRootPath('/repo');
  editorStore.openFile('/repo/first', 'draft');
  const first = get(editorStore).openFiles.get('/repo/first')!;
  editorStore.markDirty(first);
  editorStore.togglePin(first.path);
  editorStore.split();
  editorStore.openFile('/repo/next', 'stale');
  stop();
  editorStore.closeTab(first.path, true);
  editorStore.closeTab('/repo/next');
  const stopRestored = await startRecovery();
  const restored = get(editorStore);
  expect(restored.activeTabId).toBe('/repo/next');
  expect(restored.otherTabId).toBe('/repo/first');
  expect(restored.tabs[0].isPinned).toBe(true);
  expect(restored.openFiles.get('/repo/next')?.content).toBe('disk version');
  const draft = restored.openFiles.get(first.path)!;
  expect(draft.content).toBe('draft');
  expect(draft.state).toBe('Dirty');
  expect(draft.recovered).toBe(true);
  expect(calls.mock.calls.some(([cmd]) => cmd === 'write_file')).toBe(false);
  await editorStore.saveFile(first.path, async () => {});
  expect(draft.recovered).toBe(false);
  stopRestored();
  editorStore.closeTab(first.path);
  editorStore.closeTab('/repo/next');
  const stopAgain = await startRecovery();
  expect(get(editorStore).openFiles.get(first.path)?.content).toBe('disk version');
  stopAgain();
});

it('retains a draft when the same file opens before recovery finishes', async () => {
  vi.mocked(invoke).mockResolvedValue('disk');
  const stop = await startRecovery();
  const path = '/repo/race.ts';
  editorStore.openFile(path, 'draft');
  editorStore.markDirty(get(editorStore).openFiles.get(path)!);
  stop();
  editorStore.closeTab(path, true);
  editorStore.openFile(path, 'disk');
  const finish = await startRecovery();
  expect(get(editorStore).openFiles.get(path)).toMatchObject({ content: 'draft', recovered: true, state: 'Dirty' });
  finish();
});
