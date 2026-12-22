import { describe, expect, it } from 'vitest';
import { nextZoomStep, previousZoomStep, toScale, zoomPercent } from '../../src/review/zoom';

const letter = { width: 612, height: 792 };
const landscape = { width: 792, height: 612 };

describe('zoomPercent', () => {
  it('fits a page to the width or to both sides of the view', () => {
    expect(zoomPercent({ kind: 'fit-width' }, letter, { width: 816, height: 400 })).toBeCloseTo(100);
    expect(zoomPercent({ kind: 'fit-page' }, letter, { width: 816, height: 528 })).toBeCloseTo(50);
    expect(zoomPercent({ kind: 'fit-page' }, landscape, { width: 528, height: 2000 })).toBeCloseTo(50);
  });

  it('gives pages of different sizes a zoom of their own', () => {
    const view = { width: 1056, height: 816 };
    expect(zoomPercent({ kind: 'fit-width' }, letter, view)).toBeCloseTo(129.4, 1);
    expect(zoomPercent({ kind: 'fit-width' }, landscape, view)).toBeCloseTo(100);
  });

  it('starts at printed size and gets smaller only where the page would not fit', () => {
    expect(zoomPercent({ kind: 'readable' }, letter, { width: 1600, height: 900 })).toBe(100);
    expect(zoomPercent({ kind: 'readable' }, letter, { width: 408, height: 900 })).toBeCloseTo(50);
  });

  it('never enlarges a small page beyond the largest step', () => {
    expect(zoomPercent({ kind: 'fit-width' }, { width: 50, height: 50 }, { width: 2000, height: 2000 })).toBe(400);
  });

  it('keeps a chosen percentage whatever the page and the view are', () => {
    expect(zoomPercent({ kind: 'fixed', percent: 150 }, landscape, { width: 100, height: 100 })).toBe(150);
  });
});

describe('zoom steps', () => {
  it('continues from a fitted value with the next step in either direction', () => {
    expect(nextZoomStep(79.3)).toBe(90);
    expect(previousZoomStep(79.3)).toBe(75);
  });

  it('skips a step that would not change the percentage on screen', () => {
    expect(nextZoomStep(99.7)).toBe(110);
    expect(previousZoomStep(100.4)).toBe(90);
  });

  it('ends at 25% and 400%', () => {
    expect(previousZoomStep(25)).toBeNull();
    expect(nextZoomStep(400)).toBeNull();
  });

  it('shows a page at its printed size at 100%', () => {
    expect(612 * toScale(100)).toBe(8.5 * 96);
  });
});
