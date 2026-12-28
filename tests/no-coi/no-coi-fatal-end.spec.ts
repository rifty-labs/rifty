import { type SpawnSyncOptionsWithStringEncoding, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type Page, expect, test } from './fixtures/test.ts';

// What a program that ended leaves in the shared no-COI realm, against live Node (its process is gone):
// (a) an error of what it, or `runtime.eval`, left behind ends no line of the shell and no other program;
// (b) one that ended with its top-level `await` open reaches no file, process or port from then on
// (ADR-0594 §7), and the shell's own commands go on behind it.

const root = process.cwd().replaceAll('\\', '/');

interface Step {
  readonly line?: string;
  readonly eval?: string;
  /** `runtime.eval` once the line has printed `dead`. */
  readonly during?: string;
  /** `runtime.eval` begun before the line, awaited after it. */
  readonly beside?: string;
  /** `runBin` of this program. */
  readonly bin?: string;
  readonly restart?: true;
}
interface Seen {
  readonly exitCode?: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly worker?: string;
  /** What the page heard of the realm itself meanwhile. */
  readonly page?: string;
  readonly during?: unknown;
}

/** The steps in one sandbox. */
function rifty(
  page: Page,
  files: Readonly<Record<string, string>>,
  steps: readonly Step[],
  namespace?: string,
): Promise<Seen[]> {
  return page.evaluate(
    async ({ root, files, steps, namespace }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        // Children need it.
        serviceWorkerUrl: '/sw.js',
        ...(namespace && { storage: { namespace, persistence: 'required' } }),
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const evaluate = (code: string) =>
        sandbox.runtime.eval(code).then(
          (result: { ok?: boolean; error?: { name: string; message: string } }) =>
            result?.error ? `${result.error.name}: ${result.error.message}` : 'ok',
          (error: Error) => `rejected ${error.name}: ${error.message}`,
        );
      const seen = [];
      let page = '';
      sandbox.runtime.on((event: { type: string; chunk?: string; ports?: { port: number }[] }) => {
        for (const { port } of event.ports ?? []) page += `port ${port}`;
        if (event.type === 'stderr' || event.type === 'stdout') page += event.chunk;
      });
      try {
        await sandbox.fs.writeFile('/p/.keep', '');
        for (const [path, content] of Object.entries(files))
          await sandbox.fs.writeFile(`/p/${path}`, content);
        const project = sandbox.project({ root: '/p' });
        for (const step of steps) {
          page = '';
          if (step.restart) {
            const report = await sandbox.restart({ preview: { src: '' } });
            seen.push({ stdout: JSON.stringify(report.unflushedWrites), stderr: '' });
          } else if (step.bin) {
            const bin = { cwd: '/p', binPath: `/p/node_modules/.bin/${step.bin}`, args: [] };
            const launcher = `#!/usr/bin/env node\nimport('../../${step.bin}');\n`;
            await sandbox.fs.writeFile(bin.binPath, launcher);
            seen.push({ ...(await sandbox.toolchain.runBin(bin)), stdout: '', stderr: page });
          } else if (step.eval) {
            const stdout = await evaluate(step.eval);
            seen.push({ stdout, stderr: page });
          } else {
            const beside = step.beside && evaluate(step.beside);
            const command = project.run(step.line);
            let during: Promise<unknown> | undefined;
            let text = '';
            command.onOutput((output: { stream: string; chunk: string }) => {
              if (output.stream === 'stdout') text += output.chunk;
              if (step.during && !during && text.includes('dead')) during = evaluate(step.during);
            });
            const { exitCode, stdout, stderr, worker } = await command.completion;
            seen.push({ exitCode, stdout, stderr, worker, page, during: await (during ?? beside) });
          }
        }
        return seen;
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, steps, namespace },
  );
}

/** A port no process of this machine has: Node's side of the rows takes a real one. */
const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

/** The same lines in bash over live Node, each a process group of its own: none outlives its line. */
function native(files: Readonly<Record<string, string>>, lines: readonly string[]) {
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-fatal-end-'));
  try {
    for (const [path, content] of Object.entries(files)) writeFileSync(join(cwd, path), content);
    const PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;
    return lines.map((line) => {
      const { pid, status, stdout } = spawnSync('/bin/bash', ['-c', line], {
        cwd,
        env: { PATH },
        encoding: 'utf8',
        detached: true,
        timeout: 30_000,
        killSignal: 'SIGKILL',
      } as SpawnSyncOptionsWithStringEncoding);
      try {
        process.kill(-pid, 'SIGKILL');
      } catch (error) {
        expect(error).toMatchObject({ code: 'ESRCH' });
      }
      return { exitCode: status, stdout };
    });
  } finally {
    rmSync(cwd, { recursive: true });
  }
}
const asNative = ({ exitCode, stdout }: Seen) => ({ exitCode, stdout });
const run = (page: Page, files: Readonly<Record<string, string>>, lines: readonly string[]) =>
  rifty(
    page,
    files,
    lines.map((line) => ({ line })),
  );

/** How a program ends while its top-level `await` is open. */
const ENDS = {
  tick: "process.nextTick(() => { throw new Error('x'); });",
  timer: "setTimeout(() => { throw new Error('x'); });",
  rejection: "Promise.reject(new Error('x'));",
  exit: 'setTimeout(() => process.exit(7));',
  signal: "setTimeout(() => process.kill(process.pid, 'SIGTERM'));",
};
/** The browser's own timer: rifty's stop with their program. */
const OPEN = 'await Atomics.waitAsync(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200).value;';
const suspended = (end: string, effect: string) => `import fs from 'node:fs';
import { execSync } from 'node:child_process';
const late = process.cwd() + '/late';
const fd = fs.openSync(late, 'w');
const { log } = console;
${end}
${OPEN}
console.log('late');
log('late');
${effect}
`;
const WRITE = "fs.writeFileSync(late, 'program');";

test.beforeEach(async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
});

const EFFECTS = {
  file: WRITE,
  promise: "await fs.promises.writeFile(late, 'program');",
  fd: "fs.writeSync(fd, 'program');",
  stream: "fs.createWriteStream(late).end('program');",
  exec: "execSync('echo program > ' + late);",
};
const lateRows = [
  ...Object.entries(ENDS).map(([name, end]) => [name, end, WRITE] as const),
  ...Object.entries(EFFECTS).map(([name, effect]) => [`by-${name}`, ENDS.tick, effect] as const),
];
test('a program that ended with its await open neither prints nor writes into a later command', async ({
  page,
}) => {
  const files = Object.fromEntries(
    lateRows.map(([name, end, effect]) => [`${name}.mjs`, suspended(end, effect)]),
  );
  const lines = lateRows.map(
    ([name]) => `node ${name}.mjs; echo $?; echo next > late; sleep 0.8; cat late`,
  );
  // Its output was the file's: a `console.log` it kept must not reach the next one's.
  lines.push('node exit.mjs > late; echo $?; echo next > late; sleep 0.8; cat late');
  const seen = await run(page, files, lines);
  expect(seen.map(asNative)).toEqual(native(files, lines));
  expect(seen.map(({ page: own }) => own?.includes('late'))).toEqual(lines.map(() => false));
});

test('such a program opens no port', async ({ page }) => {
  const files = {
    'listens.mjs': `import http from 'node:http';
${ENDS.exit}
${OPEN}
http.createServer((q, s) => s.end('late')).listen(${await freePort()});
`,
  };
  const lines = ['node listens.mjs; echo $?; sleep 0.8; echo end'];
  const seen = await run(page, files, lines);
  expect(seen.map(asNative)).toEqual(native(files, lines));
  expect(seen[0]?.page).toBe('');
});

test('exit() with the await open: its status at once, after its listeners, and nothing behind it', async ({
  page,
}) => {
  const port = await freePort();
  const listener = `process.on('exit', (code) => {
  console.log('exit', code);
  fs.writeFileSync('exit', 'listener');
  setTimeout(() => console.log('late timer'));
});
`;
  const on = (end: string, open: string) =>
    `import fs from 'node:fs';\n${listener}${end}\n${open}\nconsole.log('late');\n`;
  const files = {
    'timer.mjs': on(ENDS.exit, 'await new Promise((resolve) => setTimeout(resolve, 300));'),
    'never.mjs': on(ENDS.exit, 'await new Promise(() => {});'),
    'dependency.mjs': "import './never.mjs';\nconsole.log('entry');\n",
    'import.cjs': "import('./never.mjs').then(() => console.log('late'));",
    'after.mjs': on(
      '',
      'await new Promise((resolve) => setTimeout(resolve, 50));\nprocess.exit(3);',
    ),
    'server.mjs': `import http from 'node:http';
setTimeout(() => process.exit(7), 100);
await new Promise((resolve) => http.createServer(() => {}).listen(${port}).on('close', resolve));
`,
    'sync.mjs': "console.log('a'); process.exit(4);",
    'sync.cjs': "console.log('a'); process.exit(4);",
  };
  const lines = Object.keys(files).map((name) => `rm -f exit; node ${name}; echo $?; cat exit`);
  const seen = await run(page, files, lines);
  expect(seen.map(asNative)).toEqual(native(files, lines));
  // Its evaluation is over in the last three: nothing is left to resume, the realm stays.
  expect(seen.map(({ worker }) => worker)).toEqual([
    ...Array(4).fill('replaced'),
    'retained',
    'replaced',
    'retained',
    'retained',
  ]);
});

test("the shell's own commands go on behind it", async ({ page }) => {
  const files = { 'a.mjs': suspended(ENDS.tick, WRITE) };
  const line =
    'git init -q .; node a.mjs; echo one > f; cat f; ls; printf "b\\na\\n" | sort | xargs echo; npm --version > /dev/null; echo $?';
  const status = 'node a.mjs; git add .; git status --short | grep a.mjs';
  const seen = await run(page, files, [line, status]);
  expect(seen.map(asNative)).toEqual(native(files, [line, status]));
});

test('the next `node` of the line runs once the `await` has settled', async ({ page }) => {
  const guard = (then: string) => `const guard = setTimeout(() => process.exit(3), 400);
${then}await new Promise((resolve) => setTimeout(resolve, 20));
console.log('done');
`;
  const files = {
    'chain.mjs': `const main = async () => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  process.exit(0);
};
await main();
`,
    'guard.mjs': guard(''),
    'unref.mjs': guard('guard.unref();\n'),
    'b.mjs': "console.log('b');",
  };
  const lines = ['chain', 'guard', 'unref'].flatMap((name) => [
    `node ${name}.mjs && node b.mjs; echo $?`,
    `node ${name}.mjs; echo $?; node b.mjs`,
  ]);
  const seen = await run(page, files, lines);
  expect(seen.map(asNative)).toEqual(native(files, lines));
});

test('before it has, the next `node` of the line fails by name; a command of its own runs', async ({
  page,
}) => {
  const files = {
    'a.mjs': 'setTimeout(() => process.exit(0), 20); await new Promise(() => {});',
    'b.mjs': "console.log('b');",
    'package.json': '{ "scripts": { "prex": "node a.mjs", "x": "node b.mjs" } }',
  };
  const seen = await rifty(page, files, [
    { line: 'node a.mjs && node b.mjs' },
    { line: 'node b.mjs' },
    { line: 'node a.mjs; node b.mjs; echo $?' },
    { line: 'npm run -s x' },
    { bin: 'a.mjs' },
    { bin: 'b.mjs' },
    { line: 'node b.mjs' },
  ]);
  // Node: `b`, 0 each. The realm cannot end the first one's code: compat/process.md.
  expect(seen.map(asNative)).toEqual([
    { exitCode: 1, stdout: '' },
    { exitCode: 0, stdout: 'b\n' },
    { exitCode: 0, stdout: '1\n' },
    { exitCode: 1, stdout: '' },
    { exitCode: 0, stdout: '' },
    { exitCode: 0, stdout: '' },
    { exitCode: 0, stdout: 'b\n' },
  ]);
  for (const refused of [seen[0], seen[2], seen[3]])
    expect(refused?.stderr).toMatch(
      /no-coi\.nodeAfterLiveExit.*a top-level await still pending.*cross-origin isolation/,
    );
  expect(seen[5]?.stderr).toContain('b\n');
});

test('what it wrote before stands, on disk too; its port goes with it', async ({ page }) => {
  const port = await freePort();
  const files = {
    'w.mjs': `import fs from 'node:fs'; fs.writeFileSync('kept', 'before'); ${ENDS.tick} ${OPEN}`,
    'exit.mjs': `import fs from 'node:fs'; fs.writeFileSync('exit', 'before'); ${ENDS.exit} ${OPEN}`,
    'now.mjs': `import fs from 'node:fs'; fs.writeFileSync('now', 'before'); throw new Error('x');`,
    'server.mjs': `import http from 'node:http'; await new Promise((r) => http.createServer((q, s) => s.end('old')).listen(${port}, r)); ${ENDS.tick} ${OPEN}`,
    'next.mjs': `import http from 'node:http'; const s = http.createServer((q, r) => r.end('new')).listen(${port}, () => http.get({ port: ${port} }, (r) => r.on('data', (d) => { console.log(String(d)); process.exit(); }))); s.on('error', (e) => console.log(e.code));`,
  };
  const steps: Step[] = [
    { line: 'node w.mjs; echo $?; cat kept' },
    { line: 'node exit.mjs; echo $?; cat exit' },
    { line: 'node now.mjs; echo $?; cat now' },
    { restart: true },
    { line: 'cat kept exit now' },
    { line: 'node server.mjs; echo $?' },
    { line: 'node next.mjs' },
  ];
  const seen = await rifty(page, files, steps, 'fatal-end');
  const lines = steps.flatMap(({ line }) => line ?? []);
  expect(seen.flatMap((one, index) => (steps[index]?.line ? asNative(one) : []))).toEqual(
    native(files, lines),
  );
  expect(seen[3]?.stdout).toBe('false');
});

test('such a program starts no child any more; one it left ends with the line, its port too', async ({
  page,
}) => {
  const port = await freePort();
  const files = {
    'starts.mjs': suspended(
      ENDS.tick,
      `import('node:child_process').then(({ spawn }) => spawn(process.execPath, ['-e', "require('fs').writeFileSync('late', 'program')"]));`,
    ),
    'leaves.mjs': `import { spawn } from 'node:child_process';
const child = spawn(process.execPath, ['-e', "require('http').createServer((q, s) => s.end('old')).listen(${port}, () => console.log('up'))"]);
await new Promise((resolve) => child.stdout.once('data', resolve));
console.log('up');
${ENDS.tick}
${OPEN}
`,
    'next.cjs': `const http = require('http');
http.createServer((q, s) => s.end('new')).on('error', (e) => console.log(e.code)).listen(${port}, () =>
  http.get({ port: ${port} }, (r) => r.on('data', (d) => { console.log(String(d)); process.exit(); })));
`,
  };
  const starts = 'node starts.mjs; echo $?; echo next > late; sleep 1.5; cat late';
  const seen = await run(page, files, [starts, 'node leaves.mjs; echo $?', 'node next.cjs']);
  expect(seen.slice(0, 1).map(asNative)).toEqual(native(files, [starts]));
  // Node leaves the child running, its port taken: compat/process.md, "Handler dispatch and exit status".
  expect(seen.slice(1).map(asNative)).toEqual([
    { exitCode: 0, stdout: 'up\n1\n' },
    { exitCode: 0, stdout: 'new\n' },
  ]);
});

test('`runtime.eval` begun before such a command says why it cannot go on', async ({ page }) => {
  const files = { 'a.mjs': suspended(ENDS.tick, WRITE) };
  const late = (then: string) =>
    `const fs = require('fs'); await new Promise((r) => setTimeout(r, 1500)); ${then}`;
  const line = 'node a.mjs; echo dead; sleep 2; echo end';
  const seen = await rifty(page, files, [
    { line, beside: late("fs.writeFileSync('/p/eval', 'x')") },
    { line: 'cat eval' },
    { line, beside: late(''), during: undefined },
    { line, during: '1 + 1' },
    { eval: '1 + 1' },
  ]);
  expect(seen.map((one) => one.during ?? one.exitCode ?? one.stdout)).toEqual([
    expect.stringContaining('SandboxWorkerReplacedError: runtime.eval: a program of the running'),
    1,
    'ok',
    expect.stringContaining('SandboxToolchainBusyError'),
    'ok',
  ]);
});

for (const [name, end] of Object.entries({
  ...ENDS,
  throw: "throw new Error('left');",
  exit: 'process.exit(3);',
  'exit in exit': "process.once('exit', () => process.exit(6)); process.exit(3);",
})) {
  test(`what \`runtime.eval\` left ends no line (${name})`, async ({ page }) => {
    const seen = await rifty(page, {}, [
      {
        eval: `const fs = require('fs'); const t = setInterval(() => { if (!fs.existsSync('/p/one')) return; clearInterval(t); ${end} }, 0)`,
      },
      { line: 'echo a > one; sleep 0.4; echo done' },
      { eval: 'new Promise((r) => setImmediate(() => setTimeout(r, 10)))' },
      { line: 'echo next' },
    ]);
    expect(seen.map((one) => one.stdout)).toEqual(['ok', 'done\n', 'ok', 'next\n']);
    // Node's REPL reports the error and goes on. An `exit()` or a signal says nothing: it ends the
    // REPL there, and here no program.
    if (name.startsWith('exit') || name === 'signal')
      expect(seen[1]?.stderr).not.toContain('Error');
    else expect(JSON.stringify(seen[1])).toMatch(/Error: (x|left)/);
  });
}

test('a late error of a program that ended ends no line', async ({ page }) => {
  const late = (then: string) =>
    `Atomics.waitAsync(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200).value.then(() => { ${then} });`;
  const files = {
    'a.cjs': late("process.nextTick(() => { throw new Error('late'); });"),
    'j.cjs': late("throw new Error('late');"),
    'q.cjs': late('process.exit(5);'),
  };
  const lines = ['a', 'j', 'q'].flatMap((name) => [
    `node ${name}.cjs; echo $?`,
    `node ${name}.cjs; sleep 0.6; echo done $?`,
    `node ${name}.cjs && sleep 0.6 && echo and`,
  ]);
  const seen = await run(page, files, lines);
  expect(seen.map(asNative)).toEqual(native(files, lines));
  // `runBin` ends its program the same way.
  const bins = await rifty(page, files, [
    { bin: 'j.cjs' },
    { line: 'sleep 0.6; echo done $?' },
    { bin: 'q.cjs' },
    { line: 'sleep 0.6; echo done $?' },
  ]);
  expect(bins.map(asNative)).toEqual([
    { exitCode: 0, stdout: '' },
    { exitCode: 0, stdout: 'done 0\n' },
    { exitCode: 0, stdout: '' },
    { exitCode: 0, stdout: 'done 0\n' },
  ]);
});
