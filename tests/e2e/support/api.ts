import { randomUUID } from 'node:crypto';
import type { APIRequestContext, APIResponse } from '@playwright/test';

/** Talks to the server directly, as somebody would who ignores the user interface. */
export class DirectApi {
  constructor(private readonly request: APIRequestContext) {}

  /** `path` is relative to /api. State-changing requests carry a valid antiforgery token. */
  async send(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, data?: unknown): Promise<APIResponse> {
    const headers: Record<string, string> = {};
    if (method !== 'GET') {
      const { token, headerName } = (await (await this.request.get('/api/auth/antiforgery')).json()) as {
        token: string;
        headerName: string;
      };
      headers[headerName] = token;
    }
    return this.request.fetch(`/api/${path}`, { method, headers, data });
  }

  async operation(documentId: string, type: string, entityId: string, expectedRevision: number, payload: unknown) {
    const response = await this.send('POST', `documents/${documentId}/operations`, {
      operations: [{ opId: randomUUID(), type, entityId, expectedRevision, payload }],
    });
    return { status: response.status(), body: (await response.json()) as OperationAnswer };
  }
}

export interface OperationAnswer {
  code?: string;
  results?: { status: string; code: string | null }[];
}
