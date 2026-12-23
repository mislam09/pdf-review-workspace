import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { inflateIntactPart, scanContent } from '../../src/export/pageContent';

const bytes = (content: string) => Uint8Array.from(content, (character) => character.charCodeAt(0));
const scan = (content: string) => {
  const { closing, surplus, end } = scanContent(bytes(content));
  return { closing: closing.trim(), surplus, isCut: end < content.length };
};
const BALANCED = { closing: '', surplus: [], isCut: false };

describe('scanContent', () => {
  it.each([
    ['nothing', '', ''],
    ['balanced content', 'q 1 0 0 1 5 5 cm Q q Q', ''],
    ['a save that is never restored', 'q 2 0 0 2 0 0 cm', 'Q'],
    ['nested saves', 'q q Q q', 'Q Q'],
    ['a hidden layer inside a text object', 'q BT /OC /Layer BDC (text) Tj', 'EMC ET Q'],
    ['marked content that a restore passes over', 'q /Artifact BMC Q', 'EMC'],
    ['a compatibility section', 'BX q Q', 'EX'],
    ['a path that is never painted', '10 10 m 90 90 l', 'n'],
    ['a clipping path that never takes effect', '10 10 80 80 re W', 'n'],
    ['a string', 'q BT (never (closed) Tj', ') ET Q'],
    ['a hexadecimal string', 'BT <4142', '> ET'],
    ['an array with a string in it', 'BT [(a) 20 (b', ') ] ET'],
    ['a dictionary', 'q /Span << /ActualText (a) /Nested << /A [1', '] >> >> Q'],
  ])('closes %s', (_, content, closing) => {
    expect(scan(content)).toEqual({ closing, surplus: [], isCut: false });
  });

  it('leaves out an inline image that is cut off', () => {
    const content = 'q 9 0 0 9 0 0 cm BI /W 4 /H 4 /BPC 8 /CS /G ID \u0000\u0080';
    expect(scanContent(bytes(content))).toEqual({ closing: '\nQ\n', surplus: [], end: content.indexOf('BI') });
  });

  it('starts a new line, which ends a comment and an escape at the end of the content', () => {
    expect(scanContent(bytes('q % comment')).closing).toBe('\nQ\n');
    expect(scanContent(bytes('(text\\')).closing).toBe('\n)\n');
  });

  it.each([
    ['restores without a save', 'Q q Q Q 1 w', [0, 6], ''],
    ['restores before a save', 'Q q', [0], 'Q'],
    ['brackets that close nothing', '(a)) Tj > q', [3, 8], 'Q'],
  ])('finds %s', (_, content, surplus, closing) => {
    expect(scan(content)).toEqual({ surplus, closing, isCut: false });
  });

  it.each([
    ['strings', String.raw`(q q \( q (nested q) q) Tj`],
    ['strings with an escaped backslash', String.raw`(q\\) Tj`],
    ['hexadecimal strings', '<71 71> Tj'],
    ['comments', '% q q\n1 w'],
    ['names', '/q gs /Q1 Do'],
    ['longer operators and tags', '/Tag <</Q /q /B <FEFF>>> BDC EMC'],
    ['inline images', 'BI /W 2 /H 2 /BPC 8 /CS /G ID q q EI\u0080 q Q q\nEI\n1 w'],
    ['inline images whose data ends right before EI', 'BI /W 1 /H 1 ID \u0000\u0001EI\nBI /W 1 /H 1 ID \u0000qEI 1 w'],
    ['inline images encoded as text', 'BI /W 9 /H 9 /F [/A85 /LZW] ID q(q(EI\nmore text q ~>\nEI\n1 w'],
  ])('ignores letters inside %s', (_, content) => {
    expect(scan(content)).toEqual(BALANCED);
  });

  it('keeps reading after an inline image and next to delimiters', () => {
    expect(scan('BI /W 1 /H 1 ID \u0000\u0001\nEI q[1 2]0 d(x)Tj q')).toEqual({ closing: 'Q Q', surplus: [], isCut: false });
  });
});

describe('inflateIntactPart', () => {
  // Numbers that repeat too little to end up in a few large back references.
  const content = Array.from({ length: 4000 }, (_, index) => `${(index * 7919) % 10007} w`).join('\n');
  const compressed = new Uint8Array(deflateSync(content));
  const inflate = (data: Uint8Array) => String.fromCharCode(...inflateIntactPart(data).subarray(0, 50_000));

  it('returns everything of a complete stream', () => {
    expect(inflate(compressed)).toBe(content);
    expect(inflate(compressed.subarray(0, -4))).toBe(content);
  });

  it('returns what comes before the end of a stream that is cut off', () => {
    const part = inflate(compressed.subarray(0, compressed.length / 2));
    expect(content.startsWith(part)).toBe(true);
    expect(part.length).toBeGreaterThan(content.length * 0.4);
  });

  it('returns what comes before damage in the middle of a stream', () => {
    const damaged = compressed.slice();
    damaged.fill(0xff, damaged.length / 2, damaged.length / 2 + 40);
    const part = inflate(damaged);
    expect(part.slice(0, content.length * 0.4)).toBe(content.slice(0, content.length * 0.4));
    expect(part.length).toBeLessThan(content.length);
  });

  it('returns nothing for data that is not compressed', () => {
    expect(inflateIntactPart(bytes('q 1 0 0 1 0 0 cm'))).toHaveLength(0);
    expect(inflateIntactPart(new Uint8Array())).toHaveLength(0);
  });
});
