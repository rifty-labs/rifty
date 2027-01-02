/** Combinations of npm's settings: each source of a registry and of a key with each other one. */
import { type With, requests } from './registry.ts';

/** `<project>`, `<home>`, `<usr>` in any text are the directories of whoever runs it. */
export interface Row {
  readonly files: Readonly<Record<string, string>>;
  readonly env: Readonly<Record<string, string>>;
  readonly args: readonly string[];
  /** Below the project; default: its root. */
  readonly cwd?: string;
  readonly lock?: string;
  /** `@acme/scoped` is one of `optionalDependencies`. */
  readonly optional?: boolean;
  /** The project is made from a template; npm knows nothing of it. */
  readonly fromScratch?: boolean;
  /** node_modules was written an hour ago. */
  readonly isOld?: boolean;
  /** What else the project has; its reading tells what is left in node_modules. */
  readonly with?: With;
}
type Part = Partial<Omit<Row, 'files'>> & { readonly files?: Readonly<Record<string, string>> };
type Axis = Readonly<Record<string, Part>>;

const PROJECT = '<project>/.npmrc';
const USER = '<home>/.npmrc';
const GLOBAL = '<usr>/etc/npmrc';
/** What a key says is whose it is. */
const key = (host: string) => `//${host}/:_authToken=key-of-${host}\n`;
const basic = (text: string) => Buffer.from(text).toString('base64');
const PASSWORD = 'pa55word';
/** No output may have any. */
export const SECRETS = ['key-of-', 't0ken', PASSWORD, basic(PASSWORD), basic(`joe:${PASSWORD}`)];
const file = (path: string, text: string): Part => ({ files: { [path]: `${text}\n` } });

/** Every combination, its name of the parts' names; a file's text is that of all parts. */
function product(name: string, base: Part, axes: readonly Axis[]): [string, Row][] {
  const start: Row = { env: {}, args: ['install'], ...base, files: { ...base.files } };
  let rows: [string, Row][] = [[name, start]];
  for (const axis of axes)
    rows = rows.flatMap(([id, row]) =>
      Object.entries(axis).map(([part, { files = {}, env, args = [], ...rest }]) => {
        const joined = { ...row.files };
        for (const [path, text] of Object.entries(files))
          joined[path] = `${joined[path] ?? ''}${text}`;
        const next = { files: joined, env: { ...row.env, ...env }, args: [...row.args, ...args] };
        return [`${id} | ${part}`, { ...row, ...rest, ...next }] satisfies [string, Row];
      }),
    );
  return rows;
}

const HOSTS = ['project', 'user', 'global', 'env', 'cli', 'scope', 'registry.npmjs.org'];
const KEYS = HOSTS.map((host) => key(host.includes('.') ? host : `${host}.test`)).join('');
const REGISTRIES: readonly Axis[] = [
  {
    '-': {},
    project: file(PROJECT, 'registry=https://project.test/'),
    'project, no scheme': file(PROJECT, 'registry=project.test'),
    'project, of the environment': file(PROJECT, 'registry=${npm_config_registry}'),
  },
  { '-': {}, user: file(USER, 'registry=https://user.test/npm') },
  { '-': {}, global: file(GLOBAL, 'registry=https://global.test') },
  {
    '-': {},
    env: { env: { npm_config_registry: 'https://env.test/' } },
    'env, a port without a scheme': { env: { NPM_CONFIG_REGISTRY: 'localhost:4873' } },
  },
  {
    '-': {},
    cli: { args: ['--registry', 'https://cli.test/'] },
    'cli, short': { args: ['--regi=https://cli.test/a/'] },
    'cli, a bad port': { args: ['--registry=http://cli.test:99999/'] },
    'cli, none': { args: ['--no-registry'] },
  },
];
const COMMON = [
  ...product('registry', {}, REGISTRIES),
  ...product('registry, each with a key', { files: { [PROJECT]: KEYS } }, REGISTRIES),
];

const at = (value: string): Axis => ({
  project: file(PROJECT, `@acme:registry=${value}`),
  user: file(USER, `@acme:registry=${value}`),
  env: { env: { 'npm_config_@acme:registry': value } },
  cli: { args: [`--@acme:registry=${value}`] },
});
const named = (name: string, axis: Axis): Axis =>
  Object.fromEntries(Object.entries(axis).map(([part, it]) => [`${part}, ${name}`, it]));
const SCOPES: readonly Axis[] = [
  {
    '-': {},
    ...named('an address', at('https://scope.test/npm/')),
    ...named('of the environment', at('${npm_config_registry}')),
    ...named('no scheme', at('scope.test')),
  },
  {
    '-': {},
    'scope=acme': file(PROJECT, 'scope=acme'),
    '--scope=@acme': { args: ['--scope=@acme'] },
  },
  { '-': {}, 'project registry': file(PROJECT, 'registry=https://project.test/') },
  {
    '-': {},
    env: { env: { npm_config_registry: 'https://env.test/' } },
    'env and cli': {
      env: { npm_config_registry: 'https://env.test/' },
      args: ['--registry', 'https://cli.test/'],
    },
  },
];
const SCOPED = [
  ...product('@acme:registry', {}, SCOPES),
  ...product('@acme:registry, each with a key', { files: { [PROJECT]: KEYS } }, SCOPES),
];

const LOGINS: Readonly<Record<string, readonly string[]>> = {
  _authToken: ['_authToken=t0ken'],
  '_authToken of the environment': ['_authToken=${KEY}'],
  _auth: [`_auth=${basic(`joe:${PASSWORD}`)}`],
  'username and _password': ['username=joe', `_password=${basic(PASSWORD)}`],
  'username alone': ['username=joe'],
};
const placed = (address: string, login: readonly string[]): Axis => {
  const settings = login.map((one) => `//${address}:${one}`);
  const variables = settings.map((one) => {
    const [name, ...value] = one.split('=');
    return [`npm_config_${name}`, value.join('=')];
  });
  return {
    project: file(PROJECT, settings.join('\n')),
    user: file(USER, settings.join('\n')),
    env: { env: Object.fromEntries(variables) },
    cli: { args: settings.map((one) => `--${one}`) },
  };
};
const ADDRESSES = {
  'the host': 'own.test/',
  'the registry': 'own.test/npm/',
  'the registry, no slash': 'own.test/npm',
  'another path': 'own.test/other/',
  'another port': 'own.test:8443/',
  'another host': 'other.test/',
};
const KEY = { env: { KEY: 'from-env' } };
const KEYED = Object.entries(LOGINS).flatMap(([login, settings]) =>
  Object.entries(ADDRESSES).flatMap(([address, text]) =>
    product(`a key: ${login} for ${address}`, /\$\{KEY\}/.test(settings.join()) ? KEY : {}, [
      placed(text, settings),
      {
        'a scope': file(PROJECT, '@acme:registry=https://own.test/npm/'),
        'the common one': file(PROJECT, 'registry=https://own.test/npm'),
      },
    ]),
  ),
);
const UNADDRESSED = product('a key of no address', {}, [
  {
    ...Object.fromEntries(
      [
        '_authToken=t0ken',
        `_auth=${basic(`joe:${PASSWORD}`)}`,
        'username=joe',
        `_password=${basic(PASSWORD)}`,
      ].flatMap((one) => [
        [`project ${one}`, file(PROJECT, one)],
        [`user ${one}`, file(USER, one)],
        [`cli ${one}`, { args: [`--${one}`] }],
      ]),
    ),
  },
  { '-': {}, 'project registry': file(PROJECT, 'registry=https://project.test/') },
]);
const IN_ADDRESS = product('a login in the address', {}, [
  {
    'project registry': file(PROJECT, `registry=https://joe:${PASSWORD}@own.test/npm/`),
    'project scope': file(PROJECT, `@acme:registry=https://joe:${PASSWORD}@own.test/npm/`),
    'env registry': { env: { npm_config_registry: `https://joe:${PASSWORD}@own.test/npm/` } },
    'cli registry': { args: [`--registry=https://joe:${PASSWORD}@own.test/npm/`] },
    'cli registry, no scheme': { args: [`--registry=joe:${PASSWORD}@own.test`] },
  },
  { '-': {}, 'and a key': file(PROJECT, '//own.test/npm/:_authToken=t0ken') },
]);

/** A file named by another setting. */
const pointed = (setting: string, path: string): Axis => ({
  project: file(PROJECT, `${setting}=${path}`),
  user: file(USER, `${setting}=${path}`),
  env: { env: { [`npm_config_${setting}`]: path } },
  cli: { args: [`--${setting}`, path] },
});
const NAMED_FILE = 'registry=https://named.test/\n';
const FILES = ['userconfig', 'globalconfig'].flatMap((setting) =>
  Object.entries({
    relative: ['./named.npmrc', '<project>/named.npmrc'],
    'in ~': ['~/named.npmrc', '<home>/named.npmrc'],
    'in ${HOME}': ['${HOME}/named.npmrc', '<home>/named.npmrc'],
    whole: ['<usr>/named.npmrc', '<usr>/named.npmrc'],
    missing: ['./missing.npmrc', '<project>/named.npmrc'],
  }).flatMap(([kind, [path, where]]) =>
    product(`${setting} ${kind}`, { files: { [where!]: NAMED_FILE } }, [
      pointed(setting, path!),
      { '-': {}, 'user registry': file(USER, 'registry=https://user.test/') },
      { '-': {}, 'below the root': { cwd: 'sub' } },
    ]),
  ),
);
const GLOBAL_PREFIX = product(
  'prefix',
  { files: { '<home>/own/etc/npmrc': NAMED_FILE, [GLOBAL]: 'registry=https://global.test/\n' } },
  [
    {
      '-': {},
      user: file(USER, 'prefix=${HOME}/own'),
      project: file(PROJECT, 'prefix=<home>/own'),
      env: { env: { npm_config_prefix: '<home>/own' } },
    },
    { '-': {}, 'below the root': { cwd: 'sub' } },
  ],
);

/** A lock whose packages are at `base`. */
function lockAt(base: string, optional = false): string {
  const asked = requests(optional);
  const packages: Record<string, object> = { '': { name: 'app', version: '1.0.0', ...asked } };
  for (const name of ['@acme/scoped', 'plain'])
    packages[`node_modules/${name}`] = {
      version: '1.0.0',
      ...(asked.optionalDependencies?.[name] && { optional: true }),
      resolved: `${base}/${name}/-/${name.split('/').at(-1)}-1.0.0.tgz`,
    };
  return JSON.stringify({ name: 'app', version: '1.0.0', lockfileVersion: 3, packages });
}
const LOCKED = product('npm ci', { args: ['ci'] }, [
  Object.fromEntries(
    Object.entries({
      npmjs: 'https://registry.npmjs.org',
      'the same host': 'https://project.test',
      'the same, with a login': `https://joe:${PASSWORD}@project.test/npm`,
      another: 'https://other.test/npm',
      'another, with a login': `https://joe:${PASSWORD}@other.test/npm`,
      'another port': 'https://other.test:8443',
    }).map(([name, base]) => [`from ${name}`, { lock: lockAt(base) }]),
  ),
  Object.fromEntries(
    [
      '-',
      'never',
      'always',
      'npmjs',
      'other.test',
      'other.test:8443',
      'https://other.test/npm',
    ].map((value) => [
      `replace ${value}`,
      value === '-' ? {} : file(PROJECT, `replace-registry-host=${value}`),
    ]),
  ),
  {
    '-': {},
    registry: file(
      PROJECT,
      'registry=https://project.test/npm/\n//other.test/:_authToken=key-of-other.test',
    ),
    'registry with a login': file(PROJECT, `registry=https://ann:${PASSWORD}@project.test/`),
    'a registry of the environment': { env: { npm_config_registry: 'https://env.test:8443/a/' } },
  },
]);

/** What a terminal has, and a run on pipes; a program may have none of it. */
const PWD = { PWD: '<project>' };
export const TERMINAL = { ...PWD, LANG: 'en_US.UTF-8' };
const VARIABLES = ['userconfig', 'globalconfig'].flatMap((setting) =>
  product(
    `${setting} by a variable`,
    {
      files: {
        '<project>/named.npmrc': NAMED_FILE,
        '<project>/named-en_US.UTF-8.npmrc': NAMED_FILE,
        '<project>/scope.npmrc': '@acme:registry=https://scope.test/\n',
      },
    },
    [
      {
        '${PWD}': file(PROJECT, `${setting}=\${PWD}/named.npmrc`),
        '${PWD}, a scope': file(PROJECT, `${setting}=\${PWD}/scope.npmrc`),
        '${LANG}': file(PROJECT, `${setting}=./named-\${LANG}.npmrc`),
        '${LANG?}': file(PROJECT, `${setting}=./named\${LANG?}.npmrc`),
        '${NOPE}': file(PROJECT, `${setting}=./named\${NOPE}.npmrc`),
      },
      { 'of a terminal': { env: TERMINAL }, 'of a run': { env: PWD }, 'of nothing': {} },
      { '-': {}, 'cli, short': { args: ['--regi=https://cli.test/'] } },
    ],
  ),
);
/** An install over a lock; Eddy may not be asked for what is in another registry. */
const LOCKED_INSTALL = product('install over a lock', {}, [
  Object.fromEntries(
    ['https://registry.npmjs.org', 'https://other.test/npm', 'https://project.test'].map((base) => [
      `from ${base}`,
      { lock: lockAt(base) },
    ]),
  ),
  { '-': {}, 'from scratch': { fromScratch: true } },
  {
    '-': {},
    'the common registry': file(PROJECT, 'registry=https://registry.npmjs.org'),
    'project registry': file(PROJECT, 'registry=https://project.test/'),
    'replace always': file(PROJECT, 'replace-registry-host=always'),
  },
]);
/** node_modules whose packages came from `base`, and no lock: npm takes it as it is. */
export function installedFrom(base: string): Row {
  const { packages } = JSON.parse(lockAt(base)) as { packages: Record<string, object> };
  const { '': _root, ...installed } = packages;
  const files = Object.keys(installed).map((path) => {
    const manifest = { name: path.replace('node_modules/', ''), version: '1.0.0' };
    return [`<project>/${path}/package.json`, JSON.stringify(manifest)];
  });
  const record = { name: 'app', version: '1.0.0', lockfileVersion: 3, packages: installed };
  files.push(['<project>/node_modules/.package-lock.json', JSON.stringify(record)]);
  return { files: Object.fromEntries(files), env: {}, args: ['install'], isOld: true };
}
/** A package the project can do without: a registry rifty may not ask is not one that has it not. */
const OPTIONAL = product('an optional package', { optional: true, args: [] }, [
  {
    install: { args: ['install'] },
    'install over a lock': { args: ['install'], lock: lockAt('https://own.test', true) },
    ci: { args: ['ci'], lock: lockAt('https://own.test', true) },
  },
  {
    '-': {},
    'a scope': file(PROJECT, '@acme:registry=https://own.test/'),
    'the common one': file(PROJECT, 'registry=https://own.test/'),
  },
  {
    '-': {},
    'a key': file(PROJECT, '//own.test/:_authToken=t0ken'),
    'a key of another host': file(PROJECT, '//other.test/:_authToken=t0ken'),
  },
]);
/** A value npm does not take. */
const WRONG = product('a wrong value', {}, [
  Object.fromEntries(
    [
      ...['loglevel=bogus', 'loglevel=', 'loglevel=true', 'strict-peer-deps=maybe'],
      ...[
        'ignore-scripts=7',
        'force=maybe',
        'legacy-peer-deps=',
        'replace-registry-host=',
        'scope=',
      ],
    ].flatMap((line) => [
      [`project ${line}`, file(PROJECT, line)],
      [`user ${line}`, file(USER, line)],
      [`global ${line}`, file(GLOBAL, line)],
    ]),
  ),
  { '-': {}, 'project registry': file(PROJECT, 'registry=https://project.test/') },
]);

/** Its words, wherever they stand. */
const WORDS = product('words', { args: [] }, [
  Object.fromEntries(
    [
      'install -- plain',
      '--registry https://cli.test/ install -- plain',
      '--@acme:registry=https://scope.test/ install --save-exact plain',
      'install --registry http:/cli.test/',
      'install --registry HTTPS://CLI.test',
      'install --registry ftp://cli.test/',
      'install --force false plain',
      'install --no-force --regist https://cli.test/ --regi https://env.test/',
      'install plain --prefix=other -C=<project>',
      'install missing --silent',
      'install --nope --unknown-one=1 plain',
      'i -sD plain --sil',
      'uninstall -- plain',
    ].map((line) => [line, { args: line.split(' ') }]),
  ),
  { '-': {}, 'project registry': file(PROJECT, 'registry=https://project.test/') },
]);

/** npm's settings of what an install does, from each source, over what they act on. */
const SOURCES = (line: string, variable: string, flag: string): Axis => ({
  '-': {},
  project: file(PROJECT, line),
  user: file(USER, line),
  global: file(GLOBAL, line),
  env: { env: { [variable]: line.split('=')[1]! } },
  cli: { args: [flag] },
});
const DIRECTORY = JSON.stringify({
  ...{ name: 'dir', version: '1.0.0' },
  scripts: { postinstall: 'echo ran > "$INIT_CWD/ran"' },
});
const SCRIPTED = product('ignore-scripts', {}, [
  {
    'a script': { with: 'a script' },
    'an optional script': { with: 'an optional script' },
    'a script of its own': { with: 'a script of its own' },
    'a directory with a script': {
      ...file('<project>/dir/package.json', DIRECTORY),
      with: 'a directory with a script',
    },
  },
  SOURCES('ignore-scripts=true', 'npm_config_ignore_scripts', '--ignore-scripts'),
]);
const OMITTED = product('omit', { with: 'development' }, [
  {
    ...SOURCES('omit=dev', 'npm_config_omit', '--omit=dev'),
    'production in the project': file(PROJECT, 'production=true'),
    'optional in the project': { ...file(PROJECT, 'omit=optional'), optional: true },
  },
]);
// Without the setting npm's report of the conflict names a file of that run: no reading to keep.
const { '-': _, ...LEGACY_PEERS } = SOURCES(
  'legacy-peer-deps=true',
  'npm_config_legacy_peer_deps',
  '--legacy-peer-deps',
);
const PEERS = product('peers', { with: 'a peer conflict' }, [LEGACY_PEERS]);

export const ROWS: Readonly<Record<string, Row>> = Object.fromEntries([
  ...COMMON,
  ...SCOPED,
  ...KEYED,
  ...UNADDRESSED,
  ...IN_ADDRESS,
  ...FILES,
  ...GLOBAL_PREFIX,
  ...LOCKED,
  ...VARIABLES,
  ...LOCKED_INSTALL,
  ...OPTIONAL,
  ...WRONG,
  ...WORDS,
  ...SCRIPTED,
  ...OMITTED,
  ...PEERS,
]);
