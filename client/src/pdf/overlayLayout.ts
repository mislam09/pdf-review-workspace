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
import { NOTE_RADIUS, TAG_HEIGHT, noteDigitHeight, placeNumberTag } from './markLayout';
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
  if (mark.kind === 'note') {
    const radius = Math.max(NOTE_RADIUS * scale, MIN_PIN_RADIUS);
    const center = pdfPointToCss(viewport, mark.geometry.point);
    return {
      mark,
      polygons: [],
      label: { shape: 'pin', center, radius, digitHeight: noteDigitHeight(mark.number, radius) },
    };
  }
  const quads = mark.kind === 'highlight' ? mark.geometry.quads : [mark.geometry.quad];
  const page = { rotation: viewport.rotation, box: viewport.viewBox as unknown as PageBox };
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

/** The mark under a position on the page, counting its number tag as part of it. */
export function findMarkAt(
  placements: readonly MarkPlacement[],
  viewport: PageViewport,
  point: CssPoint,
): PageMark | null {
  const radius = Math.max(NOTE_RADIUS, MIN_PIN_HIT_RADIUS / pixelsPerUnit(viewport));
  const hit = hitTestMarks(
    placements.map(({ mark }) => mark),
    cssPointToPdf(viewport, point),
    radius,
  );
  if (hit?.kind === 'note') return hit;
  const tagged = placements.findLast(({ label }) => label.shape === 'tag' && isInBox(point, label.box));
  return tagged?.mark ?? hit;
}

export const toSvgPoints = (polygon: readonly CssPoint[]) => polygon.map(({ x, y }) => `${x},${y}`).join(' ');

/** One path for several polygons, so that a translucent fill does not add up where they meet. */
export const toSvgPath = (polygons: readonly (readonly CssPoint[])[]) =>
  polygons.map((polygon) => `M${polygon.map(({ x, y }) => `${x} ${y}`).join('L')}Z`).join('');
