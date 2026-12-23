// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { draftsOf } from '../../src/review/drafts';
import { ExportDialog } from '../../src/review/ExportDialog';
import { declaresSignature, exportReview } from '../../src/review/exportActions';
import { CommandError } from '../../src/storage/commandError';
import { note } from '../sync/support/fixtures';
import { installBrowserFeatures } from './support/browserFeatures';
import { importLocalDocument } from './support/workspace';

vi.mock('../../src/pdf/engine', () => import('./support/engineStandIn'));
vi.mock('../../src/pdf/PdfPageView', () => import('./support/pageViewStandIn'));
vi.mock('../../src/review/exportActions', () => ({ declaresSignature: vi.fn(), exportReview: vi.fn() }));

let local: Awaited<ReturnType<typeof importLocalDocument>>;
const onClose = vi.fn();

beforeEach(async () => {
  installBrowserFeatures();
  onClose.mockReset();
  vi.mocked(declaresSignature).mockReset().mockResolvedValue(false);
  vi.mocked(exportReview).mockReset().mockResolvedValue('report.zip');
  local = await importLocalDocument();
});

afterEach(cleanup);

async function show() {
  render(<ExportDialog store={local.store} documentId={local.documentId} onClose={onClose} />);
  const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Export' });
  await waitFor(() => expect(submit.disabled).toBe(false));
  return { user: userEvent.setup(), submit };
}

describe('ExportDialog', () => {
  it('exports the chosen format with the marks as they are now', async () => {
    await local.commands.createMark(local.documentId, note('Included'));
    const { user, submit } = await show();
    await user.click(screen.getByRole('radio', { name: 'Review bundle (ZIP)' }));
    await user.click(submit);
    expect(exportReview).toHaveBeenCalledWith(
      local.store,
      expect.objectContaining({ marks: [expect.objectContaining({ body: 'Included' })] }),
      'bundle',
    );
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('starts at the choice, and keeps the focus while it exports once', async () => {
    let finish = (): void => undefined;
    vi.mocked(exportReview).mockReturnValue(new Promise((resolve) => (finish = () => resolve('report.pdf'))));
    const { user, submit } = await show();
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Annotated PDF' }));
    await user.click(submit);
    expect(submit.ariaDisabled).toBe('true');
    expect(document.activeElement).toBe(submit);
    await user.click(submit);
    finish();
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(exportReview).toHaveBeenCalledOnce();
  });

  it('says before exporting what the copy will lack', async () => {
    vi.mocked(declaresSignature).mockResolvedValue(true);
    const drafts = draftsOf(local.store, local.documentId);
    drafts.placeNote({ pageIndex: 0, point: [10, 10], color: 'blue' });
    drafts.changeNoteText('Half a thought');
    await show();
    expect(screen.getByText('You have written text that is not saved yet. It is not included.')).toBeDefined();
    expect(await screen.findByText(/There are no marks in this document/)).toBeDefined();
    expect(await screen.findByText(/signature will not be valid/)).toBeDefined();
  });

  it('stays open with the reason when the export fails', async () => {
    vi.spyOn(console, 'error').mockReturnValue();
    vi.mocked(exportReview).mockRejectedValue(new CommandError('not_found', 'The file is missing on this device.'));
    const { user, submit } = await show();
    await user.click(submit);
    expect(await screen.findByText('The file is missing on this device.')).toBeDefined();
    expect(onClose).not.toHaveBeenCalled();
    expect(submit.disabled).toBe(false);
  });
});
