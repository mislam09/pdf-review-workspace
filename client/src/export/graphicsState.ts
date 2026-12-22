/**
 * Finds out whether a page's content leaves its graphics state stack unbalanced.
 *
 * A page may scale or move its coordinate system and never restore it. Anything appended
 * afterwards would then be drawn in the wrong place. Enclosing the content in one q/Q pair
 * is not enough when the content itself has a surplus of either operator, so the operators
 * have to be counted.
 */

export interface StateImbalance {
  /** How many saves must precede the content so that each of its restores has a partner. */
  readonly missingSaves: number;
  /** How many restores must follow the content to return to the state before it. */
  readonly missingRestores: number;
}

const code = (character: string) => character.charCodeAt(0);
const isWhitespace = (byte: number) =>
  byte === 0 || byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32;
const DELIMITERS = new Set([...'()<>[]{}/%'].map(code));

function skipString(content: Uint8Array, start: number): number {
  let depth = 0;
  for (let index = start; index < content.length; index++) {
    const byte = content[index];
    if (byte === code('\\')) index++;
    else if (byte === code('(')) depth++;
    else if (byte === code(')') && --depth === 0) return index + 1;
  }
  return content.length;
}

/** Bytes that must look like text after an EI for it to be the operator and not image data. */
const INLINE_IMAGE_LOOKAHEAD = 10;

/** Skips the raw data of an inline image, which may contain any byte sequence. */
function skipInlineImage(content: Uint8Array, start: number): number {
  for (let index = start + 1; index < content.length - 1; index++) {
    if (content[index] !== code('E') || content[index + 1] !== code('I')) continue;
    if (!isWhitespace(content[index - 1] as number)) continue;
    const following = content.subarray(index + 2, index + 2 + INLINE_IMAGE_LOOKAHEAD);
    const endsToken = following.length === 0 || isWhitespace(following[0] as number);
    if (endsToken && following.every((byte) => isWhitespace(byte) || (byte > 32 && byte < 127))) return index + 2;
  }
  return content.length;
}

export function findStateImbalance(content: Uint8Array): StateImbalance {
  let depth = 0;
  let missingSaves = 0;
  let index = 0;
  while (index < content.length) {
    const byte = content[index] as number;
    if (byte === code('(')) {
      index = skipString(content, index);
    } else if (byte === code('%')) {
      while (index < content.length && content[index] !== 10 && content[index] !== 13) index++;
    } else if (byte === code('<') && content[index + 1] !== code('<')) {
      const end = content.indexOf(code('>'), index);
      index = end === -1 ? content.length : end + 1;
    } else if (isWhitespace(byte) || (DELIMITERS.has(byte) && byte !== code('/'))) {
      index++;
    } else {
      // A name such as /q is read together with its slash and so never mistaken for an operator.
      const start = index++;
      while (index < content.length && !isWhitespace(content[index] as number) && !DELIMITERS.has(content[index] as number)) {
        index++;
      }
      const length = index - start;
      if (length === 1 && byte === code('q')) depth++;
      else if (length === 1 && byte === code('Q')) missingSaves = Math.max(missingSaves, -(--depth));
      else if (length === 2 && byte === code('I') && content[start + 1] === code('D')) index = skipInlineImage(content, index);
    }
  }
  return { missingSaves, missingRestores: depth + missingSaves };
}
