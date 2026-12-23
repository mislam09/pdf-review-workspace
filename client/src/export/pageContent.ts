import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream, type PDFContext, type PDFRef } from 'pdf-lib';
import { Inflate } from 'fflate';

/**
 * Prepares the content of a page so that something can be drawn after it.
 *
 * A page may scale or move its coordinate system and never restore it, begin a hidden layer
 * and never end it, or stop in the middle of a string because the file was damaged. Readers
 * forgive all of that at the end of a page. Anything appended would be drawn in the wrong
 * place, hidden with the layer or swallowed by the string.
 */

export interface ContentScan {
  /** What has to follow so that nothing in the content is left open. */
  readonly closing: string;
  /**
   * Positions of a Q without a partner and of brackets that close nothing. Readers skip a
   * surplus Q, but would obey it as soon as the content is enclosed in a q of ours, and PDF.js
   * stops reading at such a bracket.
   */
  readonly surplus: readonly number[];
  /**
   * Where the content ends to all intents: before an inline image that is cut off, or else at
   * its last byte. Some readers would take what follows for the missing part of the image.
   */
  readonly end: number;
}

const code = (character: string) => character.charCodeAt(0);
const SPACE = 0x20;
const LINE_FEED = 0x0a;
const isWhitespace = (byte: number) =>
  byte === 0 || byte === 9 || byte === LINE_FEED || byte === 12 || byte === 13 || byte === SPACE;
const isLetter = (byte: number) => (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122);
const DELIMITERS = new Set([...'()<>[]{}/%'].map(code));

const CLOSED_BY = new Map([['q', 'Q'], ['BT', 'ET'], ['BMC', 'EMC'], ['BDC', 'EMC'], ['BX', 'EX']]);
const CLOSING = new Set(CLOSED_BY.values());
const PATH_STARTS = new Set(['m', 're']);
const PATH_ENDS = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'n']);
const LONGEST_OPERATOR = 3;

/** Skips a string. `depth` is the number of closing brackets it lacks at the end of the content. */
function skipString(content: Uint8Array, start: number): { end: number; depth: number } {
  let depth = 0;
  for (let index = start; index < content.length; index++) {
    const byte = content[index];
    if (byte === code('\\')) index++;
    else if (byte === code('(')) depth++;
    else if (byte === code(')') && --depth === 0) return { end: index + 1, depth };
  }
  return { end: content.length, depth };
}

/** Bytes that must look like text after an EI for it to be the operator and not image data. */
const INLINE_IMAGE_LOOKAHEAD = 10;

/** Skips the raw data of an inline image, which may contain any byte sequence. Null if it has no end. */
function skipInlineImage(content: Uint8Array, start: number, description: string): number | null {
  // Images encoded as text have an end marker of their own, and may contain EI at the end of a line.
  const encoding = /\/F(?:ilter)?\s*\[?\s*\/(A85|ASCII85Decode|AHx|ASCIIHexDecode)\b/.exec(description)?.[1];
  const first = encoding ? content.indexOf(code(encoding.startsWith('A85') || encoding.startsWith('ASCII85') ? '~' : '>'), start) : start;
  if (first === -1) return null;
  for (let index = first + 1; index < content.length - 1; index++) {
    if (content[index] !== code('E') || content[index + 1] !== code('I')) continue;
    const following = content.subarray(index + 2, index + 2 + INLINE_IMAGE_LOOKAHEAD);
    const endsToken = following.length === 0 || isWhitespace(following[0] as number);
    if (endsToken && following.every((byte) => isWhitespace(byte) || (byte > 32 && byte < 127))) return index + 2;
  }
  return null;
}

const textOf = (content: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...content.subarray(start, Math.min(end, start + 1000)));

export function scanContent(content: Uint8Array): ContentScan {
  /** What closes the objects and operators that are open, the innermost last. */
  const openObjects: string[] = [];
  const openOperators: string[] = [];
  const surplus: number[] = [];
  let unfinished = '';
  let hasPath = false;
  let imageStart = 0;
  let contentEnd = content.length;
  let index = 0;

  const readOperator = (operator: string, start: number) => {
    const closedBy = CLOSED_BY.get(operator);
    if (closedBy) openOperators.push(closedBy);
    else if (CLOSING.has(operator)) {
      const opened = openOperators.lastIndexOf(operator);
      if (opened !== -1) openOperators.splice(opened, 1);
      else if (operator === 'Q') surplus.push(start);
    } else if (PATH_STARTS.has(operator)) hasPath = true;
    else if (PATH_ENDS.has(operator)) hasPath = false;
    else if (operator === 'BI') imageStart = start;
    else if (operator === 'ID') {
      const end = skipInlineImage(content, index, textOf(content, imageStart, start));
      if (end === null) contentEnd = imageStart;
      index = end ?? content.length;
    }
  };

  while (index < content.length) {
    const byte = content[index] as number;
    const isDoubled = content[index + 1] === byte;
    if (byte === code('(')) {
      const { end, depth } = skipString(content, index);
      unfinished = ')'.repeat(depth);
      index = end;
    } else if (byte === code('%')) {
      while (index < content.length && content[index] !== LINE_FEED && content[index] !== 13) index++;
    } else if (byte === code('<') && !isDoubled) {
      const end = content.indexOf(code('>'), index);
      if (end === -1) unfinished = '>';
      index = end === -1 ? content.length : end + 1;
    } else if (byte === code('[') || byte === code('<')) {
      openObjects.push(byte === code('[') ? ']' : '>>');
      index += byte === code('[') ? 1 : 2;
    } else if (byte === code(']') || (byte === code('>') && isDoubled)) {
      if (openObjects.at(-1) === (byte === code(']') ? ']' : '>>')) openObjects.pop();
      index += byte === code(']') ? 1 : 2;
    } else if (byte === code(')') || byte === code('>')) {
      surplus.push(index++);
    } else if (isWhitespace(byte) || (DELIMITERS.has(byte) && byte !== code('/'))) {
      index++;
    } else {
      // A name such as /q is read together with its slash and so never mistaken for an operator.
      const start = index++;
      while (index < content.length && !isWhitespace(content[index] as number) && !DELIMITERS.has(content[index] as number)) {
        index++;
      }
      if (isLetter(byte) && index - start <= LONGEST_OPERATOR) readOperator(textOf(content, start, index), start);
    }
  }
  // The line break ends a comment, and a backslash at the very end of a string.
  const parts = [unfinished, ...openObjects.reverse(), hasPath ? 'n' : '', ...openOperators.reverse()];
  return { closing: `\n${parts.filter((part) => part !== '').join(' ')}\n`, surplus, end: contentEnd };
}

const READABLE_FILTERS = new Set(['FlateDecode', 'LZWDecode', 'ASCII85Decode', 'ASCIIHexDecode', 'RunLengthDecode']);

function listOf(dict: PDFDict, key: string) {
  const value = dict.lookup(PDFName.of(key));
  if (value === undefined) return [];
  return value instanceof PDFArray ? value.asArray().map((item) => dict.context.lookup(item)) : [value];
}

function join(parts: readonly Uint8Array[], separator: readonly number[] = []): Uint8Array {
  const joined = new Uint8Array(parts.reduce((size, part) => size + part.length + separator.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    joined.set(separator, offset + part.length);
    offset += part.length + separator.length;
  }
  return joined;
}

const INFLATE_STEP = 1024;

/** Decompresses what comes before the damage in a stream, which is what readers show of it. */
export function inflateIntactPart(data: Uint8Array): Uint8Array {
  const [method = 0, flags = 0] = data;
  if ((method & 0x0f) !== 8 || (method * 256 + flags) % 31 !== 0) return new Uint8Array();
  let parts: Uint8Array[] = [];
  let position = 2;
  const pushAll = (inflate: Inflate, step: number) => {
    for (; position < data.length; position += step) inflate.push(data.subarray(position, position + step));
  };
  const start = () => new Inflate((part) => parts.push(part));
  try {
    pushAll(start(), INFLATE_STEP);
  } catch {
    // A step that fails gives nothing back, so the one with the damage is repeated byte by byte.
    parts = [];
    const inflate = start();
    inflate.push(data.subarray(2, position));
    try {
      pushAll(inflate, 1);
    } catch {
      // Here is the damage. Everything before it has been collected.
    }
  }
  return join(parts);
}

/** Whether the content is compressed in the usual way and in no other. */
function isPlainFlate({ dict }: PDFRawStream): boolean {
  const filters = listOf(dict, 'Filter');
  return filters.length === 1 && filters[0] === PDFName.of('FlateDecode');
}

function decode(stream: PDFRawStream): { bytes: Uint8Array; isDamaged: boolean } {
  try {
    return { bytes: decodePDFRawStream(stream).decode(), isDamaged: false };
  } catch (error) {
    if (!isPlainFlate(stream)) throw error;
    return { bytes: inflateIntactPart(stream.contents), isDamaged: true };
  }
}

/** Whether the export can decode the content. */
export function isReadable(stream: PDFRawStream): boolean {
  const hasPredictor = listOf(stream.dict, 'DecodeParms').some((parameters) => {
    const predictor = parameters instanceof PDFDict ? parameters.lookup(PDFName.of('Predictor')) : undefined;
    return predictor instanceof PDFNumber && predictor.asNumber() > 1;
  });
  if (hasPredictor || !listOf(stream.dict, 'Filter').every((name) => name instanceof PDFName && READABLE_FILTERS.has(name.decodeText()))) {
    return false;
  }
  // Nearly all content is compressed like this, and what is intact of it can always be used.
  if (isPlainFlate(stream)) return true;
  try {
    decode(stream);
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns the streams to use for the page's content and what has to follow them. These are the
 * page's own streams, unless they are damaged or contain something that would take effect only
 * now. Such content is replaced by one new stream, because other pages may use the old ones.
 */
export function settleContent(
  context: PDFContext,
  streams: readonly PDFRef[],
): { readonly streams: readonly PDFRef[]; readonly closing: string } {
  const parts = streams.map((ref) => decode(context.lookup(ref) as PDFRawStream));
  const content = join(parts.map(({ bytes }) => bytes), [LINE_FEED]);
  const { closing, surplus, end } = scanContent(content);
  const isIntact = surplus.length === 0 && end === content.length && !parts.some(({ isDamaged }) => isDamaged);
  if (isIntact) return { streams, closing };
  for (const index of surplus) content[index] = SPACE;
  return { streams: [context.register(context.flateStream(content.subarray(0, end)))], closing };
}
