// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PageViewport } from 'pdfjs-dist';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIMITS } from '../../src/domain/model';
import { DrawingLayer } from '../../src/pdf/DrawingLayer';
import { openPdf, type PdfHandle } from '../../src/pdf/engine';
import { MarkOverlay } from '../../src/pdf/MarkOverlay';
import { findMarkAt, placeMark, type PageMark } from '../../src/pdf/overlayLayout';
import { PdfPageView } from '../../src/pdf/PdfPageView';
import { linesInRange, quoteFromLines, selectedRange } from '../../src/pdf/textSelection';
import { fixture } from './fixtures';

vi.mock('../../src/pdf/pdfjsAssets', () => import('./nodePdfjsAssets'));

/** jsdom has no layout, so the drawing surface is given the size that the page would have. */
let pageSize = { width: 0, height: 0 };

beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, pageSize.width, pageSize.height));
  Element.prototype.setPointerCapture = () => undefined;
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

async function fixtureViewport(name: string, pageIndex: number, scale: number): Promise<PageViewport> {
  const pdf = await openPdf(fixture(name));
  const viewport = (await pdf.getPage(pageIndex)).getViewport({ scale });
  await pdf.destroy();
  pageSize = { width: viewport.width, height: viewport.height };
  return viewport;
}

const base = { pageIndex: 0, color: 'yellow', resolved: false } as const;
const highlight: PageMark = {
  ...base,
  id: 'highlight',
  number: 1,
  kind: 'highlight',
  geometry: { quads: [[100, 700, 300, 700, 300, 680, 100, 680]] },
};
const area: PageMark = {
  ...base,
  id: 'area',
  number: 2,
  kind: 'area',
  color: 'blue',
  resolved: true,
  geometry: { quad: [80, 720, 400, 720, 400, 600, 80, 600] },
};
const note: PageMark = { ...base, id: 'note', number: 12, kind: 'note', geometry: { point: [200, 690] } };

describe('mark overlay', () => {
  it('offers every mark as a labelled button that Enter and Space activate', async () => {
    const viewport = await fixtureViewport('text-mixed-sizes.pdf', 0, 1);
    const onSelectMark = vi.fn();
    render(
      <MarkOverlay
        placements={[highlight, area, note].map((mark) => placeMark(mark, viewport))}
        size={viewport}
        selectedMarkId="area"
        hoveredMarkId="note"
        onSelectMark={onSelectMark}
      />,
    );
    const buttons = screen.getAllByRole('button');
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Mark 1: yellow highlight on page 1',
      'Mark 2: blue area on page 1, resolved',
      'Mark 12: yellow note on page 1',
    ]);
    expect(buttons.map((button) => button.textContent)).toEqual(['1', '2', '12']);
    expect(buttons.map((button) => button.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
    expect(buttons[2]?.hasAttribute('data-hovered')).toBe(true);
    // Enough of the color for a thin line that still has a contrast of 3:1 on white paper.
    expect(Number(buttons[1]?.querySelector('[stroke-opacity]')?.getAttribute('stroke-opacity'))).toBeGreaterThanOrEqual(0.75);
    // Another mark on the same spot must not cover the number of the selected one.
    expect(screen.getByRole('group', { name: 'Marks on this page' }).lastElementChild?.textContent).toBe('2');

    const user = userEvent.setup();
    await user.tab();
    await user.keyboard('{Enter}');
    await user.tab();
    await user.keyboard(' ');
    await user.keyboard('x');
    // A screen reader sends a click without any position.
    fireEvent.click(buttons[2] as HTMLElement);
    expect(onSelectMark.mock.calls).toEqual([['highlight'], ['area'], ['note']]);
  });

  it('picks the pin first, then the smaller shape, and accepts clicks on number tags', async () => {
    const viewport = await fixtureViewport('text-mixed-sizes.pdf', 0, 1.5);
    const placements = [area, highlight, note].map((mark) => placeMark(mark, viewport));
    const at = (x: number, y: number) => findMarkAt(placements, viewport, { x: x * 1.5, y: (792 - y) * 1.5 })?.id ?? null;
    expect(at(200, 690)).toBe('note');
    expect(at(290, 690)).toBe('highlight');
    expect(at(390, 610)).toBe('area');
    expect(at(500, 500)).toBeNull();
    const tag = placements[0]?.label;
    if (tag?.shape !== 'tag') throw new Error('An area has a number tag');
    expect(findMarkAt(placements, viewport, tag.center)?.id).toBe('area');
  });

  it('picks the closer of two overlapping pins', async () => {
    const viewport = await fixtureViewport('text-mixed-sizes.pdf', 0, 1);
    const other: PageMark = { ...note, id: 'other', geometry: { point: [210, 690] } };
    for (const marks of [[note, other], [other, note]]) {
      const placements = marks.map((mark) => placeMark(mark, viewport));
      expect(findMarkAt(placements, viewport, { x: 207, y: 102 })?.id).toBe('other');
      expect(findMarkAt(placements, viewport, { x: 203, y: 102 })?.id).toBe('note');
    }
  });

  it('draws the pin of a note at the edge of the page completely on the page, and reacts to it there', async () => {
    const viewport = await fixtureViewport('rotated-cropped.pdf', 1, 1.5);
    // The corner of the crop box that is displayed at the top left of this page.
    const placement = placeMark({ ...note, geometry: { point: [50, 70] } }, viewport);
    const { label } = placement;
    if (label.shape !== 'pin') throw new Error('A note has a pin');
    expect(label.radius).toBeCloseTo(9 * 1.5);
    expect(label.center.x).toBeCloseTo(9.5 * 1.5);
    expect(label.center.y).toBeCloseTo(9.5 * 1.5);
    expect(findMarkAt([placement], viewport, { x: label.center.x + 12, y: label.center.y })?.id).toBe('note');
    expect(findMarkAt([placement], viewport, { x: label.center.x + 15, y: label.center.y })).toBeNull();
  });

  it('keeps pins and tags legible when the page is small', async () => {
    const viewport = await fixtureViewport('text-mixed-sizes.pdf', 0, 0.25);
    const pin = placeMark(note, viewport).label;
    const tag = placeMark(highlight, viewport).label;
    expect(pin.shape === 'pin' && pin.radius).toBe(9);
    expect(tag.shape === 'tag' && tag.box.height).toBeCloseTo(12);
  });
});

describe('drawing layer', () => {
  // jsdom has no layout, so there is nothing to scroll.
  beforeEach(() => void Object.assign(Element.prototype, { scrollIntoView: vi.fn() }));

  async function setUp(tool: 'area' | 'note', isOverPin = false) {
    const handlers = { onDraw: vi.fn(), onClickPage: vi.fn() };
    const layerAt = async (zoom: number) => {
      const viewport = await fixtureViewport('text-mixed-sizes.pdf', 0, zoom);
      return <DrawingLayer tool={tool} color="green" viewport={viewport} pageNumber={1} isOverPin={() => isOverPin} {...handlers} />;
    };
    const { rerender } = render(await layerAt(2));
    const rerenderAt = async (zoom: number) => rerender(await layerAt(zoom));
    const layer = screen.getByTestId('drawing-layer');
    const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', clientX: number, clientY: number, rest = {}) =>
      fireEvent[type](layer, { clientX, clientY, button: 0, isPrimary: true, pointerId: 1, ...rest });
    return { ...handlers, layer, pointer, rerenderAt };
  }

  it('turns a drag in any direction into an area in user space', async () => {
    const { pointer, onDraw } = await setUp('area');
    pointer('pointerDown', 300, 400);
    pointer('pointerMove', 200, 300);
    expect(screen.getByTestId('area-preview').getAttribute('width')).toBe('100');
    pointer('pointerUp', 100, 200);
    expect(screen.queryByTestId('area-preview')).toBeNull();
    expect(onDraw).toHaveBeenCalledExactlyOnceWith({
      kind: 'area',
      geometry: { quad: [50, 692, 150, 692, 150, 592, 50, 592] },
    });
  });

  it('keeps an area on the page when the drag leaves it', async () => {
    const { pointer, onDraw } = await setUp('area');
    pointer('pointerDown', 1200, 1500);
    pointer('pointerUp', 5000, 5000);
    expect(onDraw).toHaveBeenCalledExactlyOnceWith({
      kind: 'area',
      geometry: { quad: [600, 42, 612, 42, 612, 0, 600, 0] },
    });
  });

  it('treats a tiny drag as a click', async () => {
    const { pointer, onDraw, onClickPage } = await setUp('area');
    pointer('pointerDown', 300, 400);
    pointer('pointerUp', 303, 402);
    expect(onDraw).not.toHaveBeenCalled();
    expect(onClickPage).toHaveBeenCalledExactlyOnceWith({ x: 303, y: 402 });
  });

  it('cancels a drag with Escape or when the system takes the pointer over', async () => {
    const { pointer, layer, onDraw, onClickPage } = await setUp('area');
    pointer('pointerDown', 100, 100);
    pointer('pointerMove', 300, 300);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('area-preview')).toBeNull();
    pointer('pointerUp', 300, 300);
    pointer('pointerDown', 100, 100);
    fireEvent.pointerCancel(layer);
    pointer('pointerUp', 300, 300);
    expect(onDraw).not.toHaveBeenCalled();
    expect(onClickPage).not.toHaveBeenCalled();
  });

  it('keeps the first corner in place when the zoom changes before the second is set', async () => {
    const { rerenderAt, onDraw, layer } = await setUp('area');
    const user = userEvent.setup();
    layer.focus();
    await user.keyboard('{Enter}{Enter}');
    await rerenderAt(4);
    await user.keyboard('{ArrowRight}{ArrowDown}{Enter}');
    expect(onDraw).toHaveBeenCalledExactlyOnceWith({
      kind: 'area',
      geometry: { quad: [306, 396, 308.5, 396, 308.5, 393.5, 306, 393.5] },
    });
  });

  it('ignores further fingers and other mouse buttons', async () => {
    const { pointer, onDraw } = await setUp('note');
    pointer('pointerDown', 100, 100, { button: 2 });
    pointer('pointerUp', 100, 100, { button: 2 });
    pointer('pointerDown', 100, 100, { isPrimary: false, pointerId: 2 });
    pointer('pointerUp', 100, 100, { isPrimary: false, pointerId: 2 });
    expect(onDraw).not.toHaveBeenCalled();
  });

  it('places a note where the pointer is released, unless a pin is there already', async () => {
    const first = await setUp('note');
    first.pointer('pointerDown', 200, 300);
    first.pointer('pointerUp', 200, 300);
    expect(first.onDraw).toHaveBeenCalledExactlyOnceWith({ kind: 'note', geometry: { point: [100, 642] } });
    cleanup();
    const second = await setUp('note', true);
    second.pointer('pointerDown', 200, 300);
    second.pointer('pointerUp', 200, 300);
    expect(second.onDraw).not.toHaveBeenCalled();
    expect(second.onClickPage).toHaveBeenCalledOnce();
  });

  it('does not place anything while a key is held down', async () => {
    const { layer, onDraw } = await setUp('note');
    layer.focus();
    for (const repeat of [true, true, false, true, true]) fireEvent.keyDown(layer, { key: 'Enter', repeat });
    expect(screen.getByTestId('crosshair')).toBeDefined();
    expect(onDraw).not.toHaveBeenCalled();
    fireEvent.keyDown(layer, { key: 'Enter' });
    expect(onDraw).toHaveBeenCalledOnce();
  });

  it('can be used with the keyboard alone', async () => {
    const { layer, onDraw } = await setUp('area');
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(layer);
    // The first key shows the crosshair in the middle of the page.
    await user.keyboard('{Enter}{Enter}{ArrowRight}{ArrowRight}{Shift>}{ArrowDown}{/Shift}{ArrowDown}{Enter}');
    expect(onDraw).toHaveBeenCalledExactlyOnceWith({
      kind: 'area',
      geometry: { quad: [306, 396, 316, 396, 316, 390.5, 306, 390.5] },
    });
    await user.keyboard('{Enter}{Enter}{ArrowRight}{Escape}');
    expect(screen.queryByTestId('area-preview')).toBeNull();
  });
});

describe('selected text', () => {
  /** A text layer the way PDF.js builds it: one span per run of text and a break after each line. */
  function textLayer(lines: string[][]): HTMLElement {
    const layer = document.createElement('div');
    for (const line of lines) {
      for (const text of line) layer.append(Object.assign(document.createElement('span'), { textContent: text }));
      layer.append(document.createElement('br'));
    }
    document.body.append('before', layer, 'after');
    return layer;
  }

  function select(start: Node, startOffset: number, end: Node, endOffset: number) {
    document.getSelection()?.setBaseAndExtent(start, startOffset, end, endOffset);
  }

  const textOf = (layer: HTMLElement, span: number) => layer.querySelectorAll('span')[span]?.firstChild as Text;

  function selectedQuote(layer: HTMLElement): string | null {
    const range = selectedRange(layer);
    return range && quoteFromLines(linesInRange(range, layer));
  }

  it('quotes exactly what is selected, across runs and lines', () => {
    const layer = textLayer([['A review ', 'mark'], ['is stored'], ['with docu-'], ['ments']]);
    select(textOf(layer, 0), 2, textOf(layer, 2), 2);
    expect(selectedQuote(layer)).toBe('review mark is');
    select(textOf(layer, 3), 5, textOf(layer, 4), 5);
    expect(selectedQuote(layer)).toBe('docu-ments');
  });

  it('leaves out what is selected outside the page', () => {
    const layer = textLayer([['only this'], ['and this']]);
    select(document.body, 0, document.body, document.body.childNodes.length);
    expect(selectedQuote(layer)).toBe('only this and this');
    select(document.body.firstChild as Text, 0, document.body.firstChild as Text, 3);
    expect(selectedQuote(layer)).toBeNull();
    document.getSelection()?.removeAllRanges();
    expect(selectedQuote(layer)).toBeNull();
  });

  it('shortens a very long quote without breaking a character', () => {
    // The cut falls in the middle of the emoji.
    const layer = textLayer([[`${'a'.repeat(LIMITS.maxQuoteLength - 2)}🙂 and more`]]);
    select(textOf(layer, 0), 0, textOf(layer, 0), textOf(layer, 0).length);
    const quote = selectedQuote(layer) ?? '';
    expect(quote).toBe(`${'a'.repeat(LIMITS.maxQuoteLength - 2)}…`);
    expect(quote.isWellFormed()).toBe(true);
  });
});

describe('PdfPageView', () => {
  it('reports a page that cannot be loaded and lets the reader try again', async () => {
    const getPage = vi.fn<PdfHandle['getPage']>().mockRejectedValue(new Error('damaged page'));
    const onError = vi.fn();
    render(
      <PdfPageView
        pdf={{ pageCount: 3, getPage } as unknown as PdfHandle}
        pageIndex={2}
        zoom={1}
        marks={[]}
        selectedMarkId={null}
        tool="select"
        color="yellow"
        onCreate={vi.fn()}
        onSelectMark={vi.fn()}
        onError={onError}
      />,
    );
    const view = screen.getByTestId('pdf-page');
    expect(view.dataset).toMatchObject({ pageIndex: '2', renderState: 'rendering' });
    expect((await screen.findByRole('alert')).textContent).toContain('This page could not be displayed.');
    expect(view.dataset.renderState).toBe('error');
    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error('damaged page'));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(getPage).toHaveBeenCalledTimes(2));
  });
});
