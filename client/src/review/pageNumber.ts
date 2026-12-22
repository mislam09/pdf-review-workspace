/**
 * Reads what was typed into the page field. A number outside the document becomes the
 * nearest page; text that is not a number gives null, and the field returns to the current page.
 */
export function parsePageNumber(text: string, pageCount: number): number | null {
  const trimmed = text.trim();
  if (!/^[-+]?\d+([.,]\d*)?$/.test(trimmed)) return null;
  return Math.min(Math.max(Number.parseInt(trimmed, 10), 1), pageCount);
}
