import type { editor, IRange } from 'monaco-editor';
import { modelPath } from './document-sync';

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
}

export function captureSelection(instance: editor.ICodeEditor | null): Attachment {
  const model = instance?.getModel();
  const range = instance?.getSelection();
  if (!model || !range || range.isEmpty()) throw new Error('Select some code in the editor first.');
  if (model.getValueLengthInRange(range) > 12000) throw new Error('Select up to 12,000 characters.');
  return {
    model, version: model.getVersionId(), range, language: model.getLanguageId(),
    name: modelPath(model).split(/[\\/]/).pop() || 'Selection',
    text: model.getValueInRange(range),
  };
}

export function currentSelection(instance: editor.ICodeEditor | null, source: Attachment) {
  return instance?.getModel() === source.model && !source.model.isDisposed() &&
    source.model.getVersionId() === source.version && !instance.getRawOptions().readOnly;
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
  function request({prompt, attachment, edit}: Omit<Turn, 'answer'>) {
    const instruction = edit ? 'Return only replacement code for this selection. Preserve indentation. No explanation.\n' : '';
    const context = attachment ? `\n\nSelected ${attachment.language} code:\n${attachment.text}` : '';
    return {role: 'user', content: instruction + prompt + context};
  }
  return [
    ...history.slice(-4).flatMap(turn => [request(turn), {role: 'assistant', content: turn.answer}]),
    request(next),
  ];
}
