import { get } from 'svelte/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEditorStore } from './editor';
import { useAutoSave } from '../lib/composables/useAutoSave';

function fixture() {
  const store = createEditorStore();
  const open = (path: string) => {
    store.openFile(path, 'disk');
    return get(store).openFiles.get(path)!;
  };
  const file = open('first');
  return { store, open, file };
}

describe('editor documents', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps each pane on its document when focus moves and collapses a closed split', () => {
    const { store, open } = fixture();
    store.split();
    store.focusGroup(true, 'right');
    open('second');
    expect(get(store).otherTabId).toBe('first');
    store.focusGroup(false, 'left');
    expect(get(store).activeTabId).toBe('first');
    expect(get(store).otherTabId).toBe('second');
    store.closeTab('first');
    expect(get(store).activeTabId).toBe('second');
    expect(get(store).otherTabId).toBeNull();
  });

  it('keeps pinned tabs first while allowing reordering and navigation history', () => {
    const { store, open } = fixture();
    open('second');
    open('third');
    store.togglePin('second');
    store.moveTab('first', 'second');
    store.moveTab('third', 'first');
    expect(get(store).tabs.map((tab) => tab.id)).toEqual(['second', 'third', 'first']);
    store.navigate(-1);
    expect(get(store).activeTabId).toBe('second');
    store.navigate(1);
    expect(get(store).activeTabId).toBe('third');
    store.closeTab('second');
    store.navigate(-1);
    expect(get(store).activeTabId).toBe('first');
  });

  it('handles a burst of edits with one store notification and no full text reads', async () => {
    const { store, file } = fixture();
    const read = vi.fn(() => 'edited');
    file.attach(read, vi.fn());
    const notify = vi.fn();
    const unsubscribe = store.subscribe(notify);
    notify.mockClear();
    for (let i = 0; i < 1000; i++) store.markDirty(file);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    await store.saveFile(file.path, async () => {});
    expect(read).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('keeps changes made while a write is in flight and serializes later writes', async () => {
    const { store, open, file } = fixture();
    let text = 'first edit';
    file.attach(() => text, vi.fn());
    store.markDirty(file);
    let finish!: () => void;
    const write = vi.fn(async () => {});
    write.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    const first = store.saveFile(file.path, write);
    text = 'second edit';
    store.markDirty(file);
    const second = store.saveFile(file.path, write);
    const other = open('second');
    store.markDirty(other);
    expect(write).toHaveBeenCalledTimes(1);
    finish();
    await first;
    expect(get(store).tabs[0].isDirty).toBe(true);
    await second;
    expect(write.mock.calls).toEqual([['first', 'first edit'], ['first', 'second edit']]);
    expect(file.state).toBe('Open');
    expect(other.state).toBe('Dirty');
  });

  it('does not clear newer changes when Save All finishes', async () => {
    const { store, file } = fixture();
    store.markDirty(file);
    await store.saveAll(async () => store.markDirty(file));
    expect(file.state).toBe('Dirty');
  });

  it('reports failed saves and still writes other files', async () => {
    const { store, open, file } = fixture();
    const other = open('second');
    store.markDirty(file);
    store.markDirty(other);
    await expect(store.saveAll(async (path) => {
      if (path === file.path) throw new Error('read-only');
    })).rejects.toThrow('first: Error: read-only');
    expect(file.state).toBe('Dirty');
    expect(other.state).toBe('Open');
  });

  it('preserves unsaved edits on duplicate open and external change', () => {
    const { store, file, open } = fixture();
    file.attach(() => 'mine', vi.fn());
    store.markDirty(file);
    store.reload('first', 'theirs');
    expect(open('first').content).toBe('mine');
    expect(get(store).tabs).toHaveLength(1);
    expect(file.state).toBe('Dirty');
  });

  it('isolates old save completions from reopened documents', async () => {
    const { store, file, open } = fixture();
    store.markDirty(file);
    const saving = store.saveFile('first', async () => {});
    store.closeTab('first', true);
    const next = open('first');
    store.markDirty(next);
    await saving;
    expect(next.state).toBe('Dirty');
  });

  it('debounces each path independently and cancels discarded files', async () => {
    vi.useFakeTimers();
    const save = vi.fn(async () => {});
    const timers = useAutoSave(save);
    timers.schedule('first', 100);
    timers.schedule('discarded', 100);
    timers.cancel('discarded');
    await vi.advanceTimersByTimeAsync(40);
    timers.schedule('second', 100);
    timers.schedule('first', 150);
    await vi.advanceTimersByTimeAsync(100);
    expect(save.mock.calls).toEqual([['second']]);
    await vi.advanceTimersByTimeAsync(50);
    expect(save.mock.calls).toEqual([['second'], ['first']]);
    timers.schedule('closed', 100);
    timers.clear();
    expect(vi.getTimerCount()).toBe(0);
  });
});
