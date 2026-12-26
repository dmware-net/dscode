import { describe, expect, it, vi } from 'vitest';
import { evaluateWhenClause } from './when-clause';
import type { CommandContext } from './command-context';

const baseContext = {
  activeEditor: true,
  editorFocus: true,
  editorTextFocus: true,
  editorHasSelection: false,
  explorerViewletFocus: false,
  searchViewletFocus: false,
  scmViewletFocus: false,
  sideBarFocus: false,
  resourceExtname: '.rs',
  custom: {},
} as CommandContext;

function withCustom(custom: Record<string, unknown>): CommandContext {
  return { ...baseContext, custom } as CommandContext;
}

describe('evaluateWhenClause', () => {
  it('evaluates an unparseable clause to false', () => {
    expect(evaluateWhenClause('a === b', baseContext)).toBe(false);
  });

  it('logs one warning when the same unparseable clause is evaluated twice', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const clause = 'x === y && z';
      expect(evaluateWhenClause(clause, baseContext)).toBe(false);
      expect(evaluateWhenClause(clause, baseContext)).toBe(false);

      const warnings = warn.mock.calls.filter((call) => call[1] === clause);
      expect(warnings).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('matches =~ regex literals against the left value', () => {
    const dockerfile = withCustom({ resourceFilename: 'Dockerfile.dev' });
    const rust = withCustom({ resourceFilename: 'main.rs' });

    expect(evaluateWhenClause('resourceFilename =~ /^Dockerfile/', dockerfile)).toBe(true);
    expect(evaluateWhenClause('resourceFilename =~ /^Dockerfile/', rust)).toBe(false);
  });

  it('honours regex flags in =~ literals', () => {
    const rust = withCustom({ resourceFilename: 'main.RS' });

    expect(evaluateWhenClause('resourceFilename =~ /rs$/i', rust)).toBe(true);
    expect(evaluateWhenClause('resourceFilename =~ /rs$/', rust)).toBe(false);
  });

  it('compares numbers with <, <=, > and >=', () => {
    const context = withCustom({ count: 3 });

    expect(evaluateWhenClause('count > 2', context)).toBe(true);
    expect(evaluateWhenClause('count >= 3', context)).toBe(true);
    expect(evaluateWhenClause('count < 3', context)).toBe(false);
    expect(evaluateWhenClause('count <= 2', context)).toBe(false);
  });

  it('tests membership of an array with in and not in', () => {
    const rust = withCustom({ ext: '.rs', supported: ['.rs'] });
    const python = withCustom({ ext: '.py', supported: ['.rs'] });

    expect(evaluateWhenClause('ext in supported', rust)).toBe(true);
    expect(evaluateWhenClause('ext not in supported', rust)).toBe(false);
    expect(evaluateWhenClause('ext in supported', python)).toBe(false);
    expect(evaluateWhenClause('ext not in supported', python)).toBe(true);
  });

  it('tests key membership of an object with in and not in', () => {
    const rust = withCustom({ ext: '.rs', supported: { '.rs': true } });
    const python = withCustom({ ext: '.py', supported: { '.rs': true } });

    expect(evaluateWhenClause('ext in supported', rust)).toBe(true);
    expect(evaluateWhenClause('ext not in supported', rust)).toBe(false);
    expect(evaluateWhenClause('ext in supported', python)).toBe(false);
    expect(evaluateWhenClause('ext not in supported', python)).toBe(true);
  });
});
