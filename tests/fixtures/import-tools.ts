import { readFileSync, readdirSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';

/** Programs started with `node --import`: dotenv, mocha, tsx, esbuild-register, drizzle-kit and Sentry as npm publishes them. */

const root = new URL('./import-tools/', import.meta.url);
export const importToolsFiles: Readonly<Record<string, string>> = {
  '.env': 'IMPORT_TOOLS=dotenv\n',
  ...Object.fromEntries(
    readdirSync(root, { recursive: true, encoding: 'utf8' })
      .map((name) => name.replaceAll('\\', '/'))
      .filter((name) => /\.\w+$/u.test(name))
      .map((name) => [name, readFileSync(new URL(name, root), 'utf8')]),
  ),
};

const TRACE = `info TypeError: Cannot read properties of undefined (reading 'name')
    at greet (lib/greet.ts:7:15)
    at `;
/**
 * Command line → what live Node v24.16.0 prints with the same lock, and its exit code. Not run beside the
 * test: rifty's lock has no esbuild binary for the host.
 */
export const importToolsRuns: ReadonlyMap<string, readonly [text: string, exit: number]> = new Map([
  ['node --import dotenv/config env.mjs', ['from .env: dotenv', 0]],
  ['npx mocha --import=./setup.mjs prepared.test.mjs', ['1 passing', 0]],
  [
    'node run.mjs',
    [
      `tsImport 42
before ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX
register box red 16 [3,"cjs",false,"undefined"]
after ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`,
      0,
    ],
  ],
  [
    'node --import tsx main.ts --name=api',
    ['api info box red 16 [3,"cjs",true,"undefined"] 42 --import tsx', 0],
  ],
  [
    'NODE_OPTIONS="--import tsx" node main.ts --name=env',
    ['env info box red 16 [3,"cjs",true,"undefined"] 42', 0],
  ],
  [
    'npx tsx main.ts --name=npx',
    ['npx info box red 16 [3,"cjs",true,"undefined"] 42 --require ', 0],
  ],
  ['node --import tsx main.cts', ['.cts red true', 0]],
  [`node --import tsx -p "require('./lib/color').Color.Red"`, ['red', 0]],
  ['node --import tsx threads.mjs', ['.cts red true\n.cts red true', 0]],
  ['npx mocha --import=tsx a.test.ts', ['1 passing', 0]],
  [
    'npx tsx --tsconfig aliased/tsconfig.json aliased/main.ts',
    ['aliased 3 {"old":"function","main":false} undefined', 0],
  ],
  ['node -r esbuild-register registered.cts', ['registered 3 red true', 0]],
  ['node watch.mjs', ['watched run 1,run 2 0', 0]],
  // tsx writes a file on one line, its map inline.
  ['node --import tsx module/trace.ts', [`${TRACE}<anonymous> (trace.ts:13:3)`, 0]],
  ['npx tsx module/trace.ts', [`${TRACE}<anonymous> (trace.ts:13:3)`, 0]],
  ['npx tsx module/app.ts', ['module/app.ts:13:1)', 1]],
  ['node --import tsx commonjs/trace.ts', [`${TRACE}Level (trace.ts:13:3)`, 0]],
  ['npx tsx commonjs/trace.ts', [`${TRACE}Level (trace.ts:13:3)`, 0]],
  [
    'npx mocha --import=tsx module/failing.test.ts',
    ['at Context.<anonymous> (module/failing.test.ts:10:12)', 1],
  ],
  [
    'npx mocha --import=tsx commonjs/failing.test.ts',
    ['at Context.<anonymous> (commonjs/failing.test.ts:10:12)', 1],
  ],
  ['npx drizzle-kit generate', ['boxes 2 columns 0 indexes 0 fks', 0]],
  [
    'cat out/*.sql',
    [
      "CREATE TABLE `boxes` (\n\t`id` integer PRIMARY KEY NOT NULL,\n\t`color` text DEFAULT 'red'\n);",
      0,
    ],
  ],
  ['node --import ./instrument.mjs server.mjs', ['span true', 0]],
]);

export const dense = (text: string) => stripVTControlCharacters(text).replaceAll(/\s+/gu, '');
