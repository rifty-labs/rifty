/**
 * `amaro.wasm` as a file (ADR-0643): only TypeScript reads it, a missing or broken one fails that
 * module by name, the program and its next `.ts` live on. Oracle for the text: `module.stripTypeScriptTypes`.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as native from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../src/builtins/index.ts'; // transformed here: too long for the first hook on a busy machine

const DIRECTORY_GLOBAL = '__RIFTY_ASSETS_URL';
const FILE = fileURLToPath(new URL('../../src/typescript/generated/amaro.wasm', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'amaro-file-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

type Loader = ReturnType<typeof import('../../src/module-loader/loader.ts')['createModuleLoader']>;
let loader: Loader;
let newProgram: () => Loader;
let vfs: MemoryFsSync;
let directory: string;
const put = (bytes: Uint8Array) => writeFileSync(join(directory, 'amaro.wasm'), bytes);
beforeEach(async () => {
  vi.resetModules(); // a program's realm: nothing read yet
  directory = mkdtempSync(join(root, 'at-'));
  (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL] = directory;
  await import('../../src/builtins/index.ts');
  const { createModuleLoader } = await import('../../src/module-loader/loader.ts');
  vfs = new MemoryFsSync();
  vfs.loadFixture({
    '/app/package.json': '{}',
    '/app/plain.js': 'module.exports = 1;',
    '/app/a.ts': 'exports.a = 2 as number;',
    '/app/b.mts': 'export const b: number = 3;',
    '/app/c.mjs': "import { b } from './b.mts'; export const c = b;",
  });
  newProgram = () => createModuleLoader(vfs, { cwd: '/app' });
  loader = newProgram();
});
afterEach(() => {
  delete (globalThis as Record<string, unknown>)[DIRECTORY_GLOBAL];
});

const load = (path: string) => loader.require(path, '/app/plain.js') as Record<string, unknown>;
const failure = (reason: string) =>
  `rifty: TypeScript could not load amaro.wasm (${directory}/amaro.wasm): ${reason}`;
const whatToDo =
  'Serve @riftydev/runtime-js/amaro.wasm there, or set globalThis.__RIFTY_ASSETS_URL in the worker to the directory that has it';

describe('amaro.wasm', () => {
  it('is read by the first TypeScript module, once', () => {
    expect(load('./plain.js')).toBe(1);
    expect(() => load('./a.ts')).toThrow(failure('ENOENT'));
    put(readFileSync(FILE));
    expect(load('./a.ts').a).toBe(2);
    rmSync(join(directory, 'amaro.wasm'));
    expect(load('./b.mts').b).toBe(3);
  });

  // `-e`, `-p` and stdin: JavaScript is told by itself, script or ES module.
  it('is not read for a program that is JavaScript', async () => {
    const { nodeEvalProgram } = await import('../../src/module-loader/node-eval-typescript.ts');
    const program = (source: string) =>
      nodeEvalProgram(source, { inputType: undefined, typeScript: 'strip' }, true);
    for (const source of ['', '1', '#!/usr/bin/env node\n1', 'const module = 1'])
      expect(program(source)).toEqual({ source, module: false });
    for (const source of ['import fs from "fs"; fs', 'export const a = 1', 'await 1'])
      expect(program(source)).toEqual({ source, module: true });
    expect(() => program('const a: number = 1')).toThrow(failure('ENOENT'));
  });

  it.each([
    ['an HTML fallback page', Buffer.from('<!doctype html>'), 'WebAssembly.Module(): '],
    ['a cut file', readFileSync(FILE).subarray(0, 300_000), 'WebAssembly.Module(): '],
    ['an empty file', Buffer.alloc(0), 'WebAssembly.Module(): '],
    // A module, not this one.
    ['another module', Buffer.from('0061736d01000000', 'hex'), 'not the amaro module'],
  ])(
    '%s: every way to the text says which file and what to do; the next one reads again',
    async (_name, bytes, reason) => {
      put(bytes);
      const strip = (load('node:module') as unknown as typeof native).stripTypeScriptTypes;
      for (const call of [
        () => load('./a.ts'),
        () => load('./b.mts'),
        () => load('./c.mjs'),
        () => strip('let a: number;'),
      ]) {
        expect(call).toThrow(failure(reason));
        expect(call).toThrow(whatToDo);
      }
      await expect(loader.import('./c.mjs', '/app/plain.js')).rejects.toThrow(failure(reason));
      expect(load('./plain.js')).toBe(1);
      put(readFileSync(FILE));
      expect(load('./a.ts').a).toBe(2);
      expect(load('./b.mts').b).toBe(3);
      expect(strip('let a: number;')).toBe(native.stripTypeScriptTypes('let a: number;'));
    },
  );

  // Node's process ends with its broken module; without cross-origin isolation programs share a realm.
  it('a text the module breaks down on fails alone: the next program strips again', async () => {
    put(readFileSync(FILE));
    const deep = `let a: ${'['.repeat(20_000)}1${']'.repeat(20_000)};`;
    vfs.writeFileSync('/app/deep.ts', deep);
    expect(() => load('./deep.ts')).toThrow();
    expect(load('./a.ts').a).toBe(2);
  });

  // Without cross-origin isolation programs share a realm and its `process`, not a loader.
  it('every program gets the ExperimentalWarning of `stripTypeScriptTypes` once', async () => {
    put(readFileSync(FILE));
    const { publicNodeProcess } = await import('../../src/builtins/process-public.ts');
    const warnings = vi.spyOn(publicNodeProcess() as typeof process, 'emitWarning');
    warnings.mockImplementation(() => {});
    for (const program of [loader, newProgram()]) {
      const { stripTypeScriptTypes: strip } = program.require(
        'node:module',
        '/app/plain.js',
      ) as typeof native;
      warnings.mockClear();
      strip('let a: 1');
      strip('let a: 1');
      expect(warnings).toHaveBeenCalledTimes(1);
      expect(warnings).toHaveBeenCalledWith(expect.any(String), 'ExperimentalWarning');
    }
    warnings.mockRestore();
  });
});
