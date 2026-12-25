<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import { Channel, invoke } from '@tauri-apps/api/core';
  import { ArrowUp, Copy, Download, RefreshCw, Sparkles, Square, SquarePen, TextSelect, X } from 'lucide-svelte';
  import { editorStore } from '../stores/editor';
  import { showDiff, closeDiff } from '../stores/diffViewer';
  import { applyReplacement, captureSelection, conversation, currentSelection, replacement, type Attachment, type Turn } from '../lib/clowd';

  export let visible: boolean;
  export let onClose: () => void;
  let ready = false;
  let checking = false;
  let problem = '';
  let notice = '';
  let prompt = '';
  let attachment: Attachment | undefined;
  let edit = false;
  let history: Turn[] = [];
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

  function attach() {
    attachment = undefined;
    edit = false;
    try {
      attachment = captureSelection($editorStore.monacoInstance);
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
    if (attachment && !currentSelection($editorStore.monacoInstance, attachment)) {
      notice = 'The document changed. Remove the selection and attach it again.';
      return;
    }
    const next = {prompt: prompt.trim(), attachment, edit};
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
      history = [...history, {...next, answer}].slice(-20);
      prompt = '';
      attachment = undefined;
      edit = false;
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
      history = []; attachment = undefined; edit = false; prompt = ''; notice = ''; input?.focus();
    }}><SquarePen size={15} /></button>
    <button title="Check connection" aria-label="Check connection" disabled={checking || !!active} on:click={connect}><RefreshCw size={14} /></button>
    <button title="Hide Clowd" aria-label="Hide Clowd" on:click={onClose}><X size={16} /></button>
  </header>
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
        <h2>Ask Clowd</h2>
        <p>Use the model loaded in Clowd. Select code and attach it to include it in your question.</p>
        {#each ['Explain this code', 'Write tests for this code', 'Simplify this selection'] as suggestion, i}
          <button class="secondary" on:click={() => {
            attach(); edit = i === 2 && !!attachment; prompt = suggestion; input.focus();
          }}>{suggestion}</button>
        {/each}
      </div>
    {/if}
    {#each history as turn}
      <article>
        <strong>You</strong>
        {#if turn.attachment}<small> · {turn.attachment.name} · {turn.attachment.text.length} characters</small>{/if}
        <p>{turn.prompt}</p>
        <strong>Clowd</strong>
        <pre>{turn.answer}</pre>
        <div class="row">
          <button on:click={() => copy(turn.answer)}><Copy size={13} /> Copy</button>
          {#if turn.edit && replacement(turn.answer).trim()}
            <button class="secondary" on:click={() => review(turn)}>Review edit</button>
          {/if}
        </div>
      </article>
    {/each}
    {#if active}<article><strong>You</strong><p>{prompt}</p><strong>Clowd</strong><pre>{partial || 'Thinking…'}</pre></article>{/if}
  </div>
  {#if ready}
    <footer>
      {#if notice}<p role="status">{notice}</p>{/if}
      {#if attachment}
        <div class="row"><small>{attachment.name} · {attachment.text.length} characters</small>
          <button disabled={!!active} aria-label="Remove selection" on:click={() => { attachment = undefined; edit = false; }}><X size={14} /></button>
        </div>
      {/if}
      <div class="composer">
        <textarea bind:this={input} bind:value={prompt} disabled={!!active} aria-label="Message Clowd" rows="3" maxlength="6000" placeholder={edit ? 'Describe the change…' : 'Ask Clowd…'}
          on:keydown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(); }
          }}></textarea>
        <div class="row">
          <button disabled={!!active} title="Attach editor selection" on:click={attach}><TextSelect size={14} /> Selection</button>
          {#if attachment}<label><input type="checkbox" disabled={!!active} bind:checked={edit} /> Edit</label>{/if}
          {#if active}
            <button class="primary" aria-label="Stop" on:click={stop}><Square size={15} /></button>
          {:else}
            <button class="primary" aria-label="Send" disabled={!prompt.trim()} on:click={send}><ArrowUp size={16} /></button>
          {/if}
        </div>
      </div>
      <small>Local · Sends up to four previous exchanges, including their selections. New chat clears context.</small>
    </footer>
  {/if}
</aside>

<style>
  aside { display:flex; height:100%; flex-direction:column; color:var(--color-text); line-height:1.55; }
  header, .row, button, label { display:flex; align-items:center; gap:6px; }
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
  footer { padding:12px; overflow-wrap:anywhere; }
  .composer { border:1px solid var(--color-border); border-radius:10px; padding:8px; background:var(--editor-bg); margin-bottom:6px; }
  .composer:focus-within { border-color:var(--highlight); }
  textarea { resize:vertical; width:100%; max-height:24vh; border:0; color:inherit; background:transparent; outline:none; padding:5px; }
  .row .primary { margin-left:auto; padding:6px; }
  label, small { font-size:11px; }
</style>
