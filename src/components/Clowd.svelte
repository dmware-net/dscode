<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { ChevronDown, ListChecks, Plus, RefreshCw, Sparkles, Trash2, X } from 'lucide-svelte';
  import ClowdTask from './ClowdTask.svelte';
  import { clowdDraft, type Draft } from '../lib/clowd';

  export let visible: boolean;
  export let onClose: () => void;
  let ready = false;
  let checking = false;
  let problem = '';
  let serial = 0;
  const newTask = () => ({id: ++serial, title: '', status: '', running: false, draft: null as Draft | null});
  let tasks = [newTask()];
  let selected = tasks[0].id;
  let expanded = false;
  let deleting = 0;
  let toggle: HTMLButtonElement;
  $: current = tasks.find(task => task.id === selected)!;
  $: running = tasks.find(task => task.running);
  $: if ($clowdDraft && visible) routeDraft($clowdDraft);

  function routeDraft(draft: Draft) {
    clowdDraft.set(null);
    if (current.running || (draft.fresh && current.status)) {
      if (tasks.length >= 6) {
        expanded = true;
        return;
      }
      create();
    }
    const target = tasks.find(task => task.id === selected)!;
    target.draft = draft;
    tasks = [...tasks];
    expanded = false;
  }

  onMount(() => { void connect(); });
  async function connect() {
    if (checking || running) return;
    checking = true;
    problem = '';
    try {
      await invoke('clowd_status');
      ready = true;
    } catch (error) {
      ready = false;
      problem = String(error);
    } finally {
      checking = false;
    }
  }

  function select(id: number) {
    selected = id;
    expanded = false;
    deleting = 0;
  }

  function create() {
    if (tasks.length >= 6) {
      expanded = true;
      return;
    }
    const task = newTask();
    tasks = [task, ...tasks];
    select(task.id);
  }

  async function remove(id: number) {
    if (tasks.find(task => task.id === id)?.running) return;
    tasks = tasks.filter(task => task.id !== id);
    if (!tasks.length) tasks = [newTask()];
    if (selected === id) selected = tasks[0].id;
    deleting = 0;
    expanded = false;
    await tick();
    toggle.focus();
  }
</script>

<aside aria-label="Clowd local AI">
  <header>
    <Sparkles size={16} /><strong>Clowd</strong>
    <span class:online={ready}>{checking ? 'Checking…' : ready ? 'Local' : 'Offline'}</span>
    <button title="New task" aria-label="New task" on:click={create}><Plus size={17} /></button>
    <button title="Check connection" aria-label="Check connection" disabled={checking || !!running} on:click={connect}><RefreshCw size={14} /></button>
    <button title="Hide Clowd" aria-label="Hide Clowd" on:click={onClose}><X size={16} /></button>
  </header>
  <button class="toggle" bind:this={toggle} aria-label="Switch tasks" aria-expanded={expanded} on:click={() => { expanded = !expanded; deleting = 0; }}>
    <ListChecks size={15} /><span>{current.title || `Task ${current.id}`}</span>
    <small>{tasks.length} {tasks.length === 1 ? 'task' : 'tasks'}</small><ChevronDown size={14} />
  </button>
  {#if expanded}
    <section aria-label="Tasks">
      {#each tasks as task (task.id)}
        <div class:chosen={task.id === selected}>
          {#if deleting === task.id}
            <span>Delete task {task.id}?</span>
            <button on:click={() => deleting = 0}>Cancel</button>
            <button on:click={() => remove(task.id)}>Delete</button>
          {:else}
            <button class="select" aria-label={`Open task ${task.id}`} aria-pressed={task.id === selected} on:click={() => select(task.id)}>
              <span>{task.title || `Task ${task.id}`}</span>
              <small>{task.status || 'Empty'}</small>
            </button>
            <button aria-label={`Delete task ${task.id}`} disabled={task.running} on:click={() => deleting = task.id}><Trash2 size={14} /></button>
          {/if}
        </div>
      {/each}
      <p>{tasks.length === 6 ? 'Delete a task to make room. ' : ''}Tasks stay in memory until you quit or reload DSCode.</p>
    </section>
  {:else if running && running.id !== selected}
    <button class="progress" on:click={() => running && select(running.id)}>Generating · <span>{running.title}</span></button>
  {/if}
  {#each tasks as task (task.id)}
    <ClowdTask visible={visible && task.id === selected} {ready} {checking} {problem} {connect}
      busy={!!running} bind:draft={task.draft} bind:title={task.title} bind:status={task.status} bind:running={task.running} />
  {/each}
</aside>

<style>
  aside { display:flex; height:100%; flex-direction:column; color:var(--color-text); line-height:1.55; overflow:auto; }
  header, button, section div { display:flex; align-items:center; gap:6px; }
  header { padding:0 10px 0 16px; min-height:42px; border-bottom:1px solid var(--color-border); }
  header span, small, p { font-size:11px; color:var(--color-text-secondary); }
  span { flex:1; min-width:0; text-align:left; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  header .online { color:var(--color-success); }
  header > :global(svg), .progress, .chosen .select { color:var(--highlight); }
  button { cursor:pointer; background:transparent; color:var(--color-text-secondary); border:0; border-radius:6px; padding:6px; font-size:12px; min-width:0; }
  button:hover, .chosen { background:var(--color-bg-tertiary); color:var(--color-text); }
  button:disabled { opacity:.5; cursor:default; }
  .toggle, .progress { padding:8px 15px; border-bottom:1px solid var(--color-border); border-radius:0; }
  .toggle { color:var(--color-text); }
  section { max-height:38%; flex:none; overflow:auto; padding:6px; background:var(--editor-bg); }
  section div { padding:4px; border-radius:6px; }
  .select { flex:1; flex-direction:column; align-items:flex-start; gap:1px; }
  .select span { width:100%; }
  p { margin:6px; }
</style>
