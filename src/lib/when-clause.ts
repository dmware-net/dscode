import type { CommandContext } from './command-context';

type Token =
  | { type: 'identifier'; value: string }
  | { type: 'string'; value: string }
  | { type: 'boolean'; value: boolean }
  | { type: 'not' }
  | { type: 'and' }
  | { type: 'or' }
  | { type: 'eq' }
  | { type: 'neq' }
  | { type: 'match' }
  | { type: 'regex'; source: string; flags: string }
  | { type: 'in' }
  | { type: 'notIn' }
  | { type: 'compare'; operator: '<' | '<=' | '>' | '>=' }
  | { type: 'lparen' }
  | { type: 'rparen' };

const reportedExpressions = new Set<string>();

export function evaluateWhenClause(
  expression: string | undefined,
  context: CommandContext,
): boolean {
  if (!expression?.trim()) {
    return true;
  }

  try {
    const parser = new WhenClauseParser(tokenize(expression), context);
    return parser.parse();
  } catch (error) {
    if (!reportedExpressions.has(expression)) {
      reportedExpressions.add(expression);
      console.warn('[WhenClause] Unsupported when-clause, evaluating to false:', expression, error);
    }
    return false;
  }
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < input.length) {
    const char = input[index];

    if (/\s/.test(char)) {
      index += 1;
      continue;
    }

    if (char === '(') {
      tokens.push({ type: 'lparen' });
      index += 1;
      continue;
    }

    if (char === ')') {
      tokens.push({ type: 'rparen' });
      index += 1;
      continue;
    }

    if (char === '!' && input[index + 1] === '=') {
      tokens.push({ type: 'neq' });
      index += 2;
      continue;
    }

    if (char === '!') {
      tokens.push({ type: 'not' });
      index += 1;
      continue;
    }

    if (char === '&' && input[index + 1] === '&') {
      tokens.push({ type: 'and' });
      index += 2;
      continue;
    }

    if (char === '|' && input[index + 1] === '|') {
      tokens.push({ type: 'or' });
      index += 2;
      continue;
    }

    if (char === '=' && input[index + 1] === '=') {
      tokens.push({ type: 'eq' });
      index += 2;
      continue;
    }

    if (char === '=' && input[index + 1] === '~') {
      tokens.push({ type: 'match' });
      index += 2;
      continue;
    }

    if (char === '<' || char === '>') {
      const orEqual = input[index + 1] === '=';
      tokens.push({ type: 'compare', operator: orEqual ? `${char}=` as '<=' | '>=' : char });
      index += orEqual ? 2 : 1;
      continue;
    }

    if (char === '/') {
      index += 1;
      let source = '';

      while (index < input.length && input[index] !== '/') {
        if (input[index] === '\\' && index + 1 < input.length) {
          source += input[index];
          index += 1;
        }
        source += input[index];
        index += 1;
      }

      if (input[index] !== '/') {
        throw new Error(`Unterminated regex near "${input.slice(index)}"`);
      }
      index += 1;

      let flags = '';
      while (index < input.length && /[a-z]/.test(input[index])) {
        flags += input[index];
        index += 1;
      }

      tokens.push({ type: 'regex', source, flags });
      continue;
    }

    if (char === '\'' || char === '"') {
      const quote = char;
      index += 1;
      let value = '';

      while (index < input.length && input[index] !== quote) {
        value += input[index];
        index += 1;
      }

      if (input[index] === quote) {
        index += 1;
      }

      tokens.push({ type: 'string', value });
      continue;
    }

    let value = '';
    while (index < input.length && /[A-Za-z0-9._:$-]/.test(input[index])) {
      value += input[index];
      index += 1;
    }

    if (!value) {
      throw new Error(`Unexpected token near "${input.slice(index)}"`);
    }

    const notInMatch = value === 'not' ? /^\s+in(?![A-Za-z0-9._:$-])/.exec(input.slice(index)) : null;

    if (value === 'true' || value === 'false') {
      tokens.push({ type: 'boolean', value: value === 'true' });
    } else if (value === 'in') {
      tokens.push({ type: 'in' });
    } else if (notInMatch) {
      index += notInMatch[0].length;
      tokens.push({ type: 'notIn' });
    } else {
      tokens.push({ type: 'identifier', value });
    }
  }

  return tokens;
}

class WhenClauseParser {
  private index = 0;

  constructor(
    private readonly tokens: Token[],
    private readonly context: CommandContext,
  ) {}

  parse(): boolean {
    const value = this.parseOr();
    if (this.peek()) {
      throw new Error(`Unexpected trailing token: ${JSON.stringify(this.peek())}`);
    }
    return value;
  }

  private parseOr(): boolean {
    let value = this.parseAnd();

    while (this.match('or')) {
      const right = this.parseAnd();
      value = value || right;
    }

    return value;
  }

  private parseAnd(): boolean {
    let value = this.parseUnary();

    while (this.match('and')) {
      const right = this.parseUnary();
      value = value && right;
    }

    return value;
  }

  private parseUnary(): boolean {
    if (this.match('not')) {
      return !this.parseUnary();
    }

    return this.parsePrimary();
  }

  private parsePrimary(): boolean {
    if (this.match('lparen')) {
      const value = this.parseOr();
      this.consume('rparen');
      return value;
    }

    const token = this.advance();
    if (!token) {
      throw new Error('Unexpected end of when-clause');
    }

    if (token.type === 'boolean') {
      return token.value;
    }

    if (token.type === 'identifier' || token.type === 'string') {
      const leftValue = this.resolveValue(token);
      const operator = this.peek();

      if (operator?.type === 'eq' || operator?.type === 'neq') {
        this.advance();
        const rightToken = this.advance();
        if (!rightToken) {
          throw new Error('Missing comparison value');
        }

        const rightValue = this.resolveComparisonValue(rightToken);
        return operator.type === 'eq'
          ? leftValue === rightValue
          : leftValue !== rightValue;
      }

      if (operator?.type === 'match') {
        this.advance();
        const pattern = this.advance();
        if (pattern?.type !== 'regex') {
          throw new Error('Expected regex literal after =~');
        }
        return new RegExp(pattern.source, pattern.flags).test(String(leftValue ?? ''));
      }

      if (operator?.type === 'in' || operator?.type === 'notIn') {
        this.advance();
        const rightToken = this.advance();
        if (!rightToken) {
          throw new Error('Missing right-hand side of in');
        }

        const found = containsValue(this.resolveValue(rightToken), leftValue);
        return operator.type === 'in' ? found : !found;
      }

      if (operator?.type === 'compare') {
        this.advance();
        const rightToken = this.advance();
        if (!rightToken) {
          throw new Error('Missing comparison value');
        }

        const left = toNumber(leftValue);
        const right = toNumber(this.resolveComparisonValue(rightToken));
        if (Number.isNaN(left) || Number.isNaN(right)) {
          return false;
        }

        switch (operator.operator) {
          case '<':
            return left < right;
          case '<=':
            return left <= right;
          case '>':
            return left > right;
          case '>=':
            return left >= right;
        }
      }

      return toBoolean(leftValue);
    }

    throw new Error(`Unexpected token type: ${token.type}`);
  }

  private resolveValue(token: Token): unknown {
    if (token.type === 'string') {
      return token.value;
    }

    if (token.type === 'boolean') {
      return token.value;
    }

    if (token.type !== 'identifier') {
      return undefined;
    }

    switch (token.value) {
      case 'activeEditor':
        return this.context.activeEditor;
      case 'editorFocus':
        return this.context.editorFocus;
      case 'editorTextFocus':
        return this.context.editorTextFocus;
      case 'editorHasSelection':
        return this.context.editorHasSelection;
      case 'explorerViewletFocus':
        return this.context.explorerViewletFocus;
      case 'searchViewletFocus':
        return this.context.searchViewletFocus;
      case 'scmViewletFocus':
        return this.context.scmViewletFocus;
      case 'sideBarFocus':
        return this.context.sideBarFocus;
      case 'resourceExtname':
        return this.context.resourceExtname;
      case 'activeEditorLangId':
      case 'editorLangId':
      case 'resourceLangId':
        return this.context.activeEditorLangId;
      default:
        return this.context.custom?.[token.value] as string | boolean | undefined;
    }
  }

  private resolveComparisonValue(token: Token): unknown {
    const value = this.resolveValue(token);

    if (value !== undefined || token.type !== 'identifier') {
      return value;
    }

    // VS Code-style when clauses often use bare literals like `.rs`.
    return token.value;
  }

  private match(type: Token['type']): boolean {
    if (this.peek()?.type === type) {
      this.index += 1;
      return true;
    }

    return false;
  }

  private consume(type: Token['type']) {
    if (!this.match(type)) {
      throw new Error(`Expected token ${type}`);
    }
  }

  private peek() {
    return this.tokens[this.index];
  }

  private advance() {
    const token = this.tokens[this.index];
    this.index += 1;
    return token;
  }
}

function toBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') {
    return value;
  }

  return Boolean(value);
}

function toNumber(value: unknown): number {
  if (typeof value === 'number') {
    return value;
  }

  if (typeof value === 'string' && value.trim() !== '') {
    return Number(value);
  }

  return Number.NaN;
}

function containsValue(container: unknown, value: unknown): boolean {
  if (Array.isArray(container)) {
    return container.includes(value);
  }

  if (container && typeof container === 'object' && typeof value === 'string') {
    return Object.prototype.hasOwnProperty.call(container, value);
  }

  return false;
}
