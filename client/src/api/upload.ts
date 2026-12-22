import { networkError, timeoutError } from './errors';

export interface UploadProgress {
  readonly sentBytes: number;
  readonly totalBytes: number;
}

export interface UploadRequest {
  readonly url: string;
  readonly form: FormData;
  readonly headers: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  /** Longest time without any sign of progress; large files on slow connections take long overall. */
  readonly stallTimeoutMs: number;
  readonly onProgress?: (progress: UploadProgress) => void;
}

export interface RawResponse {
  readonly status: number;
  readonly body: string;
  readonly retryAfter: string | null;
}

export type UploadTransport = (request: UploadRequest) => Promise<RawResponse>;

/** Posts a form with XMLHttpRequest, because fetch cannot report how much has been sent. */
export const xhrUpload: UploadTransport = (request) =>
  new Promise((resolve, reject) => {
    const { signal, onProgress, stallTimeoutMs } = request;
    if (signal.aborted) return reject(signal.reason);

    const xhr = new XMLHttpRequest();
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    const abort = (): void => xhr.abort();
    const finish = (settle: () => void): void => {
      clearTimeout(stallTimer);
      signal.removeEventListener('abort', abort);
      settle();
    };
    const restartStallTimer = (): void => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        finish(() => reject(timeoutError()));
        xhr.abort();
      }, stallTimeoutMs);
    };

    xhr.upload.onprogress = (event) => {
      restartStallTimer();
      if (event.lengthComputable) onProgress?.({ sentBytes: event.loaded, totalBytes: event.total });
    };
    xhr.onload = () =>
      finish(() =>
        resolve({ status: xhr.status, body: xhr.responseText, retryAfter: xhr.getResponseHeader('Retry-After') }),
      );
    xhr.onerror = (event) => finish(() => reject(networkError(event)));
    xhr.onabort = () => finish(() => reject(signal.aborted ? signal.reason : networkError(undefined)));
    signal.addEventListener('abort', abort, { once: true });

    xhr.open('POST', request.url);
    for (const [name, value] of Object.entries(request.headers)) xhr.setRequestHeader(name, value);
    restartStallTimer();
    xhr.send(request.form);
  });

/** Used where XMLHttpRequest does not exist. It has no progress to report, so it reports none. */
export function fetchUpload(fetcher: typeof fetch): UploadTransport {
  return async ({ url, form, headers, signal, stallTimeoutMs }) => {
    const timeout = AbortSignal.timeout(stallTimeoutMs);
    try {
      const response = await fetcher(url, {
        method: 'POST',
        body: form,
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.any([signal, timeout]),
      });
      return {
        status: response.status,
        body: await response.text(),
        retryAfter: response.headers.get('Retry-After'),
      };
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw timeout.aborted ? timeoutError(error) : networkError(error);
    }
  };
}
