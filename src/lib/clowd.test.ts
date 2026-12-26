import { expect, it } from 'vitest';
import { conversation, planSteps, replacement } from './clowd';

it('keeps plan progress manual and ignores numbered examples inside code', () => {
  expect(planSteps('1. **Read** the file\n```\n2. example\n```\n- [x] Verify')).toEqual([
    {title: 'Read the file', done: false}, {title: 'Verify', done: false},
  ]);
});

it('drops complete older exchanges to fit the local UTF-8 request limit', () => {
  const history = ['界'.repeat(22000), 'recent'].map(answer => ({answer, prompt: 'why', edit: false}));
  expect(conversation(history, {prompt: 'next', edit: false}).map(m => m.content)).toEqual(['why', 'recent', 'next']);
});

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
