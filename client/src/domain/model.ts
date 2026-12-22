/**
 * Review data model shared by the viewer, storage, synchronization and export code.
 *
 * All geometry is stored in PDF user-space units (the coordinate system of the page's
 * own content stream: origin and orientation as defined by the file, before /Rotate and
 * independent of zoom or device pixels).
 */

export type AnnotationKind = 'highlight' | 'area' | 'note';

export const ANNOTATION_COLORS = ['yellow', 'green', 'blue', 'pink', 'orange'] as const;
export type AnnotationColor = (typeof ANNOTATION_COLORS)[number];

export type PdfPoint = readonly [x: number, y: number];

/**
 * Four corners in user space, listed in the order the reader sees them on the displayed
 * page: top-left, top-right, bottom-right, bottom-left. On a page with /Rotate the user
 * space "top-left" is not the smallest x / largest y, so the order carries meaning.
 */
export type Quad = readonly [
  x1: number, y1: number,
  x2: number, y2: number,
  x3: number, y3: number,
  x4: number, y4: number,
];

export interface HighlightGeometry { readonly quads: readonly Quad[] }
export interface AreaGeometry { readonly quad: Quad }
export interface NoteGeometry { readonly point: PdfPoint }

export type AnnotationShape =
  | { readonly kind: 'highlight'; readonly geometry: HighlightGeometry }
  | { readonly kind: 'area'; readonly geometry: AreaGeometry }
  | { readonly kind: 'note'; readonly geometry: NoteGeometry };

export type Annotation = AnnotationShape & {
  readonly id: string;
  /** Zero-based. */
  readonly pageIndex: number;
  readonly color: AnnotationColor;
  readonly body: string;
  /** Text under a highlight when it was created; null when there is none (areas, notes, scans). */
  readonly quote: string | null;
  readonly resolved: boolean;
  /** Null for marks made without an account. */
  readonly authorId: string | null;
  readonly authorName: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /**
   * Grows by one with every change. For a shared document this is the server's number, and 0
   * means that the server has not accepted the mark yet. A local document counts from 1 itself.
   */
  readonly revision: number;
  readonly deleted: boolean;
};

export interface Reply {
  readonly id: string;
  readonly annotationId: string;
  readonly body: string;
  readonly authorId: string | null;
  readonly authorName: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly revision: number;
  readonly deleted: boolean;
}

export type DocumentRole = 'owner' | 'reviewer' | 'viewer';

/** Limits that apply to every edition. The server enforces its own copy of these values. */
export const LIMITS = {
  maxFileBytes: 25 * 1024 * 1024,
  maxPages: 250,
  maxEntitiesPerDocument: 10_000,
  maxOperationsPerBatch: 100,
  maxBodyLength: 10_000,
  maxQuoteLength: 2_000,
  maxQuadsPerHighlight: 200,
  maxTitleLength: 200,
  /** Smallest accepted side of an area or highlight quad, in user-space units. */
  minQuadSide: 0.5,
  /** Tolerance when checking that geometry lies on the page, in user-space units. */
  pageBoundsTolerance: 1,
} as const;
