import { Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { PdfHandle } from '../pdf/engine';
import type { PdfPageViewHandle } from '../pdf/PdfPageView';
import type { ReviewState } from '../storage/profileStore';
import { IconButton } from '../ui/Button';
import { useMediaQuery } from '../ui/useMediaQuery';
import { CommentsButton } from './CommentsButton';
import { CommentsSidebar, type ThreadFilter } from './CommentsSidebar';
import { DRAFT_NOTE_ID, numberOfNewMark, withDraftNote } from './draftNote';
import { useDrafts } from './drafts';
import { MarkTools } from './MarkTools';
import { PageMessage } from './PageMessage';
import { PageNavigation } from './PageNavigation';
import { editingUnavailable } from './permissionText';
import { useReview } from './reviewContext';
import styles from './ReviewScreen.module.css';
import { SearchBox } from './SearchBox';
import { useDocumentSearch } from './useDocumentSearch';
import { useMarking } from './useMarking';
import { usePageZoom } from './usePageZoom';
import { useThreadFocus } from './useThreadFocus';
import { useWorkspaceKeys } from './useWorkspaceKeys';
import { Viewer, type ViewerHandle } from './Viewer';
import { ZoomControls } from './ZoomControls';

/** Below this width the sidebar becomes a drawer and the tools move to the lower edge. */
const NARROW = '(max-width: 899px)';

interface ReviewScreenProps {
  readonly review: ReviewState;
  readonly pdf: PdfHandle;
  readonly notices: ReactNode;
  /** Whether the comments are shown on a narrow screen. On a wide one they always are. */
  readonly isDrawerOpen: boolean;
  readonly onDrawerChange: (isOpen: boolean) => void;
  /** Set when the list of changes that need attention was asked for, until it has been shown. */
  readonly isAttentionRequested: boolean;
  readonly onAttentionShown: () => void;
  readonly onExport: () => void;
}

/** The open document: tools, page and comments, and what connects them. */
export function ReviewScreen({
  review,
  pdf,
  notices,
  isDrawerOpen,
  onDrawerChange,
  isAttentionRequested,
  onAttentionShown,
  onExport,
}: ReviewScreenProps) {
  const { document: record, marks } = review;
  const { drafts } = useReview();
  const isNarrow = useMediaQuery(NARROW);
  const notePlace = useDrafts(drafts, ({ getState }) => getState().note?.place ?? null);
  const discarded = useDrafts(drafts, ({ getState }) => getState().discarded);

  const [pageIndex, setPageIndex] = useState(0);
  const [filter, setFilter] = useState<ThreadFilter>('all');
  const [selectedMarkId, setSelectedMarkId] = useState<string | null>(null);
  const [hoveredOnPage, setHoveredOnPage] = useState<string | null>(null);
  const [hoveredInList, setHoveredInList] = useState<string | null>(null);
  const [isSearchOpen, setIsSearchOpen] = useState(false);

  const page = useRef<PdfPageViewHandle>(null);
  const viewer = useRef<ViewerHandle>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const commentsButton = useRef<HTMLButtonElement>(null);

  const marking = useMarking(page, setSelectedMarkId);
  const { tool, color, message, setMessage, changeTool } = marking;

  const { zoom, viewRef } = usePageZoom(pdf, pageIndex, { kind: isNarrow ? 'fit-width' : 'readable' });
  const search = useDocumentSearch(pdf, pageIndex, setPageIndex);
  const focusThread = useThreadFocus(marks);
  const marksOnPage = useMemo(() => withDraftNote(marks, notePlace), [marks, notePlace]);
  const unavailable = editingUnavailable(record);
  const isCommentsVisible = !isNarrow || isDrawerOpen || notePlace !== null;
  const selected = marks.find((mark) => mark.id === selectedMarkId);

  // On a narrow screen the comments take room from the page, and could leave the chosen mark outside.
  useEffect(() => {
    if (isNarrow && isCommentsVisible) return viewer.current?.revealSelectedMark();
  }, [isNarrow, isCommentsVisible]);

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

  /** For changes that may remove what has the focus. The page is where the reading goes on. */
  const keepFocus = (change: () => void) => {
    flushSync(change);
    if (document.activeElement === document.body) viewer.current?.focus();
  };

  const leaveTool = () => keepFocus(() => changeTool('select'));

  const commentOnSavedMark = () => {
    if (!selected) return;
    setMessage(null);
    drafts.openComment(selected);
    onDrawerChange(true);
  };

  const restoreText = () => {
    if (discarded?.type === 'form') onDrawerChange(true);
    drafts.restoreDiscarded();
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
      if (notePlace) drafts.discardNote();
      if (notePlace || tool !== 'select') leaveTool();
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
      onColorChange={marking.changeColor}
      onHighlightSelection={marking.highlightSelection}
      onEnterPage={() => viewer.current?.focus()}
    />
  );
  const searchBox = (
    <SearchBox search={search} inputRef={searchInput} onLeave={leaveSearch} closable={isNarrow} />
  );

  return (
    <>
      <section className={styles.toolbar} aria-label="Toolbar">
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
      </section>
      {notices}
      <div className={styles.body}>
        <Viewer
          ref={viewer}
          pageRef={page}
          viewRef={viewRef}
          zoom={zoom}
          pdf={pdf}
          marks={marksOnPage}
          selectedMarkId={notePlace ? DRAFT_NOTE_ID : selectedMarkId}
          hoveredMarkId={hoveredInList}
          tool={tool}
          color={color}
          readOnly={unavailable !== null}
          searchMatches={search.matches}
          activeMatch={search.activeMatch}
          onCreate={(shape, quote, markPage) => void marking.createMark(shape, quote, markPage)}
          onSelectMark={selectOnPage}
          onHoverMark={setHoveredOnPage}
          onTurnPage={(step) => showPage(pageIndex + step)}
          message={
            <PageMessage
              message={message}
              onClose={() => keepFocus(() => setMessage(null))}
              onPassed={() => setMessage(null)}
              savedNumber={message?.kind === 'saved' && message.markId === selected?.id ? selected.number : null}
              onAddComment={!isCommentsVisible && selected?.body === '' ? commentOnSavedMark : null}
              onRestoreText={!isCommentsVisible && discarded ? restoreText : null}
              onForgetText={() => keepFocus(() => drafts.forgetDiscarded())}
              hasNoText={search.status === 'done' && !search.documentHasText}
              newTool={unavailable ? null : marking.newTool}
              isComposing={notePlace !== null}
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
            noteNumber={notePlace ? numberOfNewMark(marks, notePlace.pageIndex) : 0}
            onNoteSaved={(markId) => {
              flushSync(() => changeTool('select'));
              setSelectedMarkId(markId);
              setMessage({ kind: 'saved', markId });
              if (isNarrow && !isDrawerOpen) viewer.current?.focus();
              else focusThread(markId);
            }}
            onNoteCancelled={leaveTool}
            isAttentionRequested={isAttentionRequested}
            onAttentionShown={onAttentionShown}
            onExport={onExport}
            composerOnly={isNarrow && !isDrawerOpen}
            onClose={isNarrow ? closeDrawer : null}
          />
        )}
      </div>
      {isNarrow && (
        <section className={styles.bottomBar} aria-label="Marking tools">
          {tools}
          <CommentsButton
            ref={commentsButton}
            count={marks.length}
            isOpen={isDrawerOpen}
            onToggle={() => (isDrawerOpen ? closeDrawer() : onDrawerChange(true))}
          />
        </section>
      )}
    </>
  );
}
