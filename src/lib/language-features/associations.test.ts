import { expect, it } from 'vitest';
import { contributedLanguage } from './associations';

it('prefers exact names, then the longest enabled language suffix', () => {
  const extensions = [
    {enabled: false, contributes: {languages: [{id: 'disabled', filenames: ['a.ex']}]}},
    {enabled: true, contributes: {languages: [
      {id: 'example', extensions: ['.ex']},
      {id: 'template', extensions: ['.template.ex']},
      {id: 'settings', filenames: ['settings.template.ex']},
    ]}},
  ];
  expect(contributedLanguage('C:\\work\\A.EX', extensions)?.id).toBe('example');
  expect(contributedLanguage('work/a.template.ex', extensions)?.id).toBe('template');
  expect(contributedLanguage('settings.template.ex', extensions)?.id).toBe('settings');
  expect(contributedLanguage('other.txt', extensions)).toBeUndefined();
});
