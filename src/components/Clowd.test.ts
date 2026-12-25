import { afterEach, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { invoke } from '@tauri-apps/api/core';
import { diffStore } from '../stores/diffViewer';
import Clowd from './Clowd.svelte';

const editor = vi.hoisted(() => {
  const model = {
    uri: {fsPath: '/private/project/code.ts'},
    getVersionId: vi.fn(() => 1),
    getLanguageId: () => 'typescript',
    getValueLengthInRange: () => 3,
    getValueInRange: () => 'x++',
    isDisposed: () => false,
  };
  return {
    getModel: () => model,
    getSelection: () => ({isEmpty: () => false, startLineNumber: 1, endLineNumber: 1}),
    getRawOptions: () => ({}),
    executeEdits: vi.fn(() => true),
    pushUndoStop: vi.fn(),
  };
});

vi.mock('../stores/editor', () => ({
  editorStore: {subscribe(fn: (value: unknown) => void) { fn({monacoInstance: editor}); return () => {}; }},
}));
vi.mock('@tauri-apps/api/core', () => ({invoke: vi.fn(), Channel: class {}}));

let panel: Clowd;
async function mount() {
  panel = new Clowd({target: document.body, props: {visible: true, onClose: vi.fn()}});
  await tick();
  await tick();
}
async function click(name: string) {
  const button = Array.from(document.querySelectorAll('button')).find(b =>
    (b.getAttribute('aria-label') || b.textContent?.trim()) === name);
  expect(button?.disabled, `${name}: ${document.body.textContent}`).toBe(false);
  button!.click();
  await tick();
  await tick();
}
afterEach(() => {
  panel.$destroy();
  diffStore.set(null);
  vi.clearAllMocks();
  vi.mocked(invoke).mockReset();
  editor.getModel().getVersionId.mockReturnValue(1);
});

it('offers installation only on request and reconnects without sending code', async () => {
  vi.mocked(invoke).mockRejectedValueOnce('Offline').mockResolvedValue(undefined);
  await mount();
  expect(invoke).toHaveBeenCalledTimes(1);
  await click('Get Clowd');
  expect(invoke).toHaveBeenCalledWith('open_clowd_download');
  await click('Reconnect');
  expect(document.querySelector('textarea')).toBeTruthy();
  expect(invoke).toHaveBeenCalledTimes(3);
});

it.each([false, true])('reviews before editing and checks the model again (changed: %s)', async changed => {
  vi.mocked(invoke).mockResolvedValueOnce(undefined).mockResolvedValueOnce('```ts\n++x\n```');
  await mount();
  await click('Simplify this selection');
  expect(invoke).toHaveBeenCalledTimes(1);
  await click('Send');
  const request = JSON.stringify(vi.mocked(invoke).mock.calls[1][1]);
  expect(request).toContain('x++');
  expect(request).not.toContain('/private');
  await click('Review edit');
  expect(editor.executeEdits).not.toHaveBeenCalled();
  expect(get(diffStore)?.modifiedContent).toBe('++x');
  if (changed) editor.getModel().getVersionId.mockReturnValue(2);
  get(diffStore)?.apply?.();
  expect(editor.executeEdits).toHaveBeenCalledTimes(changed ? 0 : 1);
  expect(editor.pushUndoStop).toHaveBeenCalledTimes(changed ? 0 : 2);
});

it('stops the active request and keeps partial output out of history', async () => {
  let reject: (error: Error) => void;
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd === 'clowd_chat') {
      (args as {tokens: {onmessage: (s: string) => void}}).tokens.onmessage('partial');
      return new Promise((_, fail) => { reject = fail; });
    }
    if (cmd === 'stop_clowd') reject(new Error('Stopped'));
  });
  await mount();
  await click('Explain this code');
  await click('Send');
  expect(document.body.textContent).toContain('partial');
  await click('Stop');
  expect(invoke).toHaveBeenCalledWith('stop_clowd', {id: (vi.mocked(invoke).mock.calls[1][1] as {id: string}).id});
  await tick();
  expect(document.body.textContent).not.toContain('partial');
});
