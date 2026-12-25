import { get } from 'svelte/store';
import { invoke } from '@tauri-apps/api/core';
import { editorStore, isDocumentDirty, type OpenFile } from '../stores/editor';
import { workspaceStore, type FileNode } from '../stores/workspace';
import { sessionCommands } from './contracts/commands';
import { toastStore } from './error-handler';

interface Session {
  root: string | null;
  active: string | null;
  other: string | null;
  side: boolean;
  tabs: { path: string; language: string; pinned: boolean }[];
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('dscode-recovery', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('session');
      request.result.createObjectStore('drafts');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function read<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function restore(db: IDBDatabase) {
  const tx = db.transaction(['session', 'drafts']);
  const [session, drafts, paths] = await Promise.all([
    read<Session | undefined>(tx.objectStore('session').get('last')),
    read<string[]>(tx.objectStore('drafts').getAll()),
    read(tx.objectStore('drafts').getAllKeys()),
  ]);
  if (!session) return;
  if (session.root && !get(workspaceStore).rootPath) {
    try {
      await sessionCommands.addWorkspaceFolder(session.root);
      const tree = await invoke<FileNode[]>('read_directory', { path: session.root });
      if (!get(workspaceStore).rootPath) {
        workspaceStore.setRootPath(session.root);
        workspaceStore.setFileTree(tree);
      }
    } catch (error) {
      toastStore.show({ type: 'warning', message: `Could not reopen ${session.root}: ${error}` });
    }
  }
  const recovered = new Map(paths.map((path, index) => [path, drafts[index]]));
  const files = [];
  for (let i = 0; i < session.tabs.length; i += 4) {
    const batch = await Promise.all(session.tabs.slice(i, i + 4).map(async (tab) => {
      const draft = recovered.get(tab.path);
      const disk = await invoke<string>('read_file', { path: tab.path }).catch(() => undefined);
      return { ...tab, content: draft ?? disk, dirty: draft !== undefined && draft !== disk };
    }));
    files.push(...batch);
  }
  const previous = get(editorStore).activeTabId;
  let count = 0;
  for (const tab of files) {
    if (tab.content === undefined) continue;
    const existing = get(editorStore).openFiles.get(tab.path);
    if (existing) {
      if (tab.dirty && existing.state === 'Open' && existing.revision === 0) {
        existing.recovered = true;
        editorStore.reload(tab.path, tab.content);
        editorStore.markDirty(existing);
        count++;
      } else if (tab.dirty && existing.content !== tab.content) {
        const path = `${tab.path}.recovered-${crypto.randomUUID()}`;
        editorStore.openFile(path, tab.content, tab.language);
        const copy = get(editorStore).openFiles.get(path)!;
        copy.recovered = true;
        editorStore.markDirty(copy);
        count++;
      }
      continue;
    }
    editorStore.openFile(tab.path, tab.content, tab.language);
    if (tab.pinned) editorStore.togglePin(tab.path);
    if (tab.dirty) {
      const file = get(editorStore).openFiles.get(tab.path)!;
      file.recovered = true;
      editorStore.markDirty(file);
      count++;
    }
  }
  const active = previous ?? session.active;
  if (active) editorStore.switchTab(active);
  if (!previous && session.other && get(editorStore).openFiles.has(session.other)) {
    editorStore.split(session.other, session.side);
  }
  if (count) {
    toastStore.show({ type: 'warning', message: `Recovered ${count} unsaved file(s). Review and save manually to resume Auto Save.`, duration: 10000 });
  }
}

export async function startRecovery() {
  const db = await openDatabase();
  await restore(db);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastRoot = get(workspaceStore).rootPath;
  const revisions = new Map<OpenFile, number>();
  let first = true;
  let warned = false;

  function failed() {
    first = true;
    revisions.clear();
    if (!warned) toastStore.show({ type: 'error', message: 'Could not back up edits. Save your work manually.' });
    warned = true;
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    try {
      const state = get(editorStore);
      const tx = db.transaction(['session', 'drafts'], 'readwrite');
      tx.onabort = failed;
      const drafts = tx.objectStore('drafts');
      if (first) drafts.clear();
      first = false;
      for (const file of revisions.keys()) {
        if (state.openFiles.get(file.path) !== file || !isDocumentDirty(file.state)) {
          revisions.delete(file);
          drafts.delete(file.path);
        }
      }
      for (const file of state.openFiles.values()) {
        if (!isDocumentDirty(file.state) || revisions.get(file) === file.revision) continue;
        drafts.put(file.content, file.path);
        revisions.set(file, file.revision);
      }
      const session: Session = {
        root: lastRoot, active: state.activeTabId, other: state.otherTabId, side: state.sideFocused,
        tabs: state.tabs.map(({ path, isPinned }) => ({
          path, pinned: isPinned, language: state.openFiles.get(path)!.language,
        })),
      };
      tx.objectStore('session').put(session, 'last');
    } catch {
      failed();
    }
  }

  function schedule() {
    if (timer === undefined) timer = setTimeout(flush, 750);
  }

  const stopEdits = editorStore.onEdit(schedule);
  const stopEditor = editorStore.subscribe((state) => {
    for (const file of revisions.keys()) {
      if (!state.openFiles.has(file.path) || !isDocumentDirty(file.state)) {
        flush();
        return;
      }
    }
    schedule();
  });
  const stopWorkspace = workspaceStore.subscribe(({ rootPath }) => {
    if (rootPath !== lastRoot) {
      lastRoot = rootPath;
      schedule();
    }
  });
  window.addEventListener('pagehide', flush);
  return () => {
    stopEdits();
    stopEditor();
    stopWorkspace();
    window.removeEventListener('pagehide', flush);
    flush();
    db.close();
  };
}
