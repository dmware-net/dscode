import { afterEach, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { invoke } from '@tauri-apps/api/core';
import ExtensionGallery from './ExtensionGallery.svelte';

vi.mock('@tauri-apps/api/core', () => ({invoke: vi.fn()}));

let gallery: ExtensionGallery;
afterEach(() => {
  gallery.$destroy();
  vi.resetAllMocks();
});

async function press(name: string) {
  const button = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === name);
  expect(button?.disabled).toBe(false);
  button!.click();
  await tick();
}

it('refreshes installed state, handles missing icons and sends camelCase activation arguments', async () => {
  const ext = {
    publisher: 'example', name: 'sample', display_name: 'Sample', version: '1.0.0',
    rating: 4, rating_count: 1, install_count: 10,
    icon_url: 'https://example.gallerycdn.vsassets.io/icon.png',
  };
  let installed = false;
  vi.mocked(invoke).mockImplementation(async cmd => {
    if (cmd === 'search_marketplace') return [ext];
    if (cmd === 'install_from_marketplace') installed = true;
    if (cmd === 'list_extensions') return installed ? [{...ext, id: 'example.sample', icon_url: 'data:image/png;base64,cG5n'}] : [];
    if (cmd === 'get_session_state') return {active_extensions: installed ? [{id: 'example.sample'}] : []};
  });
  gallery = new ExtensionGallery({target: document.body, props: {visible: true, onClose: vi.fn()}});
  const input = document.querySelector('input')!;
  input.value = 'sample';
  input.dispatchEvent(new Event('input'));
  await press('Search');
  await tick();
  const image = document.querySelector('img')!;
  expect(image.src).toEqual(ext.icon_url);
  image.dispatchEvent(new Event('error'));
  await tick();
  expect(document.querySelector('.ext-icon-placeholder')?.textContent).toBe('S');
  await press('Install');
  await vi.waitFor(() => expect(document.querySelector('.btn-installed')).toBeTruthy());
  await press('Installed (1)');
  expect(document.querySelector('img')?.src).toMatch(/^data:image/);
  await press('Deactivate');
  expect(invoke).toHaveBeenCalledWith('session_unload_extension', {extensionId: 'example.sample'});
  await tick();
  await press('Activate');
  expect(invoke).toHaveBeenCalledWith('session_load_extension', {extensionId: 'example.sample'});
});
