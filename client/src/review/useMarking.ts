import { useState, type RefObject } from 'react';
import type { AnnotationColor, AnnotationShape } from '../domain/model';
import type { PdfPageViewHandle, ReviewTool } from '../pdf/PdfPageView';
import { errorMessage } from '../ui/errorMessage';
import type { ActionMessage } from './PageMessage';
import { useReview } from './reviewContext';

/** The tool in hand, its color, and what happens when it is used on the page. */
export function useMarking(
  page: RefObject<PdfPageViewHandle | null>,
  /** Called with a mark that was just stored, or with null when a note is started instead. */
  onSelect: (markId: string | null) => void,
) {
  const { documentId, commands, drafts } = useReview();
  const [tool, setTool] = useState<ReviewTool>('select');
  /** The tool as long as it has not been used since it was chosen, because only then it needs a hint. */
  const [newTool, setNewTool] = useState<ReviewTool | null>(null);
  const [color, setColor] = useState<AnnotationColor>('yellow');
  const [message, setMessage] = useState<ActionMessage | null>(null);

  const changeTool = (next: ReviewTool) => {
    setMessage(null);
    setTool(next);
    setNewTool(next);
  };

  const changeColor = (next: AnnotationColor) => {
    setColor(next);
    drafts.changeNoteColor(next);
  };

  /** Stores a highlight or an area at once. A note is stored after its text has been written. */
  const createMark = async (shape: AnnotationShape, quote: string | null, pageIndex: number) => {
    if (shape.kind === 'note') {
      onSelect(null);
      drafts.placeNote({ pageIndex, point: shape.geometry.point, color });
      return;
    }
    try {
      const markId = await commands.createMark(documentId, { ...shape, quote, pageIndex, color, body: '' });
      setNewTool(null);
      onSelect(markId);
      setMessage({ kind: 'saved', markId });
    } catch (error) {
      setMessage({ kind: 'error', text: errorMessage(error) });
    }
  };

  const highlightSelection = () => {
    if (page.current?.createHighlightFromSelection()) return;
    setMessage({ kind: 'hint', text: 'Select text on the page first, then choose Highlight selection.' });
  };

  return { tool, newTool, color, message, setMessage, changeTool, changeColor, createMark, highlightSelection };
}
