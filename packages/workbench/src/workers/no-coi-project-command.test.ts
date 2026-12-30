import { realmRecord } from '@riftydev/io';
import { installProcessGlobals, riftyProcess } from '@riftydev/runtime-js/builtins/process';
import { clearTimeout, setTimeout } from '@riftydev/runtime-js/builtins/timers';
import { RIFTY_ACCOUNT, type ToolchainCommandInput } from '@riftydev/runtime-js/internal';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';
import {
  NPM_SCRIPT_ENV_PACKAGE,
  NPM_SCRIPT_ENV_RIFTY,
  npmScriptEnvTable,
} from './test-fixtures/npm-script-env-table.ts';
import '@riftydev/runtime-js';

const nativeProcess = Object.getOwnPropertyDescriptor(globalThis, 'process');
const decoder = new TextDecoder();

// The realm's active process, which the no-COI worker has (`installRuntimeGlobals`): an entry
// throw is fatal there (none of the program's timers runs after it), not left to the drain (#935).
beforeAll(() => {
  installProcessGlobals();
});

afterEach(() => {
  if (nativeProcess) Object.defineProperty(globalThis, 'process', nativeProcess);
  resetSyncMirror();
  // Each row its own realm: a command that ends one leaves its program dead there.
  Reflect.deleteProperty(realmRecord, '__riftyGuestDeath__');
});

function fixture(files: Record<string, string> = {}) {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/project/sub', { recursive: true });
  fs.loadFixture(files);
  setSyncMirror(fs);
  Object.defineProperty(globalThis, 'process', { configurable: true, value: riftyProcess });
  const run = async (
    command: string,
    options: Partial<ToolchainCommandInput> = {},
    signal = new AbortController().signal,
  ) => {
    let stdout = '';
    let stderr = '';
    const result = await runNoCoiProjectCommand(
      {
        project: { root: '/project' },
        command,
        cwd: '/project',
        env: {},
        ...options,
      },
      signal,
      {
        fs,
        flush: async () => 'memory',
        effects: () => 'unknown',
        onOutput(chunk, stream) {
          if (stream === 'stdout') stdout += chunk;
          else stderr += chunk;
        },
      },
    );
    return { ...result, stdout, stderr };
  };
  return { fs, run };
}

describe('no-COI invocation command', () => {
  it('`xargs -P` runs one process at a time: each has its own argv, env and output', async () => {
    const { run } = fixture({
      '/project/late.cjs':
        "const { setTimeout } = require('node:timers'); const ms = { a: 30, b: 20, c: 10 }; setTimeout(() => { console.log(process.argv[2]); process.exitCode = process.argv[2] === 'b' ? 1 : 0; }, ms[process.argv[2]]);",
    });
    expect(await run('echo a b c | xargs -P3 -n1 node late.cjs')).toMatchObject({
      status: 'exited',
      exitCode: 123,
      stdout: 'a\nb\nc\n',
      stderr: '',
    });
  });

  it('`sh -c` runs its line, from `xargs` too, `sh` a file', async () => {
    const { run } = fixture({
      '/project/argv.cjs': 'console.log(process.argv[2]);',
      '/project/x.sh': 'echo x\n',
    });
    expect(
      await run(`sh -c 'node argv.cjs "$1"' _ a; echo b c | xargs -n1 sh -c 'echo "$0 $1"' _`),
    ).toMatchObject({ exitCode: 0, stdout: 'a\n_ b\n_ c\n', stderr: '' });
    expect(await run('sh x.sh')).toMatchObject({ exitCode: 0, stdout: 'x\n', stderr: '' });
    const only = { project: { root: '/project', allowedCommands: ['sh', 'echo'] } };
    expect(await run("sh -c 'echo a'", only)).toMatchObject({ exitCode: 0, stdout: 'a\n' });
    expect(await run("sh -c 'node argv.cjs a'", only)).not.toMatchObject({ exitCode: 0 });
  });

  it('shares command stdin and EOF between fd 0 and the public stream', async () => {
    const { run } = fixture({
      '/project/input.cjs': `
        const fs = require('node:fs');
        console.log(fs.fstatSync(0).isFIFO());
        const head = Buffer.alloc(2);
        fs.read(0, head, 0, 2, null, (err, n) => {
          if (err) throw err;
          console.log('head=' + head.toString('utf8', 0, n));
          let tail = '';
          process.stdin.on('data', chunk => tail += chunk);
          process.stdin.on('end', () => console.log('tail=' + tail));
        });
      `,
      '/project/body': 'hello',
    });
    for (const [command, stdout] of [
      ['node input.cjs < body', 'true\nhead=he\ntail=llo\n'],
      ['node input.cjs', 'true\nhead=\ntail=\n'],
    ] as const) {
      expect(await run(command)).toMatchObject({ exitCode: 0, stdout, stderr: '' });
    }
  });

  it('gives each invocation a fresh pipe, a real write callback and stdin EOF', async () => {
    const { run } = fixture({
      '/project/cat.cjs': `
        let data = '';
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', chunk => data += chunk);
        process.stdin.on('end', () => {
          process.stdout.write('[' + data + ']', () => process.stderr.write('done'));
          process.stdout.end();
        });
      `,
      '/project/body': 'héllo',
    });
    for (const [command, stdout] of [
      ['node cat.cjs < body', '[héllo]'],
      ['node cat.cjs', '[]'],
    ] as const) {
      expect(await run(command)).toMatchObject({ exitCode: 0, stdout, stderr: 'done' });
    }
  });

  it('restores process and os identity for the next command after a nonzero exit', async () => {
    const read = `const os = require('node:os');
      process.stdout.write(JSON.stringify([process.arch, os.arch(), process.platform, os.platform(), os.machine()]));`;
    const { run } = fixture({
      '/project/change.cjs': `Object.defineProperty(process, 'arch', { value: 'old' });
        delete process.platform; ${read} process.exitCode = 7;`,
      '/project/read.cjs': read,
    });
    const descriptors = () => ({
      arch: Object.getOwnPropertyDescriptor(riftyProcess, 'arch')!,
      platform: Object.getOwnPropertyDescriptor(riftyProcess, 'platform')!,
    });
    const before = descriptors();
    try {
      const first = await run('node change.cjs');
      expect(first).toMatchObject({ exitCode: 7, stdout: '["old","old",null,null,"wasm32"]' });
      expect(first.retire).toBeUndefined();
      expect(await run('node read.cjs')).toMatchObject({
        exitCode: 0,
        stdout: '["wasm32","wasm32","rifty","rifty","wasm32"]',
      });
      expect(descriptors()).toEqual(before);
    } finally {
      Object.defineProperties(riftyProcess, before);
    }
  });

  it.each(['on', 'once', 'prependListener', 'prependOnceListener'])(
    'retires process %s callbacks before a later command Stop',
    async (method) => {
      const before = riftyProcess.rawListeners('SIGINT');
      const { fs, run } = fixture({
        '/project/first.cjs': `process.${method}('SIGINT', () => {
          process.stdout.write('OLD-OUTPUT');
          require('node:fs').writeFileSync('/project/old-effect', 'old');
        }); console.log('first-done');`,
        '/project/second.cjs': "process.stdout.write('second-entered'); setTimeout(() => {}, 20);",
      });
      try {
        expect((await run('node first.cjs')).stdout).toBe('first-done\n');
        const controller = new AbortController();
        let output = '';
        const result = await runNoCoiProjectCommand(
          {
            project: { root: '/project' },
            command: 'node second.cjs',
            cwd: '/project',
            env: {},
          },
          controller.signal,
          {
            fs,
            flush: async () => 'memory',
            effects: () => 'unknown',
            onOutput(chunk) {
              output += chunk;
              if (chunk === 'second-entered') controller.abort();
            },
          },
        );
        expect(result.status).toBe('cancelled');
        expect(output).toBe('second-entered');
        expect(fs.existsSync('/project/old-effect')).toBe(false);
      } finally {
        riftyProcess.removeAllListeners('SIGINT');
        for (const listener of before) riftyProcess.on('SIGINT', listener);
      }
    },
  );

  it('retires guest stdio listeners without replaying process meta-events', async () => {
    const { fs, run } = fixture({
      '/project/first.cjs': `
        for (const stream of [process.stdin, process.stdout, process.stderr])
          stream.once('test-event', () => require('node:fs').writeFileSync('/project/old-stream', 'old'));
        process.on('removeListener', () => require('node:fs').writeFileSync('/project/meta', 'old'));
        process.on('unused', () => {});
      `,
      '/project/second.cjs': `
        for (const stream of [process.stdin, process.stdout, process.stderr]) stream.emit('test-event');
      `,
    });
    try {
      expect((await run('node first.cjs')).exitCode).toBe(0);
      expect(fs.existsSync('/project/meta')).toBe(false);
      expect((await run('node second.cjs')).exitCode).toBe(0);
      expect(fs.existsSync('/project/old-stream')).toBe(false);
    } finally {
      riftyProcess.removeAllListeners('removeListener');
      riftyProcess.removeAllListeners('unused');
      for (const stream of [riftyProcess.stdin, riftyProcess.stdout, riftyProcess.stderr])
        stream.removeAllListeners('test-event');
    }
  });

  it.each([
    // A natural end's red here (the 20 ms timer runs while the drain confirms idleness) is
    // backlog `runtime-js/node-eval-unref-timer-fires-during-drain`, not this harness.
    ['setTimeout', ''],
    ['setInterval', ''],
    ['setTimeout', "throw new Error('entry failed')"],
  ])('does not let unref %s effects escape after entry %s', async (timerMethod, ending) => {
    const { fs, run } = fixture({
      '/project/unref.cjs': `
        const timers = require('node:timers');
        const timer = timers.${timerMethod}(() => {
          timers.clearInterval(timer);
          require('node:fs').writeFileSync('/project/escaped.txt', 'late');
        }, 20).unref();
        ${ending}
      `,
    });
    expect(await run('node unref.cjs')).toMatchObject({
      status: 'exited',
      exitCode: ending === '' ? 0 : 1,
    });
    expect(fs.existsSync('/project/escaped.txt')).toBe(false);
    await run('sleep 0.05');
    expect(fs.existsSync('/project/escaped.txt')).toBe(false);
  });

  it('does not let a 1 ms unref setTimeout run after an entry throw', async () => {
    // Due before the drain's first turn: only the throw's own end keeps it in — Node exits inside
    // TriggerUncaughtException and runs no timer (#935).
    const { fs, run } = fixture({
      '/project/unref.cjs': `
        const timers = require('node:timers');
        timers.setTimeout(() => require('node:fs').writeFileSync('/project/escaped.txt', 'late'), 1).unref();
        throw new Error('entry failed');
      `,
    });
    expect(await run('node unref.cjs')).toMatchObject({ status: 'exited', exitCode: 1 });
    expect(fs.existsSync('/project/escaped.txt')).toBe(false);
    await run('sleep 0.05');
    expect(fs.existsSync('/project/escaped.txt')).toBe(false);
  });

  it('writes fd 1/2 bytes exactly, as Node does (no console line per write)', async () => {
    const { run } = fixture({
      '/project/fd.cjs': `const fs = require('node:fs');
fs.writeSync(1, 'out\\n'); fs.writeSync(1, 'part'); fs.writeSync(2, 'err\\n');`,
    });
    expect(await run('node fd.cjs')).toMatchObject({
      exitCode: 0,
      stdout: 'out\npart',
      stderr: 'err\n',
    });
  });

  it('preserves unref timers belonging to the realm before the invocation', async () => {
    const { run } = fixture({ '/project/empty.cjs': '' });
    let fired = false;
    const timer = setTimeout(() => {
      fired = true;
    }, 20).unref();
    try {
      expect(await run('node empty.cjs')).toMatchObject({ status: 'exited', exitCode: 0 });
      await run('sleep 0.05');
      expect(fired).toBe(true);
    } finally {
      clearTimeout(timer);
    }
  });

  it('does not turn an undefined thrown value or flush rejection into success', async () => {
    const { fs, run } = fixture({ '/project/undefined.cjs': 'throw undefined' });
    expect((await run('node undefined.cjs')).exitCode).not.toBe(0);
    const result = await runNoCoiProjectCommand(
      {
        project: { root: '/project' },
        command: 'echo ok',
        cwd: '/project',
        env: {},
      },
      new AbortController().signal,
      {
        fs,
        onOutput() {},
        effects: () => 'yes',
        flush: () => Promise.reject(undefined),
      },
    );
    expect(result).toMatchObject({
      status: 'failed',
      effects: { persistence: 'failed' },
      error: { name: 'Error' },
    });
  });

  it('keeps process.exit and ordinary exitCode local to their real Node entry', async () => {
    const { run } = fixture({
      '/project/exit.cjs': 'process.exit(7)',
      '/project/code.cjs': 'process.exitCode = 9',
    });
    expect(await run('node exit.cjs')).toMatchObject({ status: 'exited', exitCode: 7 });
    expect(await run('node code.cjs')).toMatchObject({ status: 'exited', exitCode: 9 });
    expect(await run('node -p "1 + 2"')).toMatchObject({
      status: 'exited',
      exitCode: 0,
      stdout: '3\n',
    });
  });

  // ADR-0445 sibling: the in-process invocation owner resets exit state per run.
  // Sources = browser-unit `natural-exit` / `exit-no-arg`; Node v24.16.0 rows:
  // docs/backlog/runtime-js/reference/process-lifecycle-events-exit-code-evidence.md §O3.
  it('gives each invocation an unset exitCode and one Node exit event', async () => {
    const exitRow = "process.on('exit', (c) => console.log('L|exit', c, process.exitCode));";
    const { run } = fixture({
      '/project/natural-exit.cjs': `${exitRow}\nconsole.log('L|body', typeof process.exitCode);`,
      '/project/exit-no-arg.cjs': `${exitRow}\nprocess.exitCode = 3;\nprocess.exit();`,
    });
    for (let round = 0; round < 2; round++) {
      expect(await run('node natural-exit.cjs')).toMatchObject({
        exitCode: 0,
        stdout: 'L|body undefined\nL|exit 0 undefined\n',
      });
      expect(await run('node exit-no-arg.cjs')).toMatchObject({
        exitCode: 3,
        stdout: 'L|exit 3 3\n',
      });
    }
  });

  it('runs real Node entries through pipe/redirect contexts and restores invocation state', async () => {
    const { fs, run } = fixture({
      '/project/sub/output.cjs': `
        console.log(process.cwd(), process.env.VALUE);
        process.stdout.write('bytes');
        process.stderr.write('diagnostic');
        process.chdir('/project');
        process.env.VALUE = 'changed';
        process.exitCode = 7;
      `,
    });
    const previousCwd = riftyProcess.cwd();
    const previousEnv = riftyProcess.env;
    const previousArgv = riftyProcess.argv;
    const first = await run('cd sub && node output.cjs | cat > saved.txt', {
      env: { VALUE: 'first' },
    });
    expect(first).toMatchObject({
      status: 'exited',
      exitCode: 0,
      stdout: '',
      stderr: 'diagnostic',
    });
    expect(decoder.decode(fs.readFileBytesSync('/project/sub/saved.txt'))).toBe(
      '/project/sub first\nbytes',
    );
    expect(riftyProcess.cwd()).toBe(previousCwd);
    expect(riftyProcess.env).toBe(previousEnv);
    expect(riftyProcess.argv).toBe(previousArgv);
    expect(await run('pwd && echo "$VALUE"')).toMatchObject({
      stdout: '/project\n\n',
      exitCode: 0,
    });
    expect(await run('node -p "process.cwd()"')).toMatchObject({
      stdout: '/project\n',
      exitCode: 0,
    });
    expect(await run('node -p "1 + 1"')).toMatchObject({ stdout: '2\n', exitCode: 0 });
  });

  it('reuses npm lifecycle, prefix and forwarded arguments with an actual bin loader', async () => {
    const { fs, run } = fixture({
      '/project/package.json': JSON.stringify({
        scripts: {
          prebuild: 'echo pre',
          build: 'cli',
          postbuild: 'echo post',
        },
      }),
      '/project/node_modules/.bin/cli': "#!/usr/bin/env node\nimport('../tool/cli.cjs')",
      '/project/node_modules/tool/package.json': '{"name":"tool"}',
      '/project/node_modules/tool/cli.cjs': 'console.log(JSON.stringify(process.argv.slice(2)))',
    });
    expect(await run("npm run build -- 'two words'", { cwd: '/project/sub' })).toMatchObject({
      exitCode: 0,
      stdout:
        '\n> prebuild\n> echo pre\n\npre\n\n> build\n> cli two words\n\n["two words"]\n\n> postbuild\n> echo post\n\npost\n',
    });
    const denied = await run('npm --prefix /project run build', {
      project: { root: '/project', allowedCommands: ['npm'] },
    });
    expect(denied.exitCode).toBe(1);
    expect(denied.stderr).toContain('Command is prohibited: echo');
    fs.writeFileSync(
      '/project/package.json',
      new TextEncoder().encode('{"scripts":{"build":"touch escaped &"}}'),
    );
    expect((await run('npm run build')).exitCode).toBe(1);
    expect(fs.existsSync('/project/escaped')).toBe(false);
  });

  // npm puts every `node_modules/.bin` from the package's directory up before the `PATH` it got.
  it("gives a script's own sh the installed programs, the nearest first", async () => {
    const bin = (name: string) => `#!/bin/sh\necho "${name} $*"\n`;
    const { fs, run } = fixture({
      '/project/app/package.json': JSON.stringify({
        scripts: {
          line: "sh -c 'tool a && up b'",
          xargs: `echo q | xargs sh -c 'tool "$0"'`,
          file: './build.sh',
          over: 'tool; which tool; mine',
        },
      }),
      '/project/app/build.sh': '#!/bin/sh\nset -e\ntool c\necho built\n',
      '/project/app/node_modules/.bin/tool': bin('local'),
      '/project/node_modules/.bin/tool': bin('parent'),
      '/project/node_modules/.bin/up': bin('up'),
      '/project/global/tool': bin('global'),
      '/project/global/mine': bin('mine'),
    });
    for (const file of ['app/build.sh', 'app/node_modules/.bin/tool']) {
      const bytes = fs.readFileBytesSync(`/project/${file}`);
      fs.writeFileSync(`/project/${file}`, bytes, 0o755);
    }
    const env = { PATH: '/project/global:/usr/bin:/bin' };
    const script = async (name: string) => {
      const ran = await run(`npm run -s ${name}`, { cwd: '/project/app', env });
      return [ran.exitCode, ran.stdout, ran.stderr];
    };
    expect(await script('line')).toEqual([0, 'local a\nup b\n', '']);
    expect(await script('xargs')).toEqual([0, 'local q\n', '']);
    expect(await script('file')).toEqual([0, 'local c\nbuilt\n', '']);
    expect(await script('over')).toEqual([
      0,
      'local \n/project/app/node_modules/.bin/tool\nmine \n',
      '',
    ]);
  });

  // Built-in npm (no npm image): a script line is npm's `sh -c` line, so its `exit` runs.
  it("ends npm init -y's test script at its exit 1 in the built-in npm", async () => {
    const { run } = fixture({
      '/project/package.json': JSON.stringify({
        scripts: { test: 'echo "Error: no test specified" && exit 1; echo no' },
      }),
    });
    expect(await run('npm test')).toMatchObject({
      exitCode: 1,
      stdout:
        '\n> test\n> echo "Error: no test specified" && exit 1; echo no\n\nError: no test specified\n',
      stderr: '',
    });
  });

  // The built-in npm's script line sees what npm's does (workbench-project-runtime.test.ts too).
  it('gives an npm script the env npm gives it', async () => {
    const { run } = fixture({ '/project/package.json': NPM_SCRIPT_ENV_PACKAGE });
    const env = {
      HOME: '/home/elsewhere',
      USER: RIFTY_ACCOUNT.username,
      SHELL: RIFTY_ACCOUNT.shell,
      PATH: '/usr/local/bin:/usr/bin:/bin',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      LANG: 'en_US.UTF-8',
    };
    const table = await npmScriptEnvTable(
      async (line) => (await run(line, { env })).stdout,
      env,
      RIFTY_ACCOUNT.homedir,
    );
    expect(table).toEqual(NPM_SCRIPT_ENV_RIFTY);
  });

  it('a program may replace what `Promise` has', async () => {
    const { run } = fixture({});
    const { race } = Promise;
    const own = Promise.prototype.finally;
    try {
      expect(
        await run('node -e "Promise.prototype.finally = Promise.race = undefined; console.log(4)"'),
      ).toMatchObject({ exitCode: 0, stdout: '4\n', stderr: '' });
    } finally {
      Promise.race = race;
      Promise.prototype.finally = own;
    }
  });

  it("a module stopped at its await is no longer the realm's, though it finished first", async () => {
    const { fs } = fixture({
      '/project/up.mjs':
        "await new Promise((go) => { globalThis.__resume = go; console.log('up'); });",
    });
    const controller = new AbortController();
    try {
      const { exitCode, retire } = await runNoCoiProjectCommand(
        { project: { root: '/project' }, command: 'node up.mjs', cwd: '/project', env: {} },
        controller.signal,
        {
          fs,
          effects: () => 'no',
          flush: async () => 'memory',
          onOutput() {
            controller.abort();
            Reflect.get(globalThis, '__resume')();
          },
        },
      );
      expect({ exitCode, retire }).toEqual({ exitCode: 130, retire: true });
    } finally {
      Reflect.deleteProperty(globalThis, '__resume');
    }
  });

  // Node 24.16.0: its listener lets it go on, and its input ends as it would have.
  it.each(['echo hi | node read.cjs', 'node read.cjs < hi'])(
    'a program that catches Stop reads to the end of its input: %s',
    async (command) => {
      const { fs } = fixture({
        '/project/hi': 'hi\n',
        '/project/read.cjs': `
          process.on('SIGINT', () => console.log('sig'));
          console.log('up');
          process.stdin.on('data', (chunk) => console.log('chunk ' + String(chunk).trim()));
          process.stdin.on('end', () => console.log('saved'));
        `,
      });
      const controller = new AbortController();
      let shown = '';
      const { exitCode } = await runNoCoiProjectCommand(
        { project: { root: '/project' }, command, cwd: '/project', env: {} },
        controller.signal,
        {
          fs,
          effects: () => 'no',
          flush: async () => 'memory',
          onOutput(chunk) {
            shown += chunk;
            controller.abort();
          },
        },
      );
      const lines = shown.trim().split('\n').sort();
      expect([exitCode, lines]).toEqual([0, ['chunk hi', 'saved', 'sig', 'up']]);
    },
  );

  // npm 11.21.3 and its sh die of Ctrl-C, whatever the program made of it (`no-coi-stop.spec.ts`).
  it.each([
    '#!/usr/bin/env node',
    '#!/usr/bin/env -S node --no-warnings',
    '#!/bin/sh',
    '#!/usr/bin/env bash',
  ])('Stop ends npx itself: %s', async (line) => {
    const listens = `const { clearInterval, setInterval } = require('node:timers');
const running = setInterval(() => {}, 1000);
process.on('SIGINT', () => { clearInterval(running); process.exitCode = 5; });
console.log('up');`;
    const { fs } = fixture({
      '/project/main.cjs': listens,
      '/project/node_modules/tool/cli': `${line}\n${line.includes('node') ? listens : 'node main.cjs'}\n`,
      '/project/node_modules/.bin/.keep': '',
    });
    fs.chmodSync('/project/node_modules/tool/cli', 0o755);
    fs.symlinkSync('../tool/cli', '/project/node_modules/.bin/tool');
    const controller = new AbortController();
    let shown = '';
    const { exitCode } = await runNoCoiProjectCommand(
      { project: { root: '/project' }, command: 'npx tool', cwd: '/project', env: {} },
      controller.signal,
      {
        fs,
        effects: () => 'no',
        flush: async () => 'memory',
        onOutput(chunk) {
          shown += chunk;
          if (shown === 'up\n') controller.abort();
        },
      },
    );
    expect([exitCode, shown]).toEqual([130, 'up\n']);
  });

  it('keeps Stop pending through delayed Node handler effects and final flush', async () => {
    const { fs } = fixture({
      '/project/slow.cjs': `
        process.on('SIGINT', () => {});
        process.stdout.write('entered');
        require('node:timers').setTimeout(() => {
          require('node:fs').writeFileSync('/project/late.txt', 'retained');
          process.stdout.write('late');
        }, 20);
      `,
    });
    const controller = new AbortController();
    const events: string[] = [];
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    let flushed!: () => void;
    const atFlush = new Promise<void>((resolve) => {
      flushed = resolve;
    });
    const completion = runNoCoiProjectCommand(
      {
        project: { root: '/project' },
        command: 'node slow.cjs',
        cwd: '/project',
        env: {},
      },
      controller.signal,
      {
        fs,
        effects: () => 'yes',
        onOutput(chunk) {
          events.push(chunk);
          if (chunk === 'entered') controller.abort();
        },
        async flush() {
          flushed();
          await barrier;
          return 'memory';
        },
      },
    );
    let settled = false;
    void completion.then(() => {
      settled = true;
    });
    await atFlush;
    expect(events).toEqual(['entered', 'late']);
    expect(decoder.decode(fs.readFileBytesSync('/project/late.txt'))).toBe('retained');
    expect(settled).toBe(false);
    release();
    expect(await completion).toMatchObject({
      status: 'cancelled',
      exitCode: 0, // its listener let it finish: its own status, as Node
      effects: { applied: 'yes', persistence: 'memory' },
    });
  });
});

it('a retained HTTP client reads its own invocation’s replacement env after command exit', async () => {
  await import('@riftydev/net/register-builtins');
  const { run } = fixture({
    '/project/one.cjs': `
      process.env = { HTTP_PROXY:'http://127.0.0.1:2' };
      console.log(require('http').globalAgent.options.proxyEnv.HTTP_PROXY);
      globalThis.__retainedRequire = require('module').createRequire('/project/one.cjs');
      process.env = { HTTPS_PROXY:'http://127.0.0.1:3' };
    `,
    '/project/two.cjs': `
      const first = globalThis.__retainedRequire('https');
      console.log(first.globalAgent.options.proxyEnv.HTTPS_PROXY);
      console.log(require('https').globalAgent.options.proxyEnv.HTTPS_PROXY);
    `,
  });
  try {
    const one = await run('node one.cjs', { env: { NODE_USE_ENV_PROXY: '1' } });
    const two = await run('node two.cjs', {
      env: { NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: 'http://127.0.0.1:4' },
    });
    expect([one.exitCode, one.stdout, two.exitCode, two.stdout]).toEqual([
      0,
      'http://127.0.0.1:2\n',
      0,
      'http://127.0.0.1:3\nhttp://127.0.0.1:4\n',
    ]);
  } finally {
    Reflect.deleteProperty(globalThis, '__retainedRequire');
  }
});
