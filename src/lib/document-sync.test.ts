import { describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import type { editor } from 'monaco-editor';
import { syncDocument } from './document-sync';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

describe('document synchronization', () => {
  it('registers before changes and preserves save, close and reopen order', async () => {
    const calls = vi.mocked(invoke);
    let registered!: () => void;
    calls.mockImplementationOnce(() => new Promise<void>((resolve) => { registered = resolve; }));
    let change!: (event: unknown) => void;
    const model = {
      getLanguageId: () => 'typescript',
      getVersionId: () => 1,
      getLineCount: () => 4,
      getValue: () => 'one\ntwo\nthree\nfour',
      onDidChangeContent: (fn: typeof change) => {
        change = fn;
        return { dispose: vi.fn() };
      },
    } as unknown as editor.ITextModel;
    const sync = syncDocument('file.ts', model, false);
    change({
      versionId: 2,
      changes: [{
        range: { startLineNumber: 2, startColumn: 3, endLineNumber: 2, endColumn: 4 },
        rangeOffset: 5, rangeLength: 1, text: 'x',
      }],
    });
    sync.saved();
    sync.dispose();
    syncDocument('file.ts', model, false).dispose();
    await Promise.resolve();
    expect(calls).toHaveBeenCalledTimes(1);
    registered();
    await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(6));
    expect(calls.mock.calls.map(([command]) => command)).toEqual([
      'register_text_document', 'update_text_document', 'mark_document_saved',
      'unregister_text_document', 'register_text_document', 'unregister_text_document',
    ]);
    expect(calls.mock.calls[1][1]).toEqual({
      uri: 'file.ts', version: 2,
      contentChanges: [{
        range: { start: { line: 1, character: 2 }, end: { line: 1, character: 3 } },
        range_offset: 5, range_length: 1, text: 'x',
      }],
    });
  });
});
