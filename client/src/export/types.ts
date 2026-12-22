import type { AnnotationColor, AnnotationShape } from '../domain/model';

export interface ExportReply {
  readonly id: string;
  readonly body: string;
  readonly authorName: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** True while the server has not accepted the reply's latest state. */
  readonly pending: boolean;
}

/** A mark as it is visible at the time of export, together with its live replies. */
export type ExportMark = AnnotationShape & {
  readonly id: string;
  /** Zero-based. */
  readonly pageIndex: number;
  readonly color: AnnotationColor;
  readonly body: string;
  readonly quote: string | null;
  readonly resolved: boolean;
  readonly authorName: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** True while the server has not accepted the mark's latest state. */
  readonly pending: boolean;
  readonly replies: readonly ExportReply[];
};

export interface ExportDocument {
  readonly title: string;
  readonly originalName: string;
}

export interface ExportNotes {
  /** Drafts that conflict with the server or were refused by it. They are not exported. */
  readonly excludedDrafts?: number;
  /** The original declares a digital signature, which cannot cover an edited copy. */
  readonly signatureDeclared?: boolean;
}
