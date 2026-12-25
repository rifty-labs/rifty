import { readFileSync, readdirSync } from 'node:fs';

/** Programs started with `node --import`: tsx, mocha, drizzle-kit and Sentry as npm publishes them. */

const root = new URL('./import-tools/', import.meta.url);
export const importToolsFiles: Readonly<Record<string, string>> = Object.fromEntries(
  readdirSync(root, { recursive: true, encoding: 'utf8' })
    .map((name) => name.replaceAll('\\', '/'))
    .filter((name) => /\.\w+$/u.test(name))
    .map((name) => [name, readFileSync(new URL(name, root), 'utf8')]),
);

const MAPS = 'RIFTY_SOURCE_MAPS';
/**
 * Command line → what live Node v24.16.0 prints with the same lock (exit 0), and how often rifty
 * says that it maps no stack trace. Not run beside the test: rifty's lock has no esbuild binary for
 * the host.
 */
export const importToolsRuns: ReadonlyMap<string, readonly [text: string, told: number]> = new Map([
  [
    'node run.mjs',
    [
      `tsImport 42
before ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX
register box red 16 [3,"cjs",false,"undefined"]
after ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`,
      1,
    ],
  ],
  [
    'node --import tsx main.ts --name=api',
    ['api info box red 16 [3,"cjs",true,"undefined"] 42 --import tsx', 1],
  ],
  [
    'NODE_OPTIONS="--import tsx" node main.ts --name=env',
    ['env info box red 16 [3,"cjs",true,"undefined"] 42', 1],
  ],
  [
    'npx tsx main.ts --name=npx',
    ['npx info box red 16 [3,"cjs",true,"undefined"] 42 --require ', 1],
  ],
  ['node --import tsx main.cts', ['.cts red true', 1]],
  [
    `node --import tsx -p "const x: number = 1; [x, require('./lib/color').Color.Red].join()"`,
    ['1,red', 1],
  ],
  ['node --import tsx threads.mjs', ['.cts red true\n.cts red true', 1]],
  ['npx mocha --import=tsx a.test.ts', ['1 passing', 1]],
  ['npx drizzle-kit generate', ['boxes 2 columns 0 indexes 0 fks', 1]],
  [
    'cat out/*.sql',
    [
      "CREATE TABLE `boxes` (\n\t`id` integer PRIMARY KEY NOT NULL,\n\t`color` text DEFAULT 'red'\n);",
      0,
    ],
  ],
  ['node --import ./instrument.mjs server.mjs', ['span true', 0]],
]);

export const dense = (text: string) => text.replaceAll(/\s+/gu, '');
export const toldCount = (text: string) => dense(text).split(MAPS).length - 1;
