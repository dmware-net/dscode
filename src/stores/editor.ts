import { get, writable } from 'svelte/store';

/**
 * STATE MACHINE: DocumentLifecycle
 *
 * Tracks the lifecycle state of an open document in the editor.
 *
 * State Diagram:
 *
 *   Closed ──► Opening ──► Open ──► Dirty ──► Saving ──► Open
 *     ▲           │                   ▲          │          │
 *     │   (error) │                   │  (fail)  │          │
 *     │           ▼                   │          ▼          │
 *     │        Closed                 └───── Dirty         │
 *     │                                                     │
 *     │                        Closing                      │
 *     │                     ▲         ▲                     │
 *     │                     │         │                     │
 *     │              (from Open) (from Dirty, force)        │
 *     └─────────────────────┴─────────┘                     │
 *                                                           │
 *     Closed ◄────────── Closing ◄──────────────────────────┘
 *
 * Transitions:
 *   Closed   -> Opening   (openFile() called, loading content)
 *   Opening  -> Open      (content loaded, tab created, model set)
 *   Opening  -> Closed    (load failed, file not found)
 *   Open     -> Dirty     (user edits content, model change detected)
 *   Dirty    -> Saving    (save initiated, content being written to disk)
 *   Saving   -> Open      (save completed successfully, file on disk matches editor)
 *   Saving   -> Dirty     (save failed, content still modified in memory)
 *   Open     -> Closing   (closeTab() called on clean file)
 *   Dirty    -> Closing   (closeTab(force=true) called, discarding changes)
 *   Closing  -> Closed    (Monaco model disposed, tab removed)
 *
 * Concurrency:
 *   Svelte store updates are synchronous within their update callbacks.
 *   No races possible — this is purely UI state.
 *   However, the save operation is async (IPC to backend). Between initiating
 *   save and receiving confirmation, the user can continue editing, which
 *   transitions Saving -> Dirty (the save result then applies to the old content,
 *   and the document remains Dirty with the new unsaved changes).
 *
 * Interruption Table:
 * ┌──────────┬────────────────────────────────────────────────────────────────┐
 * │ State    │ What happens if app crashes or frontend reloads               │
 * ├──────────┼────────────────────────────────────────────────────────────────┤
 * │ Closed   │ Safe. No data to lose.                                        │
 * │ Opening  │ No data loss. File content is on disk. Reopen after restart.  │
 * │ Open     │ No data loss. Content matches disk (clean state).             │
 * │ Dirty    │ DATA LOSS. Unsaved changes in Monaco model are lost.          │
 * │          │ The file on disk has the last saved version.                  │
 * │          │ TODO: Consider auto-save or recovery file mechanism.          │
 * │ Saving   │ UNCERTAIN. Save IPC may or may not have completed.           │
 * │          │ File on disk may have old or new content.                     │
 * │          │ On restart: file reflects whatever was last written to disk.  │
 * │ Closing  │ Monaco model being disposed. No data loss (content already   │
 * │          │ saved or user chose to discard).                              │
 * └──────────┴────────────────────────────────────────────────────────────────┘
 */
export type DocumentState = 'Closed' | 'Opening' | 'Open' | 'Dirty' | 'Saving' | 'Closing';

/** Backward-compatible helper: returns true if document has unsaved changes. */
export function isDocumentDirty(state: DocumentState): boolean {
  return state === 'Dirty' || state === 'Saving';
}

type WriteFile = (path: string, content: string) => Promise<void>;

export class OpenFile {
  state: DocumentState = 'Open';
  revision = 0;
  recovered = false;
  private readModel?: () => string;
  private replaceModel?: (text: string) => void;

  constructor(public path: string, private text: string, public language: string) {}

  get content() {
    return this.readModel ? this.readModel() : this.text;
  }

  attach(read: () => string, replace: (text: string) => void) {
    this.readModel = read;
    this.replaceModel = replace;
    this.text = '';
  }

  detach(text: string) {
    this.readModel = undefined;
    this.replaceModel = undefined;
    this.text = text;
  }

  reload(text: string) {
    this.revision++;
    if (this.replaceModel) this.replaceModel(text);
    else this.text = text;
  }
}

export interface EditorTab {
  id: string;
  path: string;
  label: string;
  isDirty: boolean;
  isPinned: boolean;
}

interface EditorState {
  openFiles: Map<string, OpenFile>;
  tabs: EditorTab[];
  activeTabId: string | null;
  otherTabId: string | null;
  sideFocused: boolean;
  monacoInstance: any | null;
  autoSaveEnabled: boolean;
  autoSaveDelay: number;
}

/** Derive tab isDirty from the OpenFile state for backward compatibility. */
function deriveTabDirty(tabs: EditorTab[], path: string, fileState: DocumentState): EditorTab[] {
  const dirty = isDocumentDirty(fileState);
  return tabs.map((t) => (t.path === path ? { ...t, isDirty: dirty } : t));
}

export function createEditorStore() {
  const { subscribe, update } = writable<EditorState>({
    openFiles: new Map(),
    tabs: [],
    activeTabId: null,
    otherTabId: null,
    sideFocused: false,
    monacoInstance: null,
    autoSaveEnabled: false,
    autoSaveDelay: 1000,
  });

  const pending = new Map<string, Promise<void>>();
  const edits = new Set<(file: OpenFile) => void>();
  const history: string[] = [];
  let cursor = -1;
  function visit(id: string) {
    if (history[cursor] === id) return;
    history.splice(cursor + 1);
    history.push(id);
    if (history.length > 100) history.shift();
    cursor = history.length - 1;
  }
  const current = () => get({ subscribe });

  function transition(file: OpenFile, next: DocumentState) {
    if (file.state === next || current().openFiles.get(file.path) !== file) return;
    update((state) => {
      file.state = next;
      state.tabs = deriveTabDirty(state.tabs, file.path, next);
      return state;
    });
  }

  function saveFile(path: string, write: WriteFile): Promise<void> {
    const file = current().openFiles.get(path);
    if (!file || file.state === 'Open') return Promise.resolve();
    const previous = pending.get(path);
    if (previous && file.state === 'Saving') return previous;

    const run = async () => {
      if (current().openFiles.get(path) !== file || file.state === 'Open') return;
      const revision = file.revision;
      const content = file.content;
      transition(file, 'Saving');
      try {
        await write(path, content);
        if (revision === file.revision) {
          file.recovered = false;
          transition(file, 'Open');
        }
      } catch (error) {
        if (revision === file.revision) transition(file, 'Dirty');
        throw error;
      }
    };
    const task = (previous ? previous.then(run, run) : run()).finally(() => {
      if (pending.get(path) === task) pending.delete(path);
    });
    pending.set(path, task);
    return task;
  }

  return {
    subscribe,
    saveFile,
    navigate(direction: -1 | 1) {
      update((state) => {
        for (let i = cursor + direction; i >= 0 && i < history.length; i += direction) {
          if (history[i] !== state.activeTabId && state.openFiles.has(history[i])) {
            cursor = i;
            state.activeTabId = history[i];
            break;
          }
        }
        return state;
      });
    },
    onEdit(listener: (file: OpenFile) => void) {
      edits.add(listener);
      return () => edits.delete(listener);
    },
    split(other?: string, side = false) {
      update((state) => {
        if (!state.otherTabId && state.activeTabId) {
          state.otherTabId = other && state.openFiles.has(other) ? other : state.activeTabId;
          state.sideFocused = side;
        }
        return state;
      });
    },
    focusGroup(side: boolean, instance: any) {
      update((state) => {
        if (side !== state.sideFocused && state.otherTabId) {
          [state.activeTabId, state.otherTabId] = [state.otherTabId, state.activeTabId];
          state.sideFocused = side;
        }
        state.monacoInstance = instance;
        if (state.activeTabId) visit(state.activeTabId);
        return state;
      });
    },
    join(primary: any) {
      update((state) => {
        state.otherTabId = null;
        state.sideFocused = false;
        state.monacoInstance = primary;
        return state;
      });
    },
    togglePin(id: string) {
      update((state) => {
        const tab = state.tabs.find((item) => item.id === id);
        if (!tab) return state;
        tab.isPinned = !tab.isPinned;
        state.tabs.sort((a, b) => Number(b.isPinned) - Number(a.isPinned));
        return state;
      });
    },
    moveTab(id: string, target: string) {
      update((state) => {
        const from = state.tabs.findIndex((tab) => tab.id === id);
        const to = state.tabs.findIndex((tab) => tab.id === target);
        if (from < 0 || to < 0 || state.tabs[from].isPinned !== state.tabs[to].isPinned) return state;
        const [tab] = state.tabs.splice(from, 1);
        state.tabs.splice(to, 0, tab);
        return state;
      });
    },
    openFile: (path: string, content: string, language: string = 'typescript') => {
      update((state) => {
        const id = path;
        const label = path.split(/[\\/]/).pop() || path;

        if (!state.tabs.find((t) => t.id === id)) {
          state.openFiles.set(path, new OpenFile(path, content, language));
          state.tabs.push({
            id,
            path,
            label,
            isDirty: false,
            isPinned: false,
          });
        }

        state.activeTabId = id;
        visit(id);

        return state;
      });
    },

    closeTab: (tabId: string, force: boolean = false) => {
      update((state) => {
        const index = state.tabs.findIndex((t) => t.id === tabId);
        if (index === -1) return state;

        const tab = state.tabs[index];
        const file = state.openFiles.get(tab.path);
        const fileState = file?.state ?? 'Closed';

        if (!force && isDocumentDirty(fileState)) {
          return state;
        }

        if (file) file.state = 'Closed';
        state.openFiles.delete(tab.path);
        state.tabs.splice(index, 1);
        if (state.otherTabId === tabId) state.otherTabId = null;

        if (state.activeTabId === tabId) {
          if (state.otherTabId) {
            state.activeTabId = state.otherTabId;
            state.otherTabId = null;
          } else if (state.tabs.length > 0) {
            const newActiveTab = state.tabs[Math.max(0, index - 1)];
            state.activeTabId = newActiveTab.id;
          } else {
            state.activeTabId = null;
          }
        }
        if (!state.otherTabId) state.sideFocused = false;
        if (state.activeTabId) visit(state.activeTabId);

        return state;
      });
    },

    switchTab: (tabId: string) => {
      update((state) => {
        const tab = state.tabs.find((t) => t.id === tabId);
        if (!tab) return state;

        state.activeTabId = tabId;
        visit(tabId);

        // Note: Monaco editor will be updated reactively by the EditorArea component

        return state;
      });
    },

    markDirty: (file: OpenFile) => {
      file.revision++;
      transition(file, 'Dirty');
      for (const listener of edits) listener(file);
    },

    setMonacoInstance: (instance: any) => {
      update((state) => {
        state.monacoInstance = instance;
        return state;
      });
    },

    reload: (path: string, content: string) => {
      const file = current().openFiles.get(path);
      if (!file || file.state !== 'Open' || file.content === content) return;
      update((state) => {
        file.reload(content);
        return state;
      });
    },

    setAutoSave: (enabled: boolean) => {
      update((state) => {
        state.autoSaveEnabled = enabled;
        return state;
      });
    },

    setAutoSaveDelay: (delay: number) => {
      update((state) => {
        state.autoSaveDelay = delay;
        return state;
      });
    },

    saveAll: async (write: WriteFile) => {
      const failures: string[] = [];
      for (const file of Array.from(current().openFiles.values())) {
        if (current().openFiles.get(file.path) !== file || !isDocumentDirty(file.state)) continue;
        try {
          await saveFile(file.path, write);
        } catch (error) {
          failures.push(`${file.path}: ${error}`);
        }
      }
      if (failures.length) throw new Error(failures.join('\n'));
    },

    navigateToLine: (line: number, column = 1, length = 0) => {
      const editor = current().monacoInstance;
      if (!editor?.getModel()) return;
      editor.setSelection({
        startLineNumber: line,
        startColumn: column,
        endLineNumber: line,
        endColumn: column + length,
      });
      editor.revealLineInCenter(line);
      editor.focus();
    },
  };
}

export const editorStore = createEditorStore();
