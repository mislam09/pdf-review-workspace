import { describe, expect, it } from 'vitest';
import { documentHref, libraryHref, parseRoute } from '../../src/app/routes';

const ID = '01a29fe7-64e9-79bd-888f-2abea64d8f5a';

describe('parseRoute', () => {
  it.each([
    ['', { name: 'library' }],
    ['#', { name: 'library' }],
    [libraryHref, { name: 'library' }],
    [documentHref(ID), { name: 'document', documentId: ID }],
    ['#/invite/ab_C-9', { name: 'invitation', token: 'ab_C-9' }],
    ['#/invite', { name: 'invitation', token: null }],
    ['#/doc/not-an-id', { name: 'unknown' }],
    ['#/doc', { name: 'unknown' }],
    [`${documentHref(ID)}/more`, { name: 'unknown' }],
    ['#/invite/a/b', { name: 'unknown' }],
    ['#/settings', { name: 'unknown' }],
  ])('reads %j', (hash, route) => {
    expect(parseRoute(hash)).toEqual(route);
  });
});
