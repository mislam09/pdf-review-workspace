/**
 * Writes THIRD_PARTY_NOTICES.md from the license files of the installed packages:
 *   npm run notices            rewrites the file
 *   npm run notices -- --check fails when the file no longer matches the installed packages, or
 *                              when a build contains something that the file does not mention
 *
 * The lists name what is distributed to users. Build and test tools stay on the developer's
 * machine and are not part of a release, except for the few lines some of them add to the bundle.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as bundle } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = join(root, 'THIRD_PARTY_NOTICES.md');
const read = (path) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n').trim();

/** Packages with code in the browser bundle or in the generated service worker. */
const BROWSER_PACKAGES = [
  'react', 'react-dom', 'scheduler', 'dexie', 'dexie-react-hooks', 'zod', 'lucide-react', 'fflate',
  'pdfjs-dist', 'pdf-lib', '@pdf-lib/standard-fonts', '@pdf-lib/upng', 'pako', 'tslib', '@microsoft/signalr',
  'workbox-core', 'workbox-precaching', 'workbox-routing', 'workbox-strategies', 'workbox-window',
  // The build tools add helpers for loading modules and registering the service worker.
  'vite', 'rolldown', 'vite-plugin-pwa',
];

const ADOBE_FONT_METRICS = `Courier: Copyright (c) 1989, 1990, 1991, 1992, 1993, 1997 Adobe Systems Incorporated. All Rights Reserved.
Helvetica: Copyright (c) 1985, 1987, 1989, 1990, 1997 Adobe Systems Incorporated. All Rights Reserved.
Helvetica is a trademark of Linotype-Hell AG and/or its subsidiaries.
Symbol: Copyright (c) 1985, 1987, 1989, 1990, 1997 Adobe Systems Incorporated. All rights reserved.
Times: Copyright (c) 1985, 1987, 1989, 1990, 1993, 1997 Adobe Systems Incorporated. All Rights Reserved.
Times is a trademark of Linotype-Hell AG and/or its subsidiaries.
ITC Zapf Dingbats: Copyright (c) 1985, 1987, 1988, 1989, 1997 Adobe Systems Incorporated. All Rights Reserved.
ITC Zapf Dingbats is a registered trademark of International Typeface Corporation.

This file and the 14 PostScript(R) AFM files it accompanies may be used, copied, and distributed
for any purpose and without charge, with or without modification, provided that all copyright
notices are retained; that the AFM files are not distributed without this file; that all
modifications to this file or any of the AFM files are prominently noted in the modified file(s);
and that this paragraph is not modified. Adobe Systems has no responsibility or obligation to
support the use of the AFM files.`;

/** Work of others inside those packages that their own license files do not mention. */
const EMBEDDED = [
  {
    name: () => `core-js ${/core-js\/blob\/v([\d.]+)\/LICENSE/.exec(installed('pdfjs-dist/legacy/build/pdf.mjs'))[1]}`,
    inside: 'pdfjs-dist', license: 'MIT', url: 'https://github.com/zloirock/core-js',
    text: () => mitLicense('Copyright (c) 2013–2025 Denis Pushkarev (zloirock.ru)\nCopyright (c) 2025–2026 CoreJS Company (core-js.io)'),
  },
  {
    name: () => 'Streams of PDF.js and XPDF',
    inside: 'pdf-lib', license: 'Apache-2.0', url: 'https://github.com/mozilla/pdf.js',
    text: () => 'Copyright 2012 Mozilla Foundation\nCopyright 1996-2003 Glyph & Cog, LLC\n\nTranslated to TypeScript by the authors of pdf-lib.',
  },
  {
    name: () => 'SVG paths of PDFKit',
    inside: 'pdf-lib', license: 'MIT', url: 'https://github.com/foliojs/pdfkit',
    text: () => mitLicense('Copyright (c) 2014 Devon Govett'),
  },
  {
    name: () => 'base64-arraybuffer',
    inside: 'pdf-lib and @pdf-lib/standard-fonts', license: 'MIT', url: 'https://github.com/niklasvh/base64-arraybuffer',
    text: () => mitLicense('Copyright (c) 2012 Niklas von Hertzen'),
  },
  {
    name: () => 'Adobe Font Metrics for the 14 PDF core fonts',
    inside: '@pdf-lib/standard-fonts', license: 'Adobe', url: 'https://github.com/Hopding/standard-fonts',
    text: () => `${ADOBE_FONT_METRICS}\n\nModification: the metrics were converted to compressed JSON by the authors of that package.`,
  },
  {
    name: () => 'zlib',
    inside: 'pako', license: 'Zlib', url: 'https://zlib.net',
    text: () => {
      const terms = /This software is provided 'as-is'[\s\S]*from any source distribution\./.exec(installed('pako/lib/zlib/README'))[0];
      return `(C) 1995-2013 Jean-loup Gailly and Mark Adler\n(C) 2014-2017 Vitaly Puzrin and Andrey Tupitsin\n\n${terms}`;
    },
  },
];

/** Data and decoders that PDF.js loads at runtime; each keeps the license it was published under. */
const PDFJS_DATA = [
  { title: 'Adobe CMap resources (pdfjs/cmaps)', files: ['cmaps/LICENSE'] },
  { title: 'Foxit fonts (pdfjs/standard_fonts)', files: ['standard_fonts/LICENSE_FOXIT'] },
  { title: 'Liberation fonts (pdfjs/standard_fonts), source at https://github.com/liberationfonts/liberation-1.7-fonts', files: ['standard_fonts/LICENSE_LIBERATION'] },
  { title: 'ICC color profiles (pdfjs/iccs)', files: ['iccs/LICENSE'] },
  { title: 'OpenJPEG decoder (pdfjs/wasm)', files: ['wasm/LICENSE_OPENJPEG', 'wasm/LICENSE_PDFJS_OPENJPEG'] },
  { title: 'JBIG2 decoder (pdfjs/wasm)', files: ['wasm/LICENSE_JBIG2', 'wasm/LICENSE_PDFJS_JBIG2'] },
  { title: 'qcms color management (pdfjs/wasm)', files: ['wasm/LICENSE_QCMS', 'wasm/LICENSE_PDFJS_QCMS'] },
  { title: 'QuickJS (pdfjs/wasm)', files: ['wasm/LICENSE_QUICKJS', 'wasm/LICENSE_PDFJS_QUICKJS'] },
];

const CONTAINER_IMAGES = `Docker downloads these images from their publishers when somebody builds or starts the application. This project does not distribute them, or images built from them.

- The application runs on Microsoft's ASP.NET Core image for Alpine Linux. .NET is under the MIT License; its license and third-party notices are in \`/usr/share/dotnet\` of the image. Alpine Linux consists of packages with licenses of their own, among them the GNU General Public License for BusyBox and apk-tools.
- PostgreSQL is under the PostgreSQL License. Its image is also based on Alpine Linux.
- Caddy, used only by the HTTPS setup, is under the Apache License 2.0.
- The Node.js and .NET SDK images are used for the build. Nothing of them remains in the finished image except the output of the build.

Whoever passes on a finished image also passes on this software and has to follow those licenses.`;

/** NuGet packages do not ship their license text, so theirs is written out here. */
const MICROSOFT_COPYRIGHT = 'Copyright (c) .NET Foundation and Contributors';
const SERVER_PACKAGES = [
  { name: 'Microsoft.EntityFrameworkCore', license: 'MIT', copyright: MICROSOFT_COPYRIGHT, url: 'https://github.com/dotnet/efcore' },
  { name: 'Microsoft.EntityFrameworkCore.Relational', license: 'MIT', copyright: MICROSOFT_COPYRIGHT, url: 'https://github.com/dotnet/efcore' },
  { name: 'Microsoft.EntityFrameworkCore.Abstractions', license: 'MIT', copyright: MICROSOFT_COPYRIGHT, url: 'https://github.com/dotnet/efcore' },
  { name: 'Microsoft.AspNetCore.Identity.EntityFrameworkCore', license: 'MIT', copyright: MICROSOFT_COPYRIGHT, url: 'https://github.com/dotnet/aspnetcore' },
  { name: 'Npgsql', license: 'PostgreSQL', copyright: 'Copyright (c) 2002-2025, Npgsql', url: 'https://github.com/npgsql/npgsql' },
  { name: 'Npgsql.EntityFrameworkCore.PostgreSQL', license: 'PostgreSQL', copyright: 'Copyright (c) 2002-2021, Npgsql', url: 'https://github.com/npgsql/efcore.pg' },
  { name: 'PdfPig', license: 'Apache-2.0', copyright: 'Copyright UglyToad and the PdfPig contributors', url: 'https://github.com/UglyToad/PdfPig',
    // Its NOTICES.txt and the licenses of its external components, copied from the tag of this version.
    notices: 'scripts/licenses/PdfPig.txt' },
];

const POSTGRESQL_LICENSE = `Permission to use, copy, modify, and distribute this software and its documentation
for any purpose, without fee, and without a written agreement is hereby granted,
provided that the above copyright notice and this paragraph and the following two
paragraphs appear in all copies.

IN NO EVENT SHALL NPGSQL BE LIABLE TO ANY PARTY FOR DIRECT, INDIRECT, SPECIAL,
INCIDENTAL, OR CONSEQUENTIAL DAMAGES, INCLUDING LOST PROFITS, ARISING OUT OF THE USE
OF THIS SOFTWARE AND ITS DOCUMENTATION, EVEN IF Npgsql HAS BEEN ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.

NPGSQL SPECIFICALLY DISCLAIMS ANY WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE. THE
SOFTWARE PROVIDED HEREUNDER IS ON AN "AS IS" BASIS, AND Npgsql HAS NO OBLIGATIONS TO
PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR MODIFICATIONS.`;

/** A file of a package that is installed at the top level. */
function installed(path) {
  return read(join(root, 'node_modules', path));
}

function mitLicense(copyright) {
  // The standard text, taken from a package that ships it, with the copyright line replaced.
  return installed('react/LICENSE').replace(/^Copyright .*$/m, copyright);
}

function packageDirectory(name, from) {
  const paths = createRequire(join(from, 'package.json')).resolve.paths(name) ?? [];
  const found = paths.map((path) => join(path, name)).find((path) => existsSync(join(path, 'package.json')));
  if (!found) throw new Error(`${name} is not installed. Run npm ci first.`);
  return found;
}

function browserPackage(name) {
  // pdf-lib brings its own older tslib, which is the copy that ends up in the bundle.
  const directory = packageDirectory(name, name === 'tslib' ? join(root, 'node_modules/pdf-lib') : root);
  const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  const files = readdirSync(directory).filter((file) => /^(licen[cs]e|notice|copyrightnotice)/i.test(file)).sort();
  const repository = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;
  return {
    name,
    version: manifest.version,
    license: String(manifest.license).replace(/^\((.*)\)$/, '$1'),
    url: manifest.homepage ?? repository?.replace(/^git\+/, '').replace(/\.git$/, ''),
    // Vite appends the licenses of its own tools, none of which end up in the bundle.
    texts: files.map((file) => read(join(directory, file)).split('\n# Licenses of bundled dependencies')[0].trim()),
  };
}

const isApacheText = (text) => /^Apache License\s+Version 2\.0/.test(text);
const fenced = (text) => `\`\`\`text\n${text}\n\`\`\``;

function serverVersions() {
  const lock = JSON.parse(read(join(root, 'server/src/PdfReviewWorkspace.Api/packages.lock.json')));
  return Object.assign({}, ...Object.values(lock.dependencies));
}

function build() {
  const packages = BROWSER_PACKAGES.map(browserPackage);
  const pdfjs = packageDirectory('pdfjs-dist', root);
  const versions = serverVersions();
  const apacheText = read(join(pdfjs, 'LICENSE'));

  const sections = packages.map(({ name, version, license, url, texts }) => {
    const own = texts.filter((text) => !isApacheText(text));
    if (name === '@microsoft/signalr') own.push(mitLicense(MICROSOFT_COPYRIGHT));
    if (own.length === 0 && license !== 'Apache-2.0') throw new Error(`${name} has no license text to reproduce.`);
    const body = own.map(fenced);
    if (license === 'Apache-2.0') body.push('The full text of the Apache License 2.0 is at the end of this file.');
    return `### ${name} ${version}\n\n${license} · ${url}\n\n${body.join('\n\n')}`;
  });

  const embeddedSections = EMBEDDED.map(({ name, inside, license, url, text }) => {
    const apache = license === 'Apache-2.0' ? '\n\nThe full text of the Apache License 2.0 is at the end of this file.' : '';
    return `### ${name()}, inside ${inside}\n\n${license} · ${url}\n\n${fenced(text())}${apache}`;
  });

  const dataSections = PDFJS_DATA.map(({ title, files }) => {
    const texts = files.map((file) => read(join(pdfjs, file)));
    const body = texts.map((text) =>
      isApacheText(text) ? 'Apache-2.0. The full text is at the end of this file.' : fenced(text),
    );
    return `### ${title}\n\n${body.join('\n\n')}`;
  });

  const serverSections = SERVER_PACKAGES.map(({ name, license, copyright, url, notices }) => {
    const version = versions[name]?.resolved;
    if (!version) throw new Error(`${name} is not in packages.lock.json.`);
    const text = {
      MIT: () => fenced(mitLicense(copyright)),
      PostgreSQL: () => fenced(`${copyright}\n\n${POSTGRESQL_LICENSE}`),
      'Apache-2.0': () => `${copyright}. The full text of the Apache License 2.0 is at the end of this file.`,
    }[license]();
    const more = notices ? `\n\n${fenced(read(join(root, notices)))}` : '';
    return `### ${name} ${version}\n\n${license} · ${url}\n\n${text}${more}`;
  });

  return `${[
    '# Third-party notices',
    'PDF Review Workspace is released under the MIT License, see https://github.com/mislam09/pdf-review-workspace/blob/main/LICENSE. It is distributed together with the software and data below, which keep their own licenses. This file is generated by `npm run notices`.',
    '## In the browser application',
    ...sections,
    '## Included in the packages above',
    ...embeddedSections,
    '## Data and decoders used by PDF.js',
    ...dataSections,
    '## In the server',
    ...serverSections,
    '## Container images',
    CONTAINER_IMAGES,
    '## Apache License 2.0',
    fenced(apacheText),
  ].join('\n\n')}\n`;
}

/** The package that a module of the bundle came from, as it is called in the headings of the file. */
function originOf(module) {
  const path = module.replace(/^\0/, '').split('?')[0];
  const generatedBy = /^(?:\/@)?(vite-plugin-pwa|vite|rolldown)\//.exec(path)?.[1];
  if (generatedBy) return `${generatedBy} ${browserPackage(generatedBy).version}`;
  if (path.startsWith(join(root, 'client')) && !path.includes('/node_modules/')) return null;
  for (let directory = dirname(path); directory !== dirname(directory); directory = dirname(directory)) {
    const manifest = join(directory, 'package.json');
    // Some packages have further manifests in their folders, which only name the type of the modules.
    const { name, version } = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : {};
    if (name && version) return `${name} ${version}`;
  }
  return path;
}

/** Builds both editions and compares what the bundler put into them with what the file mentions. */
async function findProblems(content) {
  const shipped = new Set();
  const problems = [];
  for (const mode of ['production', 'local-edition']) {
    const outDir = mkdtempSync(join(tmpdir(), 'notices-'));
    const recordModules = {
      name: 'record-modules',
      generateBundle(_, files) {
        for (const { modules = {} } of Object.values(files)) {
          for (const [id, { renderedLength }] of Object.entries(modules)) if (renderedLength > 0) shipped.add(originOf(id));
        }
      },
    };
    try {
      await bundle({
        root: join(root, 'client'), mode, logLevel: 'error', plugins: [recordModules], build: { outDir, emptyOutDir: true },
      });
      // Workbox bundles the service worker by itself. Its modules leave their names in the code.
      for (const file of readdirSync(outDir).filter((name) => /^(sw|workbox-.*)\.js$/.test(name))) {
        for (const [, name] of read(join(outDir, file)).matchAll(/workbox:([a-z-]+):[\d.]+/g)) {
          shipped.add(`workbox-${name} ${browserPackage(`workbox-${name}`).version}`);
        }
      }
      const licenses = readdirSync(join(outDir, 'pdfjs'), { recursive: true }).filter((file) => /LICENSE/.test(file)).sort();
      if (licenses.join() !== PDFJS_DATA.flatMap(({ files }) => files).sort().join()) {
        problems.push(`${mode}: the licenses next to the PDF.js data are ${licenses.join(', ')}`);
      }
      if (`${read(join(outDir, 'third-party-notices.txt'))}\n` !== content) problems.push(`${mode}: ships other notices`);
    } finally {
      rmSync(outDir, { recursive: true });
    }
  }
  shipped.delete(null);
  const mentioned = new Set(BROWSER_PACKAGES.map(browserPackage).map(({ name, version }) => `${name} ${version}`));
  for (const name of shipped) if (!mentioned.has(name)) problems.push(`${name} is in the bundle but not in BROWSER_PACKAGES`);
  for (const name of mentioned) if (!shipped.has(name)) problems.push(`${name} is in BROWSER_PACKAGES but not in the bundle`);
  return problems;
}

const content = build();
if (process.argv.includes('--check')) {
  if (!existsSync(output) || readFileSync(output, 'utf8') !== content) {
    console.error('THIRD_PARTY_NOTICES.md is out of date. Run `npm run notices` and commit the result.');
    process.exit(1);
  }
  const problems = await findProblems(content);
  if (problems.length > 0) {
    console.error(`THIRD_PARTY_NOTICES.md does not describe what is shipped:\n- ${problems.join('\n- ')}`);
    process.exit(1);
  }
  console.log('THIRD_PARTY_NOTICES.md matches the installed packages and both builds.');
} else {
  writeFileSync(output, content);
  console.log(`Wrote ${output}`);
}
