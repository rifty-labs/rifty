import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync as writeHostFile } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import './index.ts';
import { spawn } from './child_process.ts';
import { resetSyncMirror } from './fs-sync-mirror.ts';
import { writeFileSync } from './fs.ts';

// A same-realm child tells its own errors: in the store they were thrown in, as the realm's (ADR-0636).
const HEAD = `const { AsyncLocalStorage } = require('async_hooks');
const als = new AsyncLocalStorage();
process.on('uncaughtException', (e) => console.log(e.message, als.getStore()));
`;
const CAUGHT = `() => require('stream/consumers').text({
  [Symbol.asyncIterator]() { return this; },
  next() { als.enterWith('caught'); throw new Error('y'); },
}).catch(() => {})`;
const programs = {
  fs: "require('fs').stat('.', () => { throw new Error('x'); });",
  timer: "setTimeout(() => { als.enterWith('new'); throw new Error('x'); }, 1);",
  immediate: "setImmediate(() => { als.enterWith('new'); throw new Error('x'); });",
  tick: "process.nextTick(() => { als.enterWith('new'); throw new Error('x'); });",
  'tick after a caught iterator': `process.nextTick(${CAUGHT});
  als.run('actual', () => process.nextTick(() => { throw new Error('x'); }));`,
  'file after a caught iterator': `(${CAUGHT})(); throw new Error('x');`,
  'output of a child of its own': `if (process.argv[2]) return void console.log(1);
  require('child_process').spawn(process.execPath, [process.argv[1], 'child']).stdout.on('data', () => { als.enterWith('new'); throw new Error('x'); });`,
};

describe('the store a same-realm child’s uncaughtException listeners read', () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
  beforeAll(() => {
    Object.defineProperty(globalThis, 'crossOriginIsolated', { configurable: true, value: false });
  });
  afterAll(() => {
    if (saved) Object.defineProperty(globalThis, 'crossOriginIsolated', saved);
    else Reflect.deleteProperty(globalThis, 'crossOriginIsolated');
  });
  afterEach(() => resetSyncMirror());

  it.each(Object.entries(programs))('%s', async (_, code) => {
    const source = `${HEAD}als.run('old', () => { ${code} });\n`;
    writeFileSync('/store.js', source);
    const child = spawn('node', ['/store.js']);
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    await new Promise((resolve) => child.once('close', resolve));
    const file = join(mkdtempSync(join(tmpdir(), 'uncaught-store-')), 'store.js');
    writeHostFile(file, source);
    expect(stdout).toBe(execFileSync(process.execPath, [file], { encoding: 'utf8' }));
  });
});
