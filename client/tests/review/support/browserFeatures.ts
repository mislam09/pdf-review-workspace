/** Gives jsdom the browser features that the review page uses and that jsdom does not have. */
import { Blob } from 'node:buffer';
import { vi } from 'vitest';

/** Room for a page, as the resize observer reports it. */
export const VIEW = { width: 1001, height: 801 };

export function installBrowserFeatures({ narrow = false }: { readonly narrow?: boolean } = {}): void {
  vi.stubGlobal('matchMedia', (query: string) =>
    Object.assign(new EventTarget(), { matches: narrow && query.includes('max-width'), media: query }),
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly report: (entries: readonly { contentRect: typeof VIEW }[]) => void) {}
      observe() {
        this.report([{ contentRect: VIEW }]);
      }
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  // Unlike jsdom's own, this one survives being stored in the database.
  vi.stubGlobal('Blob', Blob);
  vi.stubGlobal('CSS', { escape: (text: string) => text });
  Object.assign(Element.prototype, { scrollIntoView: vi.fn(), scrollTo: vi.fn() });
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
}
