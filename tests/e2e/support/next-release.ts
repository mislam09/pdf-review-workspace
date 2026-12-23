import { APP_URL } from './environment';

/** Files whose text can name other files of the build. */
const TEXT = /^(text\/(html|css|javascript)|application\/javascript)/;

/**
 * The running release under the file names a following one would have. A build names its files
 * after their content, so to a browser and its service worker a new release is exactly this:
 * another list of files, with new names for what changed and nothing left under the old ones.
 */
export class NextRelease {
  private constructor(private readonly names: ReadonlyMap<string, string>) {}

  static async read(): Promise<NextRelease> {
    const serviceWorker = await (await fetch(new URL('sw.js', APP_URL))).text();
    const files = [...serviceWorker.matchAll(/url:"assets\/([^"]+)"/g)].map(([, name = '']) => name);
    if (files.length === 0) throw new Error('The service worker lists no files of the build.');
    return new NextRelease(new Map(files.map((name) => [name, name.replace(/(\.[^.]+)$/, '-next$1')])));
  }

  /** Where the running server has the file. What the next release does not contain is asked for in vain. */
  pathOnServer(path: string): string {
    if (!path.startsWith('/assets/')) return path;
    const requested = path.slice('/assets/'.length);
    for (const [name, next] of this.names) if (next === requested) return `/assets/${name}`;
    return this.names.has(requested) ? `/assets/removed/${requested}` : path;
  }

  isRewritten(contentType: string | undefined): boolean {
    return TEXT.test(contentType ?? '');
  }

  rewrite(text: string): string {
    let result = text.replace(/(url:"index\.html",revision:")[^"]*/, '$1next');
    for (const [name, next] of this.names) result = result.replaceAll(name, next);
    return result;
  }
}
