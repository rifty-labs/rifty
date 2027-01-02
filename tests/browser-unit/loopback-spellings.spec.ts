import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { loopbackSpellings, spellingsAnswer } from '../fixtures/loopback-spellings.ts';
import { loopbackWitness } from '../loopback-witness.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// COI Workbench terminal; the no-COI twin: tests/no-coi/no-coi-loopback-spellings.spec.ts.
test('every spelling of loopback is the project, or nowhere as in Node: none reaches the machine', async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  const witness = await loopbackWitness(context);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'loopback-spellings',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(loopbackSpellings.files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const run = await execLine(page, `node --no-warnings main.cjs ${witness.port}`);
    const out = stripVTControlCharacters(run.out).replaceAll('\r\n', '\n');
    expect(spellingsAnswer(out, witness)).toEqual(spellingsAnswer(loopbackSpellings.node));
    expect(run.exit).toBe(0);
  } finally {
    witness.close();
    await closeOwner(page);
  }
});
