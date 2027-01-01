/**
 * A template's decode leaves the consumer's event loop (ADR-0572 Corrections 2026-12-24):
 * `registerTemplate` / `createSandbox({ template: bytes })` decode on a thread of their own. The
 * result is the synchronous decode's (`decodeArtifact` on this thread), byte for byte, its refusals
 * too; the event loop runs other work meanwhile; the faults of a thread (two at once, a race with
 * `createSandbox`, the thread out of heap or failing before it decodes, the process ending mid-decode,
 * what else the thread posts: `--watch`'s); what of `NODE_OPTIONS` reaches it: V8's flags, no preload.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { loadCodec } from '../src/codec-loader.ts';
import { createSandbox, registerTemplate } from '../src/index.ts';
import { decodeArtifact } from '../src/template-decode.ts';
import { decodeCount, registeredTemplate } from '../src/template.ts';
import { smallArtifact } from './small-template.ts';
import { consumer, nodeRun } from './support.ts';
import { closeRegistry, libraryArtifact } from './template-artifact.ts';

const LONG = { timeout: 600_000 };
const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(PACKAGE_DIR, 'dist', 'index.js');
afterAll(closeRegistry);
const work = mkdtempSync(join(tmpdir(), 'isolate-host-decode-thread-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** The four libraries' tar in gzip bytes this process has not decoded yet. */
let level = 0;
const freshLibraries = async (): Promise<Uint8Array> =>
  gzipSync(gunzipSync((await libraryArtifact()).archive), { level: ++level });

/**
 * A copy of the built package whose decode thread runs `code` (a module) first: one `import` ahead of
 * the built `template-worker.js`, its text as shipped. Other code gets into that thread no other way: a
 * `NODE_OPTIONS` preload does not. Never a module importing the built one: the decoder has a top-level
 * await, and a thread terminated while its importer waits aborts Node 24.16 (28 of 60). Returns the
 * copy's directory.
 */
function withThreadCode(name: string, code: string): string {
  const dir = join(work, `pkg-${name}`);
  for (const part of ['dist', 'src', 'package.json'])
    cpSync(join(PACKAGE_DIR, part), join(dir, part), { recursive: true });
  symlinkSync(join(PACKAGE_DIR, 'node_modules'), join(dir, 'node_modules'));
  const worker = join(dir, 'dist', 'template-worker.js');
  writeFileSync(join(dir, 'dist', 'thread-code.mjs'), code);
  writeFileSync(worker, `import './thread-code.mjs';\n${readFileSync(worker, 'utf8')}`);
  return dir;
}

const sync = async (bytes: Uint8Array) => decodeArtifact(await loadCodec(), bytes);

/**
 * `bytes` registered against their synchronous decode: identity, budget, pack length. Byte for
 * byte only under one clock (the decoder stamps `/`, `/tmp`, `/workspace` with the time): the
 * `fixed-clock` row.
 */
async function expectSynchronousResult(bytes: Uint8Array): Promise<void> {
  const identity = await registerTemplate(bytes);
  const expected = await sync(bytes);
  expect(identity).toEqual({ id: expected.id, version: expected.version });
  const template = registeredTemplate(identity);
  expect(template.budget).toBe(expected.budget);
  expect(template.pack.byteLength).toBe(expected.pack.byteLength);
}

/** What a call rejected with: class, code, message. */
async function refusal(call: () => unknown) {
  try {
    await call();
  } catch (error) {
    const e = error as Error & { code?: unknown };
    return { class: e.constructor.name, code: e.code, message: e.message };
  }
  return { resolved: true };
}

const ONE = smallArtifact({ 'a/index.js': 'module.exports = 1;\n' }, 'one');
const SMALL: Record<string, Uint8Array> = {
  'no file': smallArtifact({}, 'none'),
  'one file': ONE,
  'modules that fail to parse, an ES module, a JSON file': smallArtifact(
    {
      'bad/index.js': 'module.exports = (;\n',
      'bad/other.cjs': 'return }',
      'esm/index.js': 'export const a = 1;\n',
      'esm/package.json': '{"type":"module"}',
    },
    'odd',
  ),
  'links and modes': smallArtifact(
    { 'l/a.js': "module.exports = 'a';\n", 'l/run.cjs': '#!/usr/bin/env node\n' },
    'links',
    { modes: { 'l/run.cjs': 0o755 }, links: { 'l/b.js': 'a.js', 'l/self': '.', 'l/out': '/x' } },
  ),
};

describe('the same result as the synchronous decode', () => {
  it(
    'under one clock, all at once: the four libraries and each small template, byte for byte',
    LONG,
    async () => {
      const files = Object.entries({ libraries: await freshLibraries(), ...SMALL }).map(
        ([name, bytes], i) => {
          const file = join(work, `same-${i}.tgz`);
          writeFileSync(file, bytes);
          return { name, file };
        },
      );
      const fixture = (name: string) =>
        fileURLToPath(new URL(`fixtures/fixed-clock/${name}`, import.meta.url));
      const clock = pathToFileURL(fixture('clock.mjs')).href;
      // The same clock on both threads: `--import` sets this process's, the thread takes no preload.
      const root = withThreadCode('fixed-clock', `import ${JSON.stringify(clock)};\n`);
      const r = await nodeRun(
        ['--import', clock, fixture('same-pack.ts'), root, ...files.map((f) => f.file)],
        { env: { PATH: process.env.PATH ?? '' }, stdin: 'ignore', timeout: 300_000 },
      );
      expect(r).toMatchObject({ status: 0, stderr: '' });
      const rows = JSON.parse(r.stdout) as { bytes: number }[];
      expect(rows.map((row, i) => ({ name: files[i]?.name, ...row }))).toEqual(
        files.map(({ name }, i) => ({
          name,
          identity: true,
          budget: true,
          bytes: rows[i]?.bytes,
          pack: true,
        })),
      );
    },
  );

  it('the four libraries: identity, budget, pack length', LONG, async () => {
    await expectSynchronousResult(await freshLibraries());
  });

  for (const [name, bytes] of Object.entries(SMALL))
    it(`a small template (${name}): identity, budget, pack length`, async () => {
      await expectSynchronousResult(bytes);
    });

  it('a bad artifact: the same refusal (class, code, message), by both calls', async () => {
    const tar = gunzipSync(smallArtifact({ 'a.js': '1' }, 'bad'));
    const patched = (from: string, to: string): Uint8Array => {
      const out = Buffer.from(tar);
      out.write(to, out.lastIndexOf(from), 'latin1');
      return gzipSync(out);
    };
    const broken = Buffer.from(tar);
    broken[0] = (broken[0] as number) ^ 1;
    const cases: Record<string, Uint8Array> = {
      empty: new Uint8Array(),
      'random bytes': Uint8Array.from({ length: 4096 }, (_, i) => (i * 7919) & 0xff),
      truncated: gzipSync(tar).subarray(0, 100),
      'gzip of a broken tar': gzipSync(broken),
      'gzip of no tar': gzipSync(Buffer.from('{"version":5}')),
      'a plain tar': tar,
      'an unknown manifest version': patched('"version":5', '"version":9'),
      'a manifest with no templateId': patched('"templateId"', '"templateXX"'),
    };
    for (const [name, bytes] of Object.entries(cases)) {
      const expected = await refusal(() => sync(bytes));
      expect(expected).toMatchObject({ code: 'ERR_ISOLATE_HOST_TEMPLATE_ARTIFACT' });
      expect({ name, ...(await refusal(() => registerTemplate(bytes))) }).toEqual({
        name,
        ...expected,
      });
      expect({ name, ...(await refusal(() => createSandbox({ template: bytes }))) }).toEqual({
        name,
        ...expected,
      });
    }
  });
});

describe('the event loop while a template decodes', () => {
  it(
    'timers fire while the four libraries decode; this thread spends a fraction of the decode',
    LONG,
    async () => {
      const bytes = await freshLibraries();
      const cpu = () => {
        const u = process.threadCpuUsage();
        return u.user + u.system;
      };
      // What the decode of these same bytes costs this thread when it runs here (this run, no constant).
      let from = cpu();
      await sync(bytes);
      const here = cpu() - from;
      let settled = false;
      let turns = 0;
      const tick = (): void => {
        if (settled) return;
        turns++;
        setTimeout(tick, 5);
      };
      from = cpu();
      const pending = registerTemplate(bytes).finally(() => {
        settled = true;
      });
      setTimeout(tick, 0);
      await pending;
      const registering = cpu() - from;
      expect(turns).toBeGreaterThan(0);
      // CPU time, not wall: real reading 118 / 3 890 ms ≈ 3 % (2026-12-24, i5-13600KF WSL2, Node
      // 24.16.0); the analysis back on this thread, even after a yielded turn, reads ~100 %.
      expect(registering).toBeLessThan(here / 2);
    },
  );
});

describe('faults', () => {
  it(
    'two registrations at once, different artifacts and a refused one: each its own',
    LONG,
    async () => {
      const libraries = await freshLibraries();
      const small = smallArtifact({ 'two/index.js': 'module.exports = 2;\n' }, 'two');
      const before = decodeCount();
      const [x, y, z] = await Promise.allSettled([
        registerTemplate(libraries),
        registerTemplate(small),
        registerTemplate(new Uint8Array([1, 2, 3])),
      ]);
      expect(decodeCount() - before).toBe(3);
      expect(z).toMatchObject({
        status: 'rejected',
        reason: { code: 'ERR_ISOLATE_HOST_TEMPLATE_ARTIFACT' },
      });
      expect([x.status, y.status]).toEqual(['fulfilled', 'fulfilled']);
      await expectSynchronousResult(libraries);
      await expectSynchronousResult(small);
      expect(decodeCount() - before).toBe(3);
    },
  );

  it('registration racing createSandbox over the same bytes: one decode, both use it', async () => {
    const bytes = smallArtifact({ 'race/index.js': 'module.exports = 42;\n' }, 'race');
    const before = decodeCount();
    const [identity, sb] = await Promise.all([
      registerTemplate(bytes),
      createSandbox({ template: bytes }),
    ]);
    try {
      expect(decodeCount() - before).toBe(1);
      await sb.writeFile('main.js', "console.log(require('race'))");
      expect(await sb.exec('main.js')).toMatchObject({ exitCode: 0, stdout: '42\n' });
      const other = await createSandbox({ template: identity });
      await other.destroy();
    } finally {
      await sb.destroy();
    }
  });

  it(
    'the decode thread out of heap: the call rejects with its error, the process lives on',
    LONG,
    async () => {
      const file = join(work, 'libraries.tgz');
      writeFileSync(file, await freshLibraries());
      const r = await consumer(
        `const { registerTemplate } = await import(${JSON.stringify(DIST)});
         const lost = await settle(registerTemplate(readFileSync(${JSON.stringify(file)})));
         const small = await registerTemplate(new Uint8Array(${JSON.stringify([...ONE])}));
         out({ lost, small });`,
        // The four libraries' decode never fits at 44 MiB (48: once in 80) and always from 72; the small
        // one's from 9 MiB (20 runs each, quiet and sharing one core with a spinner; 2026-12-25, Ryzen 9
        // 9950X, Node 24.16.0). 20: 2.2x under the first, 2.2x over the last; 200/200 green there.
        { flags: ['--max-old-space-size=20'], timeoutMs: 240_000 },
      );
      expect(r).toMatchObject({
        exitCode: 0,
        value: {
          lost: { code: 'ERR_WORKER_OUT_OF_MEMORY' },
          small: { id: 'one', version: expect.stringMatching(/^sha256:/) },
        },
      });
    },
  );

  it(
    'declared ceiling: 40 MiB of small functions at a 20 MiB heap end the process',
    LONG,
    async () => {
      // V8's fatal OOM in the decode thread ends every thread. This module rejects at 44 MiB (Node
      // 24.16.0: ADR-0572 Corrections 2027-01-01, audit I02); 20 is 2.2x under it. Red = this module
      // no longer does it, not that no decode can: measure again before lifting compat
      // isolate-host.md's row, the README's clause, backlog
      // `distribution/isolate-host-template-decode-oom-ends-process`.
      let text = '';
      for (let k = 0; text.length < 40 * 2 ** 20; k++)
        text += `exports.f${k} = function (a) { return a + ${k} + 'x${k}'; };\n`;
      const file = join(work, 'big-module.tgz');
      writeFileSync(file, smallArtifact({ 'big/index.js': text }, 'big'));
      const script = join(work, 'big-module.mjs');
      // The small template first: this process and a decode thread live at this heap.
      writeFileSync(
        script,
        `const { registerTemplate } = await import(${JSON.stringify(DIST)});
const { readFileSync } = await import('node:fs');
const outcome = (bytes) => registerTemplate(bytes).then(({ id }) => ({ id }), (e) => ({ code: e.code }));
console.log(JSON.stringify(await outcome(new Uint8Array(${JSON.stringify([...ONE])}))));
console.log(JSON.stringify(await outcome(readFileSync(${JSON.stringify(file)}))));`,
      );
      const r = await nodeRun(['--max-old-space-size=20', script], {
        env: { PATH: process.env.PATH ?? '' },
        stdin: 'ignore',
        timeout: 120_000,
      });
      expect({ status: r.status, signal: r.signal, stdout: r.stdout }).toEqual({
        status: null,
        signal: 'SIGABRT',
        stdout: '{"id":"one"}\n',
      });
      expect(r.stderr).toContain('FATAL ERROR: Reached heap limit');
    },
  );

  it('the decode thread failing before it decodes: both calls reject with its error, the stack bare', async () => {
    const root = withThreadCode('throws', 'process.chdir(process.cwd());');
    const file = join(work, 'thread-throws.mjs');
    writeFileSync(
      file,
      `const { createSandbox, registerTemplate } = await import(${JSON.stringify(join(root, 'dist/index.js'))});
const bytes = new Uint8Array(${JSON.stringify([...ONE])});
const ports = () => process.getActiveResourcesInfo().filter((k) => k === 'MessagePort');
const settle = (p) => p.then(() => ({ resolved: true }), (e) => ({ message: e.message, stack: e.stack, name: e.name, left: ports() }));
console.log(JSON.stringify([await settle(registerTemplate(bytes)), await settle(createSandbox({ template: bytes }))]));`,
    );
    const r = await nodeRun([file], {
      env: { PATH: process.env.PATH ?? '' },
      stdin: 'ignore',
      timeout: 60_000,
    });
    expect(r).toMatchObject({ status: 0 });
    const message = 'process.chdir() is not supported in workers';
    // `left`: the thread has ended by then, as after an answer (the row "nothing of it is left active").
    const expected = { message, stack: `TypeError: ${message}`, name: 'TypeError', left: [] };
    expect(JSON.parse(r.stdout)).toEqual([expected, expected]);
  });

  it('a decode thread something else keeps alive is ended once it posted: the process ends', async () => {
    const root = withThreadCode('kept', 'setInterval(() => {}, 1e3);');
    const file = join(work, 'thread-kept.mjs');
    writeFileSync(
      file,
      `const { registerTemplate } = await import(${JSON.stringify(join(root, 'dist/index.js'))});
console.log(JSON.stringify(await registerTemplate(new Uint8Array(${JSON.stringify([...ONE])}))));`,
    );
    const r = await nodeRun([file], {
      env: { PATH: process.env.PATH ?? '' },
      stdin: 'ignore',
      timeout: 30_000,
    });
    expect(r).toMatchObject({ status: 0, signal: null });
    expect(JSON.parse(r.stdout)).toMatchObject({ id: 'one' });
  });

  it('a decode thread answering and failing: the first of the two to arrive is the outcome', async () => {
    // The thread throws once it has answered and has nothing left to do. This one is blocked until that
    // thread has ended (Node closes its FIFO then), so both wait. Node delivers them in either order: in a
    // process's first registration mostly the answer first, in a later one mostly the failure.
    const root = withThreadCode(
      'throws-late',
      `import { openSync } from 'node:fs';
openSync(process.env.ENDED, 'w');
process.on('beforeExit', () => { throw new Error('late'); });`,
    );
    const ended = join(work, 'ended');
    execFileSync('mkfifo', [ended]);
    const file = join(work, 'thread-throws-late.mjs');
    writeFileSync(
      file,
      `import { readFileSync } from 'node:fs';
const { registerTemplate } = await import(${JSON.stringify(join(root, 'dist/index.js'))});
let arrived;
process.on('worker', (thread) => {
  for (const event of ['message', 'error']) thread.on(event, () => arrived.push(event));
});
const outcome = async (bytes) => {
  arrived = [];
  const settled = registerTemplate(bytes).then(({ id }) => id, (e) => e.code ?? e.message);
  readFileSync(process.env.ENDED);
  return { outcome: await settled, arrived };
};
const rows = [await outcome(new Uint8Array(${JSON.stringify([...ONE])}))];
for (const last of [3, 4, 5]) rows.push(await outcome(new Uint8Array([1, 2, last])));
console.log(JSON.stringify(rows));`,
    );
    const r = await nodeRun([file], {
      env: { PATH: process.env.PATH ?? '', ENDED: ended },
      stdin: 'ignore',
      timeout: 60_000,
    });
    expect(r).toMatchObject({ status: 0 });
    const rows = JSON.parse(r.stdout) as { outcome: string; arrived: string[] }[];
    const answers = ['one', ...Array(3).fill('ERR_ISOLATE_HOST_TEMPLATE_ARTIFACT')];
    expect(rows.map((row) => [...row.arrived].sort())).toEqual(
      answers.map(() => ['error', 'message']),
    );
    expect(rows.map((row) => row.outcome)).toEqual(
      answers.map((answer, i) => (rows[i]?.arrived[0] === 'message' ? answer : 'late')),
    );
  });

  it('a registration settles once its decode thread has ended: nothing of it is left active', async () => {
    // At the answer the thread is still being torn down; a `process.exit` then can hang Node (next row).
    // The thread's resource: its MessagePort, active until the thread has ended (nothing else here has one).
    const r = await consumer(
      `const { registerTemplate } = await import(${JSON.stringify(DIST)});
       const ports = () => process.getActiveResourcesInfo().filter((k) => k === 'MessagePort');
       const before = ports();
       await registerTemplate(new Uint8Array(${JSON.stringify([...ONE])}));
       const registered = ports();
       await settle(registerTemplate(new Uint8Array([1, 2, 3])));
       out({ before, registered, refused: ports() });`,
      { timeoutMs: 60_000 },
    );
    expect(r).toMatchObject({ exitCode: 0, value: { before: [], registered: [], refused: [] } });
  });

  it('two registrations at once, then process.exit: the process really ends', LONG, async () => {
    // The end itself, not a guard of how often it hung: the row above holds the cause, each run.
    const [a, b] = ['parallel-a.tgz', 'parallel-b.tgz'].map((name) => join(work, name));
    writeFileSync(a as string, await freshLibraries());
    writeFileSync(b as string, await freshLibraries());
    const ends: unknown[] = [];
    for (let run = 0; run < 4; run++) {
      const r = await consumer(
        `const { registerTemplate } = await import(${JSON.stringify(DIST)});
         const both = await Promise.all([${JSON.stringify(a)}, ${JSON.stringify(b)}].map((f) => registerTemplate(readFileSync(f))));
         out(both.length);`,
        // A run takes ~3 s; a hung one never ends.
        { timeoutMs: 60_000 },
      );
      ends.push({ registered: r.value, exitCode: r.exitCode });
      if (r.exitCode !== 0) break;
    }
    expect(ends).toEqual(Array.from({ length: 4 }, () => ({ registered: 2, exitCode: 0 })));
  });

  it('the process ending with a decode in flight ends at once', LONG, async () => {
    const file = join(work, 'libraries-exit.tgz');
    writeFileSync(file, await freshLibraries());
    const r = await consumer(
      `const { registerTemplate } = await import(${JSON.stringify(DIST)});
       let settled = false;
       registerTemplate(readFileSync(${JSON.stringify(file)})).then(() => { settled = true; });
       await sleep(0);
       out({ settled });`,
      { timeoutMs: 60_000 },
    );
    expect(r).toMatchObject({ exitCode: 0, value: { settled: false } });
  });

  it('a decode in flight keeps the process until it settles, and nothing after', LONG, async () => {
    const r = await consumer(
      `const { registerTemplate } = await import(${JSON.stringify(DIST)});
         registerTemplate(new Uint8Array(${JSON.stringify([...ONE])})).then(out);`,
      { naturalExit: true, timeoutMs: 60_000 },
    );
    expect(r).toMatchObject({
      exitCode: 0,
      value: { id: 'one', version: expect.stringMatching(/^sha256:/) },
    });
  });
});

describe('what else the decode thread posts is not its answer', () => {
  /** A consumer registering `ONE`: its one stdout line is the identity or `{ rejected }`. */
  const registering = (name: string, root = PACKAGE_DIR): string => {
    const file = join(work, `${name}.mjs`);
    writeFileSync(
      file,
      `const { registerTemplate } = await import(${JSON.stringify(join(root, 'dist/index.js'))});
const r = await registerTemplate(new Uint8Array(${JSON.stringify([...ONE])})).then((v) => v, (e) => ({ rejected: e.message }));
console.log(JSON.stringify(r));`,
    );
    return file;
  };
  /** `registering(name)` run, the decode thread posting `message` before it decodes. */
  const posting = async (name: string, message: string) => {
    const root = withThreadCode(
      name,
      `import { parentPort } from 'node:worker_threads';\nparentPort.postMessage(${message});\n`,
    );
    return nodeRun([registering(name, root)], {
      env: { PATH: process.env.PATH ?? '' },
      stdin: 'ignore',
      timeout: 30_000,
    });
  };
  const identity = async () => {
    const { id, version } = await sync(ONE);
    return { id, version };
  };

  for (const message of ["'ready'", '1', 'null'])
    it(`the thread posting ${message}: the registration is the decode's, the process lives`, async () => {
      const r = await posting(`primitive-${message.length}`, message);
      expect(r).toMatchObject({ status: 0, signal: null, stderr: '' });
      expect(JSON.parse(r.stdout)).toEqual(await identity());
    });

  for (const message of [
    "{ kind: 'worker-started', pid: process.pid }",
    "{ error: new Error('not the decoder') }",
    "{ id: 'forged', version: 'sha256:0', pack: new Uint8Array(8), budget: 0 }",
  ])
    it(`the thread posting ${message}: the registration is the decode's`, async () => {
      const r = await posting(`object-${message.length}`, message);
      expect(r).toMatchObject({ status: 0, signal: null, stderr: '' });
      expect(JSON.parse(r.stdout)).toEqual(await identity());
    });

  it("under `node --watch` (its loader posts `watch:import` from the thread): the decode's", async () => {
    const r = await nodeRun(['--watch', registering('watch')], {
      env: { PATH: process.env.PATH ?? '' },
      stdin: 'ignore',
      timeout: 30_000,
      endAtLine: true,
    });
    expect(r.stderr).toBe('');
    expect(r.stdout.split('\n')[0]).toBe(JSON.stringify(await identity()));
  });
});

describe('what of `NODE_OPTIONS` reaches the decode thread', () => {
  const script = join(work, 'node-options.mjs');
  /** `script` registers `ONE` from the package at argv 2, prints its id, exits. */
  const register = (root: string, options: string, flags: readonly string[] = []) => {
    writeFileSync(
      script,
      `const { registerTemplate } = await import(process.argv[2]);
console.log((await registerTemplate(new Uint8Array(${JSON.stringify([...ONE])}))).id);
process.exit(0);`,
    );
    return nodeRun([...flags, script, join(root, 'dist/index.js')], {
      env: {
        PATH: process.env.PATH ?? '',
        NODE_OPTIONS: options,
        FIFO: join(work, 'fifo'),
      },
      stdin: 'ignore',
      timeout: 30_000,
    });
  };

  // Work on libuv's pool, which ending a thread waits for: a telemetry agent's `dns.lookup` is that.
  for (const [name, poolWork] of [
    ['never ends (a FIFO nobody writes to)', "fs.open(process.env.FIFO, 'r', () => {})"],
    ['takes minutes (`pbkdf2`)', "crypto.pbkdf2('a', 'b', 2 ** 31 - 1, 64, 'sha512', () => {})"],
  ] as const)
    it(`no preload: one whose work in a worker ${name} holds neither the registration nor the exit`, async () => {
      rmSync(join(work, 'fifo'), { force: true });
      execFileSync('mkfifo', [join(work, 'fifo')]);
      const preload = join(work, 'pool-work.mjs');
      writeFileSync(
        preload,
        `import crypto from 'node:crypto';
import fs from 'node:fs';
import { isMainThread } from 'node:worker_threads';
if (!isMainThread) ${poolWork};`,
      );
      expect(await register(PACKAGE_DIR, `--import=${preload}`)).toEqual({
        status: 0,
        signal: null,
        stdout: 'one\n',
        stderr: '',
      });
    });

  it("V8's flags: the thread's heap limit is the one the command line gives", async () => {
    // They hold because V8's flags are the process's; the thread parses no `NODE_OPTIONS`. No mutant of
    // the product reds this row today: it pins the engine, and would red a decode moved to a process
    // without the flags.
    const root = withThreadCode(
      'heap-limit',
      `import { writeSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';
writeSync(2, String(getHeapStatistics().heap_size_limit));`,
    );
    const limit = async (options: string, flags: readonly string[] = []): Promise<number> => {
      const r = await register(root, options, flags);
      expect(r).toMatchObject({
        status: 0,
        stdout: 'one\n',
        stderr: expect.stringMatching(/^\d+$/),
      });
      return Number(r.stderr);
    };
    const none = await limit('');
    for (const flag of ['--max-old-space-size=300', '--max-semi-space-size=8']) {
      const given = await limit(flag);
      expect(given, flag).toBe(await limit('', [flag]));
      expect(given, flag).toBeLessThan(none);
    }
  });
});
