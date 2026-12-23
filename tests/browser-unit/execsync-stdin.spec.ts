import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { type Page, expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  readOwnerFile,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

// An async child dispatches its own execSync through the spawning Node realm.
const files = {
  'nested.cjs': `const fs = require('node:fs');
const mode = process.argv[2];
const script = mode === 'input' ? 'input.cjs' : 'caller.cjs';
const child = require('node:child_process').spawn(process.execPath, [script, mode], {stdio:'inherit'});
child.once('close', (code, signal) => {
  process.exitCode = signal ? 1 : code;
  fs.writeFileSync('closed', 'yes');
  const wait = setInterval(() => {
    if (fs.existsSync('release')) clearInterval(wait);
  }, 10);
});`,
  'caller.cjs': `const fs = require('node:fs');
const { execSync } = require('node:child_process');
const options = process.argv[2] === 'pipe' ? { stdio: 'pipe', encoding: 'utf8' } : undefined;
if (process.argv[2] === 'hold') execSync('node hold.cjs', {input:Buffer.alloc(131072, 42)});
const out = execSync('node read.cjs', options);
console.log(typeof out, out.toString());
try {
  execSync('node fail.cjs', { stdio: 'pipe' });
  throw Error('missing child failure');
} catch (e) {
  if (e.status !== 7) throw e;
  if (!e.message.endsWith('read:EBADF')) throw e;
  console.log('caught');
}
console.log('caller', JSON.stringify(fs.readFileSync(0, 'utf8')));`,
  'input.cjs': `const fs = require('node:fs');
const { execSync } = require('node:child_process');
const backing = new Uint8Array([99,0,255,98]);
let reads = 0;
for (const opts of [
  {input:'A\\0Ω'},
  {input:'4100ff', encoding:'hex', stdio:'pipe'},
  {input:'4100', get encoding() { return ++reads === 1 ? 'hex' : 'utf8'; }},
  {input:Buffer.from([0,255]), stdio:[null,'pipe','pipe']},
  {input:backing.subarray(1,3), stdio:['pipe','pipe','pipe']},
  {input:new DataView(backing.buffer,1,2)},
  {input:new Uint16Array([0x1234,0xabcd])},
  {input:''}, {input:null}, {input:backing.subarray(1,1), stdio:[]},
  {input:'unused', stdio:['ignore','pipe','pipe']},
]) console.log(execSync('node bytes.cjs',opts).toString());
const input = Buffer.alloc(131072);
for (let i=0; i<input.length; i++) input[i] = i%251;
console.log('large ' + execSync('node bytes.cjs',{input}).equals(input));
console.log('flow ' + execSync('node flow.cjs',{input}).equals(input));
console.log(execSync('node close.cjs',{input}).toString());
console.log(execSync('node skip.cjs',{input}).toString());
for (const stdio of [undefined,'ignore','inherit',['ignore','pipe','pipe'],['inherit','pipe','pipe'],[0,'pipe','pipe']]) {
  for (const opts of [{input:123},{input:'x',encoding:'buffer'}]) {
    try { execSync('node marker.cjs',{...opts,stdio}); }
    catch(e) { console.log(e.code, e.message); }
  }
}
if (fs.existsSync('marker')) throw Error('invalid input launched a child');
for (const stdin of ['inherit',0]) {
  console.log(execSync('node skip.cjs',{input:'unused',stdio:[stdin,'pipe','pipe']}).toString());
}
console.log('caller', JSON.stringify(fs.readFileSync(0,'utf8')));`,
  'flow.cjs': `process.stdin.on('data', b => process.stdout.write(b));`,
  'bytes.cjs': `const fs = require('node:fs');
const bytes = fs.readFileSync(0);
if (fs.readFileSync(0).length) throw Error('bytes after EOF');
process.stdout.write(bytes.length > 65536 ? bytes : bytes.toString('hex') || 'empty');`,
  'close.cjs': `require('node:fs').closeSync(0); process.stdout.write('closed');`,
  'skip.cjs': `process.stdout.write('skipped');`,
  'large.cjs': `const {execSync} = require('node:child_process');
for (const [command, size] of [['invalid', 3], ['node missing.cjs', 3], ['node marker.cjs', 2**20]]) {
  try {
    execSync(command, {input: Buffer.alloc(size, 97), stdio: 'pipe'});
  } catch (e) {
    // Node races a small write against sh's end: its EPIPE there is chance.
    console.log((size > 3 ? e.code : '') + ' ' + e.status);
  }
}
console.log('launched ' + require('node:fs').existsSync('marker'));
const input = Buffer.alloc(3 * 2**20, 97);
console.log('flow ' + execSync('node flow.cjs', {input, maxBuffer: Infinity}).equals(input));`,
  'hold.cjs': `const fs = require('node:fs');
const b = Buffer.alloc(1);
if (fs.readSync(0,b,0,1,null) !== 1 || b[0] !== 42) throw Error('missing input');
fs.writeFileSync('stage', 'holding');
setInterval(() => {}, 60000);`,
  'marker.cjs': `require('node:fs').writeFileSync('marker', 'started');`,
  'read.cjs': `const fs = require('node:fs');
fs.writeFileSync('stage', 'reading');
const n = fs.readSync(0, Buffer.alloc(1), 0, 1, null);
const rest = fs.readFileSync(0);
fs.writeFileSync('stage', 'done');
process.stdout.write('child:' + n + ':' + rest.length);`,
  'fail.cjs': `const fs = require('node:fs');
fs.closeSync(0);
try { fs.readSync(0, Buffer.alloc(1), 0, 1, null); }
catch (e) { process.stderr.write('read:' + e.code); process.exitCode = 7; }`,
};

async function boot(page: Page) {
  await gotoHarness(page);
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await bootOwner(page, {
    workspaceId: 'bu-execsync-stdin',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'execsync',
      templateId: 'browser-unit:execsync',
      files: {
        '/package.json': '{"name":"execsync","private":true}',
        ...Object.fromEntries(Object.entries(files).map(([file, source]) => [`/${file}`, source])),
      },
      firstMaterialization: { kind: 'install' },
      entryPath: '/caller.cjs',
    },
  });
}

function runOwnerCommand(page: Page, line: string, timeout: number) {
  return test.step(line, () => execLine(page, line), { timeout });
}

function oracle(entry: string, mode: string): string {
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-execsync-'));
  try {
    for (const [file, source] of Object.entries(files)) writeFileSync(join(cwd, file), source);
    writeFileSync(join(cwd, 'release'), '');
    return execFileSync(process.execPath, [entry, mode], {
      cwd,
      input: 'parent\n',
      encoding: 'utf8',
      timeout: 10_000,
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

for (const nested of [false, true]) {
  for (const mode of ['default', 'pipe', 'input']) {
    const entry = nested ? 'nested.cjs' : mode === 'input' ? 'input.cjs' : 'caller.cjs';
    test(`execSync stdin EOF: ${entry} ${mode}`, async ({ page }) => {
      const expected = oracle(entry, mode);
      await boot(page);
      try {
        const baseline = new Set(page.workers());
        const live = () => page.workers().filter((worker) => !baseline.has(worker));
        const launcher = nested ? page.waitForEvent('worker') : undefined;
        const deadline = mode === 'input' ? 90_000 : 20_000;
        // ADR-0548: isolate descendant retirement from Chromium's separate notice
        // drop when the async launcher exits in its child's close callback.
        async function releaseAfterClose() {
          if (!launcher) return;
          await expect
            .poll(async () => (await readOwnerFile(page, '/scratch/closed')).text, {
              timeout: deadline,
            })
            .toBe('yes');
          await expect.poll(() => live().length, { timeout: 10_000 }).toBe(1);
          expect(live()[0]).toBe(await launcher);
          await writeOwnerFile(page, '/scratch/release', 'yes');
        }
        const [run] = await Promise.all([
          runOwnerCommand(page, `echo parent | node ${entry} ${mode}`, deadline),
          releaseAfterClose(),
        ]);
        const stage = mode === 'input' ? undefined : await readOwnerFile(page, '/scratch/stage');
        expect(run.exit, run.out).toBe(0);
        if (stage) expect(stage.text).toBe('done');
        expect(stripVTControlCharacters(run.out).replaceAll('\r\n', '\n')).toBe(expected);
        await expect.poll(() => live().length, { timeout: 10_000 }).toBe(0);
      } finally {
        await closeOwner(page);
      }
    });
  }
}

// The child consumes one byte then holds the rest of a write larger than the pipe.
for (const entry of ['caller.cjs', 'nested.cjs']) {
  test(`stopping ${entry} during execSync retires the tree and releases admission`, async ({
    page,
  }) => {
    await boot(page);
    try {
      const baseline = new Set(page.workers());
      const session = await page.evaluateHandle(
        async ({ url, entry }) => {
          const fixture = await import(/* @vite-ignore */ url);
          const terminal = fixture.currentProject().terminals.open();
          return { terminal, run: terminal.run(`node ${entry} hold`) };
        },
        { url: sealedWorkbenchFixtureUrl, entry },
      );
      try {
        await expect
          .poll(async () => (await readOwnerFile(page, '/scratch/stage')).text, { timeout: 20_000 })
          .toBe('holding');
        expect(page.workers().filter((w) => !baseline.has(w)).length).toBeGreaterThanOrEqual(
          entry === 'nested.cjs' ? 3 : 2,
        );
        const exits = await session.evaluate(async ({ run }) => [
          await run.stop(),
          await run.exited,
          await run.close(),
        ]);
        expect(exits).toEqual(Array(3).fill({ code: null, signal: 'SIGTERM' }));
      } finally {
        await session.evaluate(({ terminal }) => terminal.close());
        await session.dispose();
      }
      await expect
        .poll(() => page.workers().filter((w) => !baseline.has(w)).length, { timeout: 10_000 })
        .toBe(0);
      const next = await runOwnerCommand(page, 'echo parent | node caller.cjs pipe', 20_000);
      expect(next.exit, next.out).toBe(0);
      expect(stripVTControlCharacters(next.out).replaceAll('\r\n', '\n')).toBe(
        oracle('caller.cjs', 'pipe'),
      );
    } finally {
      await closeOwner(page);
    }
  });
}

test('input larger than one sync request reaches the child; unread, it is EPIPE', async ({
  page,
}) => {
  const expected = oracle('large.cjs', '');
  await boot(page);
  try {
    const run = await runOwnerCommand(page, 'node large.cjs', 20_000);
    expect(run.exit, run.out).toBe(0);
    expect(stripVTControlCharacters(run.out).replaceAll('\r\n', '\n')).toBe(expected);
  } finally {
    await closeOwner(page);
  }
});
