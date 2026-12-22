import { MessageSquareText, Search } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { AnnotationColor, AnnotationShape } from '../domain/model';
import type { PdfHandle } from '../pdf/engine';
import type { PdfPageViewHandle, ReviewTool } from '../pdf/PdfPageView';
import type { ReviewState } from '../storage/profileStore';
import { Button, IconButton } from '../ui/Button';
import { errorMessage } from '../ui/errorMessage';
import { useMediaQuery } from '../ui/useMediaQuery';
import { CommentsSidebar, type ThreadFilter } from './CommentsSidebar';
import { DRAFT_NOTE_ID, numberOfNewMark, withDraftNote } from './draftNote';
import { useNoteDraft } from './drafts';
import { MarkTools } from './MarkTools';
import { PageMessage, type ActionMessage } from './PageMessage';
import { PageNavigation } from './PageNavigation';
import { editingUnavailable } from './permissionText';
import { useReview } from './reviewContext';
import styles from './ReviewScreen.module.css';
import { SearchBox } from './SearchBox';
import { useDocumentSearch } from './useDocumentSearch';
import { usePageZoom } from './usePageZoom';
import { useThreadFocus } from './useThreadFocus';
import { useWorkspaceKeys } from './useWorkspaceKeys';
import { Viewer, type ViewerHandle } from './Viewer';
import { ZoomControls } from './ZoomControls';

/** Below this width the sidebar becomes a drawer and the tools move to the lower edge. */
const NARROW = '(max-width: 899px)';
const SAVED_MESSAGE_MS = 8_000;

interface ReviewScreenProps {
  readonly review: ReviewState;
  readonly pdf: PdfHandle;
  readonly notices: ReactNode;
  /** Whether the comments are shown on a narrow screen. On a wide one they always are. */
  readonly isDrawerOpen: boolean;
  readonly onDrawerChange: (isOpen: boolean) => void;
  /** Rises each time the list of changes that need attention was asked for. */
  readonly attentionRequest: number;
  readonly onExport: () => void;
}

/** The open document: tools, page and comments, and what connects them. */
export function ReviewScreen({
  review,
  pdf,
  notices,
  isDrawerOpen,
  onDrawerChange,
  attentionRequest,
  onExport,
}: ReviewScreenProps) {
  const { document: record, marks } = review;
  const { documentId, commands, drafts } = useReview();
  const isNarrow = useMediaQuery(NARROW);
  const note = useNoteDraft(drafts);

  const [pageIndex, setPageIndex] = useState(0);
  const [tool, setTool] = useState<ReviewTool>('select');
  const [color, setColor] = useState<AnnotationColor>('yellow');
  const [filter, setFilter] = useState<ThreadFilter>('all');
  const [selectedMarkId, setSelectedMarkId] = useState<string | null>(null);
  const [hoveredOnPage, setHoveredOnPage] = useState<string | null>(null);
  const [hoveredInList, setHoveredInList] = useState<string | null>(null);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [message, setMessage] = useState<ActionMessage | null>(null);

  const page = useRef<PdfPageViewHandle>(null);
  const viewer = useRef<ViewerHandle>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const commentsButton = useRef<HTMLButtonElement>(null);
  const commentsHeading = useRef<HTMLHeadingElement>(null);

  const { zoom, viewRef } = usePageZoom(pdf, pageIndex, { kind: isNarrow ? 'fit-width' : 'readable' });
  const search = useDocumentSearch(pdf, pageIndex, setPageIndex);
  const focusThread = useThreadFocus(marks);
  const unavailable = editingUnavailable(record);
  const isCommentsVisible = !isNarrow || isDrawerOpen || note !== null;
  const selected = marks.find((mark) => mark.id === selectedMarkId);

  useEffect(() => {
    if (message?.kind !== 'saved') return;
    const timer = setTimeout(() => setMessage(null), SAVED_MESSAGE_MS);
    return () => clearTimeout(timer);
  }, [message]);

  const showPage = (index: number) => setPageIndex(Math.min(Math.max(index, 0), pdf.pageCount - 1));

  const selectInList = useCallback((markId: string, markPage: number) => {
    setSelectedMarkId(markId);
    setPageIndex(markPage);
  }, []);

  const selectOnPage = (markId: string | null) => {
    if (markId === DRAFT_NOTE_ID) return;
    setSelectedMarkId(markId);
    if (markId === null) return;
    onDrawerChange(true);
    if (marks.find(({ id }) => id === markId)?.resolved) setFilter('all');
    // With the keyboard, choosing a mark leads on to its thread. The pointer needs no such help.
    if (document.activeElement?.closest('[data-mark-id]')) focusThread(markId);
  };

  const createMark = async (shape: AnnotationShape, quote: string | null, markPage: number) => {
    if (shape.kind === 'note') {
      setSelectedMarkId(null);
      drafts.placeNote({ pageIndex: markPage, point: shape.geometry.point, color });
      return;
    }
    try {
      const markId = await commands.createMark(documentId, { ...shape, quote, pageIndex: markPage, color, body: '' });
      setSelectedMarkId(markId);
      setMessage({ kind: 'saved', markId });
    } catch (error) {
      setMessage({ kind: 'error', text: errorMessage(error) });
    }
  };

  const changeTool = (next: ReviewTool) => {
    setMessage(null);
    setTool(next);
  };

  const changeColor = (next: AnnotationColor) => {
    setColor(next);
    drafts.changeNote({ color: next });
  };

  const highlightSelection = () => {
    if (page.current?.createHighlightFromSelection()) return;
    setMessage({ kind: 'hint', text: 'Select text on the page first, then choose Highlight selection.' });
  };

  const openSearch = () => {
    flushSync(() => setIsSearchOpen(true));
    searchInput.current?.focus();
    searchInput.current?.select();
  };

  const leaveSearch = () => {
    search.clear();
    setIsSearchOpen(false);
    viewer.current?.focus();
  };

  const closeDrawer = () => {
    onDrawerChange(false);
    commentsButton.current?.focus();
  };

  useWorkspaceKeys({
    onFind: openSearch,
    onEscape: () => {
      if (note) {
        drafts.discardNote();
        changeTool('select');
      } else if (tool !== 'select') changeTool('select');
      else if (isNarrow && isDrawerOpen) closeDrawer();
      else setSelectedMarkId(null);
    },
  });

  const tools = unavailable ? (
    <p className={styles.unavailable}>{unavailable}</p>
  ) : (
    <MarkTools
      tool={tool}
      color={color}
      compact={isNarrow}
      onToolChange={changeTool}
      onColorChange={changeColor}
      onHighlightSelection={highlightSelection}
      onEnterPage={() => viewer.current?.focus()}
    />
  );
  const searchBox = (
    <SearchBox search={search} inputRef={searchInput} onLeave={leaveSearch} closable={isNarrow} />
  );

  return (
    <>
      <div className={styles.toolbar}>
        {isNarrow && isSearchOpen ? (
          searchBox
        ) : (
          <>
            <PageNavigation pageIndex={pageIndex} pageCount={pdf.pageCount} onChange={showPage} />
            <ZoomControls zoom={zoom} compact={isNarrow} />
            {!isNarrow && tools}
            <span className={styles.space} />
            {isNarrow ? <IconButton icon={Search} label="Search in document" onClick={openSearch} /> : searchBox}
          </>
        )}
      </div>
      {notices}
      <div className={styles.body}>
        <Viewer
          ref={viewer}
          pageRef={page}
          viewRef={viewRef}
          zoom={zoom}
          pdf={pdf}
          marks={withDraftNote(marks, note)}
          selectedMarkId={note ? DRAFT_NOTE_ID : selectedMarkId}
          hoveredMarkId={hoveredInList}
          tool={tool}
          color={color}
          readOnly={unavailable !== null}
          searchMatches={search.matches}
          activeMatch={search.activeMatch}
          onCreate={(shape, quote, markPage) => void createMark(shape, quote, markPage)}
          onSelectMark={selectOnPage}
          onHoverMark={setHoveredOnPage}
          onTurnPage={(step) => showPage(pageIndex + step)}
          message={
            <PageMessage
              message={message}
              savedNumber={message?.kind === 'saved' && message.markId === selected?.id ? selected.number : null}
              onAddComment={
                isCommentsVisible || !selected || selected.body !== ''
                  ? null
                  : () => {
                      setMessage(null);
                      drafts.openComment(selected);
                      onDrawerChange(true);
                    }
              }
              hasNoText={search.status === 'done' && !search.documentHasText}
              tool={unavailable ? 'select' : tool}
              isComposing={note !== null}
              onClose={() => setMessage(null)}
            />
          }
        />
        {isCommentsVisible && (
          <CommentsSidebar
            review={review}
            pageIndex={pageIndex}
            filter={filter}
            onFilterChange={setFilter}
            selectedMarkId={selectedMarkId}
            hoveredMarkId={hoveredOnPage}
            onSelectMark={selectInList}
            onHoverMark={setHoveredInList}
            onGoToPage={showPage}
            noteNumber={note ? numberOfNewMark(marks, note.pageIndex) : 0}
            onNoteSaved={(markId) => {
              setTool('select');
              setSelectedMarkId(markId);
              setMessage({ kind: 'saved', markId });
              if (isNarrow && !isDrawerOpen) viewer.current?.focus();
              else focusThread(markId);
            }}
            onNoteCancelled={() => {
              changeTool('select');
              viewer.current?.focus();
            }}
            attentionRequest={attentionRequest}
            onExport={onExport}
            composerOnly={isNarrow && !isDrawerOpen}
            onClose={isNarrow ? closeDrawer : null}
            headingRef={commentsHeading}
          />
        )}
      </div>
      {isNarrow && (
        <div className={styles.bottomBar}>
          {tools}
          <span className={styles.space} />
          <Button
            ref={commentsButton}
            icon={MessageSquareText}
            aria-label={`Comments, ${marks.length}`}
            aria-expanded={isDrawerOpen}
            onClick={() => (isDrawerOpen ? closeDrawer() : onDrawerChange(true))}
          >
            {marks.length}
          </Button>
        </div>
      )}
    </>
  );
}
