import { FAULTS, besideNpm } from './fixtures/optional-script-gap.ts';
/**
 * [fault: concurrency] No COI, the host fails an optional package's install script, not the script
 * itself: globals it cannot restore fail the install, a retired realm's slot refuses the next script.
 * Both as on main; npm 11.21.3 beside installs everything.
 */
import { expect, test } from './fixtures/test.ts';

test('no-COI: a host failure in an optional package’s install script fails the install', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  test.setTimeout(300_000);
  const { npm, rifty } = await besideNpm(page, FAULTS);
  for (const row of FAULTS) {
    const label = `${row.name}\n${JSON.stringify({ npm: npm[row.name], rifty: rifty[row.name] }, null, 2)}`;
    expect.soft(npm[row.name]!.code, label).toBe(0);
    expect.soft(npm[row.name]!.files['node_modules/plain/package.json'], label).toBeDefined();
  }
  // Globals not restored: the realm is terminated mid-install, nothing of it is kept.
  const globals = rifty[FAULTS[0]!.name]!;
  const globalsLabel = JSON.stringify(globals, null, 2);
  expect.soft(globals.end, globalsLabel).toMatchObject({
    status: 'failed',
    exitCode: null,
    effects: { applied: 'unknown', persistence: 'unknown' },
    error: { message: expect.stringContaining('globalThis.__dirname') },
  });
  expect.soft(Object.keys(globals.files).sort(), globalsLabel).toEqual(['gap.js', 'package.json']);
  // The new Worker hides the tree: what npm said tells that the install itself failed.
  expect.soft(globals.end.stdout, globalsLabel).not.toContain('installed');
  // A retired realm: the later script is refused by name, a failure of that script; main's
  // outcome, npm keeps `then-ok` (pre-existing, not this gap's).
  const retired = rifty[FAULTS[1]!.name]!;
  const retiredLabel = JSON.stringify(retired, null, 2);
  expect.soft(retired.end, retiredLabel).toMatchObject({ status: 'exited', exitCode: 0 });
  expect.soft(retired.files['node_modules/freezer/package.json'], retiredLabel).toBeDefined();
  expect.soft(retired.files['node_modules/then-ok/package.json'], retiredLabel).toBeUndefined();
  expect.soft(npm[FAULTS[1]!.name]!.files['node_modules/then-ok/package.json']).toBeDefined();
});
