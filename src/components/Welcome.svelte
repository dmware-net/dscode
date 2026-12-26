<script lang="ts">
  import { ArrowUpRight, Blocks, FolderOpen, Search, SquareTerminal, SlidersHorizontal, Sparkles, ListChecks, MessageSquare } from 'lucide-svelte';
  import { openDraft, type Mode } from '../lib/clowd';
  import { workspaceStore } from '../stores/workspace';
  import { handleOpenFolderDialog } from '../stores/session';
  import { executeCommand } from '../lib/command-dispatcher';

  const modifier = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl';
  const actions = [
    {title: 'Command Palette', icon: SquareTerminal, keys: [modifier, 'Shift', 'P'], command: 'workbench.action.showCommands'},
    {title: 'Browse Extensions', icon: Blocks, keys: [modifier, 'Shift', 'X'], command: 'workbench.view.extensions'},
    {title: 'Settings', icon: SlidersHorizontal, keys: [modifier, ','], command: 'workbench.action.openSettings'},
  ];
  $: folder = $workspaceStore.rootPath?.split(/[\\/]/).filter(Boolean).pop();
  let idea = '';
  function start(mode: Mode) {
    openDraft(mode, idea.trim());
  }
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
    <div class="idea">
      <div class="heading"><Sparkles size={16} /> Clowd <small>Local AI</small>
        <button title="Open Clowd" on:click={() => executeCommand('dscode.clowd')}><kbd>{modifier}</kbd><kbd>Shift</kbd><kbd>I</kbd></button>
      </div>
      <textarea bind:value={idea} rows="2" maxlength="6000" aria-label="Draft a task for Clowd" placeholder="What would you like to build?"
        on:keydown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            start('Ask');
          }
        }}></textarea>
      <div class="choices">
        <button on:click={() => start('Ask')}><MessageSquare size={14} />Ask Clowd</button>
        <button on:click={() => start('Plan')}><ListChecks size={14} />Plan a change</button>
      </div>
    </div>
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
  .start { margin:auto; width:min(438px, 88%); padding:28px 0 clamp(28px, 8vh, 80px); }
  .idea { padding:12px 15px; margin-bottom:18px; border:1px solid var(--color-border); border-radius:13px; background:var(--color-bg-secondary); }
  :global(.layout:has(.companion:not([hidden]))) .idea { display:none; }
  .idea:focus-within { border-color:var(--highlight); }
  .heading, .choices { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
  .heading { font-weight:600; color:var(--highlight); }
  .heading small { color:var(--color-text-secondary); font-weight:400; }
  .idea button { width:auto; font-size:12px; gap:7px; padding:0 9px; height:30px; }
  .heading button { margin-left:auto; padding:0; gap:4px; }
  .choices button { border-color:var(--color-border); background:var(--editor-bg); }
  .choices button:hover { background:var(--color-surface-hover); }
  textarea { display:block; width:100%; background:transparent; color:var(--color-text); font:inherit; font-size:15px; line-height:1.5; resize:vertical; min-height:48px; max-height:22vh; border:0; outline:none; padding:0; margin:12px 0; }
  textarea::placeholder { color:var(--color-text-secondary); }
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
