import { expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { invoke } from '@tauri-apps/api/core';
import { callStack, debugSession, scopes, variables } from './stores';
import { handleDebugEvent, loadVariables, selectedFrame } from './debug-session';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

it('inspects the paused session and drops responses after resume', async () => {
  debugSession.set({ id: 's', name: 'test', adapter_type: 'node', state: 'Running' });
  const request = vi.mocked(invoke);
  request.mockResolvedValueOnce({ stackFrames: [{ id: 7, name: 'test' }] })
    .mockResolvedValueOnce({ scopes: [{ name: 'Local', variablesReference: 5 }] })
    .mockResolvedValueOnce({ variables: [{ name: 'result', value: '42' }] });
  await handleDebugEvent('other', {event: 'stopped'});
  expect(request).not.toHaveBeenCalled();
  await handleDebugEvent('s', {event: 'stopped'});
  expect(get(selectedFrame)).toBe(7);
  expect(get(scopes)[0].name).toBe('Local');
  await loadVariables(5);
  expect(get(variables)[0]).toMatchObject({value: '42', parentReference: 5});
  request.mockResolvedValueOnce({ stackFrames: [{ id: 9 }] });
  const stale = handleDebugEvent('s', {event: 'stopped'});
  await handleDebugEvent('s', {event: 'continued'});
  await stale;
  expect(get(callStack)).toEqual([]);
  expect(get(variables)).toEqual([]);
  await handleDebugEvent('s', {event: 'terminated'});
  expect(get(debugSession)).toBeNull();
});
