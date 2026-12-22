import { problemSchema } from './contract';

/**
 * 'network'  no usable answer: offline, connection lost, timed out;
 * 'http'     the server answered with an error status;
 * 'contract' the server answered with something this version does not understand.
 */
export type ApiErrorKind = 'network' | 'http' | 'contract';

export interface ApiErrorDetails {
  readonly status?: number;
  readonly code: string;
  readonly detail: string;
  readonly errors?: Readonly<Record<string, readonly string[]>>;
  readonly retryAfterMs?: number | null;
  readonly cause?: unknown;
}

/** Every way a request can fail except being cancelled, which surfaces as an AbortError. */
export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  /** HTTP status, or 0 when there was no answer. */
  readonly status: number;
  readonly code: string;
  /** Plain-language explanation that can be shown to the user. */
  readonly detail: string;
  /** Messages per form field for `validation_failed`. */
  readonly errors: Readonly<Record<string, readonly string[]>>;
  readonly retryAfterMs: number | null;

  constructor(kind: ApiErrorKind, details: ApiErrorDetails) {
    super(details.detail, { cause: details.cause });
    this.name = 'ApiError';
    this.kind = kind;
    this.status = details.status ?? 0;
    this.code = details.code;
    this.detail = details.detail;
    this.errors = details.errors ?? {};
    this.retryAfterMs = details.retryAfterMs ?? null;
  }

  is(status: number, code?: string): boolean {
    return this.kind === 'http' && this.status === status && (code === undefined || this.code === code);
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/** Retry-After as milliseconds; the header holds either seconds or a date. */
export function parseRetryAfter(header: string | null, now: number): number | null {
  if (header === null) return null;
  const seconds = Number(header);
  if (header.trim() !== '' && Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // The caller validates the value, and `undefined` matches none of the schemas.
    return undefined;
  }
}

const STATUS_FALLBACK: Record<number, string> = {
  401: 'You are not signed in.',
  403: 'You are not allowed to do this.',
  404: 'The server does not have what was requested.',
  413: 'The server refused the request because it is too large.',
  429: 'The server received too many requests. Wait a moment and try again.',
};

/** Reads a problem response. Proxies in front of the server may answer without a problem body. */
export function httpError(status: number, body: string, retryAfterMs: number | null): ApiError {
  const problem = problemSchema.safeParse(parseJson(body));
  const fallback =
    STATUS_FALLBACK[status] ??
    (status >= 500 ? 'The server could not process the request.' : 'The server refused the request.');
  return new ApiError('http', {
    status,
    code: problem.success ? problem.data.code : 'http_error',
    detail: (problem.success && (problem.data.detail || problem.data.title)) || fallback,
    errors: problem.success ? problem.data.errors : undefined,
    retryAfterMs,
  });
}

export function networkError(cause: unknown): ApiError {
  return new ApiError('network', {
    code: 'unreachable',
    detail: 'The server could not be reached. Check your connection.',
    cause,
  });
}

export function timeoutError(cause?: unknown): ApiError {
  return new ApiError('network', { code: 'timeout', detail: 'The server took too long to answer.', cause });
}

export function contractError(cause?: unknown): ApiError {
  return new ApiError('contract', {
    code: 'unexpected_response',
    detail: 'The server sent an answer this version of the application does not understand. Reload the page to update it.',
    cause,
  });
}
