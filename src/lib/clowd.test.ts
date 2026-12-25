import { expect, it } from 'vitest';
import { conversation, replacement } from './clowd';

it('includes only the last four completed turns and no implicit editor data', () => {
  const history = Array.from({length: 6}, (_, i) => ({
    prompt: `prompt ${i}`, answer: `reply ${i}`, edit: false,
  }));
  const next = {prompt: 'Continue', edit: false};
  const messages = conversation(history, next);
  expect(messages).toHaveLength(9);
  expect(messages[0]).toEqual({role: 'user', content: 'prompt 2'});
  expect(messages[7]).toEqual({role: 'assistant', content: 'reply 5'});
  expect(conversation([], next)).toEqual([{role: 'user', content: 'Continue'}]);
});

it('preserves indentation and rejects ambiguous fenced replacements', () => {
  expect(replacement('  foo();\n')).toBe('  foo();\n');
  expect(replacement('```ts\r\n  foo();\r\n```')).toBe('  foo();');
  expect(replacement('```ts\nfoo();\n```\n```ts\nbar();\n```')).toBe('');
  expect(replacement('Here you go:\n```ts\nfoo();\n```')).toBe('');
});
