import { expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { executeCommand } from '../lib/command-dispatcher';
import CommandPalette from './CommandPalette.svelte';

vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('../lib/command-context', () => ({ getCommandContext: () => ({}) }));
vi.mock('../lib/command-dispatcher', () => ({ executeCommand: vi.fn() }));
vi.mock('../lib/keybinding-manager', () => ({
  keybindingManager: { ready: Promise.resolve(), getKeybindingForCommand: vi.fn() },
}));
vi.mock('../lib/contracts/commands', () => ({
  registryCommands: { getAllCommands: async () => [
    { id: 'python.createNewFile', label: 'New Python File', category: 'Python' },
    { id: 'python.hidden', label: 'Hidden', when: 'false' },
    { id: 'python.internal', label: 'python.internal' },
    { id: 'python.missing', label: '%python.missing.title%' },
    { id: 'debug.run', label: 'Debug: Run', category: 'Debug' },
  ] },
}));

it('shows readable commands and dispatches the original ID after searching by ID', async () => {
  const palette = new CommandPalette({ target: document.body, props: { visible: true, onClose: vi.fn() } });
  try {
    const labels = () => Array.from(document.querySelectorAll('.command-label'), item => item.textContent);
    await vi.waitFor(() => expect(labels()).toEqual(['Debug: Run', 'New Python File']));
    expect(document.querySelectorAll('.command-category')).toHaveLength(1);
    const input = document.querySelector('input')!;
    input.value = 'python.createNewFile';
    input.dispatchEvent(new Event('input'));
    await tick();
    expect(labels()).toEqual(['New Python File']);
    document.querySelector<HTMLButtonElement>('.command-item')!.click();
    expect(executeCommand).toHaveBeenCalledWith('python.createNewFile');
  } finally {
    palette.$destroy();
  }
});
