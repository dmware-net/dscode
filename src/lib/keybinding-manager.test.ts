import { expect, it, vi } from 'vitest';
import { keybindingManager } from './keybinding-manager';
import { executeCommand } from './command-dispatcher';

vi.mock('./command-dispatcher', () => ({ executeCommand: vi.fn() }));
vi.mock('./contracts/commands', () => ({
  systemCommands: {getPlatform: async () => 'windows'},
  registryCommands: {getAllKeybindings: async () => [
    {command: 'quick', key: 'Ctrl+P'},
    {command: 'palette', key: 'Ctrl+Shift+P'},
    {command: 'saveAll', key: 'Ctrl+K S'},
  ]},
}));
vi.mock('@tauri-apps/api/event', () => ({listen: async () => vi.fn()}));

it('resolves shifted Monaco shortcuts, protects form input and handles chords', async () => {
  await keybindingManager.ready;
  const container = document.createElement('div');
  const input = document.createElement('textarea');
  container.append(input);
  document.body.append(container);
  const key = (key: string, ctrlKey = true, shiftKey = false) =>
    input.dispatchEvent(new KeyboardEvent('keydown', {key, ctrlKey, shiftKey, bubbles: true}));
  key('p');
  expect(executeCommand).not.toHaveBeenCalled();
  container.className = 'monaco-editor';
  key('P', true, true);
  key('p');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 's' }));
  expect(vi.mocked(executeCommand).mock.calls.map(call => call[0])).toEqual(['palette', 'quick', 'saveAll']);
  expect(keybindingManager.getKeybindingForCommand('saveAll')).toBe('Ctrl+K S');
  keybindingManager.destroy();
  container.remove();
});
