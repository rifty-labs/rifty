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
  const [validate, format, script, settings, own, dotenv, version, main, push] =
    await runsInWorkbench(page, 'prisma', files, [
      'npx prisma validate',
      'node node_modules/prisma/build/index.js format',
      'npm run generate',
      'node settings.cjs',
      'PRISMA_SCHEMA_ENGINE_BINARY=/nowhere npx prisma validate',
      `sh -c 'echo PRISMA_SCHEMA_ENGINE_BINARY=/from-dotenv > .env; npx prisma validate; code=$?; rm .env; exit $code'`,
      'npx prisma -v',
      'node main.ts',
      'npx prisma db push',
    ]);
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
  expect(dotenv?.exit).toBe(1);
  expect(dotenv?.err.join('\n')).toContain('/from-dotenv');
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

test('Prisma 6: its client with an adapter works, the default one tells what to set', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const files = await projectFiles('prisma-6');
  const [client, own, native, main, push] = await runsInWorkbench(page, 'prisma-6', files, [
    'npx prisma generate --schema client.prisma',
    'cat own.txt',
    'npx prisma generate --schema default.prisma',
    'node main.cjs',
    'npx prisma db push --schema client.prisma',
  ]);
  for (const run of [client, native])
    expect(run).toMatchObject({ exit: 0, out: expect.stringContaining('Generated Prisma Client') });
  expect(main).toMatchObject({
    exit: 0,
    out: "{ id: 1, email: 'a@b.c' }\nP2002\n[ { id: 1, email: 'a@b.c' } ]\nengineType = \"client\"\n",
  });
  // A generator that is a program of its own downloads nothing either.
  expect(own?.out).toBe('[[],"/tmp/rifty-prisma-engines/schema-engine"]');
  expect(push?.exit).toBe(1);
  expect(push?.err.join('\n')).toContain('Not implemented: prisma.schema-engine.');
});
