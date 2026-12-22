import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { timeOrderedIds } from '../../src/storage/ids';

describe('time-ordered IDs', () => {
  const inOrder = (ids: readonly string[]): void => {
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(z.uuidv7().safeParse(id).success, id).toBe(true);
  };

  it('sort in the order they were made, also within one millisecond', () => {
    const newId = timeOrderedIds(() => 1_767_603_600_000);
    inOrder(Array.from({ length: 10_000 }, newId));
  });

  it('stay in order when the clock is set back', () => {
    const times = [5000, 6000, 2000, 2001, 6001, 1];
    inOrder(Array.from({ length: times.length }, timeOrderedIds(() => times.shift()!)));
  });

  it('start with the time', () => {
    expect(timeOrderedIds(() => 0x0190_c0de_0000)()).toMatch(/^0190c0de-0000-7000-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
