<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { Terminal } from 'lucide-svelte';
  import { executeCommand } from '../lib/command-dispatcher';
  import { startupPhase } from '../stores/startup';
  import { editorStore } from '../stores/editor';
  import { workspaceStore } from '../stores/workspace';
  import {
    leftStatusBarItems as leftStatusBarStore,
    rightStatusBarItems as rightStatusBarStore,
    type StatusBarItemState,
  } from '../stores/statusbar';
  import statusBarMessageStore, {
    type StatusBarTransientMessage,
  } from '../stores/statusBarMessage';
  import { extensionCommands, systemCommands } from '../lib/contracts/commands';
  import { WindowEventName, dispatchWindowEvent } from '../lib/contracts/events';

  let branch = '';
  let line = 1;
  let column = 1;
  let encoding = 'UTF-8';
  let language = 'Plain Text';
  let errorCount = 0;
  let warningCount = 0;
  let markersListener: { dispose: () => void } | null = null;
  let cachedMonaco: typeof import('monaco-editor') | null = null;
  let cursorUpdateUnsubscribe: { dispose: () => void } | null = null;
  let dynamicLeft: StatusBarItemState[] = [];
  let dynamicRight: StatusBarItemState[] = [];
  let transientMessage: StatusBarTransientMessage | null = null;
  const itemKey = (item: StatusBarItemState) => `${item.owner}:${item.id}`;
  $: transientMessage = $statusBarMessageStore;

  async function ensureMonaco() {
    if (!cachedMonaco) {
      cachedMonaco = await import('monaco-editor');
    }
    return cachedMonaco;
  }

  async function updateProblemCounts() {
    const editor = $editorStore.monacoInstance;
    if (!editor) {
      errorCount = 0;
      warningCount = 0;
      return;
    }

    const model = editor.getModel();
    if (!model) {
      errorCount = 0;
      warningCount = 0;
      return;
    }

    try {
      const monaco = await ensureMonaco();
      const markers = monaco.editor.getModelMarkers({ resource: model.uri });
      errorCount = markers.filter((m) => m.severity === monaco.MarkerSeverity.Error).length;
      warningCount = markers.filter((m) => m.severity === monaco.MarkerSeverity.Warning).length;
    } catch (error) {
      console.error('Failed to load monaco for status bar:', error);
    }
  }

  function togglePanel() {
    dispatchWindowEvent(WindowEventName.togglePanel);
  }

  async function loadGitBranch() {
    const rootPath = $workspaceStore.rootPath;
    if (!rootPath) return;

    try {
      const status = await systemCommands.getGitStatus<any>(rootPath);
      if (status && status.branch) {
        branch = status.branch;
      }
    } catch {
      branch = '';
    }
  }

  async function handleStatusBarCommand(item: StatusBarItemState) {
    if (!item.command?.id) {
      return;
    }

    try {
      await extensionCommands.executeCommand(item.command.id, item.command.arguments || []);
    } catch (error) {
      console.error('[StatusBar] Failed to execute status bar command:', error);
    }
  }

  function updateCursorPosition() {
    const editor = $editorStore.monacoInstance;
    if (!editor) return;

    const position = editor.getPosition();
    if (position) {
      line = position.lineNumber;
      column = position.column;
    }

    const model = editor.getModel();
    if (model) {
      const languageId = model.getLanguageId();
      language = languageId.charAt(0).toUpperCase() + languageId.slice(1);
    }
  }

  onMount(async () => {
    const monaco = await ensureMonaco();
    updateProblemCounts();
    markersListener = monaco.editor.onDidChangeMarkers(() => {
      updateProblemCounts();
    });
    loadGitBranch();

    const editor = $editorStore.monacoInstance;
    if (editor) {
      cursorUpdateUnsubscribe = editor.onDidChangeCursorPosition(() => {
        updateCursorPosition();
      });
      updateCursorPosition();
    }
  });

  onDestroy(() => {
    if (markersListener) {
      markersListener.dispose();
    }
    if (cursorUpdateUnsubscribe) {
      cursorUpdateUnsubscribe.dispose();
    }
  });

  $: dynamicLeft = $leftStatusBarStore;
  $: dynamicRight = $rightStatusBarStore;

  $: if ($editorStore.monacoInstance) {
    updateProblemCounts();
    updateCursorPosition();

    // Setup cursor listener for new editor instance
    if (cursorUpdateUnsubscribe) {
      cursorUpdateUnsubscribe.dispose();
    }
    cursorUpdateUnsubscribe = $editorStore.monacoInstance.onDidChangeCursorPosition(() => {
      updateCursorPosition();
    });
  }

  $: if ($workspaceStore.rootPath) {
    loadGitBranch();
  }
</script>

<div class="status-bar" role="status" aria-label="Status bar" aria-live="polite">
  <div class="status-left">
    {#if transientMessage}
      <div class="status-message" aria-live="polite" aria-atomic="true">
        {transientMessage.text}
      </div>
    {/if}

    {#each dynamicLeft as item (itemKey(item))}
      <button
        class="status-item"
        class:extension={item.owner !== '__core__'}
        class:has-command={!!item.command}
        title={item.tooltip ?? item.text}
        style={`color: ${item.color ?? 'inherit'}; background-color: ${item.background_color ?? 'transparent'}`}
        on:click={() => handleStatusBarCommand(item)}
      >
        {item.text}
      </button>
    {/each}

    {#if branch}
      <button class="status-item" title="Source Control" on:click={() => executeCommand('workbench.view.scm')}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
          <path
            d="M11.5 1a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7zm0 1a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM4.5 8a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7zm0 1a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM8 5.5a.5.5 0 0 1 .5.5v5a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5z"
          />
        </svg>
        {branch}
      </button>
    {/if}

    <button class="status-item" title="Toggle Problems Panel" on:click={togglePanel}>
      <span aria-live="polite" aria-atomic="true">
        {#if errorCount > 0}
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
            <path d="M8 15A7 7 0 1 1 8 1a7 7 0 0 1 0 14zm0 1A8 8 0 1 0 8 0a8 8 0 0 0 0 16z" />
            <path
              d="M7.002 11a1 1 0 1 1 2 0 1 1 0 0 1-2 0zM7.1 4.995a.905.905 0 1 1 1.8 0l-.35 3.507a.552.552 0 0 1-1.1 0L7.1 4.995z"
            />
          </svg>
          {errorCount} error{errorCount !== 1 ? 's' : ''}
        {/if}
        {#if warningCount > 0}
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
            <path
              d="M8.982 1.566a1.13 1.13 0 0 0-1.96 0L.165 13.233c-.457.778.091 1.767.98 1.767h13.713c.889 0 1.438-.99.98-1.767L8.982 1.566zM8 5c.535 0 .954.462.9.995l-.35 3.507a.552.552 0 0 1-1.1 0L7.1 5.995A.905.905 0 0 1 8 5zm.002 6a1 1 0 1 1 0 2 1 1 0 0 1 0-2z"
            />
          </svg>
          {warningCount} warning{warningCount !== 1 ? 's' : ''}
        {/if}
        {#if errorCount === 0 && warningCount === 0}
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
            <path
              d="M10.97 4.97a.75.75 0 0 1 1.07 1.05l-3.99 4.99a.75.75 0 0 1-1.08.02L4.324 8.384a.75.75 0 1 1 1.06-1.06l2.094 2.093 3.473-4.425a.267.267 0 0 1 .02-.022z"
            />
          </svg>
          No problems
        {/if}
      </span>
    </button>
  </div>

  <div class="status-right">
    {#each dynamicRight as item (itemKey(item))}
      <button
        class="status-item"
        class:extension={item.owner !== '__core__'}
        class:has-command={!!item.command}
        title={item.tooltip ?? item.text}
        style={`color: ${item.color ?? 'inherit'}; background-color: ${item.background_color ?? 'transparent'}`}
        on:click={() => handleStatusBarCommand(item)}
      >
        {item.text}
      </button>
    {/each}

    {#if $editorStore.activeTabId}
    <button class="status-item" title="Go to Line/Column" on:click={() => $editorStore.monacoInstance?.getAction('editor.action.gotoLine')?.run()}>
      Ln {line}, Col {column}
    </button>

    <span>{encoding}</span>
    <span>{language}</span>
    {:else}
      <span class:ready={$startupPhase === 'Ready'}>{$startupPhase === 'Ready' ? 'Ready' : $startupPhase === 'Error' ? 'Session error' : 'Starting…'}</span>
    {/if}
    <button class="status-item" title="Toggle panel" aria-label="Toggle panel" on:click={togglePanel}>
      <Terminal size={14} />
    </button>
  </div>
</div>

<style>
  .status-bar {
    flex: 0 0 var(--status-bar-height);
    border-top: 1px solid var(--color-border);
    background-color: var(--activity-bar-bg);
    color: var(--color-text-secondary);
    overflow:hidden;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 8px;
    font-size: 12px;
  }

  .status-left,
  .status-right {
    display: flex;
    align-items: center;
    gap: 14px;
    height: 100%;
  }

  .status-item span { display:flex; align-items:center; gap:5px; }
  .ready::before {
    content:'';
    display:inline-block;
    width:6px; height:6px; border-radius:50%; background:#61d8ab;
    margin-right:7px; vertical-align:2px;
  }

  .status-message {
    padding: 0 6px;
    color: var(--color-text);
    opacity: 0.85;
    white-space: nowrap;
  }

  .status-item {
    background: none;
    border: none;
    color: inherit;
    gap: 5px;
    cursor: pointer;
    padding: 0 6px;
    height: 100%;
    display: flex;
    align-items: center;
    white-space: nowrap;
  }

  .status-item.extension {
    display: inline-flex;
    align-items: center;
    cursor: default;
  }

  .status-item.extension.has-command {
    cursor: pointer;
  }

  .status-item:hover {
    background-color: var(--color-surface-hover);
    color: var(--color-text);
  }
</style>
