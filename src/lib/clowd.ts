import type { editor, IRange } from 'monaco-editor';
import { modelPath } from './document-sync';
import { writable } from 'svelte/store';
import { dispatchWindowEvent, WindowEventName } from './contracts/events';

export type Mode = 'Ask' | 'Plan' | 'Edit';
export type Draft = {mode: Mode; prompt: string; attachment?: Attachment; error?: string; fresh?: boolean};
export const clowdDraft = writable<Draft | null>(null);

export function openDraft(mode: Mode, prompt: string, instance?: editor.ICodeEditor | null) {
  try {
    const attachment = instance === undefined ? undefined : captureSelection(instance);
    clowdDraft.set({mode, prompt, attachment, fresh: instance === undefined});
  } catch (error) {
    clowdDraft.set({mode, prompt, error: (error as Error).message});
  }
  dispatchWindowEvent(WindowEventName.openClowd);
}

export interface Attachment {
  model: editor.ITextModel;
  version: number;
  range: IRange;
  language: string;
  name: string;
  text: string;
}

export interface Turn {
  prompt: string;
  answer: string;
  attachment?: Attachment;
  edit: boolean;
  plan?: boolean;
}

export function planSteps(answer: string) {
  const steps: {title: string; done: boolean}[] = [];
  let fence = '';
  for (const line of answer.split(/\r?\n/)) {
    const marker = line.trimStart().match(/^(`{3,}|~{3,})/)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = '';
      continue;
    }
    if (fence) continue;
    const match = /^ {0,3}(?:\d+[.)]|[-*] \[[ xX]\])\s+(.+)$/.exec(line);
    if (match && match[1].trim()) {
      steps.push({title: match[1].trim().replace(/\*\*/g, ''), done: false});
    }
  }
  return steps;
}

export function captureSelection(instance: editor.ICodeEditor | null, file = false): Attachment {
  const model = instance?.getModel();
  if (file && !model) throw new Error('Open a file in the editor first.');
  const range = file ? model?.getFullModelRange() : instance?.getSelection();
  if (!model || !range || range.isEmpty()) throw new Error('Select some code in the editor first.');
  if (model.getValueLengthInRange(range) > 12000) throw new Error('Select up to 12,000 characters.');
  return {
    model, version: model.getVersionId(), range, language: model.getLanguageId(),
    name: modelPath(model).split(/[\\/]/).pop() || 'Selection',
    text: model.getValueInRange(range),
  };
}

export function currentSelection(instance: editor.ICodeEditor | null, source: Attachment, editing = true) {
  return instance?.getModel() === source.model && !source.model.isDisposed() &&
    source.model.getVersionId() === source.version && (!editing || !instance.getRawOptions().readOnly);
}

export function applyReplacement(instance: editor.ICodeEditor | null, source: Attachment, text: string) {
  if (!instance || !text.trim() || !currentSelection(instance, source)) return false;
  instance.pushUndoStop();
  try {
    return instance.executeEdits('clowd', [{range: source.range, text}]);
  } finally {
    instance.pushUndoStop();
  }
}

export function replacement(answer: string) {
  const match = /^```[^\r\n]*\r?\n([\s\S]*?)\r?\n```$/.exec(answer.trim());
  const text = match ? match[1] : answer;
  return text.includes('```') ? '' : text;
}

export function conversation(history: Turn[], next: Omit<Turn, 'answer'>) {
  function request({prompt, attachment, edit, plan}: Omit<Turn, 'answer'>) {
    const instruction = edit ? 'Return only replacement code for this selection. Preserve indentation. No explanation.\n'
      : plan ? 'Provide a concise numbered implementation plan. State assumptions first. Use one self-contained step per line starting with "1. ", "2. ", etc. Include verification steps. Do not implement the changes or claim to have inspected files or run tools.\n' : '';
    const context = attachment ? `\n\nSelected ${attachment.language} code:\n${attachment.text}` : '';
    return {role: 'user', content: instruction + prompt + context};
  }
  const messages = [request(next)];
  const encoder = new TextEncoder();
  let remaining = 65536 - encoder.encode(messages[0].content).length;
  for (const turn of history.slice(-4).reverse()) {
    const user = request(turn);
    remaining -= encoder.encode(user.content).length + encoder.encode(turn.answer).length;
    if (remaining < 0) break;
    messages.unshift(user, {role: 'assistant', content: turn.answer});
  }
  return messages;
}
