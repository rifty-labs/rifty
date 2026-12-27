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
let eddy = 0;
/** Whether `setting` is given there, with a login: a key, or an address that has one. */
function hasLogin({ files, env, args, lock }: Row, setting: string, from: string): boolean {
  if (from === 'package-lock.json') return /"resolved":"https:\/\/[^/"]+@/.test(lock ?? '');
  const lines =
    from === 'environment'
      ? Object.entries(env).map((one) => one.join('=').replace(/^npm_config_/i, ''))
      : from === 'command line options'
        ? args.map((one) => one.replace(/^--/, ''))
        : (files[from] ?? '').split('\n');
  const isLogin = setting.startsWith('//') ? /./ : /^(?:https?:\/\/)?[^/@]+@/;
  return lines.some(
    (line) => line.startsWith(`${setting}=`) && isLogin.test(line.slice(setting.length + 1)),
  );
}
/** Where npm sends a key, rifty stops: it names the setting and where it is, and asks no such address. */
function refusesKey(id: string, ours: Reading): boolean {
  const npm = npmDid(id);
  const said = /npm\.registry-key \((\S+) in (.+): npm would send a login to (\S+), /.exec(
    ours.error ?? '',
  );
  // Of two failures either comes first.
  if (said === null) return !!npm.error && byRifty(ours).fails === npm.error;
  const [, setting, from, address] = said;
  const unkeyed = byNpm(npm).asked.filter((one) => one.endsWith(' -'));
  return (
    hasLogin(ROWS[id]!, setting!, from!) &&
    npm.asked.some((one) => one.startsWith(address!)) &&
    ours.asked.every((one) => unkeyed.includes(one))
  );
}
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
const isTyped = (id: string) => isOf(id, TERMINAL) || !/by a variable/.test(id);
const WAYS: Readonly<Record<Way, readonly string[]>> = {
  typed: ids.filter(isTyped),
  program: ids,
  opening: ids.filter((id) => isInstall(ROWS[id]!) && isOf(id, TERMINAL)),
  'toolchain.install': ids.filter((id) => isInstall(ROWS[id]!) && isOf(id, { PWD: TERMINAL.PWD })),
};

it('npm’s readings are of these rows', () => {
  expect(Object.keys(recorded.rows)).toEqual(ids);
});

describe.each(Object.entries(WAYS))('%s', (way, rows) => {
  const groups = Map.groupBy(rows, (id) => id.split(/ \||:/)[0]!);
  it.each([...groups])('%s', async (_group, members) => {
    const differs: string[] = [];
    for (const id of members) {
      network.resolved.length = 0;
      const read = await riftyReading(way as Way, ROWS[id]!, network.asked);
      const elsewhere = npmDid(id).asked.filter((one) => !one.startsWith(NPMJS));
      // Eddy knows the common registry alone.
      if (network.resolved.length > 0 && elsewhere.length > 0) differs.push(`${id}: asks Eddy`);
      eddy += network.resolved.length;
      if (elsewhere.some((one) => !one.endsWith(' -'))) {
        if (!refusesKey(id, read)) differs.push(`${id}: key\n    ${read.error}\n    ${read.asked}`);
        continue;
      }
      const ours = byRifty(read);
      const npm = byNpm(npmDid(id));
      for (const key of ['asked', 'said', 'lock', 'fails'] as const) {
        const [mine, its] = [ours[key], npm[key]].map((one) => [one].flat().join('\n    '));
        if (mine !== its) differs.push(`${id}: ${key}\n  rifty\n    ${mine}\n  npm\n    ${its}`);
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
