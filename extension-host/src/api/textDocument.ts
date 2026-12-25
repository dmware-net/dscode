/**
 * TextDocument API
 *
 * Represents a text document, such as a source file
 */

import { ExtensionHostBridge } from '../bridge';
import { Uri } from './uri';
import { fileURLToPath } from 'url';

export class Position {
  constructor(
    public readonly line: number,
    public readonly character: number
  ) {
    if (line < 0) {
      throw new Error('Illegal argument: line must be non-negative');
    }
    if (character < 0) {
      throw new Error('Illegal argument: character must be non-negative');
    }
  }

  isEqual(other: Position): boolean {
    return this.line === other.line && this.character === other.character;
  }

  isBefore(other: Position): boolean {
    return this.line < other.line || (this.line === other.line && this.character < other.character);
  }

  isAfter(other: Position): boolean {
    return this.line > other.line || (this.line === other.line && this.character > other.character);
  }

  isBeforeOrEqual(other: Position): boolean {
    return this.isBefore(other) || this.isEqual(other);
  }

  isAfterOrEqual(other: Position): boolean {
    return this.isAfter(other) || this.isEqual(other);
  }

  compareTo(other: Position): number {
    if (this.line < other.line) return -1;
    if (this.line > other.line) return 1;
    if (this.character < other.character) return -1;
    if (this.character > other.character) return 1;
    return 0;
  }

  translate(lineDelta: number, characterDelta?: number): Position;
  translate(change: { lineDelta?: number; characterDelta?: number }): Position;
  translate(lineDeltaOrChange: number | { lineDelta?: number; characterDelta?: number }, characterDelta?: number): Position {
    if (typeof lineDeltaOrChange === 'number') {
      const lineDelta = lineDeltaOrChange;
      const charDelta = characterDelta || 0;
      return new Position(this.line + lineDelta, this.character + charDelta);
    } else {
      const lineDelta = lineDeltaOrChange.lineDelta || 0;
      const charDelta = lineDeltaOrChange.characterDelta || 0;
      return new Position(this.line + lineDelta, this.character + charDelta);
    }
  }

  with(line?: number, character?: number): Position;
  with(change: { line?: number; character?: number }): Position;
  with(lineOrChange?: number | { line?: number; character?: number }, character?: number): Position {
    if (typeof lineOrChange === 'number') {
      return new Position(
        lineOrChange !== undefined ? lineOrChange : this.line,
        character !== undefined ? character : this.character
      );
    } else if (lineOrChange) {
      return new Position(
        lineOrChange.line !== undefined ? lineOrChange.line : this.line,
        lineOrChange.character !== undefined ? lineOrChange.character : this.character
      );
    }
    return this;
  }
}

export class Range {
  public readonly start: Position;
  public readonly end: Position;

  constructor(start: Position, end: Position);
  constructor(startLine: number, startCharacter: number, endLine: number, endCharacter: number);
  constructor(
    startOrStartLine: Position | number,
    endOrStartCharacter: Position | number,
    endLine?: number,
    endCharacter?: number
  ) {
    let start: Position;
    let end: Position;
    if (startOrStartLine instanceof Position && endOrStartCharacter instanceof Position) {
      start = startOrStartLine;
      end = endOrStartCharacter;
    } else if (typeof startOrStartLine === 'number' && typeof endOrStartCharacter === 'number') {
      start = new Position(startOrStartLine, endOrStartCharacter);
      end = new Position(endLine!, endCharacter!);
    } else {
      throw new Error('Invalid Range constructor arguments');
    }
    if (start.isAfter(end)) {
      [start, end] = [end, start];
    }
    this.start = start;
    this.end = end;
  }

  get isEmpty(): boolean {
    return this.start.isEqual(this.end);
  }

  get isSingleLine(): boolean {
    return this.start.line === this.end.line;
  }

  contains(positionOrRange: Position | Range): boolean {
    if (positionOrRange instanceof Position) {
      return positionOrRange.isAfterOrEqual(this.start) && positionOrRange.isBeforeOrEqual(this.end);
    } else {
      return this.contains(positionOrRange.start) && this.contains(positionOrRange.end);
    }
  }

  isEqual(other: Range): boolean {
    return this.start.isEqual(other.start) && this.end.isEqual(other.end);
  }

  intersection(other: Range): Range | undefined {
    const start = this.start.isAfter(other.start) ? this.start : other.start;
    const end = this.end.isBefore(other.end) ? this.end : other.end;
    if (start.isAfter(end)) {
      return undefined;
    }
    return new Range(start, end);
  }

  union(other: Range): Range {
    const start = this.start.isBefore(other.start) ? this.start : other.start;
    const end = this.end.isAfter(other.end) ? this.end : other.end;
    return new Range(start, end);
  }

  with(start?: Position, end?: Position): Range;
  with(change: { start?: Position; end?: Position }): Range;
  with(startOrChange?: Position | { start?: Position; end?: Position }, end?: Position): Range {
    if (startOrChange instanceof Position) {
      return new Range(startOrChange, end || this.end);
    } else if (startOrChange) {
      return new Range(
        startOrChange.start || this.start,
        startOrChange.end || this.end
      );
    }
    return this;
  }
}

export interface TextLine {
  lineNumber: number;
  text: string;
  range: Range;
  rangeIncludingLineBreak: Range;
  firstNonWhitespaceCharacterIndex: number;
  isEmptyOrWhitespace: boolean;
}

export class TextDocument {
  private bridge: ExtensionHostBridge;
  private offsets?: number[];

  constructor(
    bridge: ExtensionHostBridge,
    public readonly uri: { path: string; fsPath: string; scheme: string },
    public readonly fileName: string,
    public readonly languageId: string,
    public version: number,
    private _text: string,
    public isDirty: boolean = false,
    public isClosed: boolean = false,
    public readonly eol: number = 1 // 1 = LF, 2 = CRLF
  ) {
    this.bridge = bridge;
  }

  get lineCount(): number {
    return this.lineStarts.length;
  }

  private get lineStarts(): number[] {
    if (!this.offsets) {
      this.offsets = [0];
      for (let i = this._text.indexOf('\n'); i !== -1; i = this._text.indexOf('\n', i + 1)) {
        this.offsets.push(i + 1);
      }
    }
    return this.offsets;
  }

  private lineEnd(line: number) {
    const next = this.lineStarts[line + 1];
    if (next === undefined) return this._text.length;
    return this._text[next - 2] === '\r' ? next - 2 : next - 1;
  }

  lineAt(lineOrPosition: number | Position): TextLine {
    const lineNumber = typeof lineOrPosition === 'number'
      ? lineOrPosition
      : lineOrPosition.line;

    if (lineNumber < 0 || lineNumber >= this.lineCount) {
      throw new Error(`Line number ${lineNumber} is out of range`);
    }

    const text = this._text.slice(this.lineStarts[lineNumber], this.lineEnd(lineNumber));
    const trimmedText = text.trimStart();
    const firstNonWhitespaceCharacterIndex = text.length - trimmedText.length;
    const isEmptyOrWhitespace = trimmedText.length === 0;

    return {
      lineNumber,
      text,
      range: new Range(
        new Position(lineNumber, 0),
        new Position(lineNumber, text.length)
      ),
      rangeIncludingLineBreak: new Range(
        new Position(lineNumber, 0),
        lineNumber + 1 < this.lineCount ? new Position(lineNumber + 1, 0) : new Position(lineNumber, text.length)
      ),
      firstNonWhitespaceCharacterIndex,
      isEmptyOrWhitespace
    };
  }

  offsetAt(position: Position): number {
    const valid = this.validatePosition(position);
    return this.lineStarts[valid.line] + valid.character;
  }

  positionAt(offset: number): Position {
    let low = 0;
    let high = this.lineCount;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (this.lineStarts[mid] <= offset) low = mid;
      else high = mid;
    }
    return this.validatePosition(new Position(low, offset - this.lineStarts[low]));
  }

  getText(range?: Range): string {
    if (!range) {
      return this._text;
    }

    const startOffset = this.offsetAt(range.start);
    const endOffset = this.offsetAt(range.end);
    return this._text.substring(startOffset, endOffset);
  }

  getWordRangeAtPosition(position: Position, regex?: RegExp): Range | undefined {
    const line = this.lineAt(position);
    const text = line.text;

    // Default word regex if not provided
    const wordRegex = regex ? new RegExp(regex.source, regex.global ? regex.flags : regex.flags + 'g') : /\w+/g;
    let match: RegExpExecArray | null;

    while ((match = wordRegex.exec(text)) !== null) {
      if (!match[0].length) return undefined;
      const startChar = match.index;
      const endChar = match.index + match[0].length;

      if (startChar <= position.character && position.character <= endChar) {
        return new Range(
          new Position(position.line, startChar),
          new Position(position.line, endChar)
        );
      }
    }

    return undefined;
  }

  validateRange(range: Range): Range {
    return new Range(this.validatePosition(range.start), this.validatePosition(range.end));
  }

  validatePosition(position: Position): Position {
    if (position.line < 0) return new Position(0, 0);
    const line = Math.min(position.line, this.lineCount - 1);
    const length = this.lineEnd(line) - this.lineStarts[line];
    const character = position.line > line ? length : Math.max(0, Math.min(position.character, length));

    return new Position(line, character);
  }

  async save(): Promise<boolean> {
    if (this.isClosed) return false;
    const version = this.version;
    try {
      await this.bridge.request('saveDocument', {
        uri: this.uri.fsPath,
        content: this.getText(),
      });
      if (this.version === version) this.isDirty = false;
      return true;
    } catch (error) {
      console.error('[TextDocument] Save failed:', error);
      return false;
    }
  }

  updateContent(text: string, version?: number): void {
    this.offsets = undefined;
    this._text = text;
    if (typeof version === 'number') {
      this.version = version;
    } else {
      this.version += 1;
    }
  }
}

/**
 * TextDocumentAPI manages text documents
 */
export class TextDocumentAPI {
  private documents = new Map<string, TextDocument>();

  constructor(private bridge: ExtensionHostBridge) {}

  private key(uri: string) {
    const path = uri.startsWith('file://') ? fileURLToPath(uri) : uri;
    return process.platform === 'win32' ? path.replace(/\\/g, '/').toLowerCase() : path;
  }

  register(path: string, text: string, language: string, version: number, dirty: boolean) {
    const previous = this.getDocument(path);
    if (previous) {
      previous.updateContent(text, version);
      previous.isDirty = dirty;
      return previous;
    }
    const doc = new TextDocument(this.bridge, Uri.file(path), path, language, version, text, dirty, false, text.includes('\r\n') ? 2 : 1);
    this.documents.set(this.key(path), doc);
    return doc;
  }

  async openTextDocument(uriOrPath: string | { path: string }): Promise<TextDocument> {
    const path = typeof uriOrPath === 'string' ? uriOrPath : uriOrPath.path;

    // Check if already open
    const existing = this.getDocument(path);
    if (existing) return existing;

    // Request document from main process
    const docData = await this.bridge.request('openTextDocument', { path }) as {
      uri?: string;
      languageId?: string;
      version?: number;
      text?: string;
      isDirty?: boolean;
      eol?: number;
    };

    return this.getDocument(path) ?? this.register(path, docData.text ?? '', docData.languageId ?? 'plaintext', docData.version ?? 1, !!docData.isDirty);
  }

  getDocument(uri: string): TextDocument | undefined {
    return this.documents.get(this.key(uri));
  }

  getAllDocuments(): TextDocument[] {
    return Array.from(this.documents.values());
  }

  closeDocument(uri: string): void {
    const document = this.getDocument(uri);
    if (document) document.isClosed = true;
    this.documents.delete(this.key(uri));
  }
}
