/**
 * A directory the root's `workspaces` names, without package.json but with `node_modules`: no member
 * to npm 11.21.3 (`@npmcli/map-workspaces` reads its package.json), so its own project.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type NpmBesideRifty, type Outcome, npmBesideRifty } from './fixtures/npm-beside-rifty.ts';

let both: NpmBesideRifty;
beforeAll(async () => {
  both = await npmBesideRifty({ plain: { '1.0.0': {} } });
});
afterAll(() => both.close());

const files = {
  'package.json': '{"name":"root","version":"1.0.0","workspaces":["packages/app"]}\n',
  'packages/app/node_modules/.keep': '',
  'packages/app/src/keep': '',
};
/** rifty's stamp of an install is its own. */
const left = ({ code, own, installed }: Outcome) => ({
  code,
  own: Object.fromEntries(
    Object.entries(own).filter(([path]) => !path.endsWith('.rifty-install-stamp.json')),
  ),
  installed,
});

it('cd packages/app/src && npm install plain@1.0.0: as npm', { timeout: 60_000 }, async () => {
  const line = 'cd packages/app/src && npm install plain@1.0.0';
  const npm = left(await both.npm(files, line));
  expect(npm.code).toBe(0);
  for (const tier of ['coi', 'no-coi'] as const)
    expect(left(await both.riftyOn(tier)(files, line)), tier).toEqual(npm);
});
