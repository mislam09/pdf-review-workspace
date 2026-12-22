import {
  LineCapStyle,
  LineJoinStyle,
  appendBezierCurve,
  closePath,
  fill,
  fillAndStroke,
  lineTo,
  moveTo,
  setFillingRgbColor,
  setGraphicsState,
  setLineCap,
  setLineJoin,
  setLineWidth,
  setStrokingRgbColor,
  stroke,
  type PDFOperator,
} from 'pdf-lib';
import type { PdfPoint, Quad } from '../domain/model';
import { quadCorners, readerAxes, type PageBox } from '../pdf/geometry';
import {
  AREA_OUTLINE_WIDTH,
  MARK_COLORS,
  MARK_INK,
  NOTE_OUTLINE_WIDTH,
  placeNumberTag,
  placePin,
} from '../pdf/markLayout';
import { DIGIT_STROKE, numberPath } from './digits';
import type { ExportMark } from './types';

/** Names of the graphics states that the drawing below expects among its resources. */
export const GRAPHICS_STATES = { highlight: 'Highlight', areaFill: 'AreaFill', solid: 'Solid' } as const;

type Rgb = [red: number, green: number, blue: number];

/** Color components as fractions, rounded so that they stay short in the content stream. */
function rgb(hex: string): Rgb {
  const component = (start: number) => Math.round((parseInt(hex.slice(start, start + 2), 16) / 255) * 1000) / 1000;
  return [component(1), component(3), component(5)];
}

function polygon(points: readonly PdfPoint[]): PDFOperator[] {
  return [...points.map(([x, y], index) => (index === 0 ? moveTo(x, y) : lineTo(x, y))), closePath()];
}

/** A quad is drawn as a path because its sides need not be parallel to the page's axes. */
const quadPath = (quad: Quad) => polygon(quadCorners(quad));

/** Length of the Bézier handles that approximate a quarter circle of radius 1. */
const CIRCLE_HANDLE = 0.5523;

function circle([x, y]: PdfPoint, radius: number): PDFOperator[] {
  const handle = radius * CIRCLE_HANDLE;
  return [
    moveTo(x + radius, y),
    appendBezierCurve(x + radius, y + handle, x + handle, y + radius, x, y + radius),
    appendBezierCurve(x - handle, y + radius, x - radius, y + handle, x - radius, y),
    appendBezierCurve(x - radius, y - handle, x - handle, y - radius, x, y - radius),
    appendBezierCurve(x + handle, y - radius, x + radius, y - handle, x + radius, y),
    closePath(),
  ];
}

export interface NumberedMark {
  readonly mark: ExportMark;
  readonly number: number;
}

/**
 * Draws the marks of one page in user space. Coordinates are used exactly as stored; only
 * numbers and tags need to know the page's rotation, so that they are upright for the reader.
 */
export function drawMarks(
  marks: readonly NumberedMark[],
  page: { readonly rotation: number; readonly box: PageBox },
): PDFOperator[] {
  const axes = readerAxes(page.rotation);
  const { right, up } = axes;

  const drawNumber = (number: number, center: PdfPoint, height: number) => [
    setStrokingRgbColor(...rgb(MARK_INK)),
    setLineWidth(height * DIGIT_STROKE),
    ...numberPath(number, center, height, axes),
    stroke(),
  ];

  const tint = ({ mark }: NumberedMark): PDFOperator[] => {
    if (mark.kind === 'note') return [];
    const quads = mark.kind === 'highlight' ? mark.geometry.quads : [mark.geometry.quad];
    return [
      setGraphicsState(mark.kind === 'highlight' ? GRAPHICS_STATES.highlight : GRAPHICS_STATES.areaFill),
      setFillingRgbColor(...rgb(MARK_COLORS[mark.color].fill)),
      // One fill for all lines, so that lines which touch are not tinted twice where they meet.
      ...quads.flatMap(quadPath),
      fill(),
    ];
  };

  const outline = ({ mark }: NumberedMark): PDFOperator[] =>
    mark.kind === 'area'
      ? [
          setStrokingRgbColor(...rgb(MARK_COLORS[mark.color].edge)),
          setLineWidth(AREA_OUTLINE_WIDTH),
          ...quadPath(mark.geometry.quad),
          stroke(),
        ]
      : [];

  const label = ({ mark, number }: NumberedMark): PDFOperator[] => {
    const color = MARK_COLORS[mark.color];
    if (mark.kind === 'note') {
      const pin = placePin(mark.geometry.point, number, page.box);
      return [
        setFillingRgbColor(...rgb(color.fill)),
        setStrokingRgbColor(...rgb(color.edge)),
        setLineWidth(NOTE_OUTLINE_WIDTH),
        ...circle(pin.center, pin.radius),
        fillAndStroke(),
        ...drawNumber(number, pin.center, pin.digitHeight),
      ];
    }
    const tag = placeNumberTag(mark, number, page);
    const corner = (across: number, upward: number): PdfPoint => [
      tag.center[0] + (right[0] * across * tag.width + up[0] * upward * tag.height) / 2,
      tag.center[1] + (right[1] * across * tag.width + up[1] * upward * tag.height) / 2,
    ];
    return [
      setFillingRgbColor(...rgb(color.fill)),
      ...polygon([corner(-1, 1), corner(1, 1), corner(1, -1), corner(-1, -1)]),
      fill(),
      ...drawNumber(number, tag.center, tag.digitHeight),
    ];
  };

  return [
    ...marks.flatMap(tint),
    setGraphicsState(GRAPHICS_STATES.solid),
    setLineJoin(LineJoinStyle.Miter),
    ...marks.flatMap(outline),
    setLineCap(LineCapStyle.Round),
    setLineJoin(LineJoinStyle.Round),
    ...marks.flatMap(label),
  ];
}
