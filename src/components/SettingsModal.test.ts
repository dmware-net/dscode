import { afterEach, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { invoke } from '@tauri-apps/api/core';
import SettingsModal from './SettingsModal.svelte';

vi.mock('@tauri-apps/api/core', () => ({invoke: vi.fn()}));

let modal: SettingsModal | undefined;

afterEach(() => {
  modal?.$destroy();
  vi.resetAllMocks();
});

async function press(label: string) {
  const button = Array.from(document.querySelectorAll('button')).find(el => el.textContent?.trim() === label);
  expect(button).toBeDefined();
  button!.click();
  await tick();
  await tick();
}

it('checks for releases only on request and lets the user retry offline failures', async () => {
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === 'get_app_version') return '0.3.1';
    if (command === 'check_app_update') throw new Error('offline');
  });
  modal = new SettingsModal({target: document.body, props: {visible: true, onClose: vi.fn()}});
  await press('Updates');
  expect(document.body.textContent).toContain('Installed version: 0.3.1');
  expect(invoke).not.toHaveBeenCalledWith('check_app_update');
  await press('Check for updates');
  expect(document.body.textContent).toContain('Could not check GitHub');
  vi.mocked(invoke).mockResolvedValueOnce({latest: '0.4.0', newer: true, setup: true, msi: true});
  await press('Check for updates');
  expect(document.body.textContent).toContain('DSCode 0.4.0 is available');
  expect(invoke).not.toHaveBeenCalledWith('open_app_releases');
  await press('Open GitHub releases');
  expect(invoke).toHaveBeenCalledWith('open_app_releases');
});
