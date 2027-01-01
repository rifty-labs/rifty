/** A package the registry proxy cannot have without the key of `.npmrc`: npm 11.21.3 installs it. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { type Files, type NpmBesideRifty, npmBesideRifty } from './fixtures/npm-beside-rifty.ts';

const TOKEN = 'npm_S3cretT0ken';
const PASSWORD = Buffer.from(TOKEN).toString('base64');
const BASIC = Buffer.from(`joe:${TOKEN}`).toString('base64');
const SECRETS = [TOKEN, PASSWORD, BASIC];
const one = { '1.0.0': {} };
const needs = { '1.0.0': { dependencies: { '@acme/s404': '1.0.0' } } };
const on = (os: string[]) => ({ '1.0.0': { os, dependencies: { '@acme/s404': '1.0.0' } } });
const win = on(['win32']);
/** npm with the key does not install them either: `@acme/s404` is not why they are left out. */
const unfit: Record<string, object> = {
  engines: { os: ['linux'], engines: { node: '<10' } },
  'cpu-wasm': { cpu: ['wasm'] },
  musl: { libc: ['musl'] },
  'needs-win': { os: ['linux'], dependencies: { 'only-win': '1.0.0' } },
  'needs-engines': { os: ['linux'], dependencies: { 'only-old': '1.0.0' } },
  'needs-deep': { os: ['linux'], dependencies: { 'wants-win': '1.0.0' } },
  'needs-no-version': { os: ['linux'], dependencies: { plain: '^99.0.0' } },
  // npm's own check throws a TypeError of these.
  'os-true': { os: true },
  'cpu-number': { cpu: 123 },
};
const unfitNeedingKey = Object.fromEntries(
  Object.entries(unfit).map(([name, manifest]) => {
    const { dependencies } = manifest as { dependencies?: object };
    return [
      name,
      { '1.0.0': { ...manifest, dependencies: { '@acme/s404': '1.0.0', ...dependencies } } },
    ];
  }),
);
const wants = { '1.0.0': { optionalDependencies: { '@acme/s404': '1.0.0' } } };
const wantsPlain = { '1.0.0': { optionalDependencies: { plain: '2.0.0' } } };
const needsKey: Record<string, number> = {
  'plain/-/2.0.0.tgz': 404,
  ...{ '@acme/s401': 401, '@acme/s403': 403, '@acme/s404': 404, '@acme/s500': 500 },
  '@acme/archive/-/1.0.0.tgz': 404,
};
let beside: NpmBesideRifty;
beforeAll(async () => {
  beside = await npmBesideRifty(
    {
      ...{ plain: { '2.0.0': {}, ...one }, win, 'wants-plain': wantsPlain },
      ...{ linux: on(['linux']), 'not-win': on(['!win32']) },
      ...unfitNeedingKey,
      'win-archive': { '1.0.0': { os: ['win32'], dependencies: { '@acme/archive': '1.0.0' } } },
      'only-win': { '1.0.0': { os: ['win32'] } },
      'only-old': { '1.0.0': { engines: { node: '<10' } } },
      'wants-win': { '1.0.0': { dependencies: { 'only-win': '1.0.0' } } },
      ...{ '@acme/s401': one, '@acme/s403': one, '@acme/s404': one },
      ...{
        '@acme/archive': one,
        '@acme/late': one,
        '@acme/s500': one,
        needs,
        wants,
        'wants-too': wants,
      },
    },
    {},
    needsKey,
  );
});
afterAll(() => beside?.close());

const KEY = `_authToken=${TOKEN}`;
/** npm asks the fixture by its address; for rifty that is the connected registry, npm's own. */
const project = (optional: object, key?: string, required: object = {}): Files => ({
  'package.json': JSON.stringify({
    ...{ name: 'app', version: '1.0.0', dependencies: { plain: '1.0.0', ...required } },
    optionalDependencies: optional,
  }),
  '.npmrc': ['//registry.npmjs.org/', `${beside.origin.replace('http:', '')}/`]
    .flatMap((at) => key?.split('\n').map((line) => `${at}:${line}\n`) ?? [])
    .join(''),
});
const ERRORS_ONLY = '2>&1 >/dev/null';
const warning = (name: string, status: number) =>
  `npm warn optional ${name} is left out: Failed to fetch packument ${name}: ${status}: the key of npm's settings for https://registry.npmjs.org/ was not sent: the request goes through the registry proxy\n`;
const rifty = ['coi', 'no-coi'] as const;

it.each([
  ['@acme/s401', 401],
  ['@acme/s403', 403],
  ['@acme/s404', 404],
] as const)('%s is optional', async (name, status) => {
  const files = project({ [name]: '1.0.0' }, KEY);
  const npm = await beside.npm(files, `npm install ${ERRORS_ONLY}`);
  expect(npm).toMatchObject({ code: 0, output: '' });
  expect(npm.installed).toHaveProperty([`node_modules/${name}/package.json`]);
  for (const tier of rifty) {
    const { code, output, installed } = await beside.riftyOn(tier)(
      files,
      `npm install ${ERRORS_ONLY}`,
    );
    expect(output).toBe(warning(name, status));
    expect(code).toBe(0);
    expect(installed).toHaveProperty(['node_modules/plain/package.json']);
    expect(installed).not.toHaveProperty([`node_modules/${name}/package.json`]);
  }
});

it.each([
  ['its tarball', { '@acme/archive': '1.0.0' }, {}, '@acme/archive'],
  ['two packages want it', {}, { wants: '1.0.0', 'wants-too': '1.0.0' }, '@acme/s404'],
  ['an optional package needs it', { needs: '1.0.0' }, {}, '@acme/s404'],
  ['one of this platform needs it: linux', { linux: '1.0.0' }, {}, '@acme/s404'],
  ['one of this platform needs it: !win32', { 'not-win': '1.0.0' }, {}, '@acme/s404'],
  ['under another name', { other: 'npm:@acme/s404@1.0.0' }, {}, '@acme/s404'],
])('one warning: %s', async (_name, optional, required, left) => {
  const files = project(optional, KEY, required);
  expect(await beside.npm(files, `npm install ${ERRORS_ONLY}`)).toMatchObject({
    code: 0,
    output: '',
  });
  for (const tier of rifty) {
    const warn = vi.spyOn(console, 'warn');
    const { code, output } = await beside.riftyOn(tier)(files, `npm install ${ERRORS_ONLY}`);
    // Where `toolchain.install` prints.
    expect(warn.mock.calls).toEqual([]);
    warn.mockRestore();
    expect(output.split('\n')).toEqual([
      expect.stringMatching(
        new RegExp(
          `^npm warn optional ${left} is left out: .* 404: the key of npm's settings for `,
        ),
      ),
      '',
    ]);
    expect(code).toBe(0);
  }
});

it('says nothing of a package that is installed', async () => {
  const files = project({ '@acme/late': '1.0.0' }, KEY);
  const installed = ['node_modules/@acme/late/package.json'];
  const npm = await beside.npmProject();
  for (const tier of [undefined, ...rifty]) {
    needsKey['@acme/late/-/1.0.0.tgz'] = 0;
    const session = tier ? await beside.riftyProject(tier) : npm;
    await session.write(files);
    expect((await session.run('npm install')).installed).toHaveProperty(installed);
    needsKey['@acme/late/-/1.0.0.tgz'] = 404;
    // rifty's cache of packages is not kept with the project here.
    if ('reopen' in session) await session.reopen();
    const again = await session.run(`npm install ${ERRORS_ONLY}`);
    expect(again).toMatchObject({ code: 0, output: '' });
    expect(again.installed).toHaveProperty(installed);
  }
});

it('says nothing of an installed package whose lock has no address', async () => {
  const { '.npmrc': npmrc, ...files } = project({ '@acme/late': '1.0.0' }, KEY);
  const settings = { '.npmrc': `${npmrc}omit-lockfile-registry-resolved=true\n` };
  const paths = ['@acme/late', '@acme/late/-/1.0.0.tgz'];
  const npm = await beside.npmProject();
  let lock = '';
  for (const tier of [undefined, ...rifty]) {
    for (const path of paths) needsKey[path] = 0;
    const session = tier ? await beside.riftyProject(tier) : npm;
    await session.write({ ...files, ...settings });
    const { own } = await session.run('npm install');
    lock ||= own['package-lock.json']!;
    expect(lock).not.toContain('"resolved"');
    await session.write({ 'package-lock.json': lock });
    for (const path of paths) needsKey[path] = 404;
    if ('reopen' in session) await session.reopen();
    for (const line of ['npm install', 'npm install', 'npm install plain']) {
      const again = await session.run(`${line} ${ERRORS_ONLY}`);
      expect(again).toMatchObject({ code: 0, output: '' });
      expect(again.installed).toHaveProperty(['node_modules/@acme/late/package.json']);
    }
  }
});

it('says nothing of another failure of the registry', async () => {
  const files = project({ '@acme/s500': '1.0.0' }, KEY);
  for (const tier of rifty)
    expect(await beside.riftyOn(tier)(files, `npm install ${ERRORS_ONLY}`)).toMatchObject({
      code: 0,
      output: '',
    });
});

it.each([
  ['its metadata', '@acme/s404', '1.0.0'],
  ['its tarball', '@acme/archive', '1.0.0'],
  ['under another name', 'other', 'npm:@acme/s404@1.0.0'],
  ['what it needs', 'needs', '1.0.0'],
  ['what one of this platform needs: linux', 'linux', '1.0.0'],
  ['what one of this platform needs: !win32', 'not-win', '1.0.0'],
])('an optional one asked for by its name is refused: %s', async (_name, name, spec) => {
  const files = project({ [name]: spec }, KEY);
  const line = `npm install ${name} ${ERRORS_ONLY}`;
  const npm = await beside.npm(files, line);
  expect(npm.code).toBe(0);
  expect(npm.installed).toHaveProperty([`node_modules/${name}/package.json`]);
  for (const tier of rifty) {
    const { code, output, own } = await beside.riftyOn(tier)(files, line);
    expect(code).toBe(1);
    expect(output).toMatch(/^npm: install failed: .* 404: the key of npm's settings for .*\n$/);
    expect(own['package.json']).toBe(files['package.json']);
    expect(own).not.toHaveProperty(['package-lock.json']);
  }
});

it('another version of the one asked for by its name is left out', async () => {
  const files = project({}, KEY, { 'wants-plain': '1.0.0' });
  const line = `npm install plain@1.0.0 ${ERRORS_ONLY}`;
  expect(await beside.npm(files, line)).toMatchObject({ code: 0, output: '' });
  for (const tier of rifty) {
    const { code, output, installed } = await beside.riftyOn(tier)(files, line);
    expect(output).toMatch(
      /^npm warn optional plain is left out: .*\/plain\/-\/2\.0\.0\.tgz: 404: .*\n$/,
    );
    expect(code).toBe(0);
    expect(installed['node_modules/plain/package.json']).toContain('"1.0.0"');
  }
});

it('says nothing of what a package of another platform needs', async () => {
  const files = project({ win: '1.0.0' }, KEY);
  const line = `npm install ${ERRORS_ONLY}`;
  for (const run of [beside.npm, ...rifty.map((tier) => beside.riftyOn(tier))])
    expect(await run(files, line)).toMatchObject({ code: 0, output: '' });
});

it.each(['win', ...Object.keys(unfit)])('left out without a word, as npm: %s', async (name) => {
  const files = project({ [name]: '1.0.0' }, KEY);
  for (const line of ['npm install', `npm install ${name}`])
    for (const run of [beside.npm, ...rifty.map((tier) => beside.riftyOn(tier))]) {
      const { code, output, installed } = await run(files, `${line} ${ERRORS_ONLY}`);
      expect({ code, output }).toEqual({ code: 0, output: '' });
      expect(installed).toHaveProperty(['node_modules/plain/package.json']);
      expect(installed).not.toHaveProperty([`node_modules/${name}/package.json`]);
    }
});

it('one of another platform is not refused for an archive it shares', async () => {
  const files = project({ 'win-archive': '1.0.0', '@acme/archive': '1.0.0' }, KEY);
  const line = `npm install win-archive ${ERRORS_ONLY}`;
  expect(await beside.npm(files, line)).toMatchObject({ code: 0, output: '' });
  for (const tier of rifty) {
    const { code, output, installed } = await beside.riftyOn(tier)(files, line);
    expect(output).toMatch(/^npm warn optional @acme\/archive is left out: .*\n$/);
    expect(code).toBe(0);
    expect(installed).toHaveProperty(['node_modules/plain/package.json']);
  }
});

it('a key of the command line', async () => {
  const { '.npmrc': _none, ...files } = project({ '@acme/s404': '1.0.0' });
  const line = `npm install --//registry.npmjs.org/:${KEY} ${ERRORS_ONLY}`;
  expect((await beside.riftyOn('coi')(files, line)).output).toBe(warning('@acme/s404', 404));
});

it.each([
  ['no key', undefined],
  ['a key of another registry', null],
])('says nothing, as npm: %s', async (_name, key) => {
  const files = project({ '@acme/s404': '1.0.0' });
  if (key === null) Object.assign(files, { '.npmrc': `//own.test/:${KEY}\n` });
  const npm = await beside.npm(files, `npm install ${ERRORS_ONLY}`);
  expect(npm).toMatchObject({ code: 0, output: '' });
  for (const tier of rifty)
    expect(await beside.riftyOn(tier)(files, `npm install ${ERRORS_ONLY}`)).toMatchObject({
      code: 0,
      output: '',
    });
});

it.each([
  ['--silent', false],
  ['--loglevel silent', false],
  ['--loglevel error', false],
  ['--loglevel warn', true],
])('npm install %s', async (flag, isTold) => {
  // The level of npm's own warnings.
  const unknown = { 'package.json': '{"name":"app","version":"1.0.0"}', '.npmrc': 'nope=1\n' };
  const npm = await beside.npm(unknown, `npm install ${flag} ${ERRORS_ONLY}`);
  expect(npm.output.includes('npm warn')).toBe(isTold);
  const files = project({ '@acme/s404': '1.0.0' }, KEY);
  expect(await beside.riftyOn('coi')(files, `npm install ${flag} ${ERRORS_ONLY}`)).toMatchObject({
    code: 0,
    output: isTold ? warning('@acme/s404', 404) : '',
  });
});

it.each(['', ' --silent'])('a required one is refused, npm installs it:%s', async (flag) => {
  const files = project({}, KEY, { '@acme/s404': '1.0.0' });
  expect((await beside.npm(files, 'npm install')).code).toBe(0);
  for (const tier of rifty)
    expect(await beside.riftyOn(tier)(files, `npm install${flag} ${ERRORS_ONLY}`)).toMatchObject({
      code: 1,
      output: `npm: install failed: Failed to fetch packument @acme/s404: 404: the key of npm's settings for https://registry.npmjs.org/ was not sent: the request goes through the registry proxy\n`,
    });
});

it.each([KEY, `_auth=${BASIC}`, `username=joe\n_password=${PASSWORD}`])(
  'no part of the key is printed or written: %s',
  async (key) => {
    for (const required of [{}, { '@acme/s401': '1.0.0' }]) {
      const files = project({ '@acme/s404': '1.0.0' }, key, required);
      const { output, own, installed } = await beside.riftyOn('coi')(files, 'npm install');
      expect(output).toContain("the key of npm's settings for");
      const { '.npmrc': _given, ...written } = own;
      const all = [output, ...Object.values(written), ...Object.values(installed)].join('\n');
      for (const secret of [...SECRETS, 'joe']) expect(all).not.toContain(secret);
    }
  },
);
