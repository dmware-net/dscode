<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import { Channel, invoke } from '@tauri-apps/api/core';
  import { ArrowUp, Copy, Download, FileCode, RefreshCw, Sparkles, Square, SquarePen, TextSelect, X, MessageSquare, ListChecks, Pencil } from 'lucide-svelte';
  import { editorStore } from '../stores/editor';
  import { showDiff, closeDiff } from '../stores/diffViewer';
  import { applyReplacement, captureSelection, clowdDraft, conversation, currentSelection, planSteps, replacement, type Attachment, type Turn, type Mode } from '../lib/clowd';

  export let visible: boolean;
  export let onClose: () => void;
  let ready = false;
  let checking = false;
  let problem = '';
  let notice = '';
  let prompt = '';
  let attachment: Attachment | undefined;
  let mode: Mode = 'Ask';
  const modes = [
    {name: 'Ask', icon: MessageSquare, hint: 'Ask a question…'},
    {name: 'Plan', icon: ListChecks, hint: 'What do you want to build?'},
    {name: 'Edit', icon: Pencil, hint: 'Describe the change…'},
  ] as const;
  $: edit = mode === 'Edit';
  $: hint = modes.find(item => item.name === mode)!.hint;
  $: if ($clowdDraft && !active) {
    const draft = $clowdDraft;
    clowdDraft.set(null);
    if (prompt.trim() && draft.prompt && draft.prompt !== prompt) {
      notice = 'Your draft is still here. Send it or clear it before starting another task.';
    } else {
      mode = draft.mode;
      prompt = draft.prompt || prompt;
      attachment = draft.attachment;
      notice = draft.error || '';
    }
    void tick().then(() => { if (visible) input?.focus(); });
  }
  let history: Turn[] = [];
  let plan: Turn | undefined;
  let steps: ReturnType<typeof planSteps> = [];
  let expanded = false;
  let active = '';
  let partial = '';
  let transcript: HTMLElement;
  let input: HTMLTextAreaElement;
  let follow = true;

  onMount(() => { void connect(); });
  onDestroy(() => { if (active) void stop(); });
  $: if (visible && ready && input) input.focus();

  async function connect() {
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

  async function download() {
    try { await invoke('open_clowd_download'); }
    catch { problem = 'Visit https://github.com/local-llm-net/clowd/releases/latest'; }
  }

  function attach(file = false) {
    try {
      attachment = captureSelection($editorStore.monacoInstance, file);
      notice = '';
    } catch (error) {
      notice = (error as Error).message;
    }
  }

  async function scroll() {
    await tick();
    if (follow && transcript) transcript.scrollTop = transcript.scrollHeight;
  }

  async function send() {
    if (!ready || active || !prompt.trim() || (edit && !attachment)) return;
    if (attachment && !currentSelection($editorStore.monacoInstance, attachment, edit)) {
      notice = 'Open the attached file and check that it is editable, or attach the latest code.';
      return;
    }
    const next = {prompt: prompt.trim(), attachment, edit, plan: mode === 'Plan'};
    const id = crypto.randomUUID();
    const tokens = new Channel<string>();
    active = id;
    partial = '';
    notice = '';
    follow = true;
    tokens.onmessage = token => {
      if (id !== active) return;
      partial += token;
      void scroll();
    };
    void scroll();
    try {
      const answer = await invoke<string>('clowd_chat', {id, messages: conversation(history, next), tokens});
      if (active !== id) return;
      const turn = {...next, answer};
      history = [...history, turn].slice(-20);
      if (turn.plan) track(turn);
      prompt = '';
      attachment = undefined;
      mode = 'Ask';
    } catch (error) {
      if (active === id) notice = String(error);
    } finally {
      if (active === id) {
        active = '';
        partial = '';
        await scroll();
        if (visible) input?.focus();
      }
    }
  }

  async function stop() {
    try { await invoke('stop_clowd', {id: active}); }
    catch { notice = 'Could not stop generation.'; }
  }

  function track(turn: Turn) {
    plan = turn;
    steps = planSteps(turn.answer);
    expanded = false;
  }

  function draftEdit(turn: Turn, step?: string) {
    mode = 'Edit';
    const source = turn.attachment;
    if (!attachment && source && currentSelection($editorStore.monacoInstance, source)) attachment = source;
    const instruction = step
      ? `Goal: ${turn.prompt}\nImplement only this step in the attached code:\n${step}`
      : `Implement this plan in the attached code:\n${turn.answer}`;
    prompt = instruction.slice(0, 6000);
    notice = instruction.length > prompt.length ? 'Draft shortened to fit. Check the prompt before sending.' : '';
    expanded = false;
    input.focus();
  }

  function review(turn: Turn) {
    const source = turn.attachment;
    const text = replacement(turn.answer);
    if (!source || !text.trim() || !currentSelection($editorStore.monacoInstance, source)) {
      notice = 'The original selection is no longer current. Attach the code again.';
      return;
    }
    showDiff({
      filePath: `${source.name} · lines ${source.range.startLineNumber}–${source.range.endLineNumber}`,
      language: source.language, originalContent: source.text, modifiedContent: text,
      apply() {
        closeDiff();
        notice = applyReplacement($editorStore.monacoInstance, source, text)
          ? 'Edit applied. Use Undo in the editor to revert it.' : 'Document changed. Edit skipped.';
      },
    });
  }

  async function copy(answer: string) {
    try { await navigator.clipboard.writeText(answer); notice = 'Copied response.'; }
    catch { notice = 'Clipboard unavailable. Select the response to copy it.'; }
  }
</script>

<aside aria-label="Clowd local AI">
  <header>
    <Sparkles size={16} /><strong>Clowd</strong>
    <span class:online={ready}>{checking ? 'Checking…' : ready ? 'Local' : 'Offline'}</span>
    <button title="New chat" aria-label="New chat" disabled={!!active} on:click={() => {
      history = []; plan = undefined; steps = []; attachment = undefined; mode = 'Ask'; prompt = ''; notice = ''; input?.focus();
    }}><SquarePen size={15} /></button>
    <button title="Check connection" aria-label="Check connection" disabled={checking || !!active} on:click={connect}><RefreshCw size={14} /></button>
    <button title="Hide Clowd" aria-label="Hide Clowd" on:click={onClose}><X size={16} /></button>
  </header>
  {#if plan && steps.length}
    <details class="tracker" bind:open={expanded}>
      <summary>Plan · {steps.filter(step => step.done).length} of {steps.length} marked done</summary>
      <strong>{plan.prompt}</strong>
      {#each steps as step, i}
        <div class="row">
          <label class:done={step.done}><input type="checkbox" bind:checked={step.done} />{step.title}</label>
          <button title="Draft an edit for this step" aria-label={`Draft edit for step ${i + 1}`} disabled={!!active || !!prompt.trim()} on:click={() => plan && draftEdit(plan, step.title)}><Pencil size={14} /></button>
        </div>
      {/each}
      <small>Manual checklist · A new plan replaces this list.</small>
    </details>
  {/if}
  <div class="messages" bind:this={transcript} on:scroll={() => follow = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 50}>
    {#if !ready && !checking}
      <div class="setup">
        <Sparkles size={28} />
        <h2>Code with Clowd</h2>
        <p>Run a model on this computer to explain code, suggest changes and write tests.</p>
        <button class="primary" on:click={download}><Download size={15} /> Get Clowd</button>
        <ol>
          <li>Install Clowd from its GitHub releases.</li>
          <li>In Models, download and load a chat model.</li>
          <li>Open Coding → API Server and choose Start Server.</li>
        </ol>
        <p role="status">{problem}</p>
        <button class="secondary" on:click={connect}><RefreshCw size={14} /> Reconnect</button>
      </div>
    {:else if ready && !history.length && !active}
      <div class="setup">
        <h2>{mode === 'Edit' ? 'Edit with a preview' : mode === 'Plan' ? 'Plan a change' : 'Ask Clowd'}</h2>
        <p>{mode === 'Edit' ? 'Attach code and describe the change. Review the diff before applying it.' : mode === 'Plan' ? 'Describe your goal for a step-by-step plan. Attach code for a more specific answer.' : 'Ask a question or attach code from the editor. Only the context you choose goes to Clowd.'}</p>
        {#if !prompt.trim()}
          {#each mode === 'Plan' ? ['Plan a new feature', 'Plan a refactor'] : edit ? ['Simplify this selection', 'Improve error handling'] : ['Explain this code', 'Write tests for this code', 'Simplify this selection'] as suggestion}
            <button class="secondary" on:click={() => {
              if (mode !== 'Plan' && !attachment) attach();
              if (mode === 'Plan' || attachment) {
                if (suggestion === 'Simplify this selection') mode = 'Edit';
                prompt = mode === 'Plan' ? `${suggestion}: ` : suggestion;
                input.focus();
              }
            }}>{suggestion}</button>
          {/each}
        {/if}
        <p class="tip">Select code and press <kbd>{navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'}+I</kbd> to start an edit.</p>
      </div>
    {/if}
    {#each history as turn}
      <article>
        <strong>You · {turn.edit ? 'Edit' : turn.plan ? 'Plan' : 'Ask'}</strong>
        {#if turn.attachment}<small> · {turn.attachment.name} · {turn.attachment.text.length} characters</small>{/if}
        <p>{turn.prompt}</p>
        <strong>Clowd</strong>
        <div class="answer">{#each turn.answer.split(/(```[^\r\n]*\r?\n[\s\S]*?```)/g) as part, i}
          {#if i % 2}
            {@const code = part.slice(part.indexOf('\n') + 1, -3).replace(/\r?\n$/, '')}
            <div class="snippet"><button on:click={() => copy(code)}><Copy size={13} /> Copy code</button><pre>{code}</pre></div>
          {:else}{part}{/if}
        {/each}</div>
        <div class="row">
          <button on:click={() => copy(turn.answer)}><Copy size={13} /> Copy</button>
          {#if turn.edit && replacement(turn.answer).trim()}
            <button class="secondary" on:click={() => review(turn)}>Review edit</button>
          {:else if turn.plan}
            <button disabled={!!active || !!prompt.trim()} class="secondary" on:click={() => draftEdit(turn)}>Draft edit</button>
            {#if plan !== turn && planSteps(turn.answer).length}
              <button on:click={() => track(turn)}>Track plan</button>
            {/if}
          {/if}
        </div>
      </article>
    {/each}
    {#if active}<article><strong>You</strong><p>{prompt}</p><strong>Clowd</strong><pre>{partial || 'Thinking…'}</pre></article>{/if}
  </div>
  {#if ready || attachment || prompt}
    <footer>
      {#if notice}<p role="status">{notice}</p>{/if}
      {#if attachment}
        <div class="row context">
          <details><summary>{attachment.name} · L{attachment.range.startLineNumber}–{attachment.range.endLineNumber} · {attachment.text.length} chars</summary>
            <pre>{attachment.text}</pre>
          </details>
          <button disabled={!!active} aria-label="Remove selection" on:click={() => { attachment = undefined; }}><X size={14} /></button>
        </div>
      {/if}
      <div class="composer">
        <div class="modes" role="group" aria-label="Clowd mode">
          {#each modes as item}
            <button aria-pressed={mode === item.name} disabled={!!active} on:click={() => {mode = item.name; input.focus();}}>
              <svelte:component this={item.icon} size={13} />{item.name}
            </button>
          {/each}
        </div>
        <textarea bind:this={input} bind:value={prompt} disabled={!!active} aria-label="Message Clowd" rows="3" maxlength="6000" placeholder={hint}
          on:keydown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(); }
          }}></textarea>
        <div class="row">
          <button disabled={!!active} title="Attach editor selection" on:click={() => attach()}><TextSelect size={14} /> Selection</button>
          <button disabled={!!active} title="Attach current file (up to 12,000 characters)" on:click={() => attach(true)}><FileCode size={14} /> File</button>
          {#if active}
            <button class="primary" aria-label="Stop" on:click={stop}><Square size={15} /></button>
          {:else}
            <button class="primary" aria-label="Send" title="Send (Enter)" disabled={!ready || !prompt.trim() || (edit && !attachment)} on:click={send}><ArrowUp size={16} /></button>
          {/if}
        </div>
      </div>
      <small>{edit && !attachment ? 'Attach a selection or file to edit.' : history.length ? `Local · Up to ${Math.min(4, history.length)} previous exchanges with attachments. New chat clears context.` : 'Local · Enter to send · Shift+Enter for a new line'}</small>
    </footer>
  {/if}
</aside>

<style>
  aside { display:flex; height:100%; flex-direction:column; color:var(--color-text); line-height:1.55; }
  header, .row, button { display:flex; align-items:center; gap:6px; }
  header { padding:0 10px 0 16px; min-height:42px; border-bottom:1px solid var(--color-border); }
  header span { margin-right:auto; font-size:11px; color:var(--color-text-secondary); }
  header .online { color:var(--color-success); }
  button { cursor:pointer; background:transparent; color:var(--color-text-secondary); border:0; border-radius:6px; padding:6px; font-size:12px; }
  button:hover { background:var(--color-bg-tertiary); color:var(--color-text); }
  button:disabled { opacity:.5; cursor:default; }
  .primary { background:var(--color-accent); color:var(--color-text-on-accent); padding:8px 12px; font-weight:600; }
  .primary:hover { background:var(--color-accent-hover); }
  .secondary { border:1px solid var(--color-border); padding:7px 10px; margin-top:8px; color:var(--color-text); }
  .messages { flex:1; overflow:auto; overflow-wrap:anywhere; }
  .setup { padding:28px 20px; }
  .setup :global(svg), header > :global(svg), article strong { color:var(--highlight); }
  .primary :global(svg) { color:inherit; }
  h2 { font-size:20px; letter-spacing:-.45px; margin:6px 0; }
  p, pre { margin:6px 0 16px; white-space:pre-wrap; }
  .setup p, small { color:var(--color-text-secondary); }
  ol { padding-left:18px; margin:20px 0; }
  li { padding:4px 0; }
  article { padding:16px; border-bottom:1px solid var(--color-border); }
  pre { font:13px/1.6 'Cascadia Mono', Consolas, monospace; overflow-wrap:anywhere; }
  footer { padding:12px; overflow-wrap:anywhere; max-height:62%; overflow:auto; }
  .modes { display:flex; padding:3px; background:var(--color-bg-secondary); border-radius:7px; margin-bottom:6px; }
  .modes button { flex:1; justify-content:center; }
  .modes button[aria-pressed=true] { background:var(--color-bg-tertiary); color:var(--highlight); }
  .context { font-size:12px; margin-bottom:6px; align-items:flex-start; }
  .context details { flex:1; min-width:0; }
  .tracker { flex:none; max-height:30%; overflow:auto; background:var(--editor-bg); padding:8px 12px; font-size:12px; overflow-wrap:anywhere; }
  .tracker strong { display:block; margin:6px 4px; }
  .tracker label { flex:1; display:flex; gap:8px; cursor:pointer; padding:5px 0; align-items:baseline; }
  .tracker input { accent-color:var(--color-accent); }
  .done { color:var(--color-text-secondary); text-decoration:line-through; }
  summary { cursor:pointer; padding:4px; color:var(--highlight); }
  details pre { max-height:14vh; overflow:auto; }
  .answer { white-space:pre-wrap; margin:8px 0; }
  .snippet { background:var(--editor-bg); border-radius:8px; padding:8px; border:1px solid var(--color-border); }
  .snippet button { margin-left:auto; }
  .snippet pre { white-space:pre; overflow:auto; }
  .tip { margin-top:22px; font-size:12px; }
  kbd { padding:2px 5px; border:1px solid var(--color-border); border-radius:4px; }
  .composer { border:1px solid var(--color-border); border-radius:10px; padding:8px; background:var(--editor-bg); margin-bottom:6px; }
  .composer:focus-within { border-color:var(--highlight); }
  textarea { resize:vertical; width:100%; max-height:24vh; border:0; color:inherit; background:transparent; outline:none; padding:5px; }
  .row .primary { margin-left:auto; padding:6px; }
  small { font-size:11px; }
</style>
