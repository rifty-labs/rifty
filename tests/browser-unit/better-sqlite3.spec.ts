/**
 * `better-sqlite3` 13 and 12 as published over rifty's build of its C++ (ADR-0743), alone, under Drizzle and under
 * Strapi's database: what they print in Node, where 13 has its Linux build. 12 has none there without a download:
 * it says what 13 does.
 */
import { expect, test } from '@playwright/test';
import { projectFiles, runsInNode, runsInWorkbench } from './native-project.ts';

const LINES = [
  'node strapi.cjs',
  'npx drizzle-kit generate --name first',
  'node drizzle.mts',
  'node drizzle.mts',
  'node raw.cjs better-sqlite3',
];

test('better-sqlite3 13 and 12, Drizzle and the database of Strapi do as in Node', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const files = await projectFiles('better-sqlite3');
  const native = await runsInNode({ ...files, '.npmrc': 'ignore-scripts=true' }, LINES, baseURL);
  const [refused, twelve, ...runs] = await runsInWorkbench(page, 'better-sqlite3', files, [
    `node -e "const D=require('better-sqlite3'),fs=require('fs');new D('w.db').exec('create table t(a)');const b=fs.readFileSync('w.db');b[18]=b[19]=2;fs.writeFileSync('w.db',b);new D('w.db')"`,
    'node raw.cjs better-sqlite3-12',
    ...LINES,
  ]);
  for (const run of native) expect(run.exit, run.err.join('\n')).toBe(0);
  expect(runs).toEqual(native);
  expect(twelve?.exit).toBe(0);
  expect(twelve?.out.replaceAll('better-sqlite3-12', 'better-sqlite3')).toBe(native.at(-1)?.out);
  // A file in WAL mode, which needs memory shared between processes.
  expect(refused?.exit).toBe(1);
  expect(refused?.err.join('\n')).toContain('Not implemented: better-sqlite3.wal');
  expect(refused?.err.join('\n')).toContain('PRAGMA journal_mode = DELETE');
});
