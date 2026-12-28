import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { registerBuiltins } from '@riftydev/io';
import { installHttpRegistry } from '@riftydev/net';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
import { MemoryVfs } from '@riftydev/vfs';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { npmSettings } from './npm-config.ts';
import { projectRegistry } from './npm-registries.ts';
import { createProxiedRegistryClient } from './registry-fetch.ts';

// As every worker entry does.
registerBuiltins([baseBuiltins]);

/** The embedder's proxy of `https://packages.test`: it answers `/registry/…`, 404 but for `open`;
 * `/moved/<status>` is signed and sent to another host, which answers with it. */
const seen: { readonly url: string; readonly headers: string }[] = [];
let server: Server;
let base: string;
beforeAll(async () => {
  server = createServer((request, response) => {
    seen.push({ url: request.url!, headers: JSON.stringify(request.headers) });
    const [, moved] = /^\/moved\/(\d+)/.exec(request.url!) ?? [];
    if (moved) {
      const { port } = server.address() as AddressInfo;
      const location = `http://localhost:${port}/${moved}?signature=${SECRET}`;
      return response.writeHead(302, { location }).end();
    }
    const [, status] = /^\/(\d+)\?/.exec(request.url!) ?? [];
    if (status) return response.writeHead(Number(status)).end();
    const found = /(?:\/|%2F)open(?:-1\.0\.0\.tgz)?$/.test(request.url!);
    response.writeHead(found ? 200 : 404).end('{"name":"open","versions":{}}');
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/registry`;
  installHttpRegistry(JSON.stringify({ origin: 'https://packages.test', base }));
});
afterAll(() => new Promise((closed) => server.close(closed)));
beforeEach(() => {
  seen.length = 0;
});

async function registryWith(npmrc: string, proxyPrefix = base) {
  const vfs = new MemoryVfs();
  await vfs.mkdir('/app');
  await vfs.writeFile('/app/.npmrc', npmrc);
  const connected = createProxiedRegistryClient({ proxyPrefix });
  return projectRegistry(await npmSettings(vfs, { cwd: '/app' }), connected);
}

const SECRET = 'npm_S3cret';
const BASIC = btoa(`joe:${SECRET}`);

it.each([
  ['by default', ''],
  ['by its name', 'registry=https://packages.test/\n'],
  ['npm’s own', 'registry=https://registry.npmjs.org\n'],
  ['with a login', `registry=https://joe:${SECRET}@packages.test/\n`],
])('the proxy serves the connected registry and gets no key: %s', async (_name, line) => {
  const { registry, own } = await registryWith(
    ['packages.test', 'registry.npmjs.org']
      .map((host) => `//${host}/:_authToken=${SECRET}\n//${host}/:_auth=${BASIC}\n`)
      .join('') + line,
  );
  expect(own).toBe(false);
  await registry.getPackument('open');
  for (const host of ['packages.test', 'registry.npmjs.org', `joe:${SECRET}@packages.test`])
    await registry.getTarball(`https://${host}/open/-/open-1.0.0.tgz`, { packageName: 'open' });
  expect(seen.map(({ url }) => url)).toEqual([
    '/registry/open',
    ...Array(3).fill('/registry/open/-/open-1.0.0.tgz'),
  ]);
  for (const { headers } of seen) {
    expect(headers).not.toContain('authorization');
    expect(headers).not.toContain(SECRET);
    expect(headers).not.toContain(BASIC);
  }
});

it('a registry in a directory of the connected host goes through the proxy too', async () => {
  const { registry, own } = await registryWith(
    `@acme:registry=https://packages.test/npm/\n//packages.test/:_authToken=${SECRET}\n`,
  );
  // The resolver has the packages of the whole host.
  expect(own).toBe(true);
  await registry.getPackument('@acme/open');
  await registry.getPackument('open');
  expect(seen.map(({ url }) => url)).toEqual(['/registry/npm/@acme%2Fopen', '/registry/open']);
  for (const { headers } of seen) expect(headers).not.toContain(SECRET);
});

it('a private package of the connected registry: says that the key was not sent', async () => {
  const { registry } = await registryWith(
    `//registry.npmjs.org/:_authToken=${SECRET}\nregistry=https://registry.npmjs.org/\n`,
  );
  await expect(registry.getPackument('@acme/secret')).rejects.toThrow(
    /^Failed to fetch packument @acme\/secret: 404: the key of npm's settings for https:\/\/registry\.npmjs\.org\/ was not sent: the request goes through the registry proxy$/,
  );
  // The address of `.npmrc`, not the embedder's `https://packages.test`.
  await expect(
    registry.getTarball('https://registry.npmjs.org/@acme/secret/-/secret-1.0.0.tgz'),
  ).rejects.toThrow(
    /404: the key of npm's settings for https:\/\/registry\.npmjs\.org\/ was not sent/,
  );
});

it('sends no key anywhere while the whole address of the proxy is unknown', async () => {
  const host = new URL(base).host;
  // A path of a page whose address nobody can read: any host may be the proxy's.
  const { registry } = await registryWith(
    `registry=http://${host}/registry/\n//${host}/:_authToken=${SECRET}\n`,
    '/registry',
  );
  const refusal = `the key of npm's settings for http://${host}/ was not sent: the address of the registry proxy is unknown`;
  await expect(registry.getPackument('open')).rejects.toThrow(refusal);
  await expect(
    registry.getTarball(`http://${host}/registry/open/-/open-1.0.0.tgz`),
  ).rejects.toThrow(refusal);
  expect(seen).toEqual([]);
});

it('the address of the proxy with another scheme is the proxy', async () => {
  const { host } = new URL(base);
  const { registry } = await registryWith(`//${host}/:_authToken=${SECRET}\n`);
  await registry.getTarball(`https://${host}/registry/open/-/open-1.0.0.tgz`);
  expect(seen.map(({ url }) => url)).toEqual(['/registry/open/-/open-1.0.0.tgz']);
  expect(seen[0]!.headers).not.toContain(SECRET);
});

it.each([
  [401, true, ', which gets no key'],
  [403, true, ', which gets no key'],
  [404, true, ', which gets no key'],
  [410, true, ''],
  [404, false, ''],
])('a host the registry sends to answers %i, a key: %s', async (status, hasKey, end) => {
  const { host, port } = new URL(base);
  const key = hasKey ? `//${host}/:_authToken=${SECRET}\n` : '';
  const { registry } = await registryWith(`registry=http://${host}/\n${key}`);
  const at = `http://${host}/moved/${status}`;
  const error = await registry.getTarball(at).catch((failure) => failure);
  expect(error.message).toBe(
    `Failed to fetch tarball ${at}: ${status}: http://${host}/ sends to http://localhost:${port}/${end}`,
  );
  expect(inspect(error)).not.toContain(SECRET);
});

it('a query of the registry’s address is not in the error', async () => {
  const { host } = new URL(base);
  const { registry } = await registryWith(`registry=http://${host}/npm?token=${SECRET}\n`);
  await expect(registry.getPackument('closed')).rejects.toThrow(
    `Failed to fetch packument closed: 404: http://${host}/npm`,
  );
  const error = await registry.getPackument('closed').catch((failure) => failure);
  expect(inspect(error)).not.toContain(SECRET);
});

it('an address that is not one is named without its text', async () => {
  const { registry, own } = await registryWith(`registry=${SECRET}\n`);
  expect(own).toBe(true);
  await expect(registry.getPackument('open')).rejects.toThrow(
    /^the registry of npm's settings is not a URL$/,
  );
});

it.each([`_authToken=${SECRET}я`, `_authToken=${SECRET}\u0001`])(
  'a key that cannot be sent is refused without its text: %j',
  async (key) => {
    const { registry } = await registryWith(
      `registry=http://127.0.0.1:9/\n//127.0.0.1:9/:${key}\n`,
    );
    const error = await registry.getPackument('open').catch((failure) => failure);
    expect(error.message).toBe(
      'the key for http://127.0.0.1:9/ has a character no HTTP header can carry',
    );
    expect(error.cause).toBeUndefined();
  },
);
