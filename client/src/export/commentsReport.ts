import { LIMITS, type AnnotationKind } from '../domain/model';
import { MARK_COLORS } from '../pdf/markLayout';
import { compareByAge, compareMarks, numberMarks } from './numbering';
import type { ExportDocument, ExportMark, ExportNotes, ExportReply } from './types';

const KIND_LABELS: Record<AnnotationKind, string> = { highlight: 'Highlight', area: 'Area', note: 'Note' };
const RULE = '-'.repeat(64);
const INDENT = '    ';
const NOT_SYNCHRONIZED = 'Not synchronized with the server yet';

/** Every character sequence that some text viewer shows as the start of a new line. */
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/g;

/**
 * Sets text apart by indenting each of its lines. Nothing in the text itself is changed or
 * dropped, and because the report's own lines start at the margin, a comment cannot be
 * worded to look like another person's entry.
 */
const indented = (text: string) => INDENT + text.replace(LINE_BREAK, (lineBreak) => lineBreak + INDENT);

/** For values that belong on one line, such as titles and names. */
const singleLine = (text: string) => text.replace(LINE_BREAK, ' ');

const formatTime = (iso: string) => new Date(iso).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');

const counted = (count: number, singular: string, plural = `${singular}s`) =>
  `${count} ${count === 1 ? singular : plural}`;

/** Quotes of the greatest length that end like this were shortened when the mark was made. */
const isShortened = (quote: string) => quote.length >= LIMITS.maxQuoteLength - 1 && quote.endsWith('…');

const quoteLabel = (quote: string) =>
  isShortened(quote) ? `Marked text (only the first ${LIMITS.maxQuoteLength} characters):` : 'Marked text:';

function describeAuthorship(item: ExportMark | ExportReply): string[] {
  return [
    `Author:  ${singleLine(item.authorName)}`,
    `Created: ${formatTime(item.createdAt)}`,
    ...(item.updatedAt === item.createdAt ? [] : [`Updated: ${formatTime(item.updatedAt)}`]),
    ...(item.pending ? [NOT_SYNCHRONIZED] : []),
  ];
}

function describeMark(mark: ExportMark, number: number): string[] {
  const replies = [...mark.replies].sort(compareByAge);
  const status = mark.resolved ? 'Resolved' : 'Open';
  return [
    RULE,
    `${number}. Page ${mark.pageIndex + 1} | ${KIND_LABELS[mark.kind]} | ${MARK_COLORS[mark.color].label} | ${status}`,
    ...describeAuthorship(mark),
    ...(mark.quote ? ['', quoteLabel(mark.quote), indented(mark.quote)] : []),
    '',
    ...(mark.body ? ['Comment:', indented(mark.body)] : ['No comment.']),
    ...replies.flatMap((reply, index) => [
      '',
      `Reply ${index + 1} of ${replies.length}`,
      ...describeAuthorship(reply),
      indented(reply.body),
    ]),
    '',
  ];
}

function describeNotes(marks: readonly ExportMark[], notes: ExportNotes): string[] {
  const pending = marks.flatMap((mark) => [mark, ...mark.replies]).filter((item) => item.pending).length;
  const excluded = notes.excludedDrafts ?? 0;
  const lines = [
    ...(pending > 0
      ? [`${counted(pending, 'mark or reply includes', 'marks or replies include')} changes that are not synchronized with the server yet. Each is labelled below.`]
      : []),
    ...(excluded > 0
      ? [`${counted(excluded, 'draft that needs', 'drafts that need')} attention in the app ${excluded === 1 ? 'is' : 'are'} not included here or in the reviewed copy.`]
      : []),
    ...(notes.signatureDeclared
      ? ['The original declares a digital signature. It does not cover the reviewed copy, which is a changed file.']
      : []),
  ];
  return lines.length > 0 ? ['Please note:', ...lines.map((line) => `* ${line}`), ''] : [];
}

/**
 * Lists every mark with its number in the exported PDF, the full text of all comments and
 * replies, and who wrote them when. Times are UTC so that the report reads the same
 * everywhere.
 */
export function buildCommentsReport({
  document,
  marks,
  exportedAt,
  notes = {},
}: {
  readonly document: ExportDocument;
  readonly marks: readonly ExportMark[];
  readonly exportedAt: Date;
  readonly notes?: ExportNotes;
}): string {
  const numbers = numberMarks(marks);
  const resolved = marks.filter((mark) => mark.resolved).length;
  return [
    'Review comments',
    '',
    `Title:    ${singleLine(document.title)}`,
    `File:     ${singleLine(document.originalName)}`,
    `Exported: ${formatTime(exportedAt.toISOString())}`,
    `Marks:    ${marks.length} (${marks.length - resolved} open, ${resolved} resolved)`,
    '',
    'The numbers match the markers in the reviewed copy of the PDF.',
    '',
    ...describeNotes(marks, notes),
    ...(marks.length === 0 ? ['There are no marks in this document.', ''] : []),
    ...[...marks].sort(compareMarks).flatMap((mark) => describeMark(mark, numbers.get(mark.id) as number)),
  ].join('\n');
}

/**
 * Plain UTF-8 without a byte order mark. Current text editors on Windows and macOS detect
 * UTF-8 on their own, and other tools would treat the mark as part of the first line.
 */
export function encodeReport(report: string): Uint8Array {
  return new TextEncoder().encode(report);
}
