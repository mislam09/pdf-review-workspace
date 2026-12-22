import type { ZodType } from 'zod';
import type { Operation } from '../domain/operations';
import { sha256Hex } from '../storage/hash';
import {
  antiforgerySchema,
  changesSchema,
  documentListSchema,
  documentSchema,
  invitationAcceptedSchema,
  invitationCreatedSchema,
  invitationPreviewSchema,
  invitationsSchema,
  membersSchema,
  operationsResponseSchema,
  sessionSchema,
  snapshotSchema,
  type ChangesDto,
  type DocumentDto,
  type InvitationDto,
  type InvitationPreviewDto,
  type MemberDto,
  type OperationsResponseDto,
  type SessionDto,
  type SnapshotDto,
} from './contract';
import {
  ApiError,
  contractError,
  httpError,
  isAbortError,
  networkError,
  parseJson,
  parseRetryAfter,
  timeoutError,
} from './errors';
import {
  fetchUpload,
  xhrUpload,
  type RawResponse,
  type UploadProgress,
  type UploadTransport,
} from './upload';

export interface ApiClientOptions {
  /** Path the application is served from, with a trailing slash. */
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  readonly upload?: UploadTransport;
  readonly timeoutMs?: number;
  /** Longest pause without progress while a file is transferred. */
  readonly stallTimeoutMs?: number;
  readonly now?: () => number;
}

export interface RequestOptions {
  readonly signal?: AbortSignal;
  /**
   * The account whose data a state-changing request carries. It is refused on this side if
   * the client meanwhile acts for another account, whatever the session cookie says.
   */
  readonly actingUserId?: string;
}

export interface CreateDocumentInput {
  readonly publishKey: string;
  readonly title: string;
  readonly originalName: string;
  readonly sha256: string;
  readonly file: Blob;
}

export interface DownloadProgress {
  readonly receivedBytes: number;
  readonly totalBytes: number;
}

interface CsrfToken {
  readonly token: string;
  readonly headerName: string;
}

interface JsonRequest extends RequestOptions {
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_STALL_TIMEOUT_MS = 60_000;

const accountChanged = (): ApiError =>
  new ApiError('http', {
    status: 401,
    code: 'account_changed',
    detail: 'Another account signed in to this server in this browser. Sign in again to continue.',
  });

/**
 * Typed access to the server's HTTP API. Every response is validated against the versioned
 * contract before anything else sees it.
 */
export class ApiClient {
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly uploader: UploadTransport;
  private readonly timeoutMs: number;
  private readonly stallTimeoutMs: number;
  private readonly now: () => number;

  private csrf: CsrfToken | null = null;
  private expectedUserId: string | null = null;
  private readonly unauthorizedListeners = new Set<(error: ApiError) => void>();

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? import.meta.env.BASE_URL;
    this.fetcher = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.uploader =
      options.upload ?? (typeof XMLHttpRequest === 'undefined' ? fetchUpload(this.fetcher) : xhrUpload);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.stallTimeoutMs = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * States which account the caller acts for. The session cookie is shared by all tabs, so
   * another tab can sign in as somebody else at any time. Antiforgery tokens are bound to an
   * identity: a cached one stops working after such a switch, and a new one is only accepted
   * here once the server confirms that the session still belongs to this account.
   */
  expectUser(userId: string | null): void {
    this.expectedUserId = userId;
    this.csrf = null;
  }

  /** Called when the server reports that the session is missing, expired or someone else's. */
  onUnauthorized(listener: (error: ApiError) => void): () => void {
    this.unauthorizedListeners.add(listener);
    return () => this.unauthorizedListeners.delete(listener);
  }

  // Session

  getSession(options?: RequestOptions): Promise<SessionDto> {
    return this.get('auth/session', sessionSchema, options);
  }

  register(
    input: { readonly username: string; readonly displayName: string; readonly password: string },
    options?: RequestOptions,
  ): Promise<SessionDto> {
    return this.signInWith(() => this.send('POST', 'auth/register', sessionSchema, { ...options, body: input }));
  }

  login(
    input: { readonly username: string; readonly password: string },
    options?: RequestOptions,
  ): Promise<SessionDto> {
    return this.signInWith(() => this.send('POST', 'auth/login', sessionSchema, { ...options, body: input }));
  }

  async logout(options?: RequestOptions): Promise<void> {
    await this.send('POST', 'auth/logout', null, options);
    this.expectUser(null);
  }

  // Documents

  async listDocuments(options?: RequestOptions): Promise<DocumentDto[]> {
    return (await this.get('documents', documentListSchema, options)).documents;
  }

  getDocument(documentId: string, options?: RequestOptions): Promise<DocumentDto> {
    return this.get(documentPath(documentId), documentSchema, options);
  }

  async createDocument(
    input: CreateDocumentInput,
    options: RequestOptions & { readonly onProgress?: (progress: UploadProgress) => void } = {},
  ): Promise<DocumentDto> {
    const form = new FormData();
    // The server checks these before it reads the file, so they have to come first.
    form.append('publishKey', input.publishKey);
    form.append('title', input.title);
    form.append('originalName', input.originalName);
    form.append('sha256', input.sha256);
    form.append('file', input.file, input.originalName);
    return this.withCsrf(options, async (headers) => {
      const response = await this.uploader({
        url: this.url('documents'),
        form,
        headers: { Accept: 'application/json', ...headers },
        signal: options.signal ?? new AbortController().signal,
        stallTimeoutMs: this.stallTimeoutMs,
        onProgress: options.onProgress,
      });
      return this.parse(response, documentSchema);
    });
  }

  renameDocument(documentId: string, title: string, options?: RequestOptions): Promise<DocumentDto> {
    return this.send('PATCH', documentPath(documentId), documentSchema, { ...options, body: { title } });
  }

  deleteDocument(
    documentId: string,
    options: RequestOptions & { readonly onlyIfUnpublished?: boolean } = {},
  ): Promise<void> {
    const query = options.onlyIfUnpublished ? '?onlyIfUnpublished=true' : '';
    return this.send('DELETE', `${documentPath(documentId)}${query}`, null, options);
  }

  completePublish(documentId: string, options?: RequestOptions): Promise<DocumentDto> {
    return this.send('POST', `${documentPath(documentId)}/publish/complete`, documentSchema, options);
  }

  /** Downloads the original and refuses it unless its bytes match the document's SHA-256. */
  async downloadFile(
    document: Pick<DocumentDto, 'id' | 'sha256' | 'sizeBytes'>,
    options: RequestOptions & { readonly onProgress?: (progress: DownloadProgress) => void } = {},
  ): Promise<Blob> {
    const stall = new AbortController();
    let timer = setTimeout(() => stall.abort(), this.stallTimeoutMs);
    const bytes = new Uint8Array(document.sizeBytes);
    let receivedBytes = 0;
    try {
      const response = await this.fetcher(this.url(`${documentPath(document.id)}/file`), {
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal: options.signal ? AbortSignal.any([options.signal, stall.signal]) : stall.signal,
      });
      if (!response.ok) {
        throw this.failure({
          status: response.status,
          body: await response.text(),
          retryAfter: response.headers.get('Retry-After'),
        });
      }
      const reader = response.body?.getReader();
      for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
        clearTimeout(timer);
        timer = setTimeout(() => stall.abort(), this.stallTimeoutMs);
        if (receivedBytes + part.value.length > bytes.length) throw checksumMismatch();
        bytes.set(part.value, receivedBytes);
        receivedBytes += part.value.length;
        options.onProgress?.({ receivedBytes, totalBytes: document.sizeBytes });
      }
    } catch (error) {
      if (stall.signal.aborted) throw timeoutError(error);
      throw error instanceof ApiError || isAbortError(error) ? error : networkError(error);
    } finally {
      clearTimeout(timer);
    }
    if (receivedBytes !== bytes.length || (await sha256Hex(bytes)) !== document.sha256) throw checksumMismatch();
    return new Blob([bytes], { type: 'application/pdf' });
  }

  // Review data

  getSnapshot(documentId: string, options?: RequestOptions): Promise<SnapshotDto> {
    return this.get(`${documentPath(documentId)}/snapshot`, snapshotSchema, options);
  }

  getChanges(documentId: string, after: number, limit: number, options?: RequestOptions): Promise<ChangesDto> {
    return this.get(`${documentPath(documentId)}/changes?after=${after}&limit=${limit}`, changesSchema, options);
  }

  postOperations(
    documentId: string,
    operations: readonly Operation[],
    options?: RequestOptions,
  ): Promise<OperationsResponseDto> {
    return this.send('POST', `${documentPath(documentId)}/operations`, operationsResponseSchema, {
      ...options,
      body: { operations },
    });
  }

  // Members and invitations

  async listMembers(documentId: string, options?: RequestOptions): Promise<MemberDto[]> {
    return (await this.get(`${documentPath(documentId)}/members`, membersSchema, options)).members;
  }

  removeMember(documentId: string, userId: string, options?: RequestOptions): Promise<void> {
    return this.send('DELETE', `${documentPath(documentId)}/members/${encodeURIComponent(userId)}`, null, options);
  }

  createInvitation(
    documentId: string,
    role: InvitationDto['role'],
    options?: RequestOptions,
  ): Promise<{ invitation: InvitationDto; token: string }> {
    return this.send('POST', `${documentPath(documentId)}/invitations`, invitationCreatedSchema, {
      ...options,
      body: { role },
    });
  }

  async listInvitations(documentId: string, options?: RequestOptions): Promise<InvitationDto[]> {
    return (await this.get(`${documentPath(documentId)}/invitations`, invitationsSchema, options)).invitations;
  }

  revokeInvitation(documentId: string, invitationId: string, options?: RequestOptions): Promise<void> {
    const path = `${documentPath(documentId)}/invitations/${encodeURIComponent(invitationId)}`;
    return this.send('DELETE', path, null, options);
  }

  previewInvitation(token: string, options?: RequestOptions): Promise<InvitationPreviewDto> {
    return this.send('POST', 'invitations/preview', invitationPreviewSchema, { ...options, body: { token } });
  }

  acceptInvitation(
    token: string,
    options?: RequestOptions,
  ): Promise<{ document: DocumentDto; alreadyMember: boolean }> {
    return this.send('POST', 'invitations/accept', invitationAcceptedSchema, { ...options, body: { token } });
  }

  // Plumbing

  private url(path: string): string {
    return `${this.baseUrl}api/${path}`;
  }

  private async get<T>(path: string, schema: ZodType<T>, options: RequestOptions = {}): Promise<T> {
    return this.parse(await this.exchange('GET', path, options), schema);
  }

  /** Sends a state-changing request. A null schema means that the response has no body. */
  private send(method: string, path: string, schema: null, request?: JsonRequest): Promise<void>;
  private send<T>(method: string, path: string, schema: ZodType<T>, request?: JsonRequest): Promise<T>;
  private send<T>(
    method: string,
    path: string,
    schema: ZodType<T> | null,
    request: JsonRequest = {},
  ): Promise<T | void> {
    return this.withCsrf(request, async (headers) => {
      const response = await this.exchange(method, path, { ...request, headers });
      if (schema !== null) return this.parse(response, schema);
      if (!isSuccess(response.status)) throw this.failure(response);
    });
  }

  /** Runs a request with the antiforgery header, once more with a new token if it had expired. */
  private async withCsrf<T>(
    { signal, actingUserId }: RequestOptions,
    request: (headers: Readonly<Record<string, string>>) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      const { token, headerName } = await this.csrfToken(signal);
      if (actingUserId !== undefined && actingUserId !== this.expectedUserId) throw accountChanged();
      try {
        return await request({ [headerName]: token });
      } catch (error) {
        if (!(error instanceof ApiError) || !error.is(400, 'csrf_invalid')) throw error;
        this.csrf = null;
        if (attempt === 2) throw error;
      }
    }
  }

  private async csrfToken(signal: AbortSignal | undefined): Promise<CsrfToken> {
    if (this.csrf) return this.csrf;
    const { expectedUserId } = this;
    const token = await this.get('auth/antiforgery', antiforgerySchema, { signal });
    if (expectedUserId !== null) {
      const session = await this.getSession({ signal });
      if (session.user?.id !== expectedUserId) {
        const error = session.authenticated ? accountChanged() : httpError(401, '', null);
        this.reportUnauthorized(error);
        throw error;
      }
    }
    // A sign-in or sign-out that finished meanwhile has made this token useless.
    if (this.expectedUserId === expectedUserId) this.csrf = token;
    return token;
  }

  /** A sign-in may start from any identity, and from then on only the new one is expected. */
  private async signInWith(request: () => Promise<SessionDto>): Promise<SessionDto> {
    const previous = this.expectedUserId;
    this.expectUser(null);
    try {
      const session = await request();
      this.expectUser(session.user?.id ?? null);
      return session;
    } catch (error) {
      this.expectUser(previous);
      throw error;
    }
  }

  private async exchange(method: string, path: string, request: JsonRequest): Promise<RawResponse> {
    const { signal, body, headers } = request;
    const timeout = AbortSignal.timeout(this.timeoutMs);
    try {
      const response = await this.fetcher(this.url(path), {
        method,
        headers: {
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      return {
        status: response.status,
        body: await response.text(),
        retryAfter: response.headers.get('Retry-After'),
      };
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      throw timeout.aborted ? timeoutError(error) : networkError(error);
    }
  }

  private parse<T>(response: RawResponse, schema: ZodType<T>): T {
    if (!isSuccess(response.status)) throw this.failure(response);
    const parsed = schema.safeParse(parseJson(response.body));
    if (!parsed.success) throw contractError(parsed.error);
    return parsed.data;
  }

  private failure(response: RawResponse): ApiError {
    const error = httpError(response.status, response.body, parseRetryAfter(response.retryAfter, this.now()));
    if (error.status === 401 && error.code !== 'invalid_credentials') this.reportUnauthorized(error);
    return error;
  }

  private reportUnauthorized(error: ApiError): void {
    this.csrf = null;
    for (const listener of this.unauthorizedListeners) listener(error);
  }
}

function documentPath(documentId: string): string {
  return `documents/${encodeURIComponent(documentId)}`;
}

function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

function checksumMismatch(): ApiError {
  return new ApiError('contract', {
    code: 'checksum_mismatch',
    detail: 'The downloaded file does not match the original on the server, so it was not kept. Try again.',
  });
}

/** Link for an invitation. The token is in the fragment, which browsers never send to a server. */
export function invitationUrl(token: string, origin: string, baseUrl: string = import.meta.env.BASE_URL): string {
  return `${origin}${baseUrl}#/invite/${token}`;
}
