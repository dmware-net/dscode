import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { get, writable } from 'svelte/store';
import { callStack, debugConsole, debugSession, scopes, variables } from './stores';
import { debugStore } from '../stores/debug';
import type { StackFrame, Scope, Variable } from './types';
import { openDocument } from './open-document';

export const selectedFrame = writable<number | null>(null);
export const launching = writable(false);
let revision = 0;

export function logDebug(message: string) {
  debugConsole.update(messages => [...messages.slice(-1999), message]);
}

export function inspect<T>(command: string, args: Record<string, unknown>) {
  const session = get(debugSession);
  if (!session) return Promise.reject(new Error('No active debug session'));
  return invoke<T>('debug_inspect', { sessionId: session.id, command, arguments: args });
}

function resetFrames() {
  revision++;
  callStack.set([]);
  scopes.set([]);
  variables.set([]);
  selectedFrame.set(null);
}

export async function selectFrame(frame: StackFrame) {
  const current = ++revision;
  selectedFrame.set(frame.id);
  scopes.set([]);
  variables.set([]);
  if (frame.source?.path) {
    void openDocument(frame.source.path, { line: frame.line, column: frame.column, match: '' })
      .catch(error => logDebug(`Cannot open frame: ${error}`));
  }
  const result = await inspect<{scopes: Scope[]}>('scopes', { frameId: frame.id });
  if (current !== revision) return;
  scopes.set(result.scopes);
}

export async function loadVariables(reference: number) {
  const current = revision;
  const result = await inspect<{variables: Variable[]}>('variables', { variablesReference: reference });
  if (current === revision) {
    variables.update(items => [
      ...items.filter(item => item.parentReference !== reference),
      ...result.variables.map(item => ({ ...item, parentReference: reference })),
    ]);
  }
}

export async function handleDebugEvent(id: string, event: { event: string; body?: {output?: string} }) {
  const session = get(debugSession);
  if (session?.id !== id) return;
  if (event.event === 'output' && event.body?.output) logDebug(event.body.output);
  if (event.event === 'terminated') {
    resetFrames();
    debugSession.set(null);
    debugStore.setActiveSession(null);
  } else if (event.event === 'continued') {
    resetFrames();
    debugSession.set({ ...session, state: 'Running' });
  } else if (event.event === 'stopped') {
    resetFrames();
    debugSession.set({ ...session, state: 'Paused' });
    const current = revision;
    const result = await inspect<{stackFrames: StackFrame[]}>('stackTrace', { startFrame: 0, levels: 100 });
    if (current !== revision) return;
    callStack.set(result.stackFrames);
    if (result.stackFrames.length) await selectFrame(result.stackFrames[0]);
  }
}

export function listenForDebugEvents() {
  return listen<{sessionId: string; event: Parameters<typeof handleDebugEvent>[1]}>('debug-event', ({payload}) => {
    void handleDebugEvent(payload.sessionId, payload.event).catch(error => logDebug(`Error: ${error}`));
  });
}
