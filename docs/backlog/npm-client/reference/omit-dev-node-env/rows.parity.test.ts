/** Rows of audit D12: the first list is red on `main` a581a2550b, the second green. Not in a lane; to run: copy to
 * `tests/integration/`, then `pnpm exec vitest run --project integration tests/integration/rows.parity.test.ts`. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type NpmBesideRifty, npmBesideRifty } from './fixtures/npm-beside-rifty.ts';

let beside: NpmBesideRifty;
beforeAll(async () => {
  beside = await npmBesideRifty({});
});
afterAll(() => beside?.close());

const SEEN = 'echo "${NODE_ENV-unset}" >> seen';
const scripts = { e: SEEN, test: SEEN, start: SEEN, preinstall: SEEN };
const FILES = { 'package.json': JSON.stringify({ name: 'app', version: '1.0.0', scripts }) };

/** The project's `.npmrc`, the line. npm gives the script `production`. */
const SET: readonly (readonly [string, string])[] = [
  ['omit=dev', 'npm run e'],
  ['omit=dev', 'npm test'],
  ['omit=dev', 'npm start'],
  ['production=true', 'npm run e'],
  ['only=prod', 'npm run e'],
  ['only=production', 'npm run e'],
  ['only[]=prod', 'npm run e'],
  ['omit[]=peer\nomit[]=dev', 'npm run e'],
  ['production=0', 'npm run e'],
  ['', 'npm_config_omit=dev npm run e'],
  ['', 'npm_config_production=true npm run e'],
  ['', 'npm_config_production=0 npm run e'],
  ['', 'npm run e --omit=dev'],
  ['', 'npm run e --production'],
  ['omit=dev', 'npm run e --include=dev'],
  ['production=true', 'npm run e --production=false'],
  ['production=true', 'npm_config_include=dev npm run e'],
  ['include=dev', 'npm_config_include=optional npm run e --omit=dev'],
  ['omit=dev', 'npm_config_include=dev npm install'],
  ['omit=dev', 'NODE_ENV=development npm run e'],
  ['omit=dev', 'NODE_ENV= npm run e'],
];
/** npm leaves the caller's. */
const LEFT: readonly (readonly [string, string])[] = [
  ['', 'npm run e'],
  ['', 'npm install'],
  ['omit=optional', 'npm run e'],
  ['omit=dev\ninclude=dev', 'npm run e'],
  ['production=true\nalso=dev', 'npm run e'],
  ['omit=dev\nproduction=false', 'NODE_ENV=development npm run e'],
  ['omit=dev\ndev=0', 'NODE_ENV=development npm run e'],
  ['omit=dev\nalso=devx', 'NODE_ENV=development npm run e'],
  ['omit=dev\nalso[]=\'["dev"]\'', 'NODE_ENV=development npm run e'],
  ['include=dev', 'NODE_ENV=development npm run e --omit=dev'],
  ['', 'NODE_ENV=production npm run e --include=dev'],
  ['omit=null', 'npm run e'],
  ['include=false', 'npm run e'],
];
const rows = [
  ...SET.map(([rc, line]) => ({ rc, line, gives: 'production' })),
  ...LEFT.map(([rc, line]) => ({ rc, line, gives: /NODE_ENV=(\w+)/.exec(line)?.[1] ?? 'unset' })),
];

it.each(rows)('$rc: $line', async ({ rc, line, gives }) => {
  const files = { ...FILES, '.npmrc': `${rc}\n` };
  const npm = await beside.npm(files, line);
  expect(`${npm.code} ${npm.own.seen}`, 'npm').toBe(`0 ${gives}\n`);
  for (const tier of ['coi', 'no-coi'] as const) {
    const { code, own } = await beside.riftyOn(tier)(files, line);
    expect(`${code} ${own.seen}`, tier).toBe(`0 ${gives}\n`);
  }
});

/** npm exits 1 whatever the command; rifty runs the script. */
it.each(['omit=true', '[omit]', '[only]', 'only[]=prod\n[only.0]'])('%j', async (rc) => {
  const files = { ...FILES, '.npmrc': `${rc}\n` };
  for (const tier of ['coi', 'no-coi'] as const)
    expect(await beside.riftyOn(tier)(files, 'npm run e')).toMatchObject({ code: 0 });
});
