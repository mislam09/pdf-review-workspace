import type { AnnotationColor, AnnotationShape } from './model';

/** Mutations a client can ask the server to apply. Payloads never contain actor, role, time or revision. */
export type OperationBody =
  | {
      readonly type: 'annotation.create';
      readonly payload: AnnotationShape & {
        readonly pageIndex: number;
        readonly color: AnnotationColor;
        readonly body: string;
        readonly quote: string | null;
      };
    }
  | { readonly type: 'annotation.update'; readonly payload: { readonly color: AnnotationColor; readonly body: string } }
  | { readonly type: 'annotation.setResolved'; readonly payload: { readonly resolved: boolean } }
  | { readonly type: 'annotation.delete'; readonly payload: Record<string, never> }
  | { readonly type: 'reply.create'; readonly payload: { readonly annotationId: string; readonly body: string } }
  | { readonly type: 'reply.update'; readonly payload: { readonly body: string } }
  | { readonly type: 'reply.delete'; readonly payload: Record<string, never> };

export type OperationType = OperationBody['type'];

export type Operation = OperationBody & {
  readonly opId: string;
  readonly entityId: string;
  /** Revision the author was looking at; 0 for a create. */
  readonly expectedRevision: number;
};
