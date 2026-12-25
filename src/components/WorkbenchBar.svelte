<script lang="ts">
  import { PanelLeft, PanelBottom, Search, FolderOpen, Sparkles } from 'lucide-svelte';
  import { workspaceStore } from '../stores/workspace';
  import { executeCommand } from '../lib/command-dispatcher';
  import { handleOpenFolderDialog } from '../stores/session';
  export let sidebar: boolean;
  export let panel: boolean;
  export let clowd: boolean;
  $: folder = $workspaceStore.rootPath?.split(/[\\/]/).filter(Boolean).pop();
</script>

<header>
  <div class="project">
    <img src="/dscode.svg" alt="" width="24" height="24" />
    <button title="Open Folder" on:click={handleOpenFolderDialog}>
      <FolderOpen size={15} /><span>{folder || 'Open Folder'}</span>
    </button>
  </div>
  <button class="search" on:click={() => executeCommand(folder ? 'workbench.action.quickOpen' : 'workbench.action.showCommands')}>
    <Search size={14} />{folder ? 'Find a file' : 'Search commands'}
  </button>
  <div class="views">
    <button class="clowd" aria-pressed={clowd} title="Clowd · Local AI (Ctrl+Shift+I)" on:click={() => clowd = !clowd}><Sparkles size={15} />Clowd</button>
    <button title="Toggle sidebar" aria-label="Toggle sidebar" aria-pressed={sidebar} on:click={() => executeCommand('view.toggleSidebar')}><PanelLeft size={16} /></button>
    <button title="Toggle panel" aria-label="Toggle panel" aria-pressed={panel} on:click={() => executeCommand('view.togglePanel')}><PanelBottom size={16} /></button>
  </div>
</header>

<style>
  header {
    display:grid; grid-template-columns: 1fr min(42%, 480px) 1fr; align-items:center;
    flex:0 0 44px; background:var(--activity-bar-bg); border-bottom:1px solid var(--color-border);
    padding:0 12px 0 14px; gap:12px;
  }
  div, button { display:flex; align-items:center; min-width:0; }
  .project { gap:16px; }
  .views { justify-content:flex-end; gap:3px; }
  .views .clowd { color:var(--highlight); margin-right:6px; font-weight:600; }
  button { border:0; border-radius:6px; background:transparent; gap:8px; padding:6px 8px; cursor:pointer; color:var(--color-text-secondary); font-size:12px; }
  span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .search { justify-content:center; background:var(--color-bg-secondary); border:1px solid var(--color-border); }
  button:hover, button[aria-pressed="true"] { color:var(--color-text); background:var(--color-bg-tertiary); }
</style>
