/**
 * A template's decode leaves the consumer's event loop (ADR-0572 Corrections 2026-12-24):
 * `registerTemplate` / `createSandbox({ template: bytes })` decode on a thread of their own. The
 * result is the synchronous decode's (`decodeArtifact` on this thread), byte for byte, its refusals
 * too; the event loop runs other work meanwhile; the faults of a thread (two at once, a race with
 * `createSandbox`, the thread out of heap or failing before it decodes, the process ending mid-decode,
 * what else the thread posts: a preload's, `--watch`'s).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
const DIST = fileURLToPath(new URL('../dist/index.js', import.meta.url));
afterAll(closeRegistry);
const work = mkdtempSync(join(tmpdir(), 'isolate-host-decode-thread-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** The four libraries' tar in gzip bytes this process has not decoded yet. */
let level = 0;
const freshLibraries = async (): Promise<Uint8Array> =>
  gzipSync(gunzipSync((await libraryArtifact()).archive), { level: ++level });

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
      // NODE_OPTIONS, not `--import`: the decode thread takes none of the process's options.
      const r = await nodeRun([fixture('same-pack.ts'), ...files.map((f) => f.file)], {
        env: { PATH: process.env.PATH ?? '', NODE_OPTIONS: `--import=${fixture('preload.mjs')}` },
        stdin: 'ignore',
        timeout: 300_000,
      });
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

  it('the decode thread failing before it decodes: both calls reject with its error, the stack bare', async () => {
    // A `NODE_OPTIONS` preload runs in the decode thread too: there `process.chdir` throws.
    const file = join(work, 'thread-throws.mjs');
    writeFileSync(
      file,
      `const { createSandbox, registerTemplate } = await import(${JSON.stringify(DIST)});
const bytes = new Uint8Array(${JSON.stringify([...ONE])});
const ports = () => process.getActiveResourcesInfo().filter((k) => k === 'MessagePort');
const settle = (p) => p.then(() => ({ resolved: true }), (e) => ({ message: e.message, stack: e.stack, name: e.name, left: ports() }));
console.log(JSON.stringify([await settle(registerTemplate(bytes)), await settle(createSandbox({ template: bytes }))]));`,
    );
    const r = await nodeRun([file], {
      env: {
        PATH: process.env.PATH ?? '',
        NODE_OPTIONS: '--import=data:text/javascript,process.chdir(process.cwd())',
      },
      stdin: 'ignore',
      timeout: 60_000,
    });
    expect(r).toMatchObject({ status: 0 });
    const message = 'process.chdir() is not supported in workers';
    // `left`: the thread has ended by then, as after an answer (the row "nothing of it is left active").
    const expected = { message, stack: `TypeError: ${message}`, name: 'TypeError', left: [] };
    expect(JSON.parse(r.stdout)).toEqual([expected, expected]);
  });

  it('a decode thread that failed and is kept from ending is ended: the call rejects with its error', async () => {
    // A `NODE_OPTIONS` preload runs in the decode thread too: there its failure does not end the thread.
    const file = join(work, 'thread-failed-kept.mjs');
    writeFileSync(
      file,
      `const { registerTemplate } = await import(${JSON.stringify(DIST)});
console.log(await registerTemplate(new Uint8Array(${JSON.stringify([...ONE])})).then(() => 'resolved', (e) => e.message));`,
    );
    const r = await nodeRun([file], {
      env: {
        PATH: process.env.PATH ?? '',
        NODE_OPTIONS:
          "--import=data:text/javascript,import{isMainThread}from'node:worker_threads';if(!isMainThread){process.exit=()=>{};setInterval(()=>{},1e3);null.x}",
      },
      stdin: 'ignore',
      timeout: 30_000,
    });
    expect(r).toMatchObject({
      status: 0,
      stdout: "Cannot read properties of null (reading 'x')\n",
    });
  });

  it('a decode thread something else keeps alive is ended once it posted: the process ends', async () => {
    // A `NODE_OPTIONS` preload runs in the decode thread too: there it arms an interval.
    const file = join(work, 'thread-kept.mjs');
    writeFileSync(
      file,
      `const { registerTemplate } = await import(${JSON.stringify(DIST)});
console.log(JSON.stringify(await registerTemplate(new Uint8Array(${JSON.stringify([...ONE])}))));`,
    );
    const r = await nodeRun([file], {
      env: {
        PATH: process.env.PATH ?? '',
        NODE_OPTIONS:
          "--import=data:text/javascript,import{isMainThread}from'node:worker_threads';if(!isMainThread)setInterval(()=>{},1e3)",
      },
      stdin: 'ignore',
      timeout: 30_000,
    });
    expect(r).toMatchObject({ status: 0, signal: null });
    expect(JSON.parse(r.stdout)).toMatchObject({ id: 'one' });
  });

  it('a decode thread failing after its answer does not undo it: a registration, a refusal', async () => {
    // A `NODE_OPTIONS` preload runs in the decode thread too: there it throws 50 ms after the answer.
    // This thread is blocked until both are queued; read earlier, the answer ends the thread unthrown.
    const file = join(work, 'thread-throws-late.mjs');
    const preload = join(work, 'throw-late.mjs');
    writeFileSync(
      preload,
      `import { writeFileSync } from 'node:fs';
import { isMainThread, parentPort } from 'node:worker_threads';
if (!isMainThread) {
  const post = parentPort.postMessage;
  parentPort.postMessage = function (...args) {
    post.apply(this, args);
    setTimeout(() => { writeFileSync(process.env.THROWN, ''); throw new Error('late'); }, 50);
  };
}`,
    );
    writeFileSync(
      file,
      `import { existsSync, rmSync } from 'node:fs';
const { registerTemplate } = await import(${JSON.stringify(DIST)});
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const outcome = async (bytes) => {
  const settled = registerTemplate(bytes).then(({ id }) => ({ id }), (e) => ({ code: e.code, message: e.message }));
  while (!existsSync(process.env.THROWN)) pause(20);
  pause(300);
  rmSync(process.env.THROWN);
  return settled;
};
console.log(JSON.stringify([await outcome(new Uint8Array(${JSON.stringify([...ONE])})), await outcome(new Uint8Array([1, 2, 3]))]));`,
    );
    const r = await nodeRun([file], {
      env: {
        PATH: process.env.PATH ?? '',
        NODE_OPTIONS: `--import=${preload}`,
        THROWN: join(work, 'thrown'),
      },
      stdin: 'ignore',
      timeout: 60_000,
    });
    expect(r).toMatchObject({ status: 0 });
    expect(JSON.parse(r.stdout)).toEqual([
      { id: 'one' },
      { code: 'ERR_ISOLATE_HOST_TEMPLATE_ARTIFACT', message: expect.any(String) },
    ]);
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
  const registering = (name: string): string => {
    const file = join(work, `${name}.mjs`);
    writeFileSync(
      file,
      `const { registerTemplate } = await import(${JSON.stringify(DIST)});
const r = await registerTemplate(new Uint8Array(${JSON.stringify([...ONE])})).then((v) => v, (e) => ({ rejected: e.message }));
console.log(JSON.stringify(r));`,
    );
    return file;
  };
  /** `registering(name)` run with a `NODE_OPTIONS` preload that posts `message` from every worker. */
  const withPreload = async (name: string, message: string) => {
    const preload = join(work, `${name}-preload.mjs`);
    writeFileSync(
      preload,
      `import { parentPort } from 'node:worker_threads';\nparentPort?.postMessage(${message});\n`,
    );
    return nodeRun([registering(name)], {
      env: { PATH: process.env.PATH ?? '', NODE_OPTIONS: `--import="${preload}"` },
      stdin: 'ignore',
      timeout: 30_000,
    });
  };
  const identity = async () => {
    const { id, version } = await sync(ONE);
    return { id, version };
  };

  for (const message of ["'ready'", '1', 'null'])
    it(`a preload posting ${message}: the registration is the decode's, the process lives`, async () => {
      const r = await withPreload(`primitive-${message.length}`, message);
      expect(r).toMatchObject({ status: 0, signal: null, stderr: '' });
      expect(JSON.parse(r.stdout)).toEqual(await identity());
    });

  for (const message of [
    "{ kind: 'worker-started', pid: process.pid }",
    "{ error: new Error('not the decoder') }",
    "{ id: 'forged', version: 'sha256:0', pack: new Uint8Array(8), budget: 0 }",
  ])
    it(`a preload posting ${message}: the registration is the decode's`, async () => {
      const r = await withPreload(`object-${message.length}`, message);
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
