import { fileURLToPath } from 'node:url';

export const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));

/** A port used only by the tests, so that a normally installed copy on 8090 can keep running. */
export const APP_PORT = Number(process.env.E2E_APP_PORT ?? 8190);

export const APP_URL = `http://localhost:${APP_PORT}/`;
/** The path GitHub Pages gives a repository called pdf-review-workspace. */
export const LOCAL_EDITION_BASE = '/pdf-review-workspace/';
