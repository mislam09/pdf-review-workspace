import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, invitationUrl } from '../../src/api/client';
import { ApiError, parseRetryAfter } from '../../src/api/errors';
import { FakeBrowser, isPush, isUpload } from '../sync/support/fakeBrowser';
import { FakeServer, type ServerUser } from '../sync/support/fakeServer';

let server: FakeServer;
let alice: ServerUser;
let bob: ServerUser;
let browser: FakeBrowser;
let api: ApiClient;

beforeEach(() => {
  server = new FakeServer();
  alice = server.addUser('alice');
  bob = server.addUser('bob');
  browser = new FakeBrowser(server, alice);
  api = new ApiClient({ baseUrl: '/', fetch: browser.fetch });
  api.expectUser(alice.id);
});

const failure = async (promise: Promise<unknown>): Promise<ApiError> => {
  const error: unknown = await promise.then(
    () => new Error('The request was expected to fail'),
    (reason: unknown) => reason,
  );
  if (!(error instanceof ApiError)) throw error;
  return error;
};

const tokenRequests = (): number => browser.count((request) => request.path === 'auth/antiforgery');

describe('requests', () => {
  it('stay below the base path and use the same-origin session', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ documents: [] }));
    await new ApiClient({ baseUrl: '/review/', fetch: fetcher }).listDocuments();
    expect(fetcher).toHaveBeenCalledWith(
      '/review/api/documents',
      expect.objectContaining({ method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error' }),
    );
  });

  it('build invitation links whose token stays in the fragment', () => {
    expect(invitationUrl('abc_123', 'https://review.test', '/app/')).toBe('https://review.test/app/#/invite/abc_123');
  });
});

describe('antiforgery token', () => {
  it('is fetched once and reused', async () => {
    const id = server.addDocument(alice);
    await api.renameDocument(id, 'One');
    await api.renameDocument(id, 'Two');
    expect(tokenRequests()).toBe(1);
    expect(server.document(id).title).toBe('Two');
  });

  it('is replaced once when it has expired', async () => {
    const id = server.addDocument(alice);
    await api.renameDocument(id, 'One');
    server.expireCsrfTokens();
    await api.renameDocument(id, 'Two');
    expect(tokenRequests()).toBe(2);
    expect(server.document(id).title).toBe('Two');
  });

  it('is not requested over and over when the server keeps refusing it', async () => {
    const id = server.addDocument(alice);
    browser.intercept = (request, forward) => {
      if (request.path === 'auth/antiforgery') server.expireCsrfTokens();
      const response = forward();
      if (request.path === 'auth/antiforgery') server.expireCsrfTokens();
      return response;
    };
    expect((await failure(api.renameDocument(id, 'Never'))).code).toBe('csrf_invalid');
    expect(tokenRequests()).toBe(2);
  });

  it('belongs to one account: nothing is sent after another tab signed in as somebody else', async () => {
    const id = server.addDocument(alice, [[bob, 'reviewer']]);
    await api.renameDocument(id, 'One');
    const unauthorized = vi.fn();
    api.onUnauthorized(unauthorized);
    browser.userId = bob.id;
    const error = await failure(api.postOperations(id, [], { actingUserId: alice.id }));
    expect(error).toMatchObject({ kind: 'http', status: 401, code: 'account_changed' });
    expect(unauthorized).toHaveBeenCalledOnce();
    expect(server.document(id).receipts.size).toBe(0);
  });

  it('refuses data of an account the client no longer acts for', async () => {
    const id = server.addDocument(alice, [[bob, 'reviewer']]);
    await api.login({ username: 'bob', password: bob.password });
    expect((await failure(api.postOperations(id, [], { actingUserId: alice.id }))).code).toBe('account_changed');
    expect(browser.count(isPush)).toBe(0);
  });

  it('does not hand over answers that were given to another account', async () => {
    const id = server.addDocument(alice, [[bob, 'reviewer']]);
    const unauthorized = vi.fn();
    api.onUnauthorized(unauthorized);
    browser.userId = bob.id;
    const options = { actingUserId: alice.id };
    for (const request of [api.listDocuments(options), api.getDocument(id, options), api.getSnapshot(id, options)]) {
      expect((await failure(request)).code).toBe('account_changed');
    }
    expect(unauthorized).toHaveBeenCalledTimes(3);
    browser.userId = alice.id;
    expect(await api.listDocuments(options)).toMatchObject([{ id, role: 'owner' }]);
  });

  it('keeps acting for the same account when signing in to another one fails', async () => {
    const id = server.addDocument(alice);
    expect(await failure(api.login({ username: 'bob', password: 'wrong' }))).toMatchObject({ status: 401, code: 'invalid_credentials' });
    await api.renameDocument(id, 'Still Alice');
    await api.postOperations(id, [], { actingUserId: alice.id }).catch((error: ApiError) => expect(error.code).toBe('invalid_batch'));
  });
});

describe('failures', () => {
  it('reports validation errors per field', async () => {
    const error = await failure(api.register({ username: 'dora', displayName: 'Dora', password: 'short' }));
    expect(error).toMatchObject({
      kind: 'http', status: 400, code: 'validation_failed',
      errors: { password: ['Use at least 10 characters.'] },
    });
  });

  it('tells a lost connection from a refusal', async () => {
    browser.offline = true;
    expect(await failure(api.listDocuments())).toMatchObject({ kind: 'network', status: 0, code: 'unreachable' });
    browser.offline = false;
    browser.userId = null;
    expect(await failure(api.listDocuments())).toMatchObject({ kind: 'http', status: 401, code: 'not_authenticated' });
  });

  it('copes with error pages that a proxy produced', async () => {
    browser.intercept = () => new Response('<h1>Bad gateway</h1>', { status: 502, headers: { 'Retry-After': '30' } });
    expect(await failure(api.listDocuments())).toMatchObject({ kind: 'http', status: 502, code: 'http_error', retryAfterMs: 30_000 });
  });

  it.each([
    ['HTML instead of JSON', '<!doctype html>'],
    ['a field with the wrong type', '{"documents":[{"id":7}]}'],
  ])('does not accept %s', async (_name, body) => {
    browser.intercept = () => new Response(body, { status: 200 });
    expect(await failure(api.listDocuments())).toMatchObject({ kind: 'contract', code: 'unexpected_response' });
  });

  it('gives up after the timeout', async () => {
    const slow = new ApiClient({ baseUrl: '/', fetch: browser.fetch, timeoutMs: 10 });
    browser.intercept = () => new Promise(() => undefined);
    expect(await failure(slow.listDocuments())).toMatchObject({ kind: 'network', code: 'timeout' });
  });

  it('waits for a long answer as long as it keeps arriving, but not for one that stops', async () => {
    const text = '{"documents":[]}';
    /** Sends one letter at a time and stops after `length` of them. */
    const patient = (length: number): ApiClient => {
      let sent = 0;
      const fetcher: typeof fetch = async (_input, init) => {
        const letters = new ReadableStream<Uint8Array<ArrayBuffer>>({
          async pull(controller) {
            await new Promise((resolve) => setTimeout(resolve, 15));
            if (sent < length) controller.enqueue(new TextEncoder().encode(text[sent]));
            else if (sent === text.length) controller.close();
            sent += 1;
          },
        });
        // As in a browser, aborting the request also ends the body.
        return new Response(letters.pipeThrough(new TransformStream(), { signal: init?.signal ?? undefined }));
      };
      return new ApiClient({ baseUrl: '/', fetch: fetcher, timeoutMs: 100 });
    };
    expect(await patient(text.length).listDocuments()).toEqual([]);
    expect(await failure(patient(5).listDocuments())).toMatchObject({ kind: 'network', code: 'timeout' });
  });

  it('reads letters that are split between two parts of an answer', async () => {
    const id = server.addDocument(alice);
    server.document(id).title = 'Größe 📐';
    browser.intercept = (_request, forward) => {
      const response = forward();
      const byteByByte = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
        transform: (part, controller) => part.forEach((byte) => controller.enqueue(Uint8Array.of(byte))),
      });
      return new Response(response.body!.pipeThrough(byteByByte));
    };
    expect((await api.getDocument(id)).title).toBe('Größe 📐');
  });

  it('passes a cancellation through as an AbortError', async () => {
    const controller = new AbortController();
    browser.intercept = () => new Promise(() => undefined);
    const request = api.listDocuments({ signal: controller.signal });
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('understands both forms of Retry-After', () => {
    const now = Date.parse('2026-01-05T09:00:00Z');
    expect(parseRetryAfter('12', now)).toBe(12_000);
    expect(parseRetryAfter('Mon, 05 Jan 2026 09:01:00 GMT', now)).toBe(60_000);
    expect(parseRetryAfter('Mon, 05 Jan 2026 08:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfter('soon', now)).toBeNull();
    expect(parseRetryAfter(null, now)).toBeNull();
  });
});

describe('files', () => {
  const file = new Blob(['%PDF-1.7 test'], { type: 'application/pdf' });
  const sha256 = createHash('sha256').update('%PDF-1.7 test').digest('hex');
  const input = { publishKey: '0190c0de-0000-7000-8000-000000000011', title: 'Title', originalName: 'übung.pdf', sha256, file };

  it('uploads the metadata before the file', async () => {
    const document = await api.createDocument(input);
    expect(document).toMatchObject({ title: 'Title', originalName: 'übung.pdf', sha256, publishedAt: null });
    const [upload] = browser.requests.filter(isUpload);
    expect([...(upload!.body as FormData).keys()]).toEqual(['publishKey', 'title', 'originalName', 'sha256', 'file']);
  });

  it('downloads the original and reports progress', async () => {
    const document = await api.createDocument(input);
    const progress = vi.fn();
    const blob = await api.downloadFile(document, { onProgress: progress });
    expect(await blob.text()).toBe('%PDF-1.7 test');
    expect(progress).toHaveBeenLastCalledWith({ receivedBytes: 13, totalBytes: 13 });
  });

  it.each([
    ['changed bytes', '%PDF-1.7 tesT'],
    ['missing bytes', '%PDF-1.7'],
    ['extra bytes', '%PDF-1.7 test and more'],
  ])('refuses a download with %s', async (_name, content) => {
    const document = await api.createDocument(input);
    browser.intercept = () => new Response(content);
    expect(await failure(api.downloadFile(document))).toMatchObject({ kind: 'contract', code: 'checksum_mismatch' });
  });
});
