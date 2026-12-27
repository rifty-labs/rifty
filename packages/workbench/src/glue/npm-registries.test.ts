import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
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

/** The embedder's proxy of `https://packages.test`: it answers `/registry/…`, 404 but for `open`. */
const seen: { readonly url: string; readonly headers: string }[] = [];
let server: Server;
let base: string;
beforeAll(async () => {
  server = createServer((request, response) => {
    seen.push({ url: request.url!, headers: JSON.stringify(request.headers) });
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

async function registryWith(npmrc: string) {
  const vfs = new MemoryVfs();
  await vfs.mkdir('/app');
  await vfs.writeFile('/app/.npmrc', npmrc);
  const connected = createProxiedRegistryClient({ proxyPrefix: base });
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
  const { registry, own } = await registryWith('@acme:registry=https://packages.test/npm/\n');
  // The resolver has the packages of the whole host.
  expect(own).toBe(true);
  await registry.getPackument('@acme/open');
  await registry.getPackument('open');
  expect(seen.map(({ url }) => url)).toEqual(['/registry/npm/@acme%2Fopen', '/registry/open']);
});

it('a private package of the connected registry: says that the key was not sent', async () => {
  const { registry } = await registryWith(
    `//registry.npmjs.org/:_authToken=${SECRET}\nregistry=https://registry.npmjs.org/\n`,
  );
  await expect(registry.getPackument('@acme/secret')).rejects.toThrow(
    /^Failed to fetch packument @acme\/secret: 404: the key for https:\/\/registry\.npmjs\.org\/ was not sent, it would pass through the registry proxy$/,
  );
  // The address of `.npmrc`, not the embedder's `https://packages.test`.
  await expect(
    registry.getTarball('https://registry.npmjs.org/@acme/secret/-/secret-1.0.0.tgz'),
  ).rejects.toThrow(/404: the key for https:\/\/registry\.npmjs\.org\/ was not sent/);
});

it('an address that is not one is named without its text', async () => {
  const { registry, own } = await registryWith(`registry=${SECRET}\n`);
  expect(own).toBe(true);
  await expect(registry.getPackument('open')).rejects.toThrow(
    /^the registry of npm's settings is not a URL$/,
  );
});

it.each([
  ['a key', '', `//127.0.0.1:9/:_authToken=${SECRET}\n`, '//127.0.0.1:9/:_authToken'],
  ['a login in the address', `joe:${SECRET}@`, '', 'registry'],
])(
  '%s is refused by its name and its file, before any request',
  async (_name, login, key, says) => {
    const { registry } = await registryWith(`registry=http://${login}127.0.0.1:9/\n${key}`);
    const words = `Not implemented: npm.registry-key (${says} in /app/.npmrc: npm would send a login to http://127.0.0.1:9/, rifty does not yet)`;
    await expect(registry.getPackument('open')).rejects.toThrow(words);
    await expect(registry.getTarball('http://127.0.0.1:9/open.tgz')).rejects.toThrow(
      key === '' ? 'is down' : words,
    );
  },
);

it('a login in the address of the lock is refused by its file', async () => {
  const { registry } = await registryWith('');
  await expect(registry.getTarball(`http://joe:${SECRET}@127.0.0.1:9/open.tgz`)).rejects.toThrow(
    '(resolved in package-lock.json: npm would send a login to http://127.0.0.1:9/, rifty does not yet)',
  );
});
