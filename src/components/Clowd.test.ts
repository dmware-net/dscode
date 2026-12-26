import { afterEach, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { invoke } from '@tauri-apps/api/core';
import { diffStore } from '../stores/diffViewer';
import Clowd from './Clowd.svelte';
import { clowdDraft, openDraft } from '../lib/clowd';

const editor = vi.hoisted(() => {
  const model = {
    uri: {fsPath: '/private/project/code.ts'},
    getVersionId: vi.fn(() => 1),
    getLanguageId: () => 'typescript',
    getFullModelRange: () => ({isEmpty: () => false, startLineNumber: 1, endLineNumber: 8}),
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
    !b.closest('[hidden]') && (b.getAttribute('aria-label') || b.textContent?.trim()) === name);
  expect(button?.disabled, `${name}: ${document.body.textContent}`).toBe(false);
  button!.click();
  await tick();
  await tick();
}
afterEach(() => {
  panel.$destroy();
  clowdDraft.set(null);
  diffStore.set(null);
  vi.clearAllMocks();
  vi.mocked(invoke).mockReset();
  editor.getModel().getVersionId.mockReturnValue(1);
});

it('keeps a background reply and attachment out of another task and supports deletion', async () => {
  let finish!: (answer: string) => void;
  vi.mocked(invoke).mockResolvedValueOnce(undefined)
    .mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce('Separate answer');
  await mount();
  await click('Explain this code');
  await click('Send');
  await click('New task');
  const input = document.querySelector<HTMLTextAreaElement>('.task:not([hidden]) textarea')!;
  input.value = 'Separate question';
  input.dispatchEvent(new Event('input'));
  await tick();
  expect(document.querySelector<HTMLButtonElement>('.task:not([hidden]) [aria-label="Send"]')!.disabled).toBe(true);
  finish('First answer');
  await vi.waitFor(() => expect(document.querySelector('.progress')).toBeNull());
  expect(input.value).toBe('Separate question');
  await click('Send');
  expect(vi.mocked(invoke).mock.calls[2][1]).toMatchObject({messages: [{role: 'user', content: 'Separate question'}]});
  await click('Switch tasks');
  await click('Open task 1');
  expect(document.querySelector('.task:not([hidden]) .answer')?.textContent).toContain('First answer');
  await click('Switch tasks');
  await click('Delete task 1');
  await click('Delete');
  expect(document.body.textContent).not.toContain('First answer');
  expect(document.querySelector('.task:not([hidden]) .answer')?.textContent).toContain('Separate answer');
});

it('keeps an editor task through lazy loading and reconnect, without sending it', async () => {
  vi.mocked(invoke).mockRejectedValueOnce('Offline').mockResolvedValue(undefined);
  openDraft('Edit', 'Rename x', editor as never);
  await mount();
  expect(document.querySelector('textarea')?.value).toBe('Rename x');
  expect(document.querySelector('details pre')?.textContent).toBe('x++');
  expect(document.querySelector('button[aria-label="Send"]')?.hasAttribute('disabled')).toBe(true);
  await click('Reconnect');
  expect(document.querySelector('.modes [aria-pressed=true]')?.textContent?.trim()).toBe('Edit');
  expect(vi.mocked(invoke).mock.calls.map(call => call[0])).toEqual(['clowd_status', 'clowd_status']);
});

it('turns a file plan into a separate editable request before reviewing the diff', async () => {
  vi.mocked(invoke).mockResolvedValueOnce(undefined).mockResolvedValueOnce('1. Increment x').mockResolvedValueOnce('```ts\n++x\n```');
  openDraft('Plan', 'Improve the counter');
  await mount();
  await click('File');
  expect(document.querySelector('summary')?.textContent).toContain('L1–8');
  await click('Send');
  expect(JSON.stringify(vi.mocked(invoke).mock.calls[1])).toContain('implementation plan');
  document.querySelector<HTMLElement>('.tracker summary')!.click();
  document.querySelector<HTMLInputElement>('.tracker input')!.click();
  await tick();
  expect(document.querySelector('.tracker summary')?.textContent).toContain('1 of 1 marked done');
  await click('Draft edit for step 1');
  expect(document.querySelector('textarea')?.value).toContain('Increment x');
  expect(invoke).toHaveBeenCalledTimes(2);
  await click('Send');
  expect(document.querySelector('.snippet pre')?.textContent).toBe('++x');
  await click('Review edit');
  expect(get(diffStore)?.originalContent).toBe('x++');
  expect(editor.executeEdits).not.toHaveBeenCalled();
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
