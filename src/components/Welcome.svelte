<script lang="ts">
  import { ArrowUpRight, Blocks, FolderOpen, Search, SquareTerminal, SlidersHorizontal, Sparkles } from 'lucide-svelte';
  import { workspaceStore } from '../stores/workspace';
  import { handleOpenFolderDialog } from '../stores/session';
  import { executeCommand } from '../lib/command-dispatcher';

  const modifier = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl';
  const actions = [
    {title: 'Clowd · Local AI', icon: Sparkles, keys: [modifier, 'Shift', 'I'], command: 'dscode.clowd'},
    {title: 'Command Palette', icon: SquareTerminal, keys: [modifier, 'Shift', 'P'], command: 'workbench.action.showCommands'},
    {title: 'Browse Extensions', icon: Blocks, keys: [modifier, 'Shift', 'X'], command: 'workbench.view.extensions'},
    {title: 'Settings', icon: SlidersHorizontal, keys: [modifier, ','], command: 'workbench.action.openSettings'},
  ];
  $: folder = $workspaceStore.rootPath?.split(/[\\/]/).filter(Boolean).pop();
</script>

<section aria-label="Start">
  <svg class="waves" viewBox="0 0 1200 240" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id="terrain">
        <stop stop-color="#5ad8fa" />
        <stop offset=".48" stop-color="#617efa" stop-opacity=".35" />
        <stop offset="1" stop-color="#aa86ff" />
      </linearGradient>
    </defs>
    <g fill="none" stroke="url(#terrain)" stroke-width="1">
      {#each Array(25) as _, i}
        <path d={`M-60 ${22+i*8} C200 ${20+i*13} 205 ${288-i*5} 525 ${185+i*3} S916 ${310-i*10} 1260 ${18+i*8}`} />
      {/each}
    </g>
  </svg>
  <div class="start">
    <h1><img src="/dscode.svg" width="59" height="59" alt="" />DSCode</h1>
    {#if folder}
      <button class="primary" on:click={() => executeCommand('workbench.action.quickOpen')}>
        <Search size={18} /><span>Find a file in {folder}</span><kbd>{modifier}</kbd><kbd>P</kbd>
      </button>
    {:else}
      <button class="primary" on:click={handleOpenFolderDialog}>
        <FolderOpen size={19} /><span>Open Folder</span><ArrowUpRight size={17} />
      </button>
    {/if}
    {#each actions as action}
      <button on:click={() => executeCommand(action.command)}>
        <svelte:component this={action.icon} size={17} strokeWidth={1.8} />
        <span>{action.title}</span>
        {#each action.keys as key}<kbd>{key}</kbd>{/each}
      </button>
    {/each}
  </div>
</section>

<style>
  section {
    position:absolute; inset:0; overflow:auto; display:flex; isolation:isolate;
    background:radial-gradient(ellipse at 50% 40%, color-mix(in srgb, var(--color-accent) 6%, transparent), transparent 62%), var(--editor-bg);
  }
  .waves { position:absolute; bottom:0; width:100%; height:30%; opacity:.32; pointer-events:none; z-index:-1; }
  .start { margin:auto; width:min(344px, 88%); padding:28px 0 clamp(28px, 11vh, 100px); }
  h1 { display:flex; align-items:center; justify-content:center; gap:13px; font-size:44px; letter-spacing:-1.8px; font-weight:620; margin:0 0 35px; }
  button {
    display:flex; width:100%; align-items:center; gap:4px; padding:0 15px; height:44px;
    color:var(--color-text); background:transparent; font-size:14px; border:1px solid transparent;
    border-radius:8px; cursor:pointer; transition: background .12s;
  }
  button:hover { background:var(--color-surface-hover); }
  button :global(svg:first-child) { color:var(--highlight); flex-shrink:0; }
  span { flex:1; text-align:left; margin:0 9px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  kbd { color:var(--color-text-secondary); font-family:inherit; font-size:12px; background:var(--color-bg-secondary); border:1px solid var(--color-border); border-radius:5px; padding:2px 6px; min-width:22px; }
  .primary { background:var(--color-accent); border-color:var(--color-surface-hover); color:var(--color-text-on-accent); font-weight:600; margin-bottom:12px; }
  .primary:hover { background:var(--color-accent-hover); }
  .primary :global(svg:first-child) { color:inherit; }
  .primary kbd { color:inherit; border-color:currentColor; background:transparent; }
  @media (max-height: 500px) { .waves { display:none; } h1 { margin-bottom:12px; font-size:30px; } img { width:40px; height:40px; } }
</style>
