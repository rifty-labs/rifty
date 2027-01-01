/** The four rows of audit D13, red on `main` 30df356868. Not in a lane; to run: copy to `tests/integration/`, then
 * `pnpm exec vitest run --project integration tests/integration/rows.parity.test.ts`. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type NpmBesideRifty, npmBesideRifty } from './fixtures/npm-beside-rifty.ts';

const needs = (os: string[]) => ({ '1.0.0': { os, dependencies: { '@acme/s404': '1.0.0' } } });
let beside: NpmBesideRifty;
beforeAll(async () => {
  const published = { linux: needs(['linux']), 'not-win': needs(['!win32']) };
  beside = await npmBesideRifty(
    { ...published, '@acme/s404': { '1.0.0': {} } },
    {},
    { '@acme/s404': 404 },
  );
});
afterAll(() => beside?.close());

const project = (name: string) => ({
  'package.json': JSON.stringify({
    ...{ name: 'app', version: '1.0.0' },
    optionalDependencies: { [name]: '1.0.0' },
  }),
  '.npmrc': ['//registry.npmjs.org/', `${beside.origin.replace('http:', '')}/`]
    .map((at) => `${at}:_authToken=secret\n`)
    .join(''),
});
const KEY_NOT_SENT = / 404: the key of npm's settings for .* was not sent/;

it.each(['linux', 'not-win'])('a warning names the key: %s', async (name) => {
  const line = 'npm install 2>&1 >/dev/null';
  const npm = await beside.npm(project(name), line);
  expect(npm).toMatchObject({ code: 0, output: '' });
  expect(npm.installed).toHaveProperty([`node_modules/${name}/package.json`]);
  for (const tier of ['coi', 'no-coi'] as const) {
    const { code, output } = await beside.riftyOn(tier)(project(name), line);
    expect(output).toMatch(KEY_NOT_SENT);
    expect(code).toBe(0);
  }
});

it.each(['linux', 'not-win'])('asked for by its name, it is refused: %s', async (name) => {
  const line = `npm install ${name} 2>&1 >/dev/null`;
  const npm = await beside.npm(project(name), line);
  expect(npm.code).toBe(0);
  expect(npm.installed).toHaveProperty([`node_modules/${name}/package.json`]);
  for (const tier of ['coi', 'no-coi'] as const) {
    const { code, output } = await beside.riftyOn(tier)(project(name), line);
    expect(output).toMatch(KEY_NOT_SENT);
    expect(code).toBe(1);
  }
});
