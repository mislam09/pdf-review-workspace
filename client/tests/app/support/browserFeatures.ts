import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { vi } from 'vitest';

/** Node's own FormData, which jsdom hides behind one that only accepts jsdom's files. */
async function nodeFormData(): Promise<typeof FormData> {
  const form = await new Response(new URLSearchParams()).formData();
  return form.constructor as typeof FormData;
}

/**
 * Adds what the application expects from a browser and jsdom does not have. Files have to be
 * Node's, because jsdom's lose their content when IndexedDB copies them.
 */
export async function installBrowserFeatures(): Promise<void> {
  vi.stubGlobal('FormData', await nodeFormData());
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('File', NodeFile);
  // Without it uploads use fetch, which the fake network replaces.
  vi.stubGlobal('XMLHttpRequest', undefined);
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
  };
}
