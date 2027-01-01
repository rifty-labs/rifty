/** A company's registry beside the page's origin, and what a project of `.npmrc` gets of it. */
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type Page, expect } from '@playwright/test';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from '../../../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { computeIntegrity } from '../../../../packages/npm-client/src/tarball-cache.ts';

export const TOKEN = 'npm_S3cretT0ken';
const BASIC = `Basic ${btoa(`joe:${TOKEN}`)}`;
const NAME = '@acme/secret';

async function tarball(kind: string): Promise<Uint8Array> {
  const files = {
    'package.json': JSON.stringify({ name: NAME, version: '1.0.0' }),
    'index.js': `module.exports = 'from ${kind}';\n`,
  };
  const members = Object.entries(files).flatMap(([file, text]) => {
    const body = new TextEncoder().encode(text);
    return [buildHeader(`package/${file}`, body.length), padToBlock(body)];
  });
  return gzip(concat(...members, TAR_TRAILER));
}

async function listen(answer: (request: IncomingMessage, response: ServerResponse) => unknown) {
  const server = createServer(answer);
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  return {
    port: (server.address() as AddressInfo).port,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/**
 * `/open/` lets a page read it, `/closed/` does not, `/moved/` sends a tarball to another host,
 * `/host/` and `/port/` all they have to another host and to another port. Each wants a key but the
 * place it sends to; `/keyed/` sends a tarball to another port that wants it too, `/within/` within its
 * origin. `asked`: `<path> <key>` of all but preflights.
 */
async function privateRegistry() {
  const asked: string[] = [];
  // Each its own: rifty's cache, as npm's, goes by the integrity.
  const archives: Record<string, Uint8Array> = {};
  for (const kind of ['open', 'closed', 'moved', 'host', 'port', 'keyed', 'within'])
    archives[kind] = await tarball(kind);
  const log = (host: string, { method, url, headers }: IncomingMessage) => {
    if (method !== 'OPTIONS')
      asked.push(`${host}${decodeURIComponent(url!)} ${headers.authorization ?? 'no key'}`);
  };
  const allow = (response: ServerResponse) => {
    response.setHeader('access-control-allow-origin', '*');
    response.setHeader('access-control-allow-headers', 'authorization');
  };
  const packument = async (origin: string, kind: string) => {
    const integrity = await computeIntegrity(archives[kind]!);
    const dist = { tarball: `${origin}/${kind}/secret-1.0.0.tgz`, integrity };
    const versions = { '1.0.0': { name: NAME, version: '1.0.0', dist } };
    return JSON.stringify({ name: NAME, 'dist-tags': { latest: '1.0.0' }, versions });
  };
  const other = await listen(async (request, response) => {
    log('other', request);
    allow(response);
    if (request.method === 'OPTIONS') return response.writeHead(204).end();
    const [, kind, path] = /^\/(moved|host|port|keyed)\/(.*)$/.exec(
      decodeURIComponent(request.url!),
    )!;
    if (kind === 'keyed' && request.headers.authorization !== `Bearer ${TOKEN}`)
      return response.writeHead(401).end();
    if (path !== NAME) return response.end(archives[kind!]);
    response.end(await packument(`http://127.0.0.1:${other.port}`, kind!));
  });
  const own = await listen(async (request, response) => {
    log('', request);
    const [, kind, path] = /^\/(open|closed|moved|host|port|keyed|within)\/(.*)$/.exec(
      decodeURIComponent(request.url!),
    )!;
    if (kind !== 'closed') allow(response);
    if (request.method === 'OPTIONS') return response.writeHead(204).end();
    if (![`Bearer ${TOKEN}`, BASIC].includes(request.headers.authorization ?? ''))
      return response.writeHead(401).end();
    const elsewhere = { host: 'localhost', port: '127.0.0.1' }[kind!];
    if (elsewhere || (kind === 'keyed' && path !== NAME)) {
      const location = `http://${elsewhere ?? '127.0.0.1'}:${other.port}${request.url}`;
      return response.writeHead(302, { location }).end();
    }
    if (kind === 'within' && path === 'secret-1.0.0.tgz')
      return response.writeHead(302, { location: '/within/t.tgz' }).end();
    if (path !== NAME && kind === 'moved')
      return response
        .writeHead(302, { location: `http://localhost:${other.port}/moved/t.tgz` })
        .end();
    if (path !== NAME) return response.end(archives[kind!]);
    response.end(await packument(`http://127.0.0.1:${own.port}`, kind!));
  });
  const close = () => {
    own.close();
    other.close();
  };
  return { asked, address: `//127.0.0.1:${own.port}`, other: other.port, close };
}

export type Lines = (lines: readonly string[]) => Promise<readonly { exit: number; out: string }[]>;

/** `open` starts a host over files of the project; the lines run one after another in its terminal. */
export async function playPrivateRegistry(
  page: Page,
  open: (files: Readonly<Record<string, string>>) => Promise<Lines>,
): Promise<void> {
  const { asked, address, other, close } = await privateRegistry();
  const proxied: string[] = [];
  await page.context().route('**/npm-registry/**', (route) => {
    proxied.push(decodeURIComponent(route.request().url()));
    return route.fulfill({ status: 404 });
  });
  const npmrc = (kind: string, key = 'ACME') =>
    `@acme:registry=http:${address}/${kind}/\n${address}/:_authToken=\${${key}}\n`;
  const login = (kind: string) =>
    `@acme:registry=http:${address.replace('//', `//joe:${TOKEN}@`)}/${kind}/\n`;
  const manifest = JSON.stringify({ dependencies: { [NAME]: '1.0.0' } });
  const print = `console.log(require('${NAME}'))\n`;
  const projects = {
    open: npmrc('open'),
    closed: npmrc('closed'),
    moved: npmrc('moved'),
    keyed: npmrc('keyed'),
    within: npmrc('within'),
    host: login('host'),
    port: login('port'),
    home: '',
  };
  const files: Record<string, string> = {
    'user.npmrc': npmrc('open'),
    'home/npm.cjs': `require('child_process').spawn('npm', ['install'], { stdio: 'inherit' }).on('exit', (code) => process.exit(code));\n`,
  };
  for (const [name, text] of Object.entries(projects)) {
    files[`${name}/package.json`] = manifest;
    files[`${name}/print.cjs`] = print;
    if (text) files[`${name}/.npmrc`] = text;
  }
  try {
    const lines = await open(files);
    const install = async (name: string, key = TOKEN) => {
      asked.length = 0;
      const [installed, lock] = await lines([
        `(cd ${name} && ACME=${key} npm install)`,
        `cat ${name}/package-lock.json`,
      ]);
      expect(installed!.out).not.toContain(TOKEN);
      return { ...installed!, lock: lock!.out, asked: [...asked] };
    };
    const packument = (kind: string, key = `Bearer ${TOKEN}`) => `/${kind}/${NAME} ${key}`;
    const archive = (kind: string) => `/${kind}/secret-1.0.0.tgz Bearer ${TOKEN}`;

    const wrong = await install('open', 'wrong');
    expect(wrong.exit).toBe(1);
    expect(wrong.out).toContain(`401: http:${address}/open/ refused the key it was given`);
    expect(wrong.asked).toEqual([packument('open', 'Bearer wrong')]);

    const own = await install('open');
    expect(own.exit, own.out).toBe(0);
    expect(own.asked).toEqual([packument('open'), archive('open')]);
    expect(own.lock).toContain(`"resolved": "http:${address}/open/secret-1.0.0.tgz"`);
    expect(own.lock).not.toContain(TOKEN);

    const closed = await install('closed');
    expect(closed.exit).toBe(1);
    expect(closed.out).toContain(
      `http:${address}/closed/ is down, or does not let this page read it (CORS)`,
    );

    const moved = await install('moved');
    expect(moved.exit, moved.out).toBe(0);
    expect(moved.asked).toEqual([packument('moved'), archive('moved'), 'other/moved/t.tgz no key']);

    // npm 11.21.3 sends the key to another port of the registry's host and installs
    // (`npm-registry-settings.parity.test.ts`); Chromium keeps it by the origin (compat ⚠️).
    const keyed = await install('keyed');
    expect(keyed.exit, keyed.out).toBe(1);
    expect(keyed.out).toContain(
      `: 401: http:${address}/ sends to http://127.0.0.1:${other}/, which gets no key\n`,
    );
    expect(keyed.asked).toEqual([
      packument('keyed'),
      archive('keyed'),
      'other/keyed/secret-1.0.0.tgz no key',
    ]);
    expect((await lines(['ls -1A keyed']))[0]!.out).toBe('.npmrc\npackage.json\nprint.cjs\n');

    const within = await install('within');
    expect(within.exit, within.out).toBe(0);
    expect(within.asked).toEqual([
      packument('within'),
      archive('within'),
      `/within/t.tgz Bearer ${TOKEN}`,
    ]);

    for (const kind of ['host', 'port']) {
      const sent = await install(kind);
      expect(sent.exit, sent.out).toBe(0);
      expect(sent.asked).toEqual([
        packument(kind, BASIC),
        `other${packument(kind, 'no key')}`,
        `other/${kind}/secret-1.0.0.tgz no key`,
      ]);
    }

    const [copied] = await lines(['mkdir -p ~ && cp user.npmrc ~/.npmrc']);
    expect(copied!.exit, copied!.out).toBe(0);
    const home = await install('home');
    expect(home.exit, home.out).toBe(0);
    expect(home.asked[0]).toBe(packument('open'));

    // A program's npm, the user's file named from the directory it runs in.
    asked.length = 0;
    const [, relayed] = await lines([
      'rm -r home/node_modules home/package-lock.json ~/.npmrc && mkdir home/in',
      `(cd home/in && ACME=${TOKEN} npm_config_userconfig=../../user.npmrc node ../npm.cjs)`,
    ]);
    expect(relayed!.exit, relayed!.out).toBe(0);
    expect(asked[0]).toBe(packument('open'));

    const said = await lines([
      ...['open', 'moved', 'home'].map((name) => `node ${name}/print.cjs`),
      '(cd open && npm config get @acme:registry)',
      `npm config get ${address}/:_authToken`,
    ]);
    expect(said.slice(0, 3).map(({ out }) => out)).toEqual(
      ['open', 'moved', 'open'].map((kind) => `from ${kind}\n`),
    );
    expect(said[3]).toEqual({ exit: 0, out: `http:${address}/open/\n` });
    expect(said[4]).toMatchObject({ exit: 1 });
    expect(said[4]!.out).toContain('option is protected');
    // The common registry, through the proxy: not once.
    expect(proxied).toEqual([]);
  } finally {
    close();
  }
}

/** The proxy at a path of the page names its tarballs by whole addresses, and `.npmrc` has a key for
 * the page's host. */
export async function playProxyOfPage(
  page: Page,
  open: (files: Readonly<Record<string, string>>) => Promise<Lines>,
): Promise<void> {
  const bytes = await tarball('proxy');
  const integrity = await computeIntegrity(bytes);
  const asked: string[] = [];
  await page.context().route('**/npm-registry/**', async (route) => {
    const request = route.request();
    const { pathname, origin } = new URL(request.url());
    asked.push(`${decodeURIComponent(pathname)} ${(await request.allHeaders()).authorization}`);
    if (pathname.endsWith('.tgz')) return route.fulfill({ body: Buffer.from(bytes) });
    const dist = { tarball: `${origin}/npm-registry/secret.tgz`, integrity };
    const versions = { '1.0.0': { name: NAME, version: '1.0.0', dist } };
    return route.fulfill({ json: { name: NAME, 'dist-tags': { latest: '1.0.0' }, versions } });
  });
  const manifest = JSON.stringify({ dependencies: { [NAME]: '1.0.0' } });
  const lines = await open({ 'package.json': manifest });
  const { host } = new URL(page.url());
  const [installed] = await lines([`npm install --//${host}/:_authToken=${TOKEN}`]);
  expect(installed!.exit, installed!.out).toBe(0);
  expect(asked).toEqual([`/npm-registry/${NAME} undefined`, '/npm-registry/secret.tgz undefined']);
}

/** Of each place the origin has stored `text` at, what is before it. */
const storedBefore = (page: Page, text: string): Promise<string[]> =>
  page.evaluate(async (wanted) => {
    const found: string[] = [];
    const look = (stored: string) => {
      const [, ...after] = stored.split(wanted);
      let at = -wanted.length;
      for (const _ of after) {
        at = stored.indexOf(wanted, at + wanted.length);
        found.push(stored.slice(Math.max(0, at - 11), at));
      }
    };
    const walk = async (directory: FileSystemDirectoryHandle): Promise<void> => {
      for await (const [name, handle] of directory.entries()) {
        look(name);
        if (handle.kind === 'directory') await walk(handle as FileSystemDirectoryHandle);
        else look(await (await (handle as FileSystemFileHandle).getFile()).text());
      }
    };
    await walk(await navigator.storage.getDirectory());
    look(JSON.stringify({ ...localStorage }));
    look(JSON.stringify({ ...sessionStorage }));
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        look(JSON.stringify([request.url, ...request.headers]));
        look((await (await cache.match(request))?.text()) ?? '');
      }
    }
    for (const { name } of await indexedDB.databases()) {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name!);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      for (const store of database.objectStoreNames) {
        const rows = await new Promise<unknown[]>((resolve, reject) => {
          const request = database.transaction(store).objectStore(store).getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        look(JSON.stringify(rows));
      }
      database.close();
    }
    return found;
  }, text);

/** `open` keeps the project in the browser's storage; `close` ends the session. */
export async function playStoredKey(
  page: Page,
  open: (files: Readonly<Record<string, string>>) => Promise<Lines>,
  close: () => Promise<void>,
): Promise<void> {
  const registry = await privateRegistry();
  try {
    const lines = await open({
      '.npmrc': `@acme:registry=http:${registry.address}/moved/\n${registry.address}/:_authToken=${TOKEN}\n`,
      'package.json': JSON.stringify({ dependencies: { [NAME]: '1.0.0' } }),
    });
    const [installed] = await lines(['npm install']);
    expect(installed!.exit, installed!.out).toBe(0);
    expect(registry.asked).toContain(`/moved/${NAME} Bearer ${TOKEN}`);
    await close();
    // The lock and npm's record in node_modules.
    expect((await storedBefore(page, `http:${registry.address}/moved/secret-`)).length).toBe(2);
    expect(await storedBefore(page, TOKEN)).toEqual(['_authToken=']);
  } finally {
    registry.close();
  }
}

const COMPANY = 'https://npm.acme.test';
/** What the image's npm asks: guests reach no real loopback, so the page's network answers here. */
export async function playImageNpm(
  page: Page,
  open: (files: Readonly<Record<string, string>>) => Promise<Lines>,
): Promise<void> {
  const keys = new Set<string>();
  await page.context().route(`${COMPANY}/**`, (route) => {
    const request = route.request();
    keys.add(request.headers().authorization ?? 'no key');
    const versions = Object.fromEntries(
      ['1.0.0', '1.1.0'].map((version) => [
        version,
        { name: NAME, version, dist: { tarball: `${COMPANY}/secret-${version}.tgz` } },
      ]),
    );
    const isAudit = request.url().includes('/security/advisories/');
    return route.fulfill({
      headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
      json: isAudit ? {} : { name: NAME, 'dist-tags': { latest: '1.1.0' }, versions },
    });
  });
  const locked = { version: '1.0.0', resolved: `${COMPANY}/secret-1.0.0.tgz` };
  const root = { name: 'app', dependencies: { [NAME]: '^1.0.0' } };
  const packages = { '': root, [`node_modules/${NAME}`]: locked };
  const lines = await open({
    'package.json': JSON.stringify(root),
    'package-lock.json': JSON.stringify({ name: 'app', lockfileVersion: 3, packages }),
    [`node_modules/${NAME}/package.json`]: JSON.stringify({ name: NAME, version: '1.0.0' }),
    '.npmrc': `registry=${COMPANY}/\n//npm.acme.test/:_authToken=${TOKEN}\nupdate-notifier=false\nprogress=false\ncolor=false\n`,
  });
  const [view, outdated, audit] = await lines([
    `npm view ${NAME} version`,
    'npm outdated --json',
    'npm audit',
  ]);
  expect(view).toEqual({ exit: 0, out: '1.1.0\n' });
  expect(outdated!.exit).toBe(1);
  expect(JSON.parse(outdated!.out)).toMatchObject({
    [NAME]: { current: '1.0.0', latest: '1.1.0' },
  });
  expect(audit).toEqual({ exit: 0, out: 'found 0 vulnerabilities\n' });
  expect([...keys]).toEqual([`Bearer ${TOKEN}`]);
}
