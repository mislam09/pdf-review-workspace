import {
  AnnotationMode,
  RenderingCancelledException,
  TextLayer,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFPageProxy, PageViewport, RenderTask } from 'pdfjs-dist';
import { useEffect, useEffectEvent, useState, useSyncExternalStore, type RefObject } from 'react';
import type { PdfTextContent } from './engine';

/** The text layer of a page once it is in the document. */
export interface RenderedTextLayer {
  readonly element: HTMLElement;
  /** One element per text item, in the order of PdfHandle.getTextContent(). */
  readonly items: readonly HTMLElement[];
  /** Rotation of the page in degrees; the elements only know their angle on the unrotated page. */
  readonly pageRotation: number;
}

function subscribeToPixelRatio(onChange: () => void): () => void {
  let media: MediaQueryList;
  // Each query only reports leaving one particular ratio, so a new one is needed every time.
  const watch = () => {
    media = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    media.addEventListener('change', handleChange, { once: true });
  };
  const handleChange = () => {
    watch();
    onChange();
  };
  watch();
  return () => media.removeEventListener('change', handleChange);
}

/** Follows browser zoom and moves between displays with different resolutions. */
export function useDevicePixelRatio(): number {
  return useSyncExternalStore(subscribeToPixelRatio, () => window.devicePixelRatio || 1);
}

/**
 * 64 MB of pixel data, and the largest canvas Safari accepts. A page that needs more, at high
 * zoom on a high-density display, is drawn at a lower resolution and stretched.
 */
const MAX_CANVAS_PIXELS = 2 ** 24;

/** Frees the pixels right away; browsers may otherwise hold on to them until garbage collection. */
function releasePixels(canvas: HTMLCanvasElement): void {
  canvas.width = canvas.height = 0;
}

function discardCanvases(host: HTMLElement): void {
  host.querySelectorAll('canvas').forEach(releasePixels);
  host.replaceChildren();
}

/** What was drawn last, or what failed; compared with the current input to derive the state. */
interface CanvasOutcome {
  readonly viewport: PageViewport;
  readonly pixelRatio: number;
  readonly attempt: number;
  readonly error: Error | null;
}

const toError = (reason: unknown) => (reason instanceof Error ? reason : new Error(String(reason)));

/**
 * Draws the page into `hostRef`. The new canvas replaces the old one only when it is complete,
 * so zooming shows the previous picture stretched and never a half-drawn one. Superseded
 * drawing is cancelled.
 */
export function useCanvas(
  hostRef: RefObject<HTMLElement | null>,
  page: PDFPageProxy,
  viewport: PageViewport,
  attempt: number,
): { state: 'rendering' | 'ready' | 'error'; error: Error | null } {
  const pixelRatio = useDevicePixelRatio();
  const [outcome, setOutcome] = useState<CanvasOutcome | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const scale = Math.min(pixelRatio, Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width * scale));
    canvas.height = Math.max(1, Math.round(viewport.height * scale));
    let isCurrent = true;
    let task: RenderTask | null = null;
    // An async function, because PDF.js throws at once when the document was just closed.
    const draw = async () => {
      task = page.render({
        canvas,
        viewport,
        // Canvas sizes are whole numbers. Fitting the page to the canvas exactly, instead of
        // cutting off the fraction, keeps the picture aligned with the layers above it.
        transform: [canvas.width / viewport.width, 0, 0, canvas.height / viewport.height, 0, 0],
        annotationMode: AnnotationMode.ENABLE,
      });
      await task.promise;
    };
    draw().then(
      () => {
        if (!isCurrent) return releasePixels(canvas);
        discardCanvases(host);
        host.append(canvas);
        setOutcome({ viewport, pixelRatio, attempt, error: null });
      },
      (reason: unknown) => {
        releasePixels(canvas);
        if (!isCurrent || reason instanceof RenderingCancelledException) return;
        // An earlier picture of the page would otherwise show through behind the message.
        discardCanvases(host);
        setOutcome({ viewport, pixelRatio, attempt, error: toError(reason) });
      },
    );
    return () => {
      isCurrent = false;
      task?.cancel();
    };
  }, [hostRef, page, viewport, pixelRatio, attempt]);

  useEffect(() => {
    const host = hostRef.current;
    return () => {
      if (host) discardCanvases(host);
      page.cleanup();
    };
  }, [hostRef, page]);

  const isUpToDate =
    outcome?.viewport === viewport && outcome.pixelRatio === pixelRatio && outcome.attempt === attempt;
  if (!isUpToDate) return { state: 'rendering', error: null };
  return { state: outcome.error ? 'error' : 'ready', error: outcome.error };
}

/** Text is measured at a large size, where rounding of glyph widths matters least. */
const TEXT_MEASURING_SCALE = 4;

/**
 * Builds the selectable text of the page inside `hostRef`. It is positioned in percentages and
 * sized by CSS variables, so it is built once per page and follows the zoom without rebuilding,
 * which also keeps the user's selection.
 *
 * Returns undefined while it is being built and null when the page's text cannot be read.
 */
export function useTextLayer(
  hostRef: RefObject<HTMLElement | null>,
  page: PDFPageProxy,
  className: string,
  onError: (error: Error) => void,
): RenderedTextLayer | null | undefined {
  const [built, setBuilt] = useState<{ page: PDFPageProxy; layer: RenderedTextLayer | null } | null>(null);
  const reportError = useEffectEvent(onError);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let isCurrent = true;
    let textLayer: TextLayer | null = null;

    const build = async () => {
      const textContentSource: PdfTextContent = await page.getTextContent();
      if (!isCurrent) return;
      const element = document.createElement('div');
      element.className = className;
      textLayer = new TextLayer({
        textContentSource,
        container: element,
        viewport: page.getViewport({ scale: TEXT_MEASURING_SCALE }),
      });
      // The stylesheet gives the layer exactly the size of the canvas; PDF.js rounds it down.
      element.style.removeProperty('width');
      element.style.removeProperty('height');
      await textLayer.render();
      if (!isCurrent) return;
      host.replaceChildren(element);
      setBuilt({ page, layer: { element, items: textLayer.textDivs, pageRotation: page.rotate } });
    };
    build().catch((reason: unknown) => {
      if (!isCurrent) return;
      setBuilt({ page, layer: null });
      reportError(toError(reason));
    });

    return () => {
      isCurrent = false;
      textLayer?.cancel();
      host.replaceChildren();
    };
  }, [hostRef, page, className]);

  return built?.page === page ? built.layer : undefined;
}
