import { LIMITS, type AnnotationShape, type PdfPoint, type Quad } from '../domain/model';

/**
 * The only place that converts between the screen and the PDF.
 *
 * Two coordinate systems meet here:
 * - CSS space: pixels measured from the top-left corner of the displayed page, y down.
 *   It already includes zoom and the page's own rotation, but not the device pixel ratio.
 * - User space: the coordinates the PDF's content uses, y up. Marks are stored in it.
 *
 * Every conversion moves whole corners through the viewport's matrix. Nothing assumes that
 * a rectangle's CSS top-left corner is any particular corner in user space, because on a
 * rotated page it is not.
 */

/** The part of PDF.js's PageViewport that conversions need. */
export interface PageViewportLike {
  readonly width: number;
  readonly height: number;
  convertToPdfPoint(x: number, y: number): number[];
  convertToViewportPoint(x: number, y: number): number[];
}

export interface CssPoint {
  readonly x: number;
  readonly y: number;
}

export interface CssRect extends CssPoint {
  readonly width: number;
  readonly height: number;
}

/**
 * The box of one run of text. `x`/`y` is the corner where the text's own top-left lies on
 * the displayed page, and the box extends from it at `angle` degrees clockwise. Upright
 * text has angle 0, which makes this an ordinary rectangle.
 */
export interface TextBox extends CssRect {
  readonly angle: number;
}

/** Lower-left and upper-right corners in user space. */
export type PageBox = readonly [x0: number, y0: number, x1: number, y1: number];

/** A thousandth of a point is far below anything visible and keeps stored marks compact. */
const COORDINATE_DECIMALS = 1000;

function roundCoordinate(value: number): number {
  // Adding zero turns -0 into 0, which JSON would otherwise not round-trip.
  return Math.round(value * COORDINATE_DECIMALS) / COORDINATE_DECIMALS + 0;
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

export function clampToPage(viewport: PageViewportLike, point: CssPoint): CssPoint {
  return { x: clamp(point.x, 0, viewport.width), y: clamp(point.y, 0, viewport.height) };
}

/** Converts a position on the displayed page, moved onto the page if it lies outside. */
export function cssPointToPdf(viewport: PageViewportLike, point: CssPoint): PdfPoint {
  const { x, y } = clampToPage(viewport, point);
  const [pdfX = 0, pdfY = 0] = viewport.convertToPdfPoint(x, y);
  return [roundCoordinate(pdfX), roundCoordinate(pdfY)];
}

export function pdfPointToCss(viewport: PageViewportLike, [x, y]: PdfPoint): CssPoint {
  const [cssX = 0, cssY = 0] = viewport.convertToViewportPoint(x, y);
  return { x: cssX, y: cssY };
}

/** The rectangle between two opposite corners, whichever way the pointer was dragged. */
export function rectFromCorners(a: CssPoint, b: CssPoint): CssRect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function quadCorners(quad: Quad): [PdfPoint, PdfPoint, PdfPoint, PdfPoint] {
  return [
    [quad[0], quad[1]],
    [quad[2], quad[3]],
    [quad[4], quad[5]],
    [quad[6], quad[7]],
  ];
}

const distance = (a: PdfPoint, b: PdfPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function shortestSide(quad: Quad): number {
  const [topLeft, topRight, bottomRight, bottomLeft] = quadCorners(quad);
  return Math.min(
    distance(topLeft, topRight),
    distance(topRight, bottomRight),
    distance(bottomRight, bottomLeft),
    distance(bottomLeft, topLeft),
  );
}

/** Null when clamping to the page leaves nothing, or next to nothing, of the shape. */
function polygonToQuad(viewport: PageViewportLike, corners: readonly CssPoint[]): Quad | null {
  if (!corners.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))) return null;
  const quad = corners.flatMap((corner) => cssPointToPdf(viewport, corner)) as unknown as Quad;
  return shortestSide(quad) >= LIMITS.minQuadSide ? quad : null;
}

/**
 * Converts a rectangle drawn on the displayed page into user space, with its corners in
 * the order the reader sees them. Returns null when it is too small to keep.
 */
export function cssRectToQuad(viewport: PageViewportLike, rect: CssRect): Quad | null {
  const { x, y, width, height } = rectFromCorners(rect, { x: rect.x + rect.width, y: rect.y + rect.height });
  return polygonToQuad(viewport, [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ]);
}

export function quadToCssPolygon(viewport: PageViewportLike, quad: Quad): CssPoint[] {
  return quadCorners(quad).map((corner) => pdfPointToCss(viewport, corner));
}

/** Moves the sides of a parallelogram outwards, to draw a frame around a mark. */
export function expandPolygon(corners: readonly CssPoint[], distanceOut: number): CssPoint[] {
  const [topLeft, topRight, bottomRight, bottomLeft] = corners;
  if (!topLeft || !topRight || !bottomRight || !bottomLeft) return [...corners];
  const step = (from: CssPoint, to: CssPoint): CssPoint => {
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    return { x: ((to.x - from.x) / length) * distanceOut, y: ((to.y - from.y) / length) * distanceOut };
  };
  const across = step(topLeft, topRight);
  const down = step(topLeft, bottomLeft);
  return [
    { x: topLeft.x - across.x - down.x, y: topLeft.y - across.y - down.y },
    { x: topRight.x + across.x - down.x, y: topRight.y + across.y - down.y },
    { x: bottomRight.x + across.x + down.x, y: bottomRight.y + across.y + down.y },
    { x: bottomLeft.x - across.x + down.x, y: bottomLeft.y - across.y + down.y },
  ];
}

/* ---------------------------------------------------------------- text selection */

/** Boxes belong to one line when they share at least this part of the smaller one's height. */
const LINE_OVERLAP = 0.5;
/** A drop cap reaches across several lines but is not part of any of them. */
const LINE_HEIGHT_RATIO = 2;
/** Widest gap bridged inside a line, relative to its height. Column gutters are wider. */
const LINE_GAP = 1;
/**
 * The same for boxes that follow each other in the text. Justified lines of a narrow column
 * have gaps between words as wide as a gutter, but only the words of one line are neighbors.
 */
const WORD_GAP = 3;

interface LineBox extends CssRect {
  /** First and last position in the selection, which is the reading order of the document. */
  readonly first: number;
  readonly last: number;
}

/** Rotates about the page's top-left corner; positive angles turn clockwise on screen. */
export function rotatePoint({ x, y }: CssPoint, degrees: number): CssPoint {
  if (degrees === 0) return { x, y };
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

function contains(outer: CssRect, inner: CssRect): boolean {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  );
}

function union(a: LineBox, b: LineBox): LineBox {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
    first: Math.min(a.first, b.first),
    last: Math.max(a.last, b.last),
  };
}

function onSameLine(a: CssRect, b: CssRect): boolean {
  const [smaller, larger] = a.height <= b.height ? [a.height, b.height] : [b.height, a.height];
  const overlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return overlap >= smaller * LINE_OVERLAP && larger <= smaller * LINE_HEIGHT_RATIO;
}

/** Whether the space between two boxes of a line, the first one to the left, belongs to the line. */
function isBridged(left: LineBox, right: LineBox): boolean {
  const gap = (right.x - (left.x + left.width)) / Math.max(left.height, right.height);
  // Right-to-left text runs against the order of the boxes on the page.
  const areNeighbors = left.last + 1 === right.first || right.last + 1 === left.first;
  return gap <= (areNeighbors ? WORD_GAP : LINE_GAP);
}

/** Merges the boxes of upright text into one box per line, or per column within a line. */
function mergeUprightBoxes(boxes: readonly LineBox[]): LineBox[] {
  const lines: { extent: LineBox; boxes: LineBox[] }[] = [];
  const topDown = [...boxes].sort((a, b) => a.y + a.height / 2 - (b.y + b.height / 2) || a.first - b.first);
  for (const box of topDown) {
    const line = lines.find(({ extent }) => onSameLine(extent, box));
    if (line) {
      line.extent = union(line.extent, box);
      line.boxes.push(box);
    } else {
      lines.push({ extent: box, boxes: [box] });
    }
  }

  const runs = lines.flatMap(({ boxes: lineBoxes }) => {
    const merged: LineBox[] = [];
    for (const box of lineBoxes.sort((a, b) => a.x - b.x)) {
      const previous = merged.at(-1);
      if (previous && isBridged(previous, box)) merged[merged.length - 1] = union(previous, box);
      else merged.push(box);
    }
    return merged;
  });
  // A very small footnote mark is not recognized as part of its line, but lies inside it.
  return runs.filter((run, index) => !runs.some((other, at) => at !== index && contains(other, run)));
}

/** Lists the corners starting from the one nearest the displayed top-left. */
function readerOrder(corners: readonly CssPoint[], angle: number): CssPoint[] {
  const quarterTurns = ((Math.round(angle / 90) % 4) + 4) % 4;
  return corners.map((_, index) => corners[(index - quarterTurns + 4) % 4] as CssPoint);
}

/**
 * Turns the boxes of selected text into highlight quads: one per line, or one per column
 * where a line is interrupted by a wide gap. Empty, duplicate and nested boxes disappear.
 * Text drawn at an angle gets quads at that angle.
 */
export function textBoxesToQuads(viewport: PageViewportLike, boxes: readonly TextBox[]): Quad[] {
  const byAngle = new Map<number, LineBox[]>();
  boxes.forEach(({ x, y, width, height, angle }, order) => {
    if (!(width > 0) || !(height > 0)) return;
    // Rotating the page the other way makes this text horizontal, so one merge handles all angles.
    const upright = { ...rotatePoint({ x, y }, -angle), width, height, first: order, last: order };
    const group = byAngle.get(angle);
    if (group) group.push(upright);
    else byAngle.set(angle, [upright]);
  });

  const merged = [...byAngle].flatMap(([angle, group]) => mergeUprightBoxes(group).map((box) => ({ angle, box })));
  return merged
    .sort((a, b) => a.box.first - b.box.first)
    .flatMap(({ angle, box: { x, y, width, height } }) => {
      const corners = [
        { x, y },
        { x: x + width, y },
        { x: x + width, y: y + height },
        { x, y: y + height },
      ].map((corner) => rotatePoint(corner, angle));
      const quad = polygonToQuad(viewport, readerOrder(corners, angle));
      return quad ? [quad] : [];
    })
    .slice(0, LIMITS.maxQuadsPerHighlight);
}

/* ------------------------------------------------------------------- hit testing */

export function isPointInQuad([x, y]: PdfPoint, quad: Quad): boolean {
  const corners = quadCorners(quad);
  // The point is inside when it lies on the same side of all four edges.
  const sides = corners.map(([fromX, fromY], index) => {
    const [toX, toY] = corners[(index + 1) % 4] as PdfPoint;
    return (toX - fromX) * (y - fromY) - (toY - fromY) * (x - fromX);
  });
  return sides.every((side) => side >= 0) || sides.every((side) => side <= 0);
}

function quadArea(quad: Quad): number {
  const corners = quadCorners(quad);
  const doubled = corners.reduce((sum, [fromX, fromY], index) => {
    const [toX, toY] = corners[(index + 1) % 4] as PdfPoint;
    return sum + fromX * toY - toX * fromY;
  }, 0);
  return Math.abs(doubled) / 2;
}

const shapeQuads = (shape: AnnotationShape): readonly Quad[] =>
  shape.kind === 'highlight' ? shape.geometry.quads : shape.kind === 'area' ? [shape.geometry.quad] : [];

/**
 * Finds the mark a click refers to. Pins win because they are drawn on top; among the rest
 * the smallest one wins, so a highlight inside a large area stays reachable.
 */
export function hitTestMarks<Mark extends AnnotationShape>(
  marks: readonly Mark[],
  point: PdfPoint,
  noteRadius: number,
): Mark | null {
  let nearest: { mark: Mark; distance: number } | null = null;
  let smallest: { mark: Mark; area: number } | null = null;
  for (const mark of marks) {
    if (mark.kind === 'note') {
      const separation = distance(mark.geometry.point, point);
      if (separation <= noteRadius && (!nearest || separation <= nearest.distance)) {
        nearest = { mark, distance: separation };
      }
      continue;
    }
    const quads = shapeQuads(mark);
    if (!quads.some((quad) => isPointInQuad(point, quad))) continue;
    const area = quads.reduce((sum, quad) => sum + quadArea(quad), 0);
    if (!smallest || area <= smallest.area) smallest = { mark, area };
  }
  return (nearest ?? smallest)?.mark ?? null;
}

/* -------------------------------------------------------------------------- page */

/** Whether a shape is well formed and lies on the page, by the same rules the server applies. */
export function isShapeOnPage(shape: AnnotationShape, [x0, y0, x1, y1]: PageBox): boolean {
  const slack = LIMITS.pageBoundsTolerance;
  const isInside = ([x, y]: PdfPoint) =>
    x >= x0 - slack && x <= x1 + slack && y >= y0 - slack && y <= y1 + slack;
  if (shape.kind === 'note') return isInside(shape.geometry.point);
  const quads = shapeQuads(shape);
  return (
    quads.length >= 1 &&
    quads.length <= LIMITS.maxQuadsPerHighlight &&
    quads.every((quad) => quadCorners(quad).every(isInside) && shortestSide(quad) >= LIMITS.minQuadSide)
  );
}

/** Brings a /Rotate value into 0, 90, 180 or 270; anything that is not a quarter turn counts as 0. */
export function normalizeRotation(rotation: number): 0 | 90 | 180 | 270 {
  if (rotation % 90 !== 0) return 0;
  return (((rotation % 360) + 360) % 360) as 0 | 90 | 180 | 270;
}

/** Unit vectors in user space that point right and up for someone looking at the displayed page. */
export function readerAxes(rotation: number): { right: PdfPoint; up: PdfPoint } {
  switch (normalizeRotation(rotation)) {
    case 90:
      return { right: [0, 1], up: [-1, 0] };
    case 180:
      return { right: [-1, 0], up: [0, -1] };
    case 270:
      return { right: [0, -1], up: [1, 0] };
    case 0:
      return { right: [1, 0], up: [0, 1] };
  }
}

/** The part of the page a viewer shows: the crop box, limited to the media box. */
export function visiblePageBox(mediaBox: PageBox, cropBox: PageBox | null): PageBox {
  if (!cropBox) return mediaBox;
  const box: PageBox = [
    Math.max(mediaBox[0], cropBox[0]),
    Math.max(mediaBox[1], cropBox[1]),
    Math.min(mediaBox[2], cropBox[2]),
    Math.min(mediaBox[3], cropBox[3]),
  ];
  return box[2] > box[0] && box[3] > box[1] ? box : mediaBox;
}
