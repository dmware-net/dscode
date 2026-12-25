<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { listen } from '@tauri-apps/api/event';
  import { getCommandContext, type CommandContext } from '../lib/command-context';
  import { keybindingManager } from '../lib/keybinding-manager';
  import { executeCommand as dispatchCommand } from '../lib/command-dispatcher';
  import { registryCommands } from '../lib/contracts/commands';
  import { evaluateWhenClause } from '../lib/when-clause';
  import { focusTrap } from '../lib/focus-trap';

  export let visible: boolean = false;
  export let onClose: () => void;

  interface CommandInfo {
    id: string;
    label: string;
    category?: string;
    owner: string;
    keybinding?: string;
    when?: string;
  }

  interface Command {
    id: string;
    label: string;
    category?: string;
    keybinding?: string;
    action: () => void | Promise<void>;
  }

  let searchQuery = '';
  let filteredCommands: Command[] = [];
  let selectedIndex = 0;
  let inputElement: HTMLInputElement;
  let allCommands: Command[] = [];
  let commandContext: CommandContext = getCommandContext();
  let wasVisible = false;
  let generation = 0;
  let disposed = false;

  // Load commands from the command registry
  async function loadCommands(context: CommandContext = commandContext) {
    const id = ++generation;
    try {
      const [commandInfos] = await Promise.all([registryCommands.getAllCommands<CommandInfo>(), keybindingManager.ready]);
      if (id !== generation || disposed) return;
      const availableCommands = commandInfos.filter(cmd =>
        cmd.label?.trim() && cmd.label !== cmd.id && !/^%[^%]+%$/.test(cmd.label.trim()) &&
        evaluateWhenClause(cmd.when, context)
      ).sort((a, b) => a.label.localeCompare(b.label));

      allCommands = availableCommands.map(cmd => ({
        id: cmd.id, label: cmd.label,
        category: cmd.category && !cmd.label.startsWith(`${cmd.category}:`) &&
          !/^%[^%]+%$/.test(cmd.category) ? cmd.category : undefined,
        keybinding: keybindingManager.getKeybindingForCommand(cmd.id) ?? cmd.keybinding,
        action: async () => { await dispatchCommand(cmd.id); },
      }));
    } catch (error) {
      if (id !== generation || disposed) return;
      console.error('[CommandPalette] Failed to load commands:', error);
      allCommands = [];
    }
  }

  function updateFilteredCommands(queryText: string, commands: Command[]) {
    if (queryText.trim() === '') {
      filteredCommands = commands;
    } else {
      const query = queryText.trim().toLowerCase();
      filteredCommands = commands
        .filter(
            (cmd) => `${cmd.category ?? ''} ${cmd.label}`.toLowerCase().includes(query) ||
              cmd.id.toLowerCase().includes(query)
        )
        .sort((a, b) => {
          // Prioritize exact matches
          const aLower = a.label.toLowerCase();
          const bLower = b.label.toLowerCase();
          const aStarts = aLower.startsWith(query);
          const bStarts = bLower.startsWith(query);
          if (aStarts && !bStarts) return -1;
          if (!aStarts && bStarts) return 1;
          return 0;
        });
    }
    selectedIndex = 0;
  }

  // Watch for search query changes
  $: updateFilteredCommands(searchQuery, allCommands);

  $: if (visible && !wasVisible) {
    searchQuery = '';
    commandContext = getCommandContext();
    wasVisible = true;
  }

  $: if (!visible && wasVisible) {
    wasVisible = false;
  }

  // Listen for command registry updates
  let commandRegisteredUnlisten: (() => void) | null = null;
  let commandUnregisteredUnlisten: (() => void) | null = null;

  function handleKeydown(e: KeyboardEvent) {
    if (!visible) return;

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        selectedIndex = Math.min(selectedIndex + 1, filteredCommands.length - 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        selectedIndex = Math.max(selectedIndex - 1, 0);
        break;
      case 'Enter':
        e.preventDefault();
        if (filteredCommands[selectedIndex]) {
          executeCommand(filteredCommands[selectedIndex]);
        }
        break;
    }
  }

  function handleOverlayClick(event: MouseEvent) {
    if (event.target === event.currentTarget) {
      onClose();
    }
  }

  async function executeCommand(command: Command) {
    try {
      await command.action();
      onClose();
    } catch (error) {
      console.error('Failed to execute command:', error);
    }
  }

  $: if (visible && inputElement) {
    inputElement.focus();
    // Reload commands when palette opens to get latest
    loadCommands(commandContext);
  }

  onMount(async () => {
    window.addEventListener('keydown', handleKeydown);

    commandRegisteredUnlisten = await listen('command-registered', () => {
      if (visible) loadCommands();
    });
    if (disposed) return commandRegisteredUnlisten();

    commandUnregisteredUnlisten = await listen('command-unregistered', () => {
      if (visible) loadCommands();
    });
    if (disposed) commandUnregisteredUnlisten();
  });

  onDestroy(() => {
    disposed = true;
    window.removeEventListener('keydown', handleKeydown);

    if (commandRegisteredUnlisten) {
      commandRegisteredUnlisten();
    }
    if (commandUnregisteredUnlisten) {
      commandUnregisteredUnlisten();
    }
  });
</script>

{#if visible}
  <div
    class="command-palette-overlay"
    on:click={handleOverlayClick}
    role="presentation"
    tabindex="-1"
    use:focusTrap={{ onEscape: onClose }}
  >
    <div
      class="command-palette"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
    >
      <div class="search-container">
        <!-- svelte-ignore a11y-autofocus -->
        <input
          bind:this={inputElement}
          bind:value={searchQuery}
          type="text"
          placeholder="Type a command or search..."
          class="search-input"
          aria-label="Search commands"
          aria-controls="command-palette-list"
          autofocus
        />
      </div>

      <div
        class="commands-list"
        id="command-palette-list"
        role="listbox"
        aria-label="Available commands"
      >
        {#if filteredCommands.length === 0}
          <div class="no-results">No commands found</div>
        {:else}
          {#each filteredCommands as command, index}
            <button
              class="command-item"
              class:selected={index === selectedIndex}
              on:click={() => executeCommand(command)}
              on:mouseenter={() => (selectedIndex = index)}
              role="option"
              aria-selected={index === selectedIndex}
            >
              <span class="command-label">{command.label}</span>
              <div class="command-meta">
                {#if command.keybinding}
                  <span class="command-keybinding">{command.keybinding}</span>
                {/if}
                {#if command.category}
                  <span class="command-category">{command.category}</span>
                {/if}
              </div>
            </button>
          {/each}
        {/if}
      </div>

      <div class="command-palette-footer">
        <span class="hint">↑↓ to navigate • Enter to select • Esc to close</span>
      </div>
    </div>
  </div>
{/if}

<style>
  .command-palette-overlay {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background-color: var(--modal-overlay-bg);
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding-top: 80px;
    z-index: 1000;
  }

  .command-palette {
    background-color: var(--modal-bg);
    border: 1px solid var(--color-border);
    border-radius: 6px;
    width: 600px;
    max-height: 500px;
    display: flex;
    flex-direction: column;
    box-shadow: var(--shadow-md);
  }

  .search-container {
    padding: 12px;
    border-bottom: 1px solid var(--color-border);
  }

  .search-input {
    width: 100%;
    background-color: var(--color-bg-tertiary);
    border: 1px solid var(--color-border);
    color: var(--color-text);
    padding: 8px 12px;
    border-radius: 4px;
    font-size: 14px;
    outline: none;
  }

  .search-input:focus {
    border-color: var(--color-accent);
  }

  .commands-list {
    overflow-y: auto;
    max-height: 380px;
  }

  .command-item {
    width: 100%;
    padding: 10px 16px;
    background: none;
    border: none;
    color: var(--color-text);
    text-align: left;
    cursor: pointer;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 13px;
  }

  .command-item:hover,
  .command-item.selected {
    background-color: var(--editor-selection);
  }

  .command-label {
    flex: 1;
  }

  .command-meta {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .command-keybinding {
    color: var(--color-text-secondary);
    font-size: 11px;
    font-family: monospace;
    background-color: var(--color-bg-tertiary);
    padding: 2px 6px;
    border-radius: 3px;
    border: 1px solid var(--color-border);
  }

  .command-category {
    color: var(--color-text-secondary);
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }

  .no-results {
    padding: 20px;
    text-align: center;
    color: var(--color-text-secondary);
    font-size: 13px;
  }

  .command-palette-footer {
    padding: 8px 16px;
    border-top: 1px solid var(--color-border);
    background-color: var(--color-bg-tertiary);
  }

  .hint {
    font-size: 11px;
    color: var(--color-text-secondary);
  }
</style>
