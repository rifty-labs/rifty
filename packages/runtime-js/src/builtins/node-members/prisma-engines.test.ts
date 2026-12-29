import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { namePrismaEngines } from './prisma-engines.ts';

const start = (version: string, env: Record<string, string> = {}) => {
  const fs = new MemoryFsSync();
  namePrismaEngines(fs, version, env);
  return { fs, env };
};
const SCHEMA = '/tmp/rifty-prisma-engines/schema-engine';
const LIBRARY = '/tmp/rifty-prisma-engines/libquery_engine-debian-openssl-1.1.x.so.node';

it('names a file for each engine Prisma 6 and 7 download', () => {
  const six = start('6.19.3');
  expect(six.env).toEqual({
    PRISMA_SCHEMA_ENGINE_BINARY: SCHEMA,
    PRISMA_QUERY_ENGINE_LIBRARY: LIBRARY,
  });
  expect(six.fs.statSync(SCHEMA).mode ?? 0).toBe(0o755);
  expect(new TextDecoder().decode(six.fs.readFileBytesSync(LIBRARY))).toMatch(/^rifty: /);
  expect(start('7.10.1').env).toEqual({ PRISMA_SCHEMA_ENGINE_BINARY: SCHEMA });
});

it("keeps the program's own engine, and other versions as they are", () => {
  for (const setting of ['PRISMA_SCHEMA_ENGINE_BINARY', 'PRISMA_MIGRATION_ENGINE_BINARY'])
    expect(start('7.1.0', { [setting]: '/my/engine' }).env).toEqual({ [setting]: '/my/engine' });
  for (const version of ['5.22.0', '8.0.1', 'undefined']) expect(start(version).env).toEqual({});
});
