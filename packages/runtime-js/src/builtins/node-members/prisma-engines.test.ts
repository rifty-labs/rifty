import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { namePrismaEngines } from './prisma-engines.ts';

const start = (version: string, env: Record<string, string> = {}) => {
  const fs = new MemoryFsSync();
  namePrismaEngines(fs, version, env);
  const { PRISMA_SCHEMA_ENGINE_BINARY: schema, PRISMA_QUERY_ENGINE_LIBRARY: library } = env;
  return { fs, env, read: { schema, library } };
};
const schema = '/tmp/rifty-prisma-engines/schema-engine';
const library = '/tmp/rifty-prisma-engines/libquery_engine-debian-openssl-1.1.x.so.node';

it('names a file for each engine Prisma 6 and 7 download, as no variable of the process', () => {
  const six = start('6.19.3');
  expect(six.read).toEqual({ schema, library });
  expect(Object.keys(six.env)).toEqual([]);
  expect(six.fs.statSync(schema).mode ?? 0).toBe(0o755);
  expect(new TextDecoder().decode(six.fs.readFileBytesSync(library))).toMatch(/^rifty: /);
  expect(start('7.10.1').read).toEqual({ schema, library: undefined });
});

it("keeps the program's own engine, and other versions as they are", () => {
  for (const setting of ['PRISMA_SCHEMA_ENGINE_BINARY', 'PRISMA_MIGRATION_ENGINE_BINARY']) {
    const { env } = start('7.1.0', { [setting]: '/my/engine' });
    expect([env[setting], env.PRISMA_SCHEMA_ENGINE_BINARY ?? '']).not.toContain(schema);
  }
  for (const version of ['5.22.0', '8.0.1', 'undefined'])
    expect(start(version).read).toEqual({ schema: undefined, library: undefined });
});

it('gives way to what dotenv sets later', () => {
  const { env } = start('7.10.1');
  if (!Object.hasOwn(env, 'PRISMA_SCHEMA_ENGINE_BINARY'))
    env.PRISMA_SCHEMA_ENGINE_BINARY = '/from/.env';
  expect(env.PRISMA_SCHEMA_ENGINE_BINARY).toBe('/from/.env');
});

it('writes nothing through a link that stands in its place', () => {
  const store = new MemoryFsSync();
  const fs = linkView(store);
  fs.mkdirSync('/tmp/rifty-prisma-engines', { recursive: true });
  fs.writeFileSync('/schema.prisma', new TextEncoder().encode('mine'));
  fs.symlinkSync('/schema.prisma', schema);
  namePrismaEngines(fs, '7.10.1', {});
  expect(new TextDecoder().decode(fs.readFileBytesSync('/schema.prisma'))).toBe('mine');
  expect(new TextDecoder().decode(fs.readFileBytesSync(schema))).toMatch(/^#!/);
});
