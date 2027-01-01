/** Whose packages npm 11.21.3 and rifty's npm install by the registries and keys of npm's settings. */
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { computeIntegrity } from '../../packages/npm-client/src/tarball-cache.ts';
import {
  type Files,
  type NpmBesideRifty,
  npmBesideRifty,
  tarballOf,
} from './fixtures/npm-beside-rifty.ts';

const TOKEN = 'npm_S3cretT0ken';
const PASSWORD = Buffer.from(TOKEN).toString('base64');
const BASIC = Buffer.from(`joe:${TOKEN}`).toString('base64');
const SECRETS = [TOKEN, PASSWORD, BASIC];
const NAMES = ['@acme/secret', 'plain'];
const DEPENDENCIES = { '@acme/secret': '1.0.0', plain: '1.0.0' };
/** The fixture gives npm the common registry by this variable, which is over any file. */
const FROM_FILES = 'npm_config_registry= ';

type Name =
  | 'own'
  | 'files'
  | 'split'
  | 'moved'
  | 'closed'
  | 'toHost'
  | 'toPort'
  | 'within'
  | 'closedPort';
/** Each by its address; `asked` gets `<name> <path> <key>`. */
const at = {} as Record<Name, string>;
const asked: string[] = [];
const servers: Server[] = [];
let beside: NpmBesideRifty;

interface Rules {
  readonly needsKey?: true;
  readonly tarballs?: Name;
  readonly movedTo?: Name;
  /** `movedTo` is asked by the same host's name: another port of it, or the same origin. */
  readonly sameHost?: true;
  /** All of it is at another origin. */
  readonly goesTo?: () => string;
}

/** Beside `/npm/`; its tarballs are at `tarballs`, where that is another registry. */
async function serve(name: Name, rules: Rules) {
  const files = new Map<string, Uint8Array | string>();
  const server = createServer((request, response) => {
    const path = decodeURIComponent(request.url!.slice(1));
    const key = request.headers.authorization ?? '';
    asked.push(`${name} ${path} ${key.replace(TOKEN, '<token>').replace(BASIC, '<basic>')}`);
    if (rules.needsKey && key !== `Bearer ${TOKEN}` && key !== `Basic ${BASIC}`)
      return response.writeHead(401).end('{"error":"no key"}');
    const { movedTo, goesTo } = rules;
    if (goesTo) return response.writeHead(302, { location: `${goesTo()}${request.url}` }).end();
    if (movedTo && path.startsWith('npm/') && path.endsWith('.tgz')) {
      // `elsewhere` is another host by its name: npm keeps the key on another port of the same one.
      const to = rules.sameHost ? at[movedTo] : elsewhere(movedTo);
      const moved =
        movedTo === name
          ? path.replace(/^npm\//, 'old/')
          : path.replace(`/${name}-`, `/${movedTo}-`);
      const location = `${to}/${moved}`;
      return response.writeHead(302, { location }).end();
    }
    if (path.startsWith('page/')) return response.end('<html>');
    const found = files.get(path.replace(/^(?:npm|old)\//, ''));
    return response.writeHead(found ? 200 : 404).end(found ?? '{}');
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  servers.push(server);
  at[name] = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const origin = rules.movedTo ?? rules.tarballs ?? name;
  for (const id of NAMES) {
    const manifest = { name: id, version: '1.0.0', description: `from ${origin}` };
    const bytes = await tarballOf(manifest);
    const path = `${id}/-/${rules.tarballs ?? name}-1.0.0.tgz`;
    files.set(path, bytes);
    const tarball = `${at[rules.tarballs ?? name]}/npm/${path}`;
    const version = { ...manifest, dist: { tarball, integrity: await computeIntegrity(bytes) } };
    const tags = { latest: '1.0.0' };
    files.set(id, JSON.stringify({ name: id, 'dist-tags': tags, versions: { '1.0.0': version } }));
  }
}
const elsewhere = (name: Name) => at[name].replace('127.0.0.1', 'localhost');

beforeAll(async () => {
  const common = { '1.0.0': { description: 'from common' } };
  beside = await npmBesideRifty({ '@acme/secret': common, plain: common });
  await serve('own', { needsKey: true });
  await serve('files', {});
  await serve('split', { needsKey: true, tarballs: 'files' });
  await serve('moved', { needsKey: true, movedTo: 'files' });
  await serve('closed', { needsKey: true, movedTo: 'own' });
  await serve('toHost', { needsKey: true, goesTo: () => elsewhere('files') });
  await serve('toPort', { needsKey: true, goesTo: () => at.files });
  await serve('within', { needsKey: true, movedTo: 'within', sameHost: true });
  await serve('closedPort', { needsKey: true, movedTo: 'own', sameHost: true });
});
afterAll(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  await beside?.close();
});

/** `//host/npm/:<key>` of `.npmrc`. */
const keyed = (name: Name, key: string, path = '/npm/') =>
  `${at[name].replace('http:', '')}${path}:${key}\n`;
const scope = (name: Name) => `@acme:registry=${at[name]}/npm/\n`;
const withLogin = (name: Name) => scope(name).replace('//', `//joe:${TOKEN}@`);

/** A lock whose packages are at `base`, with the tarballs of `name`. */
function lockAt(base: string, name: Name, names = NAMES): string {
  const locked = names.map((id) => [
    `node_modules/${id}`,
    { version: '1.0.0', resolved: `${base}/${id}/-/${name}-1.0.0.tgz` },
  ]);
  const dependencies = Object.fromEntries(names.map((id) => [id, '1.0.0']));
  const root = { name: 'app', version: '1.0.0', dependencies };
  const packages = { '': root, ...Object.fromEntries(locked) };
  return JSON.stringify({ name: 'app', version: '1.0.0', lockfileVersion: 3, packages });
}

interface Row {
  readonly files?: Files;
  readonly lines: readonly string[];
  /** rifty's words, where the exit code is npm's 1. */
  readonly says?: RegExp;
  /** The project's own lock has the key. */
  readonly isKeyInLock?: true;
}
const REINSTALL = 'rm -rf node_modules package-lock.json';
const ROWS: Readonly<Record<string, () => Row>> = {
  'a scope with a token from the environment': () => ({
    files: { '.npmrc': scope('own') + keyed('own', '_authToken=${TOKEN}') },
    lines: [`TOKEN=${TOKEN} npm install`, `rm -rf node_modules; TOKEN=${TOKEN} npm ci`],
  }),
  'the common registry': () => ({
    files: {
      '.npmrc': `registry=${at.own}/npm/\n${keyed('own', `_authToken=${TOKEN}`, '/')}`,
    },
    lines: [`${FROM_FILES}npm install`],
  }),
  _auth: () => ({
    files: { '.npmrc': scope('own') + keyed('own', `_auth=${BASIC}`) },
    lines: ['npm install'],
  }),
  'username and _password': () => ({
    files: {
      '.npmrc': scope('own') + keyed('own', 'username=joe') + keyed('own', `_password=${PASSWORD}`),
    },
    lines: ['npm install'],
  }),
  'user:pass@ in the address is not for the tarball': () => ({
    files: { '.npmrc': withLogin('own') },
    lines: ['npm install'],
    says: /401: there is no key for <own>\/$/m,
  }),
  'user:pass@ stays out of the lock': () => ({
    files: { '.npmrc': withLogin('split') },
    lines: ['npm install'],
  }),
  'a key of another path': () => ({
    files: { '.npmrc': scope('own') + keyed('own', `_authToken=${TOKEN}`, '/other/') },
    lines: ['npm install'],
    says: /401: there is no key for <own>\/npm\/$/m,
  }),
  'no key': () => ({
    files: { '.npmrc': scope('own') },
    lines: ['npm install'],
    says: /401: there is no key for <own>\/npm\/$/m,
  }),
  'a wrong key': () => ({
    files: { '.npmrc': scope('own') + keyed('own', `_authToken=bad_${TOKEN}`) },
    lines: ['npm install'],
    says: /401: <own>\/npm\/ refused the key it was given$/m,
  }),
  ...Object.fromEntries(
    ['_authToken', '_auth', 'username=joe\n_password', 'username', '_password'].map((key) => [
      `a key that does not say whose it is: ${key.replace('\n', ', ')}`,
      () => ({
        files: { '.npmrc': `registry=${at.own}/npm/\n${key}=${PASSWORD}\n` },
        lines: [`${FROM_FILES}npm install`],
        says: /^username$|^_password$/.test(key)
          ? /`(?:username|_password)` is not allowed in project config$/m
          : /`(\w+)` must be renamed to `\/\/<own>\/npm\/:\1` in project config$/m,
      }),
    ]),
  ),
  'a key without a host under an empty one': () => ({
    files: { 'home/.npmrc': `_authToken=${TOKEN}\n`, '.npmrc': '_authToken=\n' },
    lines: ['HOME=$PWD/home npm install'],
    says: /`_authToken` must be renamed to .* in user config$/m,
  }),
  'an empty registry': () => ({
    files: { '.npmrc': 'registry=\n' },
    lines: [`${FROM_FILES}npm install`],
    says: /the registry of npm's settings is not a URL$/m,
  }),
  'a page in place of a package': () => ({
    files: { '.npmrc': `@acme:registry=${at.files}/page/\n` },
    lines: ['npm install'],
    says: /is not valid JSON: <files>\/page\/$/m,
  }),
  'the tarball is beside the registry on its host': () => ({
    files: {
      '.npmrc': scope('own') + keyed('own', `_authToken=${TOKEN}`),
      'package.json': JSON.stringify({ dependencies: { '@acme/secret': '1.0.0' } }),
      'package-lock.json': lockAt(`${at.own}/old`, 'own', ['@acme/secret']),
    },
    lines: ['npm ci'],
  }),
  ...Object.fromEntries(
    [
      ['another host', () => elsewhere('files')],
      ['another port of its host', () => at.files],
    ].map(([where, base]) => [
      `the lock has the package at ${where}: it gets no key`,
      () => ({
        files: {
          '.npmrc': scope('own') + keyed('own', `_authToken=${TOKEN}`),
          'package.json': JSON.stringify({ dependencies: { '@acme/secret': '1.0.0' } }),
          'package-lock.json': lockAt(`${(base as () => string)()}/npm`, 'files', ['@acme/secret']),
        },
        lines: ['npm ci', 'rm -rf node_modules; npm install'],
      }),
    ]),
  ),
  'an alias: its tarball is not of the scope': () => {
    const alias = { foo: 'npm:@acme/secret@1.0.0' };
    const lock = JSON.parse(lockAt(`${at.own}/old`, 'own', ['@acme/secret']));
    const { '': root, 'node_modules/@acme/secret': locked } = lock.packages;
    lock.packages = {
      '': { ...root, dependencies: alias },
      'node_modules/foo': { name: '@acme/secret', ...locked },
    };
    return {
      files: {
        '.npmrc': scope('own') + keyed('own', `_authToken=${TOKEN}`),
        'package.json': JSON.stringify({ name: 'app', version: '1.0.0', dependencies: alias }),
        'package-lock.json': JSON.stringify(lock),
      },
      lines: ['npm ci'],
    };
  },
  'a key of the scope in the path': () => ({
    files: { '.npmrc': scope('own') + keyed('own', `_authToken=${TOKEN}`, '/npm/@acme/') },
    lines: ['npm install'],
    says: /401: there is no key for <own>\/npm\/$/m,
  }),
  uninstall: () => ({
    files: { '.npmrc': scope('own') + keyed('own', `_authToken=${TOKEN}`) },
    lines: ['npm install', 'rm -rf node_modules; npm uninstall plain'],
  }),
  'the registry is down': () => ({
    files: { '.npmrc': '@acme:registry=http://127.0.0.1:9/\n' },
    lines: ['npm install'],
    says: /http:\/\/127\.0\.0\.1:9\/ is down, or does not let this page read it \(CORS\)$/m,
  }),
  'the tarballs are on another host': () => ({
    files: { '.npmrc': scope('split') + keyed('split', `_authToken=${TOKEN}`) },
    lines: ['npm install'],
  }),
  'the registry sends to another host': () => ({
    files: { '.npmrc': scope('moved') + keyed('moved', `_authToken=${TOKEN}`) },
    lines: ['npm install'],
  }),
  'user:pass@ of a registry that sends to another host': () => ({
    files: { '.npmrc': withLogin('toHost') },
    lines: ['npm install'],
  }),
  'user:pass@ of a registry that sends to another port of its host': () => ({
    files: { '.npmrc': withLogin('toPort') },
    lines: ['npm install'],
  }),
  'the registry sends to another host that wants a key': () => ({
    files: { '.npmrc': scope('closed') + keyed('closed', `_authToken=${TOKEN}`) },
    lines: ['npm install'],
    says: /401: <closed>\/ sends to http:\/\/localhost:\d+\/, which gets no key$/m,
  }),
  'the scope by a variable and by a flag': () => ({
    lines: [
      `env npm_config_@acme:registry=${at.files}/npm/ npm install`,
      `${REINSTALL}; npm install --@acme:registry=${at.split}/npm/ --${keyed('split', `_authToken=${TOKEN}`)}`,
    ],
  }),
  'the variable is over the file': () => ({
    files: { '.npmrc': `registry=${at.own}/\n` },
    lines: [`npm_config_registry=${at.files}/npm/ npm install`],
  }),
  'the flag is over the variable': () => ({
    lines: [`npm_config_registry=${at.own}/ npm install --registry ${at.files}/npm/`],
  }),
  'the user’s .npmrc, under the project’s': () => ({
    files: {
      'home/.npmrc': `registry=${at.own}/\n${scope('own')}${keyed('own', `_authToken=${TOKEN}`)}`,
      '.npmrc': `registry=${at.files}/npm/\n`,
    },
    lines: [`HOME=$PWD/home ${FROM_FILES}npm install`],
  }),
  'the project’s userconfig, from the directory npm runs in and from HOME': () => ({
    files: {
      '.npmrc': 'userconfig=./user.npmrc\n',
      'user.npmrc': scope('files'),
      'home/user.npmrc': scope('files'),
      'sub/user.npmrc': scope('split') + keyed('split', `_authToken=${TOKEN}`),
      'package.json': JSON.stringify({ dependencies: DEPENDENCIES, scripts: { prepare: 'env' } }),
    },
    lines: [
      'npm install',
      `${REINSTALL}; cd sub; npm install; cd ..`,
      `${REINSTALL}; echo 'userconfig=~/user.npmrc' > .npmrc; HOME=$PWD/home npm install`,
    ],
  }),
  'npm_config_userconfig, from the directory npm runs in and from HOME': () => ({
    files: { '.npmrc': 'userconfig=./none\n', 'home/user.npmrc': scope('files') },
    lines: [
      'npm_config_userconfig=./home/user.npmrc npm install',
      `${REINSTALL}; HOME=$PWD/home npm_config_userconfig='~/user.npmrc' npm install`,
    ],
  }),
  'a registry without a slash at the end, a key with it': () => ({
    files: {
      '.npmrc': scope('own').replace('/npm/', '/npm') + keyed('own', `_authToken=${TOKEN}`),
    },
    lines: ['npm install'],
  }),
  'the lower-case key npm had before': () => ({
    files: { '.npmrc': `_authtoken=${TOKEN}\n` },
    lines: ['npm install'],
    says: /`_authtoken` is not allowed in project config$/m,
  }),
  '--reg': () => ({ lines: [`npm install --reg=${at.files}/npm/`] }),
  'installed from the common one, then from its own': () => ({
    lines: [
      'npm install',
      `echo "@acme:registry=${at.files}/npm/" > .npmrc; npm install`,
      `${REINSTALL}; npm install`,
      `${REINSTALL} .npmrc; npm install`,
    ],
  }),
  'asked for by name, from its own': () => ({
    lines: [
      'npm install',
      `echo "@acme:registry=${at.files}/npm/" > .npmrc; npm install @acme/secret@1.0.0`,
    ],
  }),
  'npm’s registry in the lock is the common one': () => ({
    files: {
      '.npmrc': `registry=${at.files}/npm/\n${scope('own')}`,
      'package-lock.json': lockAt('https://registry.npmjs.org', 'files'),
    },
    lines: [`${FROM_FILES}npm ci`],
  }),
  'another registry in the lock is asked': () => ({
    files: {
      '.npmrc': `registry=${at.own}/npm/\n`,
      'package-lock.json': lockAt(`${elsewhere('files')}/npm`, 'files'),
    },
    lines: [`${FROM_FILES}npm ci`],
  }),
  ...Object.fromEntries(
    ['always', 'localhost', 'localhost:<port>', 'http://localhost/old'].map((setting) => [
      `replace-registry-host=${setting}`,
      () => ({
        files: {
          '.npmrc': `registry=${at.files}/npm/\nreplace-registry-host=${setting.replace('<port>', new URL(at.own).port)}\n`,
          'package-lock.json': lockAt(
            `${elsewhere('own')}${setting.endsWith('/old') ? '/old' : ''}`,
            'files',
          ),
        },
        lines: [`${FROM_FILES}npm ci`],
      }),
    ]),
  ),
  'replace-registry-host=never': () => ({
    files: {
      '.npmrc': `registry=${at.files}/npm/\nreplace-registry-host=never\n`,
      'package-lock.json': lockAt(`${elsewhere('own')}/npm`, 'own'),
    },
    lines: [`${FROM_FILES}npm ci`],
    says: /401: there is no key for http:\/\/localhost:\d+\/$/m,
  }),
  'replace-registry-host with another path': () => ({
    files: {
      '.npmrc': `registry=${at.files}/npm/\nreplace-registry-host=http://localhost/older\n`,
      'package-lock.json': lockAt(`${elsewhere('own')}/old`, 'own'),
    },
    lines: [`${FROM_FILES}npm ci`],
    says: /401: there is no key for http:\/\/localhost:\d+\/$/m,
  }),
  'two slashes in the lock are not a host': () => ({
    files: {
      '.npmrc': `registry=${at.files}/\n`,
      'package-lock.json': lockAt('https://registry.npmjs.org//localhost:1', 'files'),
    },
    lines: [`${FROM_FILES}npm ci`],
    says: /<files>\//,
  }),
  'scope= names the registry of any package': () => ({
    files: {
      '.npmrc': `scope=acme\n${scope('own')}${keyed('own', `_authToken=${TOKEN}`)}`,
    },
    lines: ['npm install', `${REINSTALL}; npm install --scope @none`],
  }),
  'the registry of a scope the project has nothing of is not an address': () => ({
    files: { '.npmrc': '@unused:registry=${UNSET}\n' },
    lines: ['npm install'],
  }),
  'replace-registry-host=always, a query in the lock': () => ({
    files: {
      '.npmrc': `registry=${at.files}/npm/\nreplace-registry-host=always\n`,
      'package-lock.json': lockAt(`${elsewhere('own')}/npm`, 'files').replaceAll(
        '.tgz',
        '.tgz?a=1',
      ),
    },
    lines: [`${FROM_FILES}npm ci`],
  }),
  'user:pass@ in the lock, no registry in the settings': () => ({
    files: {
      'package-lock.json': lockAt(
        beside.origin.replace('//', `//joe:${TOKEN}@`),
        'files',
      ).replaceAll('files-1.0.0', '1.0.0'),
    },
    lines: ['npm ci'],
    isKeyInLock: true,
  }),
  'slashes at the end of the registry': () => ({
    files: { '.npmrc': `@acme:registry=${at.files}/npm//\n` },
    lines: ['npm install'],
  }),
  '${PWD} is where npm was started': () => ({
    files: { '.npmrc': 'userconfig=${PWD}/user.npmrc\n', 'user.npmrc': scope('files') },
    lines: ['npm install'],
  }),
  '--registry that is not an address': () => ({
    lines: [`npm_config_registry=${at.files}/npm/ npm install --registry nope`],
    says: /^npm warn invalid config registry="nope" set in command line options$/m,
  }),
  'a script of the project gets no key': () => ({
    files: {
      '.npmrc': scope('own') + keyed('own', `_authToken=${TOKEN}`),
      'package.json': JSON.stringify({ dependencies: DEPENDENCIES, scripts: { prepare: 'env' } }),
    },
    lines: ['npm install'],
  }),
};

const hide = (text: string) =>
  Object.entries(at)
    .flatMap(([name, url]) => [
      [url, `<${name}>`],
      [url.slice('http://'.length), `<${name}>`],
    ])
    .reduce((hidden, [from, to]) => hidden.replaceAll(from!, to!), text)
    .replaceAll(beside.origin, '<common>');

async function play(who: 'npm' | 'coi' | 'no-coi', { files, lines }: Row) {
  const common: string[] = [];
  const project =
    who === 'npm' ? await beside.npmProject(common) : await beside.riftyProject(who, common);
  await project.write({
    'package.json': JSON.stringify({ name: 'app', version: '1.0.0', dependencies: DEPENDENCIES }),
    ...files,
  });
  const steps: object[] = [];
  const outputs: string[] = [];
  let earlier = 0;
  for (const line of lines) {
    asked.length = common.length = 0;
    // A cache of its own: what another row downloaded would not be asked for.
    const { code, output, own, installed, record } = await project.run(
      who === 'npm' ? `export npm_config_cache="$PWD-cache"; ${line}` : line,
    );
    const { 'package-lock.json': lock } = own;
    const others = Object.entries(own).flatMap(([path, text]) =>
      path.endsWith('npmrc') ? [] : text,
    );
    const written = [output, ...others, ...Object.values(installed), JSON.stringify(record)];
    // npm's come from its logs, those of the lines before too.
    const now = common.slice(who === 'npm' ? earlier : 0);
    if (who === 'npm') earlier = common.length;
    outputs.push(hide(output));
    steps.push({
      code,
      from: NAMES.map(
        (id) => /from \w+/.exec(installed[`node_modules/${id}/package.json`] ?? '')?.[0],
      ),
      asked: [...new Set(asked)].map((line) => line.trim()).sort(),
      // Of tarballs `from` tells: npm's log is read without them.
      isSecretAskedOfCommon: now.includes('@acme/secret'),
      resolved: [...(lock ?? '').matchAll(/"resolved": ?"([^"]+)"/g)].map(([, url]) => hide(url!)),
      leaks: SECRETS.filter((secret) => written.some((text) => text.includes(secret))),
    });
  }
  return { steps, output: outputs.join('') };
}

it.each(Object.keys(ROWS))('%s', async (name) => {
  const row = ROWS[name]!();
  const [npm, coi, noCoi] = [
    await play('npm', row),
    await play('coi', row),
    await play('no-coi', row),
  ];
  if (!row.isKeyInLock)
    expect(npm.steps.flatMap((step) => (step as { leaks: string[] }).leaks)).toEqual([]);
  expect(coi.steps).toEqual(npm.steps);
  expect(noCoi.steps).toEqual(npm.steps);
  if (row.says) {
    expect(coi.output).toMatch(row.says);
    expect(noCoi.output).toMatch(row.says);
  }
});

it('the registry sends within its origin, which wants a key: npm and rifty send it', async () => {
  const row = {
    files: { '.npmrc': scope('within') + keyed('within', `_authToken=${TOKEN}`) },
    lines: ['npm install'],
  };
  const npm = await play('npm', row);
  expect(npm.steps).toEqual([
    expect.objectContaining({
      code: 0,
      from: ['from within', 'from common'],
      asked: [
        'within npm/@acme/secret Bearer <token>',
        'within npm/@acme/secret/-/within-1.0.0.tgz Bearer <token>',
        'within old/@acme/secret/-/within-1.0.0.tgz Bearer <token>',
      ],
      leaks: [],
    }),
  ]);
  for (const tier of ['coi', 'no-coi'] as const)
    expect((await play(tier, row)).steps).toEqual(npm.steps);
});

it('the registry sends to another port of its host, which wants a key: npm sends it, rifty does not', async () => {
  const row = {
    files: { '.npmrc': scope('closedPort') + keyed('closedPort', `_authToken=${TOKEN}`) },
    lines: ['npm install || (code=$?; ls -A >&2; exit $code)'],
  };
  const archive = 'own npm/@acme/secret/-/own-1.0.0.tgz';
  const asks = [
    'closedPort npm/@acme/secret Bearer <token>',
    'closedPort npm/@acme/secret/-/closedPort-1.0.0.tgz Bearer <token>',
  ];
  const npm = await play('npm', row);
  expect(npm.steps).toEqual([
    expect.objectContaining({
      code: 0,
      from: ['from own', 'from common'],
      asked: [...asks, `${archive} Bearer <token>`],
    }),
  ]);
  // The browser's fetch, as Node's, drops `authorization` on a change of origin (compat
  // package-tooling.md, Registries and keys): installed → drop that ⚠️.
  for (const tier of ['coi', 'no-coi'] as const) {
    const rifty = await play(tier, row);
    expect(rifty.steps).toEqual([
      {
        code: 1,
        from: [undefined, undefined],
        asked: [...asks, archive],
        isSecretAskedOfCommon: false,
        resolved: [],
        leaks: [],
      },
    ]);
    // And nothing is left, an empty node_modules neither.
    expect(rifty.output).toMatch(
      /(?:^|\n)npm: install failed: .*: 401: <closedPort>\/ sends to <own>\/, which gets no key\n\.npmrc\npackage\.json\n$/,
    );
  }
});

it('an address in an error is without its login and its query', async () => {
  const files = {
    '.npmrc': scope('own'),
    'package.json': JSON.stringify({ dependencies: { '@acme/secret': '1.0.0' } }),
    'package-lock.json': lockAt(`${at.own.replace('//', `//joe:${PASSWORD}@`)}/npm`, 'own', [
      '@acme/secret',
    ]).replace('.tgz', `.tgz?signature=${TOKEN}`),
  };
  const { code, output } = await beside.riftyOn('coi')(files, 'npm ci');
  expect(code).toBe(1);
  expect(hide(output)).toContain(
    'Failed to fetch tarball <own>/npm/@acme/secret/-/own-1.0.0.tgz: 401',
  );
  for (const part of [...SECRETS, 'signature', 'joe']) expect(output).not.toContain(part);
});

it('a key no header can carry: refused as in npm, which prints it', async () => {
  const files = {
    '.npmrc': scope('own') + keyed('own', `_authToken=${TOKEN}я`),
    'package.json': JSON.stringify({ dependencies: DEPENDENCIES }),
  };
  const npm = await beside.npm(files, 'npm install');
  expect(npm.output).toContain(TOKEN);
  for (const tier of ['coi', 'no-coi'] as const) {
    const { code, output } = await beside.riftyOn(tier)(files, 'npm install');
    expect(code).toBe(npm.code);
    expect(hide(output)).toMatch(/the key for <own>\/ has a character no HTTP header can carry$/m);
    expect(output).not.toContain(TOKEN);
  }
});

const base64 = (text: string) => Buffer.from(text).toString('base64');
it.each([
  ['user:pass@ stays percent-encoded', 'joe:p%40s%25@', []],
  ['user:pass@ outside ASCII', 'joe:пароль@', []],
  ['username and _password outside ASCII', '', ['username=я', `_password=${base64('пароль')}`]],
  [
    '_password that is not UTF-8',
    '',
    ['username=joe', `_password=${Buffer.from([0xe9]).toString('base64')}`],
  ],
  ['_password as base64url, unpadded', '', ['username=joe', '_password=Pz8-_w']],
  ['_password that is not base64', '', ['username=joe', '_password=a$b!c d=e']],
])('Basic is written as npm writes it: %s', async (_name, login, keys) => {
  const npmrc =
    scope('own').replace('//', `//${login}`) + keys.map((key) => keyed('own', key)).join('');
  const sent = async (run: (files: Files, line: string) => Promise<unknown>) => {
    asked.length = 0;
    await run(
      { '.npmrc': npmrc, 'package.json': JSON.stringify({ dependencies: DEPENDENCIES }) },
      'npm install',
    );
    return [...new Set(asked)];
  };
  const npm = await sent(beside.npm);
  expect(npm).toEqual([expect.stringMatching(/^own npm\/@acme\/secret Basic \S+$/)]);
  expect(await sent(beside.riftyOn('coi'))).toEqual(npm);
});

it.each([
  'registry',
  'registry --no-workspaces',
  'registry --silent',
  'registry --registry http://flag.test',
  '@acme:registry --@acme:registry=http://flag.test',
  '@acme:registry',
  '@none:registry',
  'loglevel registry',
  'ignore-scripts force proxy https-proxy',
  'nothing',
  'custom',
  '//own.test/:_authToken',
  '_auth',
  'registry @login:registry',
  'scope',
  '-- registry',
  'foo:email',
  'foo:_x',
  '//own.test/:email',
  'registry --regi http://flag.test',
])('npm config get %s', async (keys) => {
  const files = {
    '.npmrc': `registry=http://own.test/npm\n@acme:registry=http://own.test/a\nforce=true\nscope=acme\nfoo:email=a@b\nfoo:_x=1\n//own.test/:email=a@b\ncustom=\${HOME}/x\n@login:registry=http://joe:${TOKEN}@own.test/\n//own.test/:_authToken=${TOKEN}\n`,
  };
  const line = `HOME=/nowhere ${FROM_FILES}npm config get ${keys}`;
  const npm = await beside.npm(files, line);
  const rifty = await beside.riftyOn('coi')(files, line);
  expect(rifty.code).toBe(npm.code);
  if (npm.code === 0) expect(rifty.output).toBe(npm.output);
  else expect(rifty.output).toMatch(/^npm: the \S+ option is protected, and cannot be retrieved/m);
  expect(rifty.output).not.toContain(TOKEN);
});

it.each(['1', '0', 'yes', 'null', ''])('npm config get of force=%s', async (value) => {
  const files = { '.npmrc': `force=${value}\nregistry=\n` };
  const line = `${FROM_FILES}npm config get force registry`;
  const npm = await beside.npm(files, line);
  expect(await beside.riftyOn('coi')(files, line)).toMatchObject({ code: 0, output: npm.output });
});

it('a setting before the command', async () => {
  const line = 'npm --registry http://flag.test config get registry';
  expect((await beside.riftyOn('coi')({}, line)).output).toBe((await beside.npm({}, line)).output);
});

it.each([
  ['registry=https://registry.npmjs.org', ''],
  ['registry=https://registry.npmjs.org/', ''],
  ['registry=http://own.test', ''],
  ['registry=http://own.test', '--registry http://flag.test'],
  ['scope=acme\nsave-exact=true\ncache=~/c', '--reg https://registry.npmjs.org'],
])('what npm tells a script of its settings: %j %s', async (npmrc, flag) => {
  const files = {
    'package.json': '{"name":"a","version":"1.0.0","scripts":{"p":"env"}}',
    '.npmrc': `${npmrc}\nuserconfig=~/user.npmrc\n`,
  };
  const line = `HOME=/nowhere ${FROM_FILES}npm run p ${flag}`;
  // The others are the harness's, or of where npm is.
  const of = (output: string) =>
    output.match(/^npm_config_(?:registry|scope|save|userconfig|init|noproxy)\w*=.*$/gm)?.sort();
  const npm = of((await beside.npm(files, line)).output);
  expect(npm).toContain('npm_config_userconfig=/nowhere/user.npmrc');
  expect(of((await beside.riftyOn('coi')(files, line)).output)).toEqual(npm);
});

it('npm run keeps the registry flags from the script', async () => {
  const files = { 'package.json': '{"name":"a","version":"1.0.0","scripts":{"p":"echo"}}' };
  const line =
    'npm run p --registry http://flag.test/ --reg http://b.test/ --@a:registry=http://c/ x';
  const npm = await beside.npm(files, line);
  expect(npm.output).toContain('> echo x\n');
  expect((await beside.riftyOn('coi')(files, line)).output).toBe(npm.output);
});

it('npm run keeps the login of a shortened --registry from the script and the screen', async () => {
  const files = { 'package.json': '{"name":"a","version":"1.0.0","scripts":{"p":"echo"}}' };
  const line = `npm run p --regi http://joe:${TOKEN}@flag.test/ x`;
  const npm = await beside.npm(files, line);
  expect(npm.output).toContain('> echo x\n');
  expect(npm.output).not.toContain(TOKEN);
  expect((await beside.riftyOn('coi')(files, line)).output).toBe(npm.output);
});

it.each([
  ['--', '='],
  ['--', ' '],
  ['-', '='],
  ['-', ' '],
])('a key of the command line is not printed: %skey%svalue', async (dash, by) => {
  const rifty = beside.riftyOn('coi');
  const key = `${dash}//own.test/:_authToken${by}${TOKEN}`;
  for (const line of [
    `npm install ${dash}_authToken${by}${TOKEN}`,
    `npm install ${key}x --nope`,
    `npm ci ${dash}_password${by}${TOKEN}`,
    `npm uninstall plain ${dash}_auth${by}${TOKEN}`,
    `npm config get registry ${dash}_authToken${by}${TOKEN}`,
    `npm ${dash}_authToken${by}${TOKEN} install`,
    `npm ${key} nope`,
    `npm run ${dash}_authToken${by}${TOKEN} x`,
  ]) {
    const files = { 'package.json': '{}' };
    const { code, output } = await rifty(files, line);
    // After a space it is a package's name for npm, which it asks for and shows.
    if (by === '=') expect([line, code]).toEqual([line, (await beside.npm(files, line)).code]);
    expect(output).not.toContain(TOKEN);
  }
});
