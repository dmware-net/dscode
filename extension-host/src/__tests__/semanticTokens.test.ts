import { SemanticTokensBuilder, SemanticTokensLegend } from '../api/common';
import { Range } from '../api/textDocument';

const tokens: [number, number, number, number, number][] = [
  [1, 2, 3, 0, 0],
  [1, 10, 4, 1, 0],
  [3, 5, 2, 0, 1],
];
const encoded = [1, 2, 3, 0, 0, 0, 8, 4, 1, 0, 2, 5, 2, 0, 1];

function build(input: [number, number, number, number, number][]): number[] {
  const builder = new SemanticTokensBuilder();
  input.forEach((token) => builder.push(...token));
  return Array.from(builder.build().data);
}

describe('SemanticTokensBuilder', () => {
  it('encodes each token relative to the previous one', () => {
    expect(build(tokens)).toEqual(encoded);
  });

  it('sorts tokens pushed out of order', () => {
    expect(build([...tokens].reverse())).toEqual(encoded);
  });

  it('defaults the modifiers to none', () => {
    const builder = new SemanticTokensBuilder();
    builder.push(0, 1, 2, 3);
    expect(Array.from(builder.build().data)).toEqual([0, 1, 2, 3, 0]);
  });

  it('gives the same data when built twice, and carries the result id', () => {
    const builder = new SemanticTokensBuilder();
    tokens.forEach((token) => builder.push(...token));
    builder.build();
    const result = builder.build('id');
    expect(Array.from(result.data)).toEqual(encoded);
    expect(result.resultId).toBe('id');
  });

  describe('with a legend', () => {
    const legend = new SemanticTokensLegend(['type', 'fn'], ['decl', 'static']);

    it('encodes type and modifiers by their legend index', () => {
      const builder = new SemanticTokensBuilder(legend);
      builder.push(new Range(0, 0, 0, 4), 'fn', ['decl', 'static']);
      builder.push(new Range(0, 6, 0, 9), 'type');
      expect(Array.from(builder.build().data)).toEqual([0, 0, 4, 1, 3, 0, 6, 3, 0, 0]);
    });

    it('rejects a type or modifier outside the legend', () => {
      const builder = new SemanticTokensBuilder(legend);
      expect(() => builder.push(new Range(0, 0, 0, 4), 'nope')).toThrow('"nope"');
      expect(() => builder.push(new Range(0, 0, 0, 4), 'fn', ['nope'])).toThrow('"nope"');
      expect(builder.build().data).toHaveLength(0);
    });

    it('rejects a range over several lines, and a named type without a legend', () => {
      const range = new Range(0, 0, 1, 4);
      expect(() => new SemanticTokensBuilder(legend).push(range, 'fn')).toThrow('multiple lines');
      expect(() => new SemanticTokensBuilder().push(new Range(0, 0, 0, 4), 'fn')).toThrow('Legend');
    });
  });
});
