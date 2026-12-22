/**
 * Stands in for src/pdf/PdfPageView.tsx, which needs a real browser to draw and measure. What
 * a gesture on the page reports is a press on a button here. The gestures themselves have
 * their own tests in tests/pdf and end to end.
 */
import { useImperativeHandle } from 'react';
import type { AnnotationShape, PdfPoint } from '../../../src/domain/model';
import type { PdfPageViewProps } from '../../../src/pdf/PdfPageView';

/** Where the next note is placed. */
export const noteSpot: { point: PdfPoint } = { point: [100, 200] };

const SHAPES = {
  area: { kind: 'area', geometry: { quad: [72, 712, 210, 712, 210, 598, 72, 598] } },
  highlight: { kind: 'highlight', geometry: { quads: [[72, 712, 210, 712, 210, 698, 72, 698]] } },
} as const satisfies Record<string, AnnotationShape>;

const shapeFor = (tool: 'note' | keyof typeof SHAPES): AnnotationShape =>
  tool === 'note' ? { kind: 'note', geometry: { point: noteSpot.point } } : SHAPES[tool];

export const QUOTE = 'the words that were selected';

/** Whether the reader has selected text, for "Highlight selection". */
export const textSelection = { exists: false };

export function PdfPageView({
  pageIndex,
  marks,
  selectedMarkId,
  tool,
  readOnly = false,
  activeMatch,
  onCreate,
  onSelectMark,
  ref,
}: PdfPageViewProps) {
  useImperativeHandle(ref, () => ({
    createHighlightFromSelection() {
      if (textSelection.exists) onCreate(SHAPES.highlight, QUOTE, pageIndex);
      return textSelection.exists;
    },
  }));
  return (
    <div data-testid="pdf-page" data-page-index={pageIndex} data-active-match={activeMatch?.matchIndex}>
      {!readOnly && tool !== 'select' && (
        <button onClick={() => onCreate(shapeFor(tool), tool === 'highlight' ? QUOTE : null, pageIndex)}>Use the tool on the page</button>
      )}
      <button onClick={() => onSelectMark(null)}>Empty part of the page</button>
      {marks
        .filter((mark) => mark.pageIndex === pageIndex)
        .map((mark) => (
          <button key={mark.id} data-mark-id={mark.id} aria-pressed={mark.id === selectedMarkId} onClick={() => onSelectMark(mark.id)}>
            Mark {mark.number}, {mark.color} {mark.kind}
          </button>
        ))}
    </div>
  );
}
