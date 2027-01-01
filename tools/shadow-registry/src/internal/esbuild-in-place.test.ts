import childProcess, { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ESBUILD_ALIAS_MAIN } from './catalog-source.ts';
import { ESBUILD_IN_PLACE } from './esbuild-in-place.ts';

type Esbuild = typeof import('esbuild-wasm');
const NO_COI = Symbol.for('rifty.runtime-js.sandbox-toolchain.v1');
const ROUTE = 'ESBUILD_WORKER_THREADS';
const upstream = dirname(createRequire(import.meta.url).resolve('esbuild-wasm/package.json'));
const roots: string[] = [];
/**
 * Longest one process this file starts may run. Uncut, a silent one blocks the thread, so no vitest
 * timeout fires (#2269). 2× the longest measured, 20.2 s under a 30% CPU quota (1.3 s unlimited).
 */
const DEADLINE = 42_000;

// This process's live children (a zombie ran its course), from `ps`: each older than `deadline`
// named, then killed. Whatever a poll throws is named too, and the next one comes: a dead watchdog
// is the silent hang again.
const WATCHDOG = `
const { workerData: { deadline, patience, port } } = require('node:worker_threads');
const { spawnSync } = require('node:child_process');
const seen = new Map();
setInterval(() => {
  try {
    const ps = spawnSync('ps', ['-ww', '-A', '-o', 'pid=,ppid=,stat=,args='], {
      encoding: 'utf8',
      timeout: patience,
      killSignal: 'SIGKILL', // it catches SIGTERM
      maxBuffer: Infinity,
    });
    if (ps.status !== 0) throw ps.error ?? new Error(ps.stderr);
    const now = performance.now();
    for (const line of ps.stdout.split('\\n')) {
      const [, pid, ppid, stat, args] = /^ *(\\d+) +(\\d+) +(\\S+) +(.*)$/.exec(line) ?? [];
      if (Number(ppid) !== process.pid || Number(pid) === ps.pid || stat?.startsWith('Z')) continue;
      const since = seen.get(pid + args) ?? now;
      seen.set(pid + args, since);
      if (now - since < deadline) continue;
      seen.set(pid + args, Infinity);
      port.postMessage(args);
      process.kill(Number(pid), 'SIGKILL');
    }
  } catch (error) {
    port.postMessage('watchdog: ' + error);
  }
}, deadline / 10);
`;
/** Cuts at `deadline` each process this one starts, from a thread of its own: the test's may wait on one. */
function watchdog(deadline: number, patience = 10_000): { cut(): string[]; stop(): void } {
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(WATCHDOG, {
    eval: true,
    workerData: { deadline, patience, port: port2 },
    transferList: [port2],
  });
  worker.unref();
  return {
    cut() {
      const names: string[] = [];
      for (let got = receiveMessageOnPort(port1); got; got = receiveMessageOnPort(port1))
        names.push(String(got.message));
      return names;
    },
    stop() {
      void worker.terminate();
      port1.close();
    },
  };
}
let guard: ReturnType<typeof watchdog>;
/** `node -e` script: starts its arguments detached (a session of its own), prints the pid, ends. */
const DETACHED = `const decoy = require('node:child_process').spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: 'ignore' });
decoy.unref();
process.stdout.write(String(decoy.pid));`;
function alive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

const archives = '../../../../tests/integration/fixtures/registry/esbuild-upstream/';
/** The published esbuild-wasm of another version. */
function published(version: string): string {
  const root = mkdtempSync(join(tmpdir(), 'esbuild-wasm-'));
  roots.push(root);
  const archive = fileURLToPath(new URL(`${archives}esbuild-wasm-${version}.tgz`, import.meta.url));
  execFileSync('tar', ['-xzf', archive, '-C', root, '--strip-components=1']);
  return root;
}

/** A project with the no-COI `esbuild`, over a published esbuild-wasm or `twin`'s files. */
function project(
  twin?: Record<string, string>,
  from = upstream,
): {
  load(id: string): Esbuild;
  /** The `esbuild` tsx brings of its own, over the same esbuild-wasm. */
  brought(): Esbuild;
  bin: string;
} {
  const root = mkdtempSync(join(tmpdir(), 'esbuild-in-place-'));
  roots.push(root);
  const modules = join(root, 'node_modules');
  const nested = join(modules, 'tsx/node_modules/esbuild');
  for (const esbuild of [join(modules, 'esbuild'), nested]) {
    mkdirSync(join(esbuild, 'lib'), { recursive: true });
    writeFileSync(join(esbuild, 'package.json'), '{"name":"esbuild","main":"lib/main.cjs"}');
    writeFileSync(join(esbuild, 'lib/main.cjs'), ESBUILD_ALIAS_MAIN);
    writeFileSync(join(esbuild, 'lib/in-place.cjs'), ESBUILD_IN_PLACE);
  }
  const wasm = join(modules, 'esbuild-wasm');
  if (twin === undefined) cpSync(from, wasm, { recursive: true, dereference: true });
  for (const [name, text] of Object.entries(twin ?? {})) {
    mkdirSync(dirname(join(wasm, name)), { recursive: true });
    writeFileSync(join(wasm, name), text);
  }
  const load = createRequire(join(root, 'main.cjs'));
  return { load, brought: () => load(nested), bin: join(wasm, 'bin/esbuild') };
}

beforeAll(() => {
  Object.defineProperty(globalThis, NO_COI, { value: true, configurable: true });
  guard = watchdog(DEADLINE);
});
afterEach(() => {
  vi.unstubAllEnvs();
  expect(guard.cut(), `ran past ${DEADLINE} ms, or unwatched`).toEqual([]);
});
afterAll(() => {
  guard.stop();
  Reflect.deleteProperty(globalThis, NO_COI);
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const source = readFileSync(join(upstream, 'lib/main.js'), 'utf8');
const calls: Record<string, (esbuild: Esbuild) => unknown> = {
  'TypeScript to CommonJS, map inline': (e) =>
    e.transformSync('enum A { x = 1 }; export const a: number = A.x', {
      loader: 'ts',
      format: 'cjs',
      sourcemap: 'inline',
      sourcefile: 'a.ts',
    }),
  'minify with a map': (e) => e.transformSync(source, { minify: true, sourcemap: true }),
  'over 1 MB, handed over as files': (e) =>
    e.transformSync(source.repeat(14), { minify: true, sourcemap: 'external' }),
  bytes: (e) => e.transformSync(new TextEncoder().encode('let a = "ё"')),
  'a syntax error': (e) => e.transformSync('const a = ;', { loader: 'ts', logLevel: 'silent' }),
  'a warning': (e) => e.transformSync('if (x === -0) y', { logLevel: 'silent' }),
  'a warning on stderr': (e) =>
    e.transformSync('if (x === -0) y', { logLevel: 'warning', sourcefile: 'ё.js' }),
  'an unknown option': (e) => e.transformSync('1', { nope: 1 } as never),
  mangleCache: (e) =>
    e.transformSync('x.a_ + x.b_', { mangleProps: /_$/u, mangleCache: { a_: 'q' } }),
  formatMessagesSync: (e) =>
    e.formatMessagesSync(
      [{ text: 'hi', location: { file: 'a', line: 1, column: 1, lineText: 'x y' } }],
      { kind: 'error', color: true },
    ),
  analyzeMetafileSync: (e) =>
    e.analyzeMetafileSync({
      inputs: { a: { bytes: 1, imports: [] } },
      outputs: { o: { bytes: 3, inputs: { a: { bytesInOutput: 1 } }, imports: [], exports: [] } },
    }),
};

function outcome(call: (esbuild: Esbuild) => unknown, esbuild: Esbuild): unknown {
  let printed = '';
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((data) => {
    printed += Buffer.from(data as Uint8Array).toString();
    return true;
  });
  try {
    const value = call(esbuild);
    return { value, printed };
  } catch (error) {
    const { name, message, errors, warnings } = error as Error & Record<string, unknown>;
    return { name, message, errors, warnings, printed };
  } finally {
    stderr.mockRestore();
  }
}

describe("esbuild's synchronous calls without cross-origin isolation", () => {
  it.each([
    ['0.28.0', undefined],
    ['0.21.5', '0.21.5'],
    ['0.25.12', '0.25.12'],
    ['0.28.2', '0.28.2'],
  ])(
    'answer as the process upstream starts for them, and start none: %s',
    (version, archive) => {
      const from = archive === undefined ? upstream : published(archive);
      const own = project(undefined, from).load('esbuild');
      expect(own.version).toBe(version);
      vi.stubEnv(ROUTE, '0');
      const real = project(undefined, from).load('esbuild-wasm');
      const starts = vi.spyOn(childProcess, 'execFileSync');
      const answers = Object.values(calls).map((call) => outcome(call, own));
      expect(starts).not.toHaveBeenCalled();
      starts.mockRestore();
      for (const [i, [name, call]] of Object.entries(calls).entries())
        expect(answers[i], name).toEqual(outcome(call, real));
    },
    60_000,
  );

  it('answer inside each other and after an error inside, with two esbuild modules', () => {
    const { load, brought } = project();
    const own = [load('esbuild'), brought()] as const;
    expect(own[0]).not.toBe(own[1]);
    vi.stubEnv(ROUTE, '0');
    const real = [project().load('esbuild-wasm'), project().load('esbuild-wasm')] as const;
    /** `outer` reads an option that has `inner` compile a file: a broken one, then a good one. */
    const nested = (outer: Esbuild, inner: Esbuild) => {
      const seen: unknown[] = [];
      const code = outer.transformSync('let a: number = 1', {
        loader: 'ts',
        get banner() {
          const during = childProcess.execFileSync;
          for (const text of ['let = ;', 'let b: number = 2'])
            seen.push(
              outcome((e) => e.transformSync(text, { loader: 'ts', logLevel: 'silent' }), inner),
              childProcess.execFileSync === during,
            );
          return '/* in */';
        },
      }).code;
      return [seen, code];
    };
    const thrown = (outer: Esbuild, inner: Esbuild) =>
      outcome(
        (e) =>
          e.transformSync('a', {
            get banner(): string {
              return inner.transformSync('let = ;', { logLevel: 'silent' }).code;
            },
          }),
        outer,
      );
    const all = ([a, b]: readonly [Esbuild, Esbuild]) =>
      [nested(a, b), nested(b, a), nested(a, a), thrown(a, b), thrown(b, a), nested(a, b)] as const;

    const starts = vi.spyOn(childProcess, 'execFileSync');
    const program = childProcess.execFileSync;
    const answers = all(own);
    expect(starts).not.toHaveBeenCalled();
    expect(childProcess.execFileSync).toBe(program);
    starts.mockRestore();
    expect(answers).toEqual(all(real));
  }, 60_000);

  it("leave `buildSync` and the program's own processes to `child_process`", () => {
    const own = project().load('esbuild');
    const refused = vi.spyOn(childProcess, 'execFileSync').mockImplementation(() => {
      throw new Error('refused');
    });
    try {
      own.transformSync('a');
      expect(() => own.buildSync({ stdin: { contents: '1' }, write: false })).toThrow('refused');
      expect(() => childProcess.execFileSync('node', ['-v'])).toThrow('refused');
      expect(refused).toHaveBeenCalledTimes(2);
    } finally {
      refused.mockRestore();
    }
  });

  it('leave the environment and `child_process` as the program has them', () => {
    const { execFileSync } = childProcess;
    vi.stubEnv(ROUTE, undefined);
    const own = project().load('esbuild');
    expect(ROUTE in process.env).toBe(false);
    own.transformSync('a');
    expect(childProcess.execFileSync).toBe(execFileSync);
    expect(() => own.transformSync('a', { loader: 'nope' as never })).toThrow();
    expect(childProcess.execFileSync).toBe(execFileSync);
    expect((own as Esbuild & { default: unknown }).default).toBe(own);

    vi.stubEnv(ROUTE, '1');
    const chosen = project().load('esbuild');
    expect(process.env[ROUTE]).toBe('1');
    // Upstream's Worker, as the program asked.
    expect(chosen.transformSync('a').code).toBe('a;\n');
    chosen.stop();
  });

  it('hold no instance of a finished call, in one turn', () => {
    const own = project().load('esbuild');
    for (let i = 0; i < 60; i++) own.transformSync(`let a${i}: number`, { loader: 'ts' });
    // Kept, they are 42 MB each.
    // physical: observed 47 MB, margin 21× (linux-x64, Node v24.16.0, 2026-12-27)
    expect(process.memoryUsage().external).toBeLessThan(1e9);
  }, 30_000);

  const twin = (start: string, go = 'globalThis.Go = class {};') => ({
    'package.json': '{"name":"esbuild-wasm","main":"lib/main.js"}',
    'esbuild.wasm': '',
    'wasm_exec.js': go,
    'lib/main.js': `
const cp = require('child_process');
exports.version = '9.9.9';
exports.route = process.env.${ROUTE};
exports.transformSync = () => cp.execFileSync(${start});
exports.formatMessagesSync = exports.analyzeMetafileSync = exports.transformSync;`,
  });
  const known =
    "'node', [require('path').join(__dirname, '..', 'bin', 'esbuild'), '--service=9.9.9'], { input: new Uint8Array(), cwd: '/' }";
  const empty = [0, 97, 115, 109, 1, 0, 0, 0];

  it.each([
    [undefined, '0'],
    ['0', '0'],
    ['1', '1'],
  ])('take the way the program chose: %s', (chosen, route) => {
    vi.stubEnv(ROUTE, chosen);
    expect(project(twin(known)).load('esbuild')).toMatchObject({ route });
    expect(process.env[ROUTE]).toBe(chosen);
  });

  it('are those upstream has: 0.8 has one of the three', () => {
    const files = twin(known);
    files['lib/main.js'] = files['lib/main.js'].replace(/\nexports\.formatMessagesSync.*$/u, '');
    const own = project(files).load('esbuild');
    expect(own.transformSync).toBeTypeOf('function');
    expect('formatMessagesSync' in own || 'analyzeMetafileSync' in own).toBe(false);
  });

  it('fail as the process does when Go ends with a status', () => {
    const go =
      'globalThis.Go = class { importObject = {}; async run() { fs.writeSync(2, [98, 97, 100]); this.exit(2); } };';
    const { load, bin } = project(twin(known, go));
    writeFileSync(join(dirname(dirname(bin)), 'esbuild.wasm'), new Uint8Array(empty));
    expect(outcome((e) => e.transformSync('a'), load('esbuild'))).toMatchObject({
      message: 'Command failed: node bin/esbuild --service=9.9.9\nbad',
      printed: 'bad',
    });
  });

  it.each([
    ['another program', "'esbuild', ['--service=9.9.9']", undefined, 'unknown way'],
    ['another argument', known.replace("9.9.9'", "9.9.9', '--ping'"), undefined, 'unknown way'],
    ['no Go', known, '', 'defines no Go'],
    [
      'a run that waits',
      known,
      'globalThis.Go = class { importObject = {}; run() { return new Promise(() => {}); } };',
      'waits for something',
    ],
    [
      'a run without an answer, as of 0.14.27 and older',
      known,
      'globalThis.Go = class { importObject = {}; async run() { this.exit(0); } };',
      'gives no answer',
    ],
  ])('refuse by name and version: %s', (_name, start, go, why) => {
    const { load, bin } = project(twin(start, go));
    writeFileSync(join(dirname(dirname(bin)), 'esbuild.wasm'), new Uint8Array(empty));
    expect(() => load('esbuild').transformSync('a')).toThrow(
      expect.objectContaining({
        name: 'NotImplementedError',
        feature: 'esbuild.transformSync',
        message: expect.stringMatching(new RegExp(`esbuild-wasm@9\\.9\\.9: .*${why}`, 'u')),
      }),
    );
  });
});

describe('the processes this file starts', () => {
  it.each([
    ['0', 'the process upstream starts', ''],
    ['1', "upstream's Worker", ' --ping'],
  ])('are cut at a deadline, by name: %s, %s', (route, _way, ping) => {
    vi.stubEnv(ROUTE, route);
    const { load, bin } = project();
    // Silent past the deadline, then gone: uncut, the call ends in 20 s.
    writeFileSync(bin, 'setTimeout(() => {}, Number(process.argv.at(-1)) || 20_000);');
    // A decoy: the same program, for 60 s, under a name no other process has, in a session of its
    // own, no child of this process.
    const decoy = join(dirname(bin), `decoy-${randomUUID()}`);
    cpSync(bin, decoy);
    const foreign = Number(execFileSync(process.execPath, ['-e', DETACHED, decoy, '60000']));
    const dog = watchdog(1_000);
    try {
      const start = performance.now();
      expect(() => load('esbuild-wasm').transformSync('a')).toThrow();
      // Uncut: 20 s.
      // physical: observed 4100 ms under a 15% CPU quota (1346 ms unlimited), margin 2.1× (linux-x64, Node v24.16.0, 2027-01-01)
      expect(performance.now() - start).toBeLessThan(9_000);
      expect(dog.cut()).toEqual([`node ${realpathSync(bin)} --service=0.28.0${ping}`]);
      expect(alive(foreign), 'the decoy').toBe(true);
    } finally {
      dog.stop();
      if (alive(foreign)) process.kill(foreign, 'SIGKILL');
    }
  });

  /** Puts a `ps` of `script` first in the `PATH` of the watchdogs started next. */
  function fakePs(...script: string[]): void {
    const bin = mkdtempSync(join(tmpdir(), 'esbuild-in-place-ps-'));
    roots.push(bin);
    writeFileSync(join(bin, 'ps'), ['#!/bin/sh', ...script, ''].join('\n'), { mode: 0o755 });
    vi.stubEnv('PATH', bin);
  }
  it('are cut by the poll after one that throws, and the throw is named', async () => {
    // First a child whose pid `process.kill` refuses by itself, no signal sent; then the real ones.
    // Cut to 32 bits it is past Linux's largest, 2 ** 22: `2 ** 40` alone would be 0, our own group.
    fakePs(
      `echo "${2 ** 40 + 2 ** 22 + 1} ${process.pid} S no pid"`,
      `PATH='${process.env.PATH}' exec ps "$@"`,
    );
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20_000)']);
    const dog = watchdog(1_000);
    try {
      expect(await once(child, 'exit')).toEqual([null, 'SIGKILL']);
      expect(dog.cut()).toEqual([
        'no pid',
        expect.stringMatching(/^watchdog: TypeError/u),
        child.spawnargs.join(' '),
      ]);
    } finally {
      dog.stop();
      child.kill('SIGKILL');
    }
  });
  it.each([
    [
      'hangs, deaf to SIGTERM',
      // Once, for 25 s: uncut, past the 20 s below. Then a pid no process can have: past Linux's
      // largest, 2 ** 22.
      [
        'if [ ! -e "$0.hung" ]; then : > "$0.hung"; trap "" TERM; exec /bin/sleep 25; fi',
        `echo "${2 ** 22 + 1} ${process.pid} S ended"`,
      ],
      ['watchdog: Error: spawnSync ps ETIMEDOUT', 'ended'],
    ],
    [
      'fails',
      ['echo broken >&2', 'exit 3'],
      ['watchdog: Error: broken\n', 'watchdog: Error: broken\n'],
    ],
  ])('are watched on after a `ps` that %s', async (_name, script, names) => {
    fakePs(...script);
    const dog = watchdog(100, 2_000);
    const cut: string[] = [];
    try {
      await vi.waitFor(() => {
        cut.push(...dog.cut());
        expect(cut.slice(0, 2)).toEqual(names);
      }, 20_000);
    } finally {
      dog.stop();
    }
  });
});
