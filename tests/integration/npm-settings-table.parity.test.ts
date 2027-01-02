/**
 * Which registry and which key an install asks with: every combination of npm's settings in
 * `npm-settings-table/rows.ts`, by each way an install starts, against what npm 11.21.3 did.
 */
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { npmReader } from './fixtures/npm-settings-table/npm.ts';
import type { Reading } from './fixtures/npm-settings-table/registry.ts';
import { type Way, createNetwork, riftyReading } from './fixtures/npm-settings-table/rifty.ts';
import { ROWS, type Row, TERMINAL, installedFrom } from './fixtures/npm-settings-table/rows.ts';

const recorded = JSON.parse(
  await readFile(new URL('fixtures/npm-settings-table/recorded.json', import.meta.url), 'utf8'),
) as { readonly readings: readonly Reading[]; readonly rows: Readonly<Record<string, number>> };
const npmDid = (id: string) => recorded.readings[recorded.rows[id]!]!;
const ids = Object.keys(ROWS);

/** rifty's words for npm's codes. */
const SAYS: Readonly<Record<string, RegExp>> = {
  // It has no level to print the error at.
  '': /invalid loglevel/,
  ERR_INVALID_URL: /of npm's settings is not a URL/,
  'npm error Only HTTP(S) protocols are supported': /of npm's settings is not an HTTP\(S\) address/,
  ERR_INVALID_AUTH: /ERR_INVALID_AUTH|Invalid auth configuration/,
};
const byNpm = ({ asked, error, ...rest }: Reading) => ({
  ...rest,
  // Through the registry proxy, which gets no key.
  asked: asked.map((one) => one.replace(/^(https:\/\/registry\.npmjs\.org\/\S+) .*/, '$1 -')),
  fails: error ?? null,
});
const byRifty = ({ error, ...rest }: Reading) => ({
  ...rest,
  fails:
    error === undefined
      ? null
      : (Object.keys(SAYS).find((code) => SAYS[code]!.test(error)) ?? error),
});

const NPMJS = 'https://registry.npmjs.org/';
const READ = ['asked', 'said', 'lock', 'fails', 'left'] as const;
let eddy = 0;
const network = createNetwork();
beforeAll(() => vi.stubGlobal('fetch', network.fetch));
afterAll(() => vi.unstubAllGlobals());

const isInstall = ({ args, cwd }: Row) => args.join() === 'install' && cwd === undefined;
/** Each has the environment of its own shell: a terminal's, or that of a run on pipes. */
const isOf = (id: string, session: Row['env']) => {
  const { env, files } = ROWS[id]!;
  const own = Object.keys(env).every((name) => env[name] === session[name]);
  return /\$\{(?:PWD|LANG)\??\}/.test(JSON.stringify(files))
    ? own && Object.keys(env).length === Object.keys(session).length
    : own;
};
/** Why a row is not one of this way; undefined: it is. */
const INAPPLICABLE: Readonly<Record<Way, (id: string) => string | undefined>> = {
  typed: (id) =>
    isOf(id, TERMINAL) || !/by a variable/.test(id) ? undefined : 'a terminal has its PWD and LANG',
  program: (id) =>
    ROWS[id]!.with === 'a script of its own' && npmDid(id).left?.includes('ran')
      ? "a program's npm starts the project's scripts as processes, and this table starts none"
      : undefined,
  opening: (id) =>
    !isInstall(ROWS[id]!)
      ? 'an open is `npm install` in the root: no words, no directory below'
      : isOf(id, TERMINAL)
        ? undefined
        : "an open has a terminal's environment, no other",
  'toolchain.install': (id) =>
    ROWS[id]!.args.join() !== 'install'
      ? 'its input is {cwd, registryUrl}: no words'
      : ROWS[id]!.cwd !== undefined
        ? 'ENOENT below the root, npm looks above (backlog/npm-client/toolchain-install-below-the-root)'
        : isOf(id, { PWD: TERMINAL.PWD })
          ? undefined
          : 'its environment is the login and PWD, no other',
};

const META = ['@acme%2fscoped', 'plain'].map((name) => `${NPMJS}${name} -`);
const ALL = [
  ...[META[0], `${NPMJS}@acme/scoped/-/scoped-1.0.0.tgz -`],
  ...[META[1], `${NPMJS}plain/-/plain-1.0.0.tgz -`],
];
const REFUSED = /npm-client\.lifecycle\.postinstall/;
const NOTHING = { asked: [], lock: [], left: [] };
/**
 * Where rifty differs from npm and says so (`docs/public/compat/package-tooling.md`): what its reading
 * has in place of npm's, a text by what it says. Red once it is as npm.
 */
const DECLARED: readonly {
  readonly ways: readonly Way[];
  readonly rows: RegExp;
  readonly shows: Readonly<Partial<Record<(typeof READ)[number], RegExp | readonly unknown[]>>>;
}[] = [
  // Row "Package lifecycle scripts": `ensure` and `toolchain.install` run no scripts: a required
  // package with one is refused, and so are a directory and the project's own; an optional one is left
  // out, with a warning.
  {
    ways: ['opening', 'toolchain.install'],
    rows: /^ignore-scripts \| a script \| -$/,
    shows: { ...NOTHING, asked: [...META, `${NPMJS}scripted -`], said: [], fails: REFUSED },
  },
  {
    ways: ['opening', 'toolchain.install'],
    rows: /^ignore-scripts \| a script of its own \| -$/,
    shows: { ...NOTHING, fails: REFUSED },
  },
  {
    ways: ['opening', 'toolchain.install'],
    rows: /^ignore-scripts \| a directory with a script \| -$/,
    shows: { lock: [], left: [], said: [], fails: REFUSED },
  },
  // Where scripts run, a directory's runs without a word: `backlog/npm-client/linked-directory-gaps.md`.
  {
    ways: ['typed', 'program'],
    rows: /^ignore-scripts \| a directory with a script \| -$/,
    shows: { said: [] },
  },
  {
    ways: ['opening', 'toolchain.install'],
    rows: /^ignore-scripts \| an optional script \| -$/,
    shows: {
      asked: [...ALL, `${NPMJS}scripted -`],
      said: /^npm warn optional scripted is left out: .*npm-client\.lifecycle\.postinstall.*$/,
      left: ['@acme', 'plain'],
    },
  },
  // Row "npm's other settings": `omit` from `npm_config_*` or an `.npmrc` is refused by name; row "npm
  // commands beside rifty's install": `--omit` too.
  {
    ways: ['typed', 'program'],
    rows: /^omit \| (?!-$|cli$|production )/,
    shows: { ...NOTHING, fails: /does not do the setting 'omit'/ },
  },
  {
    ways: ['typed', 'program'],
    rows: /^omit \| production /,
    shows: { ...NOTHING, fails: /does not do the setting 'production'/ },
  },
  {
    ways: ['typed', 'program'],
    rows: /^omit \| cli$/,
    shows: { ...NOTHING, fails: /flag '--omit' not supported/ },
  },
  // Same row: `omit` is without effect where an open or `toolchain.install` installs.
  {
    ways: ['opening', 'toolchain.install'],
    rows: /^omit \| (?!-$)/,
    shows: { asked: ALL, left: ['@acme', 'plain'] },
  },
];
const declared = (way: Way, id: string) =>
  DECLARED.find(({ ways, rows }) => ways.includes(way) && rows.test(id));

it('declares only what the table has', () => {
  for (const { ways, rows } of DECLARED) {
    const cells = ways.flatMap((way) =>
      ids.filter((id) => !INAPPLICABLE[way](id) && rows.test(id)),
    );
    expect(cells.length, String(rows)).toBeGreaterThan(0);
  }
});

it('npm’s readings are of these rows', () => {
  expect(Object.keys(recorded.rows)).toEqual(ids);
});

const WAYS = Object.keys(INAPPLICABLE) as Way[];
describe.each(WAYS)('%s', (way) => {
  const reasons = Map.groupBy(
    ids.filter((id) => INAPPLICABLE[way](id)),
    (id) => INAPPLICABLE[way](id)!,
  );
  it.each([...reasons].map(([reason, members]) => [members.length, reason] as const))(
    'not of it: %i rows, %s',
    (count) => expect(count).toBeGreaterThan(0),
  );
  const groups = Map.groupBy(
    ids.filter((id) => !INAPPLICABLE[way](id)),
    (id) => id.split(/ \||:/)[0]!,
  );
  it.each([...groups])('%s', async (_group, members) => {
    const differs: string[] = [];
    for (const id of members) {
      network.resolved.length = 0;
      const ours = byRifty(await riftyReading(way, ROWS[id]!, network.asked));
      const npm = byNpm(npmDid(id));
      // Eddy knows the common registry alone.
      if (network.resolved.length > 0 && npm.asked.some((one) => !one.startsWith(NPMJS)))
        differs.push(`${id}: asks Eddy`);
      eddy += network.resolved.length;
      const shows = declared(way, id)?.shows ?? {};
      for (const key of READ) {
        const due = key in shows ? shows[key] : npm[key];
        const [mine, its, here] = [ours[key], npm[key], due].map((one) =>
          one instanceof RegExp ? String(one) : JSON.stringify(one, null, 1),
        );
        if (key in shows && mine === its)
          differs.push(`${id}: ${key} as npm now, no gap to declare`);
        else if (due instanceof RegExp ? !due.test([ours[key]].flat().join('\n')) : mine !== here)
          differs.push(
            `${id}: ${key}\n  rifty\n    ${mine}\n  due\n    ${here}\n  npm\n    ${its}`,
          );
      }
    }
    expect(differs.join('\n')).toBe('');
  });
});

const ofTarball = (body: string, status: number) => (address: string) =>
  address.endsWith('.tgz') ? new Response(body, { status }) : undefined;
it('Eddy is asked where it may be', () => {
  expect(eddy).toBeGreaterThan(0);
});

it.each([
  ['the common registry', 'https://registry.npmjs.org'],
  ['another', 'https://other.test'],
])('no lock, node_modules from %s: the new lock keeps it', async (_name, base) => {
  const npm = await npmReader();
  const row = installedFrom(base);
  const its = await npm.read(row);
  await npm.close();
  expect(its.lock).toHaveLength(2);
  network.resolved.length = 0;
  expect((await riftyReading('typed', row, network.asked)).lock).toEqual(its.lock);
  // The resolver has the common registry's alone.
  expect(network.resolved.length > 0).toBe(base.includes('npmjs'));
});

/** `riftyReading` throws when what is printed or written has a key. */
it.each<[string, (address: string) => Response | undefined]>([
  ['401', () => new Response('{}', { status: 401 })],
  ['a page', () => new Response('<html>')],
  [
    'no CORS',
    () => {
      throw new TypeError('Failed to fetch');
    },
  ],
  ['401 of a tarball', ofTarball('', 401)],
  ['another tarball', ofTarball('junk', 200)],
])('%s: no key in the refusal or the files', async (_name, refusal) => {
  const { asked, fetch } = createNetwork(refusal);
  const { setTimeout: later } = globalThis;
  vi.stubGlobal('fetch', fetch);
  // It asks again after 10 s.
  vi.stubGlobal('setTimeout', (work: () => void) => later(work, 0));
  const keyed = ids.filter((id) =>
    /^a login|^a key: .* for the registry \||with a login \|/.test(id),
  );
  const passed: string[] = [];
  for (const id of keyed)
    if ((await riftyReading('typed', ROWS[id]!, asked)).error === undefined) passed.push(id);
  vi.stubGlobal('setTimeout', later);
  vi.stubGlobal('fetch', network.fetch);
  expect(passed).toEqual([]);
});

it('npm still does what is recorded: one row of each group and reading', async () => {
  const npm = await npmReader();
  const some = new Map(ids.map((id) => [`${id.split(' | ')[0]} ${recorded.rows[id]}`, id]));
  const rows = [...some.values()].filter((_, index) => index % 8 === 0);
  const now = await Promise.all(rows.map(async (id) => [id, await npm.read(ROWS[id]!)]));
  await npm.close();
  expect(Object.fromEntries(now)).toEqual(Object.fromEntries(rows.map((id) => [id, npmDid(id)])));
}, 60_000);
