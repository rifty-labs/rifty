import { expect, test } from '@playwright/test';
import { projectFiles, runsInWorkbench } from './native-project.ts';

/**
 * Prisma 7 without its native engine, which no page can download: the commands that never run it work
 * however `prisma` is started, one that does refuses by name.
 */
test('prisma generates a client, which reads and writes Postgres; a migration is refused by name', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const files = await projectFiles('prisma');
  const [validate, format, script, settings, own, version, main, push] = await runsInWorkbench(
    page,
    'prisma',
    files,
    [
      'npx prisma validate',
      'node node_modules/prisma/build/index.js format',
      'npm run generate',
      'node settings.cjs',
      'PRISMA_SCHEMA_ENGINE_BINARY=/nowhere npx prisma validate',
      'npx prisma -v',
      'node main.ts',
      'npx prisma db push',
    ],
  );
  expect(validate).toMatchObject({ exit: 0, out: expect.stringContaining('is valid') });
  expect(format).toMatchObject({ exit: 0, out: expect.stringContaining('Formatted') });
  expect(script).toMatchObject({
    exit: 0,
    out: expect.stringContaining('Generated Prisma Client'),
  });
  expect(settings).toMatchObject({ exit: 0, out: '[]\n' });
  // The program's own engine is asked for.
  expect(own?.exit).toBe(1);
  expect(own?.err.join('\n')).toContain('/nowhere');
  expect(version).toMatchObject({ exit: 0, out: expect.stringContaining('rifty-refuses') });
  expect(main).toMatchObject({
    exit: 0,
    out: "{ id: 1, email: 'a@b.c' }\nP2002\n[ { id: 1, email: 'a@b.c' } ]\n",
  });
  expect(push?.exit).toBe(1);
  expect(push?.err.join('\n')).toContain(
    'Not implemented: prisma.schema-engine.can-connect-to-database',
  );
});
