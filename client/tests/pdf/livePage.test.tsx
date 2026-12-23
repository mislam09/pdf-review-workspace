// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RenderingCancelledException } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { StrictMode, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { openPdf, type PdfHandle } from '../../src/pdf/engine';
import type { PageMark } from '../../src/pdf/overlayLayout';
import { PdfPageView } from '../../src/pdf/PdfPageView';
import { fixture } from './fixtures';
import { PAGE_ORIGIN, installPageLayout } from './pageLayout';

vi.mock('../../src/pdf/pdfjsAssets', () => import('./nodePdfjsAssets'));

interface Drawing {
  readonly canvas: HTMLCanvasElement;
  finish(): Promise<void>;
  fail(error: Error): Promise<void>;
}

let pdf: PdfHandle;
let drawings: Drawing[];
let cleanUpPage: Mock<() => boolean>;

/** The page view in Strict Mode, with a real document whose drawing the test controls. */
function show(props: Partial<ComponentProps<typeof PdfPageView>> = {}) {
  const handlers = { onCreate: vi.fn(), onSelectMark: vi.fn(), onError: vi.fn(), onRendered: vi.fn() };
  const view = (changes: Partial<ComponentProps<typeof PdfPageView>> = {}) => (
    <StrictMode>
      <PdfPageView
        pdf={pdf}
        pageIndex={0}
        zoom={1}
        marks={[]}
        selectedMarkId={null}
        tool="highlight"
        color="yellow"
        {...handlers}
        {...props}
        {...changes}
      />
      <aside>Text beside the page</aside>
    </StrictMode>
  );
  const { rerender, unmount } = render(view());
  return { ...handlers, unmount, update: (changes: Partial<ComponentProps<typeof PdfPageView>>) => rerender(view(changes)) };
}

const page = () => screen.getByTestId('pdf-page');
const pageCanvases = () => page().querySelectorAll('canvas');

beforeEach(async () => {
  installPageLayout();
  drawings = [];
  pdf = await openPdf(fixture('text-mixed-sizes.pdf'));
  cleanUpPage = vi.fn(() => true);
  for (let pageIndex = 0; pageIndex < 2; pageIndex++) {
    const proxy = await pdf.getPage(pageIndex);
    proxy.cleanup = cleanUpPage;
    proxy.render = vi.fn<typeof proxy.render>(({ canvas }) => {
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const settle = (settleNow: () => void) => act(async () => settleNow());
      drawings.push({ canvas: canvas as HTMLCanvasElement, finish: () => settle(resolve), fail: (error) => settle(() => reject(error)) });
      return { promise, cancel: () => reject(new RenderingCancelledException('superseded')) } as never;
    });
  }
});

afterEach(async () => {
  cleanup();
  document.getSelection()?.removeAllRanges();
  await pdf.destroy();
});

async function showReady(props?: Partial<ComponentProps<typeof PdfPageView>>) {
  const shown = show(props);
  await waitFor(() => expect(page().querySelector('span')).not.toBeNull());
  await drawings.at(-1)?.finish();
  expect(page().dataset.renderState).toBe('ready');
  return shown;
}

describe('drawing the page', () => {
  it('shows a new picture only when it is complete and frees the pixels of all others', async () => {
    const { update, unmount, onRendered } = await showReady();
    // Strict Mode mounted the page twice, so its first drawing was superseded.
    const [cancelled, first] = drawings;
    expect(cancelled?.canvas.width).toBe(0);
    expect(first?.canvas.width).toBe(612);
    expect([...pageCanvases()]).toEqual([first?.canvas]);

    update({ zoom: 1.5 });
    update({ zoom: 2 });
    expect(page().dataset.renderState).toBe('rendering');
    expect([...pageCanvases()]).toEqual([first?.canvas]);
    const [skipped, last] = drawings.slice(2);
    await last?.finish();
    expect([...pageCanvases()]).toEqual([last?.canvas]);
    expect([first, skipped, last].map((drawing) => drawing?.canvas.width)).toEqual([0, 0, 1224]);
    expect(onRendered).toHaveBeenCalledTimes(2);

    cleanUpPage.mockClear();
    unmount();
    expect(last?.canvas.width).toBe(0);
    expect(cleanUpPage).toHaveBeenCalledOnce();
  });

  it('offers to try again when drawing fails, without the old picture behind the message', async () => {
    const { update, onError } = await showReady();
    update({ zoom: 2 });
    await drawings.at(-1)?.fail(new Error('damaged image'));
    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error('damaged image'));
    expect(pageCanvases()).toHaveLength(0);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    await drawings.at(-1)?.finish();
    expect(page().dataset.renderState).toBe('ready');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('survives a document that is closed while its page is still shown', async () => {
    const { update, onError } = await showReady();
    const proxy = await pdf.getPage(0);
    vi.mocked(proxy.render).mockImplementation(() => {
      throw new TypeError('The document is closed');
    });
    update({ zoom: 2 });
    await waitFor(() => expect(page().dataset.renderState).toBe('error'));
    await waitFor(() => expect(onError).toHaveBeenCalledWith(new TypeError('The document is closed')));

    await pdf.destroy();
    update({ pageIndex: 1 });
    await waitFor(() => expect(page().dataset).toMatchObject({ pageIndex: '1', renderState: 'error' }));
  });
});

describe('selecting a mark', () => {
  const marks = [100, 400].map((y, index): PageMark => ({
    id: `mark-${index}`,
    number: index + 1,
    pageIndex: 0,
    color: 'blue',
    resolved: false,
    kind: 'area',
    geometry: { quad: [100, y + 50, 200, y + 50, 200, y, 100, y] },
  }));

  it('scrolls to it when it was selected elsewhere, but leaves the page still when it was clicked there', async () => {
    const scrollIntoView = vi.fn();
    Object.assign(Element.prototype, { scrollIntoView });
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private readonly report: (entries: object[]) => void) {}
        observe() {
          queueMicrotask(() => this.report([{ isIntersecting: true, intersectionRatio: 0.4 }]));
        }
        disconnect() {}
      },
    );
    const { onSelectMark, update } = await showReady({ marks, tool: 'select' });
    const select = (id: string) => act(async () => update({ selectedMarkId: id }));

    fireEvent.click(page(), { clientX: PAGE_ORIGIN.x + 150, clientY: PAGE_ORIGIN.y + 792 - 125, detail: 1 });
    expect(onSelectMark).toHaveBeenLastCalledWith('mark-0');
    await select('mark-0');
    expect(scrollIntoView).not.toHaveBeenCalled();

    await select('mark-1');
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'nearest', inline: 'nearest' });
    // Selecting the first one again, now elsewhere, counts as such.
    await select('mark-0');
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(scrollIntoView.mock.contexts.map((element) => (element as Element).getAttribute('data-mark-id'))).toEqual(['mark-1', 'mark-0']);
  });
});

describe('selecting text with a mouse', () => {
  const LINES = [
    'A review mark is stored separately from the page it refers to.',
    'The original file never changes, so its checksum stays the same',
    'however many comments are added. Each mark keeps the corners of',
  ] as const;

  /** Middle of a line in the window, from the baseline that the fixture's manifest gives for it. */
  const lineY = (line: number) => PAGE_ORIGIN.y + 792 - 672 + line * 18 - 5;
  const CHARACTER = 5.5;
  const TEXT_LEFT = PAGE_ORIGIN.x + 60;
  const LEFT_MARGIN = PAGE_ORIGIN.x + 20;
  const RIGHT_MARGIN = PAGE_ORIGIN.x + 590;
  const spanOf = (text: string) => screen.getByText(text);
  const textOf = (text: string) => spanOf(text).firstChild as Text;

  const send = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', target: Element, clientX: number, clientY: number, rest = {}) =>
    fireEvent[type](target, { clientX, clientY, button: 0, pointerType: 'mouse', ...rest });

  it('starts and ends on the nearest line when the pointer is in the margins', async () => {
    const { onCreate } = await showReady();
    send('pointerDown', page(), LEFT_MARGIN, lineY(0));
    send('pointerMove', page(), 300, lineY(1));
    send('pointerUp', page(), RIGHT_MARGIN, lineY(1));
    expect(onCreate).toHaveBeenCalledOnce();
    const [shape, quote, pageIndex] = onCreate.mock.calls[0] as Parameters<ComponentProps<typeof PdfPageView>['onCreate']>;
    expect(quote).toBe(`${LINES[0]} ${LINES[1]}`);
    expect(pageIndex).toBe(0);
    // PDF.js places text to a hundredth of a percent, so a tenth of a point is as close as it gets.
    const toTenths = (value: number) => Math.round(value * 10) / 10;
    expect(shape.kind === 'highlight' && shape.geometry.quads.map((quad) => [quad[0], quad[2]].map(toTenths))).toEqual(
      LINES.slice(0, 2).map((line) => [60, 60 + line.length * CHARACTER]),
    );
    expect(document.getSelection()?.isCollapsed).toBe(true);
  });

  it('works backwards from the right margin', async () => {
    const { onCreate } = await showReady();
    send('pointerDown', page(), RIGHT_MARGIN, lineY(2));
    send('pointerUp', spanOf(LINES[2]), TEXT_LEFT + 'however many comments '.length * CHARACTER, lineY(2));
    expect(onCreate.mock.calls[0]?.[1]).toBe('are added. Each mark keeps the corners of');
  });

  it('does not reach beyond the line when the pointer leaves the page', async () => {
    const { onCreate } = await showReady();
    const aside = screen.getByText('Text beside the page');
    send('pointerDown', spanOf(LINES[1]), TEXT_LEFT + 4 * CHARACTER, lineY(1));
    // What the browser does by itself: select from the press on, and then into the other text.
    document.getSelection()?.setBaseAndExtent(textOf(LINES[1]), 4, textOf(LINES[1]), 20);
    document.getSelection()?.extend(aside.firstChild as Text, 6);
    send('pointerMove', aside, PAGE_ORIGIN.x + 700, lineY(1));
    send('pointerUp', aside, PAGE_ORIGIN.x + 700, lineY(1));
    expect(onCreate.mock.calls[0]?.[1]).toBe(LINES[1].slice(4));
  });

  it('leaves the selection to the browser while the pointer is on text', async () => {
    const { onCreate } = await showReady();
    send('pointerDown', spanOf(LINES[0]), TEXT_LEFT, lineY(0));
    document.getSelection()?.setBaseAndExtent(textOf(LINES[0]), 2, textOf(LINES[0]), 13);
    send('pointerUp', spanOf(LINES[0]), TEXT_LEFT + 200, lineY(0));
    expect(onCreate.mock.calls[0]?.[1]).toBe('review mark');
  });

  it('keeps the start of a selection that begins at the very edge of a line', async () => {
    const { onCreate } = await showReady();
    // Less than a pixel beside the text, browsers report the text as the target.
    send('pointerDown', spanOf(LINES[0]), TEXT_LEFT - 0.5, lineY(0));
    // What Chrome then does by itself: it moves the start to a line further down.
    document.getSelection()?.setBaseAndExtent(textOf(LINES[1]), 2, textOf(LINES[1]), 8);
    send('pointerUp', spanOf(LINES[1]), TEXT_LEFT + 8 * CHARACTER, lineY(1));
    expect(onCreate.mock.calls[0]?.[1]).toBe(`${LINES[0]} ${LINES[1].slice(0, 8)}`.trim());
  });

  it.each([
    ['Escape is pressed', () => fireEvent.keyDown(document.body, { key: 'Escape' })],
    // macOS opens the menu for a click with Control held, and sends no release.
    ['the context menu opens', () => fireEvent.contextMenu(page())],
    ['the window loses focus', () => fireEvent.blur(window)],
  ])('creates nothing when %s during the drag', async (_, interrupt) => {
    const { onCreate } = await showReady();
    send('pointerDown', page(), LEFT_MARGIN, lineY(0));
    send('pointerMove', page(), RIGHT_MARGIN, lineY(1));
    const root = document.documentElement;
    expect(root.className).not.toBe('');
    interrupt();
    expect(root.className).toBe('');
    send('pointerUp', page(), RIGHT_MARGIN, lineY(1));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('gives text outside the page back to the browser when the page goes away during a drag', async () => {
    const { unmount } = await showReady();
    send('pointerDown', page(), LEFT_MARGIN, lineY(0));
    unmount();
    expect(document.documentElement.className).toBe('');
  });

  it('leaves selecting with a finger to the system', async () => {
    const { onCreate } = await showReady();
    send('pointerDown', page(), LEFT_MARGIN, lineY(0), { pointerType: 'touch' });
    send('pointerUp', page(), RIGHT_MARGIN, lineY(1), { pointerType: 'touch' });
    expect(onCreate).not.toHaveBeenCalled();
    expect(document.getSelection()?.isCollapsed).toBe(true);
  });

  const mark: PageMark = {
    id: 'mark',
    number: 1,
    pageIndex: 0,
    color: 'yellow',
    resolved: false,
    kind: 'highlight',
    geometry: { quads: [[60, 681, 200, 681, 200, 670, 60, 670]] },
  };

  it('takes a press with a slight movement as a click on the mark, not as a one-letter highlight', async () => {
    const { onCreate, onSelectMark } = await showReady({ marks: [mark] });
    vi.useFakeTimers();
    try {
      const text = spanOf(LINES[0]);
      send('pointerDown', text, TEXT_LEFT + 20, lineY(0));
      document.getSelection()?.setBaseAndExtent(textOf(LINES[0]), 3, textOf(LINES[0]), 4);
      send('pointerUp', text, TEXT_LEFT + 23, lineY(0));
      fireEvent.click(text, { clientX: TEXT_LEFT + 23, clientY: lineY(0), detail: 1 });
      vi.runAllTimers();
    } finally {
      vi.useRealTimers();
    }
    expect(onSelectMark).toHaveBeenCalledExactlyOnceWith('mark');
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('highlights the word of a double click and the line of a triple click, but not both', async () => {
    const { onCreate, onSelectMark } = await showReady();
    vi.useFakeTimers();
    try {
      const text = spanOf(LINES[0]);
      const at = { clientX: TEXT_LEFT + 20, clientY: lineY(0) };
      for (const [detail, start, end] of [[1, 2, 2], [2, 2, 8], [3, 0, LINES[0].length]] as const) {
        send('pointerDown', text, at.clientX, at.clientY);
        document.getSelection()?.setBaseAndExtent(textOf(LINES[0]), start, textOf(LINES[0]), end);
        send('pointerUp', text, at.clientX, at.clientY);
        fireEvent.click(text, { ...at, detail });
        vi.advanceTimersByTime(100);
      }
      expect(onCreate).not.toHaveBeenCalled();
      vi.runAllTimers();
    } finally {
      vi.useRealTimers();
    }
    expect(onCreate).toHaveBeenCalledOnce();
    expect(onCreate.mock.calls[0]?.[1]).toBe(LINES[0]);
    // The first of the three clicks was an ordinary one.
    expect(onSelectMark).toHaveBeenCalledExactlyOnceWith(null);
  });
});
