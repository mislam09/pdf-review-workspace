import type { PageViewport } from 'pdfjs-dist';
import type { AnnotationColor, AnnotationShape } from '../domain/model';
import {
  cssPointToPdf,
  hitTestMarks,
  pdfPointToCss,
  quadToCssPolygon,
  type CssPoint,
  type CssRect,
  type PageBox,
} from './geometry';
import { NOTE_RADIUS, TAG_HEIGHT, placeNumberTag, placePin } from './markLayout';
import { pixelsPerUnit } from './pageFrame';

/** A mark with everything the page needs to draw and announce it. */
export type PageMark = AnnotationShape & {
  readonly id: string;
  /** Zero-based. */
  readonly pageIndex: number;
  readonly color: AnnotationColor;
  readonly resolved: boolean;
  /** From numberMarks(), over all visible marks of the document. */
  readonly number: number;
};

/** Where a mark is drawn, in CSS space. */
export interface MarkPlacement {
  readonly mark: PageMark;
  /** The quads of a highlight or area; empty for a note. */
  readonly polygons: readonly (readonly CssPoint[])[];
  readonly label: { readonly center: CssPoint; readonly digitHeight: number } & (
    | { readonly shape: 'pin'; readonly radius: number }
    | { readonly shape: 'tag'; readonly box: CssRect }
  );
}

/** Pins and tags stop shrinking with the page here, so that their numbers stay readable. */
const MIN_PIN_RADIUS = 9;
const MIN_TAG_HEIGHT = 12;
/** Radius around a pin's center that reacts to a click or tap. */
const MIN_PIN_HIT_RADIUS = 12;

export function placeMark(mark: PageMark, viewport: PageViewport): MarkPlacement {
  const scale = pixelsPerUnit(viewport);
  const box = viewport.viewBox as unknown as PageBox;
  if (mark.kind === 'note') {
    const pin = placePin(mark.geometry.point, mark.number, box, Math.max(NOTE_RADIUS, MIN_PIN_RADIUS / scale));
    return {
      mark,
      polygons: [],
      label: {
        shape: 'pin',
        center: pdfPointToCss(viewport, pin.center),
        radius: pin.radius * scale,
        digitHeight: pin.digitHeight * scale,
      },
    };
  }
  const quads = mark.kind === 'highlight' ? mark.geometry.quads : [mark.geometry.quad];
  const page = { rotation: viewport.rotation, box };
  const tag = placeNumberTag(mark, mark.number, page, Math.max(TAG_HEIGHT, MIN_TAG_HEIGHT / scale));
  const center = pdfPointToCss(viewport, tag.center);
  const [width, height] = [tag.width * scale, tag.height * scale];
  return {
    mark,
    polygons: quads.map((quad) => quadToCssPolygon(viewport, quad)),
    label: {
      shape: 'tag',
      center,
      digitHeight: tag.digitHeight * scale,
      box: { x: center.x - width / 2, y: center.y - height / 2, width, height },
    },
  };
}

const isInBox = ({ x, y }: CssPoint, box: CssRect) =>
  x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;

/** How far a position is from the center of a pin; infinite where it no longer hits the pin. */
function distanceToPin({ x, y }: CssPoint, { label }: MarkPlacement): number {
  if (label.shape !== 'pin') return Infinity;
  const distance = Math.hypot(x - label.center.x, y - label.center.y);
  return distance <= Math.max(label.radius, MIN_PIN_HIT_RADIUS) ? distance : Infinity;
}

/**
 * The mark under a position on the page. Pins come first because they are drawn on top, then
 * number tags, which stand outside their mark, and then the marks themselves.
 */
export function findMarkAt(
  placements: readonly MarkPlacement[],
  viewport: PageViewport,
  point: CssPoint,
): PageMark | null {
  let nearest: { mark: PageMark; distance: number } | null = null;
  for (const placement of placements) {
    const distance = distanceToPin(point, placement);
    // Of two pins at the same place, the later one is on top.
    if (distance <= (nearest?.distance ?? Number.MAX_VALUE)) nearest = { mark: placement.mark, distance };
  }
  if (nearest) return nearest.mark;
  const tagged = placements.findLast(({ label }) => label.shape === 'tag' && isInBox(point, label.box));
  if (tagged) return tagged.mark;
  const marks = placements.map(({ mark }) => mark);
  return hitTestMarks(marks, cssPointToPdf(viewport, point));
}

export const toSvgPoints = (polygon: readonly CssPoint[]) => polygon.map(({ x, y }) => `${x},${y}`).join(' ');

/** One path for several polygons, so that a translucent fill does not add up where they meet. */
export const toSvgPath = (polygons: readonly (readonly CssPoint[])[]) =>
  polygons.map((polygon) => `M${polygon.map(({ x, y }) => `${x} ${y}`).join('L')}Z`).join('');
