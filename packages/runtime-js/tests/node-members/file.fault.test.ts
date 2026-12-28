/**
 * `node-members.js` as a file (ADR-0640): a function whose file did not come reads it at the next use,
 * its siblings too; one no program used goes with the module object that had it.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const FILE = readFileSync(
  fileURLToPath(
    new URL('../../src/builtins/node-members/generated/node-members.js', import.meta.url),
  ),
);
const directory = mkdtempSync(join(tmpdir(), 'node-members-file-'));
const at = join(directory, 'node-members.js');
vi.stubGlobal('__RIFTY_ASSETS_URL', directory);
afterAll(() => {
  vi.unstubAllGlobals();
  rmSync(directory, { recursive: true, force: true });
});
beforeEach(() => {
  vi.resetModules(); // a program's realm: nothing read yet
  rmSync(at, { force: true });
});

describe('node-members.js', () => {
  it('is read again after a failure, by the same function and by those beside it', async () => {
    const { loadBuiltin } = await import('../../src/builtins/index.ts');
    const util = loadBuiltin('util') as unknown as typeof import('node:util');
    const failure = `could not load node-members.js (${at}): ENOENT`;
    for (const use of [
      () => util.getSystemErrorName(-2),
      () => util.getSystemErrorName(-2),
      () => new util.MIMEType('a/b'),
      () => util.MIMEParams.name,
    ])
      expect(use).toThrow(failure);
    writeFileSync(at, FILE);
    expect(util.getSystemErrorName(-2)).toBe('ENOENT');
    expect(new util.MIMEType('a/b').params.constructor).toBe(util.MIMEParams);
    expect(util.diff('a', 'a')).toEqual([]);
    rmSync(at);
    expect(util.toUSVString('\ud800')).toBe('\ufffd');
  });

  it('nothing keeps the functions of a module object that is gone', async () => {
    const { createPerfHooks } = await import('../../src/builtins/perf_hooks.ts');
    const make = () =>
      createPerfHooks(setImmediate, setInterval as never, process).builtin
        .eventLoopUtilization as object;
    const made = Array.from({ length: 20 }, () => new WeakRef(make()));
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    const alive = () => made.filter((one) => one.deref() !== undefined);
    // One collection promises nothing of one object. Each in a turn of its own: `deref()` holds what
    // it gave to the end of the turn. What is kept for good ends in the test's timeout.
    do {
      await new Promise((resolve) => setImmediate(resolve));
      gc();
    } while (alive().length > 0);
    expect(alive()).toEqual([]);
  });
});
