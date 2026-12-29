import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { installHostAsyncKeepalive } from '@riftydev/runtime-js';
import { installProcessGlobals, riftyProcess } from '@riftydev/runtime-js/builtins/process';
import { installWebAssemblyStreaming } from '@riftydev/runtime-js/internal';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { nodeFetch } from '../../../runtime-js/src/builtins/fetch/install.ts';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';

// A compile belongs to the program that began it, in a realm several share.

const own = Object.getOwnPropertyDescriptors(WebAssembly);
beforeAll(() => {
  vi.stubGlobal('process', riftyProcess);
  installProcessGlobals();
  const target = { fetch, WebAssembly };
  installWebAssemblyStreaming(WebAssembly);
  nodeFetch(target, fetch);
  vi.stubGlobal('Response', (target as unknown as { Response: unknown }).Response);
  installHostAsyncKeepalive({ WebAssembly });
});
afterAll(() => {
  Object.defineProperties(WebAssembly, own);
  vi.unstubAllGlobals();
  resetSyncMirror();
});

const OF =
  "const of = (bytes) => new Response(bytes, { headers: { 'Content-Type': 'application/wasm' } });";
/** Its start function is the import `m.f`. */
const STARTS = "Buffer.from('0061736d01000000010401600000020701016d01660000080100', 'hex')";
const fs = new MemoryFsSync();

async function run(command: string, files: Record<string, string | Uint8Array>) {
  fs.mkdirSync('/project', { recursive: true });
  for (const [path, data] of Object.entries(files))
    fs.writeFileSync(path, typeof data === 'string' ? new TextEncoder().encode(data) : data);
  setSyncMirror(fs);
  let out = '';
  const { exitCode } = await runNoCoiProjectCommand(
    { project: { root: '/project' }, command, cwd: '/project', env: {} },
    new AbortController().signal,
    {
      fs,
      flush: async () => 'memory',
      effects: () => 'unknown',
      onOutput: (chunk) => {
        out += chunk;
      },
    },
  );
  return `${out}${exitCode}`;
}

const large = readFileSync(
  createRequire(import.meta.url).resolve('@riftydev/runtime-js/node-crypto.wasm'),
);
let copies = 0;
/** Never compiled before: an empty section of another name. V8 keeps what it has compiled. */
const fresh = () => new Uint8Array([...large, 0, 2, 1, 97 + copies++]);

it.each([
  'compileStreaming(of(bytes))',
  'instantiateStreaming(of(bytes)).catch(() => {})',
  'compile(bytes)',
])('a child waits for its own WebAssembly.%s', async (call) => {
  const out = await run('node parent.cjs', {
    '/project/large.wasm': fresh(),
    '/project/child.cjs': `${OF}
        const bytes = require('fs').readFileSync('large.wasm');
        WebAssembly.${call}.then(() => console.log('done'));`,
    '/project/parent.cjs': `require('child_process').spawn('node', ['child.cjs'], { stdio: 'inherit' })
        .on('exit', (code) => console.log('exit', code));`,
  });
  expect(out).toBe('done\nexit 0\n0');
});

it('nothing of a module starts once its program has exited', async () => {
  const program = (end: string) => `${OF}
    globalThis.started = 0;
    const f = () => { started++; require('fs').writeFileSync('late', 'late'); };
    WebAssembly.instantiateStreaming(of(${STARTS}), { m: { f } });
    ${end}`;
  const started = () => (globalThis as { started?: number }).started;
  await run('node runs.cjs', { '/project/late': 'kept', '/project/runs.cjs': program('') });
  expect([started(), await run('cat late', {})]).toEqual([1, 'late0']);
  for (let i = 0; i < 5; i++) {
    const files = { '/project/late': 'kept', '/project/ends.cjs': program('process.exit(0);') };
    expect(await run('node ends.cjs', files)).toBe('0');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect([started(), await run('cat late', {})]).toEqual([0, 'kept0']);
  }
});

it('a body is read no further, nor cancelled, once its program has exited', async () => {
  const program = (end: string) => `${OF}
    globalThis.calls = [];
    const body = new ReadableStream({
      pull(c) { if (calls.push('pull') > 9) c.close(); else c.enqueue(Uint8Array.of(0)); },
      cancel() { calls.push('cancel'); },
    }, { highWaterMark: 0 });
    WebAssembly.compileStreaming(of(body)).catch(() => {});
    ${end}`;
  const calls = () => (globalThis as { calls?: string[] }).calls;
  await run('node runs.cjs', { '/project/runs.cjs': program('') });
  expect(calls()).toHaveLength(10);
  await run('node ends.cjs', { '/project/ends.cjs': program('process.exit(0);') });
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(calls()).toEqual([]);
});
