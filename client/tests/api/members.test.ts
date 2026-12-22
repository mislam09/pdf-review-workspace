import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ApiClient } from '../../src/api/client';

/** Response bodies shared with the server's own contract tests. */
const fixture = (name: string): string =>
  readFileSync(new URL(`../../../contracts/v1/${name}.json`, import.meta.url), 'utf8');

function clientAnswering(body: string | null) {
  const requests: { method: string; url: string; body: unknown; csrf: string | null }[] = [];
  const api = new ApiClient({
    baseUrl: '/',
    fetch: async (input, init) => {
      if (String(input).endsWith('/auth/antiforgery')) return Response.json({ token: 'csrf', headerName: 'X-CSRF-TOKEN' });
      const csrf = new Headers(init?.headers).get('X-CSRF-TOKEN');
      requests.push({ method: init?.method ?? 'GET', url: String(input), body: init?.body && JSON.parse(String(init.body)), csrf });
      return new Response(body, { status: body === null ? 204 : 200 });
    },
  });
  return { api, requests };
}

const TOKEN = 'the-secret-of-an-invitation';

it.each<[string, string | null, (api: ApiClient) => Promise<unknown>, object, object | undefined]>([
  ['lists members', 'members', (api) => api.listMembers('doc'), { method: 'GET', url: '/api/documents/doc/members', csrf: null }, undefined],
  ['removes a member', null, (api) => api.removeMember('doc', 'user'), { method: 'DELETE', url: '/api/documents/doc/members/user', csrf: 'csrf' }, undefined],
  ['invites', 'invitation-created', (api) => api.createInvitation('doc', 'reviewer'), { method: 'POST', url: '/api/documents/doc/invitations', csrf: 'csrf' }, { role: 'reviewer' }],
  ['lists invitations', 'invitations', (api) => api.listInvitations('doc'), { method: 'GET', url: '/api/documents/doc/invitations', csrf: null }, undefined],
  ['revokes an invitation', null, (api) => api.revokeInvitation('doc', 'invitation'), { method: 'DELETE', url: '/api/documents/doc/invitations/invitation', csrf: 'csrf' }, undefined],
  ['previews an invitation without its secret in the URL', 'invitation-preview', (api) => api.previewInvitation(TOKEN), { method: 'POST', url: '/api/invitations/preview', csrf: 'csrf' }, { token: TOKEN }],
  ['accepts an invitation without its secret in the URL', 'invitation-accepted', (api) => api.acceptInvitation(TOKEN), { method: 'POST', url: '/api/invitations/accept', csrf: 'csrf' }, { token: TOKEN }],
])('%s', async (_name, response, call, expected, body) => {
  const { api, requests } = clientAnswering(response && fixture(response));
  const result = await call(api);
  expect(requests).toMatchObject([expected]);
  expect(requests[0]?.body).toEqual(body);
  if (response === null) return expect(result).toBeUndefined();
  const sent: unknown = JSON.parse(fixture(response));
  // Lists are unwrapped; everything else is passed on as it came.
  expect(Array.isArray(result) ? Object.values(sent as object)[0] : sent).toEqual(result);
});
