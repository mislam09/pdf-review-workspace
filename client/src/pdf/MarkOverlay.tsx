import type { KeyboardEvent } from 'react';
import type { AnnotationKind } from '../domain/model';
import { expandPolygon } from './geometry';
import { AREA_FILL_OPACITY, AREA_OUTLINE_WIDTH, HIGHLIGHT_OPACITY, MARK_COLORS } from './markLayout';
import { toSvgPath, toSvgPoints, type MarkPlacement, type PageMark } from './overlayLayout';
import styles from './PdfPageView.module.css';

const KIND_NAMES: Record<AnnotationKind, string> = { highlight: 'highlight', area: 'area', note: 'note' };
/** Resolved marks step back, but stay visible. A thin outline needs more of its color for that than a fill. */
const RESOLVED_FADE = 0.45;
const RESOLVED_OUTLINE_FADE = 0.75;
/** Distance between a mark and the frame that shows it is selected, hovered or focused. */
const FRAME_OFFSET = 3;
/** Font size at which system fonts draw digits one unit high. */
const FONT_SIZE_PER_DIGIT_HEIGHT = 1.3;

export function describeMark(mark: PageMark): string {
  const status = mark.resolved ? ', resolved' : '';
  return `Mark ${mark.number}: ${MARK_COLORS[mark.color].label.toLowerCase()} ${KIND_NAMES[mark.kind]} on page ${mark.pageIndex + 1}${status}`;
}

interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

/** The translucent color of highlights and areas, below the text layer and blended with the page. */
export function MarkTints({ placements, size }: { placements: readonly MarkPlacement[]; size: ViewportSize }) {
  return (
    <svg className={styles.tints} viewBox={`0 0 ${size.width} ${size.height}`} preserveAspectRatio="none" aria-hidden="true">
      {placements.map(({ mark, polygons }) => {
        if (mark.kind === 'note') return null;
        const opacity = mark.kind === 'highlight' ? HIGHLIGHT_OPACITY : AREA_FILL_OPACITY;
        return (
          <path
            key={mark.id}
            data-tint-for={mark.id}
            d={toSvgPath(polygons)}
            fill={MARK_COLORS[mark.color].fill}
            fillOpacity={mark.resolved ? opacity * RESOLVED_FADE : opacity}
          />
        );
      })}
    </svg>
  );
}

function Frame({ placement }: { placement: MarkPlacement }) {
  const { polygons, label } = placement;
  if (label.shape === 'pin') {
    return <circle className={styles.frame} cx={label.center.x} cy={label.center.y} r={label.radius + FRAME_OFFSET} />;
  }
  return polygons.map((polygon, index) => (
    <polygon key={index} className={styles.frame} points={toSvgPoints(expandPolygon(polygon, FRAME_OFFSET))} />
  ));
}

function Label({ mark, label }: MarkPlacement) {
  const color = MARK_COLORS[mark.color];
  return (
    <>
      {label.shape === 'pin' ? (
        <circle
          cx={label.center.x}
          cy={label.center.y}
          r={label.radius}
          fill={mark.resolved ? '#ffffff' : color.fill}
          stroke={color.edge}
          strokeWidth={mark.resolved ? 2 : 1}
        />
      ) : (
        <rect {...label.box} rx={2} fill={mark.resolved ? '#ffffff' : color.fill} stroke={color.edge} strokeWidth={mark.resolved ? 1 : 0} />
      )}
      <text className={styles.number} x={label.center.x} y={label.center.y} fontSize={label.digitHeight * FONT_SIZE_PER_DIGIT_HEIGHT}>
        {mark.number}
      </text>
    </>
  );
}

/**
 * Outlines, pins and numbers above the text layer. The shapes let the pointer through, so
 * that text under a mark can still be selected; the page works out which mark was clicked.
 * For the keyboard and screen readers each mark is a button.
 */
export function MarkOverlay({
  placements,
  size,
  selectedMarkId,
  hoveredMarkId,
  onSelectMark,
}: {
  placements: readonly MarkPlacement[];
  size: ViewportSize;
  selectedMarkId: string | null;
  hoveredMarkId: string | null;
  onSelectMark: (id: string) => void;
}) {
  const handleKeyDown = (event: KeyboardEvent, id: string) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    onSelectMark(id);
  };
  const selected = placements.find(({ mark }) => mark.id === selectedMarkId);
  return (
    <svg className={styles.marks} viewBox={`0 0 ${size.width} ${size.height}`} preserveAspectRatio="none" role="group" aria-label="Marks on this page">
      {placements.map((placement) => {
        const { mark, polygons } = placement;
        return (
          <g
            key={mark.id}
            className={styles.mark}
            role="button"
            tabIndex={0}
            aria-label={describeMark(mark)}
            aria-pressed={mark.id === selectedMarkId}
            data-mark-id={mark.id}
            data-mark-number={mark.number}
            data-kind={mark.kind}
            data-hovered={mark.id === hoveredMarkId || undefined}
            onKeyDown={(event) => handleKeyDown(event, mark.id)}
            // Never from a pointer, but screen readers activate a button by sending it a click.
            onClick={(event) => {
              event.stopPropagation();
              onSelectMark(mark.id);
            }}
          >
            {mark.kind === 'area' &&
              polygons.map((polygon, index) => (
                <polygon
                  key={index}
                  points={toSvgPoints(polygon)}
                  fill="none"
                  stroke={MARK_COLORS[mark.color].edge}
                  strokeWidth={AREA_OUTLINE_WIDTH}
                  strokeOpacity={mark.resolved ? RESOLVED_OUTLINE_FADE : 1}
                />
              ))}
            <Frame placement={placement} />
            <Label {...placement} />
          </g>
        );
      })}
      {/* Marks on the same text put their numbers in the same place. The selected one is shown. */}
      {selected && (
        <g aria-hidden="true">
          <Label {...selected} />
        </g>
      )}
    </svg>
  );
}
