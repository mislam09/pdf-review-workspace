import type { PageViewport } from 'pdfjs-dist';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import type { Quad } from '../domain/model';
import { quadToCssPolygon, textBoxesToQuads } from './geometry';
import { toSvgPath } from './overlayLayout';
import styles from './PdfPageView.module.css';
import { reveal } from './reveal';
import type { SearchMatch } from './search';
import { measureText } from './textSelection';
import type { RenderedTextLayer } from './usePageRendering';

/**
 * Marks search results on the page, in the interface's own colour so that they are not
 * mistaken for review marks. Their position is measured on the text layer once and kept in
 * user space, which keeps it valid at every zoom.
 */
export function SearchHighlights({
  pageRef,
  viewport,
  textLayer,
  pageIndex,
  matches,
  activeMatch,
}: {
  pageRef: RefObject<HTMLElement | null>;
  viewport: PageViewport;
  textLayer: RenderedTextLayer;
  pageIndex: number;
  matches: readonly SearchMatch[] | undefined;
  activeMatch: SearchMatch | null;
}) {
  const onPage = useMemo(() => matches?.filter((match) => match.pageIndex === pageIndex) ?? [], [matches, pageIndex]);
  const [measured, setMeasured] = useState<{ matchIndex: number; quads: Quad[] }[]>([]);

  const measure = useEffectEvent(() => {
    const element = pageRef.current;
    if (!element) return;
    setMeasured(
      onPage.map(({ matchIndex, ranges }) => {
        const boxes = ranges.flatMap(({ itemIndex, start, end }) => {
          const node = textLayer.items[itemIndex]?.firstChild;
          return node instanceof Text ? measureText({ element, viewport }, { node, start, end }) : [];
        });
        return { matchIndex, quads: textBoxesToQuads(viewport, boxes) };
      }),
    );
  });
  useLayoutEffect(() => measure(), [onPage, textLayer]);

  const activeIndex = activeMatch?.pageIndex === pageIndex ? activeMatch.matchIndex : null;
  const isMeasured = measured.length > 0;
  useEffect(() => {
    if (activeIndex === null || !isMeasured) return;
    return reveal(pageRef.current?.querySelector(`[data-search-match="${activeIndex}"]`));
  }, [activeIndex, isMeasured, pageRef]);

  return (
    <svg
      className={styles.searchMatches}
      viewBox={`0 0 ${viewport.width} ${viewport.height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {measured.map(({ matchIndex, quads }) => (
        <path
          key={matchIndex}
          data-search-match={matchIndex}
          data-active={matchIndex === activeIndex || undefined}
          d={toSvgPath(quads.map((quad) => quadToCssPolygon(viewport, quad)))}
        />
      ))}
    </svg>
  );
}
