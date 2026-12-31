import { expect, test } from '@playwright/test';
import { OPTION_ASSETS, missingFiles, onNode, optionFiles } from '../fixtures/node-options-file.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

/** `node-options.js` and `FileHandle` where the page is isolated: each process a Worker of its own. */
test('an option, --check, spawnSync and a FileHandle as on Node; without the files, by name', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const requests: string[] = [];
  page.context().on('request', (request) => {
    const name = OPTION_ASSETS.exec(request.url())?.[1];
    if (name !== undefined) requests.push(name);
  });
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'node-options-file',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  const line = async (args: readonly string[]) => {
    const { exit, out } = await execLine(page, `node ${args.join(' ')}`);
    return { exitCode: exit, out: out.replaceAll('\r\n', '\n') };
  };
  const same = async (...args: string[]) => {
    const { exitCode, stdout } = await onNode(args);
    const got = await line(args);
    expect(got.exitCode, `${args.join(' ')}: ${got.out}`).toBe(exitCode);
    // `--check` tells its fault on stderr, which a terminal shows too.
    if (exitCode === 0) expect(got.out.trimEnd(), args.join(' ')).toBe(stdout.trimEnd());
    else expect(got.out).toContain('SyntaxError');
  };
  try {
    for (const [name, text] of Object.entries(optionFiles))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    await page.context().route(OPTION_ASSETS, (route) => route.abort());
    await same('plain.mjs');
    expect(requests).toEqual([]);
    const missing = await line(['missing.cjs']);
    expect(missingFiles(missing.out)).toEqual([
      'node-options.js',
      'node-options.js',
      'node-members.js',
    ]);
    const refused = await line(['--check', 'ok.js']);
    expect(refused.exitCode).not.toBe(0);
    expect(refused.out).toContain('could not load node-options.js (http');
    await page.context().unroute(OPTION_ASSETS);
    for (const args of [
      ['--check', 'ok.js'],
      ['--check', 'broken.js'],
      ['sync.cjs'],
      ['flags.cjs'],
      ['handle.cjs'],
    ])
      await same(...args);
  } finally {
    await closeOwner(page);
  }
});
