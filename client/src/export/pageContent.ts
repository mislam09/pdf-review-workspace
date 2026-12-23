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
  /** The operators that have to follow so that nothing in the content is left open. */
  readonly closing: string;
  /**
   * Positions of a Q without a partner and of brackets that close nothing. Readers skip a
   * surplus Q, but would obey it as soon as the content is enclosed in a q of ours, and PDF.js
   * stops reading at such a bracket.
   */
  readonly surplus: readonly number[];
  /**
   * Where the content ends to all intents: before a string, an array, a dictionary or an inline
   * image that is never finished, or else at its last byte. Readers take what follows for the
   * missing part, and without that part it draws nothing.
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

/** Skips a string in brackets. Null if it has no end. */
function skipString(content: Uint8Array, start: number): number | null {
  let depth = 0;
  for (let index = start; index < content.length; index++) {
    const byte = content[index];
    if (byte === code('\\')) index++;
    else if (byte === code('(')) depth++;
    else if (byte === code(')') && --depth === 0) return index + 1;
  }
  return null;
}

/** Skips a string of hexadecimal digits. Null if it has no end. */
function skipHexString(content: Uint8Array, start: number): number | null {
  const last = content.indexOf(code('>'), start);
  return last === -1 ? null : last + 1;
}

/** Bytes that must look like text after an EI for it to be the operator and not image data. */
const INLINE_IMAGE_LOOKAHEAD = 10;

/** Skips the raw data of an inline image, which may contain any byte sequence. Null if it has no end. */
function skipInlineImage(content: Uint8Array, start: number, description: string): number | null {
  // Images encoded as text have an end marker of their own, and may contain EI at the end of a line.
  const encoding = /\/F(?:ilter)?\s*\[?\s*\/(A85|ASCII85Decode|AHx|ASCIIHexDecode)\b/.exec(description)?.[1];
  const marker = encoding ? content.indexOf(code(encoding.includes('85') ? '~' : '>'), start) : -1;
  let lastPossible: number | null = null;
  for (let index = Math.max(start, marker); index < content.length - 1; index++) {
    if (content[index] !== code('E') || content[index + 1] !== code('I')) continue;
    const following = content.subarray(index + 2, index + 2 + INLINE_IMAGE_LOOKAHEAD);
    if (following.length > 0 && !isWhitespace(following[0] as number)) continue;
    lastPossible = index + 2;
    if (following.every((byte) => isWhitespace(byte) || (byte > 32 && byte < 127))) return lastPossible;
  }
  // PDF.js settles for this one as well. The content after the image must not be taken for a part of it.
  return lastPossible;
}

const textOf = (content: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...content.subarray(start, Math.min(end, start + 1000)));

export function scanContent(content: Uint8Array): ContentScan {
  /** Arrays and dictionaries that are open, the innermost last. */
  const openObjects: { readonly closedBy: string; readonly start: number }[] = [];
  /** What closes the operators that are open, the innermost last. */
  const openOperators: string[] = [];
  const surplus: number[] = [];
  let hasPath = false;
  let imageStart: number | null = null;
  let unfinishedString: number | null = null;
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
  };

  while (index < content.length) {
    const start = index;
    const byte = content[index] as number;
    const isDoubled = content[index + 1] === byte;
    if (byte === code('(') || (byte === code('<') && !isDoubled)) {
      const end = byte === code('(') ? skipString(content, index) : skipHexString(content, index);
      if (end === null) unfinishedString = start;
      index = end ?? content.length;
    } else if (byte === code('%')) {
      while (index < content.length && content[index] !== LINE_FEED && content[index] !== 13) index++;
    } else if (byte === code('[') || byte === code('<')) {
      openObjects.push({ closedBy: byte === code('[') ? ']' : '>>', start });
      index += byte === code('[') ? 1 : 2;
    } else if (byte === code(']') || (byte === code('>') && isDoubled)) {
      if (openObjects.at(-1)?.closedBy === (byte === code(']') ? ']' : '>>')) openObjects.pop();
      index += byte === code(']') ? 1 : 2;
    } else if (byte === code(')') || byte === code('>')) {
      surplus.push(index++);
    } else if (isWhitespace(byte) || (DELIMITERS.has(byte) && byte !== code('/'))) {
      index++;
    } else {
      // A name such as /q is read together with its slash and so never mistaken for an operator.
      index++;
      while (index < content.length && !isWhitespace(content[index] as number) && !DELIMITERS.has(content[index] as number)) {
        index++;
      }
      // Inside an array or a dictionary readers skip operators instead of obeying them.
      if (!isLetter(byte) || openObjects.length > 0) continue;
      const word = textOf(content, start, index);
      if (imageStart !== null && word.startsWith('ID')) {
        // The data may begin right after these two letters.
        const end = skipInlineImage(content, start + 2, textOf(content, imageStart, start));
        if (end !== null) imageStart = null;
        index = end ?? content.length;
      } else if (word.length <= LONGEST_OPERATOR) {
        // PDF.js reads no further at an operator in the description of an image.
        if (imageStart !== null) index = content.length;
        else readOperator(word, start);
      }
    }
  }
  const unfinished = [unfinishedString, openObjects[0]?.start, imageStart].filter((start) => start != null);
  // The space ends a minus sign without digits, for which PDF.js reads on in the next line, and
  // the line break ends a comment.
  const closing = ` \n${[...(hasPath ? ['n'] : []), ...openOperators.reverse()].join(' ')}\n`;
  return { closing, surplus, end: Math.min(content.length, ...unfinished) };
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
