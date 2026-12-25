import { MarkdownString } from '../api/common';

describe('MarkdownString', () => {
  describe('appendText', () => {
    it('escapes block-level markdown syntax', () => {
      expect(new MarkdownString().appendText('# h').value).toBe('\\# h');
      expect(new MarkdownString().appendText('- a').value).toBe('\\- a');
      expect(new MarkdownString().appendText('+ a').value).toBe('\\+ a');
      expect(new MarkdownString().appendText('> q').value).toBe('\\> q');
    });

    it('escapes the full markdown character set once', () => {
      expect(new MarkdownString().appendText('\\`*_{}[]()#+-!~>').value).toBe(
        '\\\\\\`\\*\\_\\{\\}\\[\\]\\(\\)\\#\\+\\-\\!\\~\\>'
      );
    });

    it('converts newlines into paragraph breaks', () => {
      expect(new MarkdownString().appendText('a\nb').value).toBe('a\n\nb');
    });

    it('turns leading spaces into non-breaking spaces', () => {
      expect(new MarkdownString().appendText('  x').value).toBe('&nbsp;&nbsp;x');
    });
  });

  describe('appendMarkdown', () => {
    it('does not escape its input', () => {
      expect(new MarkdownString().appendMarkdown('# h\n- a').value).toBe('# h\n- a');
    });
  });

  describe('appendCodeblock', () => {
    it('uses a three-backtick fence for plain code', () => {
      expect(new MarkdownString().appendCodeblock('x = 1', 'ts').value).toBe(
        '\n```ts\nx = 1\n```\n'
      );
    });

    it('uses a fence longer than any backtick run in the code', () => {
      const value = 'before\n```\ninside\n```\nafter';
      expect(new MarkdownString().appendCodeblock(value, 'md').value).toBe(
        '\n````md\n' + value + '\n````\n'
      );
    });
  });
});
