import { fileURLToPath } from 'node:url';

export const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));

/** Ports used only by the tests, so a normally installed copy on 8090 can keep running. */
export const APP_PORT = Number(process.env.E2E_APP_PORT ?? 8190);
export const LOCAL_EDITION_PORT = Number(process.env.E2E_LOCAL_PORT ?? 8191);

export const APP_URL = `http://localhost:${APP_PORT}/`;
export const LOCAL_EDITION_BASE = '/pdf-review-workspace/';
export const LOCAL_EDITION_URL = `http://localhost:${LOCAL_EDITION_PORT}${LOCAL_EDITION_BASE}`;
