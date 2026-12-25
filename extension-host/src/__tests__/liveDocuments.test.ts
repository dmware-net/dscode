import { EventEmitter } from 'events';
import { ExtensionHostBridge } from '../bridge';
import { TextDocumentAPI, Position } from '../api/textDocument';
import { WorkspaceAPI } from '../api/workspace';

test('workspace document events share a live buffer across UTF-16 edits, save and close', async () => {
  const bridge = Object.assign(new EventEmitter(), { request: jest.fn().mockResolvedValue([]) });
  const transport = bridge as unknown as ExtensionHostBridge;
  const docs = new TextDocumentAPI(transport);
  const workspace = new WorkspaceAPI(transport, docs);
  const changed = jest.fn();
  const saved = jest.fn();
  workspace.onDidChangeTextDocument(changed);
  workspace.onDidSaveTextDocument(saved);
  const uri = 'example.ts';
  bridge.emit('textDocumentOpened', { uri, text: '😀x\r\ny', languageId: 'typescript', version: 1, isDirty: false });
  const document = await workspace.openTextDocument(uri);
  expect(document.lineAt(0).text).toBe('😀x');
  expect(document.positionAt(5)).toEqual(new Position(1, 0));
  expect(document.offsetAt(new Position(1, 1))).toBe(6);
  bridge.emit('textDocumentChanged', { uri, version: 2, contentChanges: [
    { rangeOffset: 2, rangeLength: 1, text: 'long' },
    { rangeOffset: 5, rangeLength: 1, text: 'short' },
  ] });
  expect(document.getText()).toBe('😀long\r\nshort');
  expect(document.lineAt(1).text).toBe('short');
  expect(changed.mock.calls[0][0].document).toBe(document);
  expect(changed.mock.calls[0][0].contentChanges[1].range.start).toEqual(new Position(1, 0));
  expect(document.isDirty).toBe(true);
  bridge.emit('textDocumentChanged', { uri, version: 2, contentChanges: [] });
  expect(changed).toHaveBeenCalledTimes(1);
  bridge.emit('textDocumentSaved', { uri });
  expect(saved).toHaveBeenCalledWith(document);
  expect(document.isDirty).toBe(false);
  bridge.emit('textDocumentClosed', { uri });
  expect(document.isClosed).toBe(true);
  expect(docs.getAllDocuments()).toEqual([]);
});
