/** Common file systems allow 255 bytes per name; this leaves room for " (1)" and the like. */
const MAX_NAME_BYTES = 240;

/** Not allowed in names on Windows, or path separators elsewhere. */
const RESERVED_CHARACTERS = /[\\/:*?"<>|]/g;
/** Control characters, and invisible ones that can reorder a name to disguise its extension. */
const HIDDEN_CHARACTERS = /[\p{Cc}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/gu;
/** Names Windows reserves for devices, whatever extension follows. */
const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?=\.|\s*$)/i;

const byteLength = (text: string) => new TextEncoder().encode(text).length;

function truncate(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) return text;
  let result = '';
  let size = 0;
  // Whole visible characters only, so that an emoji or accented letter is never cut in two.
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    size += byteLength(segment);
    if (size > maxBytes) break;
    result += segment;
  }
  return result;
}

/**
 * Turns a document title into a file name that is valid on Windows, macOS and Linux.
 * `suffix` is added as given and carries the extension, for example " - reviewed.pdf".
 */
export function safeFileName(title: string, suffix: string): string {
  const cleaned = title
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .replace(HIDDEN_CHARACTERS, '')
    .replace(RESERVED_CHARACTERS, '-')
    .trim()
    .replace(/\.pdf$/i, '');
  const name = truncate(cleaned, MAX_NAME_BYTES - byteLength(suffix))
    // A leading dot hides the file, and Windows drops trailing dots and spaces.
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (name === '') return `Document${suffix}`;
  return `${DEVICE_NAME.test(name) ? `_${name}` : name}${suffix}`;
}
