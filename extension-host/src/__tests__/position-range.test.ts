/**
 * Tests for Position and Range ordering and validation
 */

import { Position, Range } from '../api/textDocument';

describe('Range and Position', () => {
  it('orders reversed range endpoints and rejects negative positions', () => {
    const fromNumbers = new Range(5, 0, 1, 0);
    expect(fromNumbers.start.line).toBe(1);

    const fromPositions = new Range(new Position(2, 3), new Position(2, 1));
    expect(fromPositions.start.character).toBe(1);
    expect(fromPositions.contains(new Position(2, 2))).toBe(true);

    expect(() => new Position(-1, 0)).toThrow('Illegal argument: line must be non-negative');
    expect(() => new Position(0, -1)).toThrow('Illegal argument: character must be non-negative');
    expect(() => new Position(0, 0).translate(-1)).toThrow('Illegal argument: line must be non-negative');
  });
});
