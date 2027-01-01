/**
 * The `NODE_ENV` a program npm starts gets: npm 11.21.3 sets `production` once any source of its
 * settings, weakest up, leaves `dev` out (`buildOmitList` of `definitions.js`), over what the caller
 * had; it sets nothing otherwise. Each row beside rifty's npm, with and without COI.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type NpmBesideRifty, npmBesideRifty } from './fixtures/npm-beside-rifty.ts';

let both: NpmBesideRifty;
beforeAll(async () => {
  both = await npmBesideRifty({});
});
afterAll(() => both?.close());

const seen = (by: string) => `echo "${by} \${NODE_ENV-unset}" >> seen`;
// sh's kin the shell runs without a Node executor.
const BIN = `#!/bin/bash\n${seen('bin')}\n`;
const FILES = {
  'package.json': JSON.stringify({
    ...{ name: 'app', version: '1.0.0' },
    scripts: {
      e: seen('run'),
      test: seen('test'),
      start: seen('start'),
      preinstall: seen('install'),
    },
  }),
  'node_modules/probe/package.json': JSON.stringify({ name: 'probe', bin: { probe: 'cli.sh' } }),
  'node_modules/probe/cli.sh': BIN,
  'node_modules/.bin/probe': BIN,
};
const npx = (before = '') => `chmod +x node_modules/.bin/probe && ${before}npx probe`;
const NPX = npx();

/** `.npmrc` of the project, the line; npm's own: `production` of each. */
const ROWS: readonly (readonly [string, string])[] = [
  ['omit=dev', 'npm run e'],
  ['omit=dev', 'npm test'],
  ['omit=dev', 'npm start'],
  ['omit=dev', NPX],
  ['production=true', 'npm run e'],
  ['production=true', NPX],
  ['only=prod', 'npm run e'],
  ['only=production', 'npm run e'],
  ['only[]=prod', 'npm run e'],
  ['omit[]=peer\nomit[]=dev', 'npm run e'],
  ['', 'npm_config_omit=dev npm run e'],
  ['', npx('npm_config_omit=dev ')],
  ['', 'npm_config_production=true npm run e'],
  ['', 'npm run e --omit=dev'],
  ['', 'npm run e --production'],
  // Set at the project's file, undone above it: npm has set it by then.
  ['omit=dev', 'npm run e --include=dev'],
  ['production=true', 'npm run e --production=false'],
  ['production=true', 'npm_config_include=dev npm run e'],
  ['omit=dev', 'npm_config_include=dev npm install'],
  // `include` is that of the source above, not both.
  ['include=dev', 'npm_config_include=optional npm run e --omit=dev'],
  // Over the caller's.
  ['omit=dev', 'NODE_ENV=development npm run e'],
  ['omit=dev', 'NODE_ENV= npm run e'],
  ['', 'NODE_ENV=development npm_config_omit=dev npm run e'],
  ['omit=dev', npx('NODE_ENV=development ')],
  // Read before `validate` makes it false.
  ['production=0', 'npm run e'],
  ['production=0', NPX],
  ['', 'npm_config_production=0 npm run e'],
];
/** npm leaves `NODE_ENV` as it is. */
const CONTROLS: readonly (readonly [string, string])[] = [
  ['', 'npm run e'],
  ['', NPX],
  ['', 'npm install'],
  ['omit=optional', 'npm run e'],
  ['omit=dev\ninclude=dev', 'npm run e'],
  ['production=true\nalso=dev', 'npm run e'],
  ['omit=dev\nproduction=false', 'NODE_ENV=development npm run e'],
  ['', 'NODE_ENV=development npm run e --include=dev'],
  ['', 'NODE_ENV=production npm run e'],
  ['', 'NODE_ENV=production npm run e --include=dev'],
  // Before `validate` too: what it makes false or drops puts `dev` back.
  ['omit=dev\ndev=0', 'NODE_ENV=development npm run e'],
  ['omit=dev\nalso=devx', 'NODE_ENV=development npm run e'],
  ['omit=dev\nalso=devx', npx('NODE_ENV=development ')],
  // No list at all.
  ['omit=null', 'npm run e'],
  ['omit=false', NPX],
  ['include=null', NPX],
  ['include=false', 'npm run e'],
];

const cells = [...ROWS, ...CONTROLS].map(([rc, line]) => ({
  ...{ rc, line, cell: `${rc.replaceAll('\n', ', ') || '(no .npmrc)'}: ${line}` },
  files: rc ? { ...FILES, '.npmrc': `${rc}\n` } : FILES,
}));

it('the rows are npm’s', () => {
  expect(cells).toHaveLength(44);
});

it.concurrent.each(cells)('$cell', { timeout: 60_000 }, async ({ rc, line, files }) => {
  const of = ({ code, own }: { code: number; own: Readonly<Record<string, string>> }) =>
    `${code}: ${own.seen?.trim()}`;
  const npm = of(await both.npm(files, line));
  const isRow = ROWS.some((row) => row[0] === rc && row[1] === line);
  const callers = /NODE_ENV=(\w+)/.exec(line)?.[1] ?? 'unset';
  expect(npm, 'npm sets it in the rows alone').toMatch(
    new RegExp(`^0: \\w+ ${isRow ? 'production' : callers}$`),
  );
  for (const runtimeTier of ['coi', 'no-coi'] as const)
    expect(of(await both.riftyOn(runtimeTier)(files, line)), runtimeTier).toBe(npm);
});

/** Values npm itself throws on, whatever the command; rifty's npm works, and leaves `NODE_ENV`. */
const SHAPES = [
  ...['omit=true', 'include=true', '[omit]', '[include]', '[only]', '[also]'],
  ...['only[]=prod\n[only.0]', 'also[]=dev\n[also.1]', 'only[]=x\n[only.toString]'],
];
it.concurrent.each(SHAPES)('%j', { timeout: 60_000 }, async (rc) => {
  const files = { ...FILES, '.npmrc': `${rc}\n` };
  // npm throws before it has a directory for its logs.
  const logs = 'mkdir -p "${npm_config_logs_dir:-logs}"; ';
  expect((await both.npm(files, `${logs}npm run e`)).code).toBe(1);
  for (const runtimeTier of ['coi', 'no-coi'] as const) {
    const rifty = both.riftyOn(runtimeTier);
    const { code, own } = await rifty(files, 'NODE_ENV=development npm run e');
    expect(`${code}: ${own.seen}`, runtimeTier).toBe('0: run development\n');
    expect((await rifty(files, 'npm --version')).code, runtimeTier).toBe(0);
    if (/only|also/.test(rc)) expect((await rifty(files, 'npm install')).code, runtimeTier).toBe(0);
  }
});
