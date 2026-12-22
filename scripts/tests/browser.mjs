import { createHash, randomUUID } from 'node:crypto';

/** As much of a browser as the tests need: requests with cookies and the antiforgery token. */
export class Browser {
  #cookies = new Map();
  #origin;

  constructor(origin) {
    this.#origin = origin;
  }

  async get(path) {
    return (await this.#request('GET', path)).json();
  }

  async getBytes(path) {
    return Buffer.from(await (await this.#request('GET', path)).arrayBuffer());
  }

  /** Sends an object as JSON, or a form as it is. */
  async post(path, content = {}) {
    const { token } = await this.get('/api/auth/antiforgery');
    const isForm = content instanceof FormData;
    const response = await this.#request('POST', path, {
      body: isForm ? content : JSON.stringify(content),
      headers: { 'X-CSRF-TOKEN': token, ...(isForm ? {} : { 'Content-Type': 'application/json' }) },
    });
    return response.json();
  }

  async share(title, pdf) {
    const form = new FormData();
    form.append('publishKey', randomUUID());
    form.append('title', title);
    form.append('originalName', `${title}.pdf`);
    form.append('sha256', createHash('sha256').update(pdf).digest('hex'));
    form.append('file', new Blob([pdf], { type: 'application/pdf' }), `${title}.pdf`);
    const { id } = await this.post('/api/documents', form);
    return this.post(`/api/documents/${id}/publish/complete`);
  }

  async #request(method, path, { body, headers } = {}) {
    const cookie = Array.from(this.#cookies, ([name, value]) => `${name}=${value}`).join('; ');
    const response = await fetch(new URL(path, this.#origin), { method, body, headers: { ...headers, Cookie: cookie } });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';', 1);
      const separator = pair.indexOf('=');
      this.#cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
    if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${await response.text()}`);
    return response;
  }
}
