import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LIMITS } from '../../src/domain/model';
import { Importer, type ImportState } from '../../src/library/importer';
import { ProfileStore } from '../../src/storage/profileStore';
import { StorageError } from '../../src/storage/errors';
import { fixture } from '../pdf/fixtures';
import { openTestDb } from '../sync/support/fixtures';

vi.mock('../../src/pdf/pdfjsAssets', () => import('../pdf/nodePdfjsAssets'));

const pdfFile = (name: string): File => new File([fixture(name) as Uint8Array<ArrayBuffer>], name, { type: 'application/pdf' });

let store: ProfileStore;
let importer: Importer;

beforeEach(async () => {
  store = ProfileStore.local(await openTestDb());
  importer = new Importer(store);
});

const storedNames = async () => (await store.listDocuments()).map(({ document }) => document.originalName).sort();

describe('Importer', () => {
  it('stores the exact bytes and the facts it found', async () => {
    const [document] = await importer.open([pdfFile('text-mixed-sizes.pdf')]);
    expect(document).toMatchObject({ title: 'text-mixed-sizes', originalName: 'text-mixed-sizes.pdf', pageCount: 5 });
    expect(await store.readFileBytes(document!.id)).toEqual(fixture('text-mixed-sizes.pdf'));
  });

  it('gives every refused file its own reason and keeps the good ones', async () => {
    const names = ['image-only.pdf', 'encrypted-user-password.pdf', 'corrupt.pdf', 'empty.pdf', 'pages-251.pdf', 'rotated-cropped.pdf'];
    const added = await importer.open(names.map(pdfFile));

    expect(added.map(({ originalName }) => originalName)).toEqual(['image-only.pdf', 'rotated-cropped.pdf']);
    expect(await storedNames()).toEqual(['image-only.pdf', 'rotated-cropped.pdf']);
    const { failures, checking } = importer.state;
    expect(checking).toBeNull();
    expect(failures.map(({ fileName }) => fileName)).toEqual(names.slice(1, 5));
    expect(failures.map(({ message }) => message)).toEqual([
      expect.stringMatching(/password/),
      expect.stringMatching(/not a readable PDF/),
      'The file is empty.',
      expect.stringMatching(/250 pages/),
    ]);
  });

  it('refuses a file over the size limit without reading it', async () => {
    const file = pdfFile('image-only.pdf');
    Object.defineProperty(file, 'size', { value: LIMITS.maxFileBytes + 1 });
    const read = vi.spyOn(file, 'arrayBuffer');
    await importer.open([file]);
    expect(importer.state.failures[0]?.message).toMatch(/largest file this application can open is/);
    expect(read).not.toHaveBeenCalled();
  });

  it('explains full storage and leaves nothing behind', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(store, 'importDocument').mockRejectedValue(new StorageError('quota'));
    await importer.open([pdfFile('image-only.pdf')]);
    expect(importer.state.failures[0]?.message).toMatch(/no storage space left/);
    expect(await storedNames()).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });

  it('counts files that are added while others are being checked', async () => {
    const seen: ImportState['checking'][] = [];
    importer.subscribe(() => seen.push(importer.state.checking));
    await Promise.all([importer.open([pdfFile('image-only.pdf')]), importer.open([pdfFile('rotated-cropped.pdf')])]);
    expect(seen.filter((checking) => checking !== null)).toEqual([
      { fileName: 'image-only.pdf', position: 1, total: 2 },
      { fileName: 'rotated-cropped.pdf', position: 2, total: 2 },
    ]);
  });

  it('stops when cancelled, reports no failure and can be used again', async () => {
    const running = importer.open([pdfFile('image-only.pdf'), pdfFile('rotated-cropped.pdf')]);
    importer.cancel();
    expect(await running).toEqual([]);
    expect(importer.state).toEqual({ checking: null, failures: [] });
    expect(await importer.open([pdfFile('image-only.pdf')])).toHaveLength(1);
    expect(await storedNames()).toEqual(['image-only.pdf']);
  });
});
