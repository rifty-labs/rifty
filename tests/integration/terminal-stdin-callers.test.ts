import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Shell, type ShellCommand } from '@riftydev/shell';
import { MemoryFsSync, resetSyncMirror } from '@riftydev/vfs/internal';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlaygroundTerminalUi } from '../../apps/playground/src/adapters/playground-terminal-ui.ts';
import { createWorkbenchAgentHost } from '../../packages/agent/src/workbench-host.ts';
import { RiftyTerminal } from '../../packages/terminal/src/terminal.ts';
import { createPtyClient } from '../../packages/workbench/src/glue/pty-client.ts';
import {
  createNodeCliProjectRuntime,
  createNodeServerProjectRuntime,
} from '../../packages/workbench/src/workbench/node-project-runtime.ts';
import {
  inspectOwnerPtyFrame,
  inspectPagePtyFrame,
} from '../../packages/workbench/src/workbench/owner-protocol-pty.ts';
import { createPreviewReadiness } from '../../packages/workbench/src/workbench/preview-readiness.ts';
import { createUnusedProjectContent } from '../../packages/workbench/src/workbench/project-content.test-fixture.ts';
import { createProjectSession } from '../../packages/workbench/src/workbench/project-session.ts';
import {
  type ProjectTerminal,
  createProjectTerminal,
} from '../../packages/workbench/src/workbench/project-terminal.ts';
import { createViteProjectRuntime } from '../../packages/workbench/src/workbench/vite-project-runtime.ts';
import { createPtyServer } from '../../packages/workbench/src/workers/pty-server.ts';

// xterm's fit addon reads `self` at load; the widget is driven without a DOM (never mounted).
vi.mock('../../packages/terminal/node_modules/@xterm/addon-fit/lib/addon-fit.js', () => ({
  FitAddon: class {
    activate(): void {}
    dispose(): void {}
    fit(): void {}
  },
}));

// ADR-0619: a run's stdin is the terminal only by opt-in, and exactly one caller opts in:
// the interactive terminal running the line the user typed (only there keys reach it).

const ROOT = join(import.meta.dirname, '../..');

/** Every production call of the run entry: `terminal.run`, the playground's `runLine` / `presentLine`. */
const ENTRY = /[tT]erminal(?:\(\))?\.run\(|\.runLine\(|\.presentLine\(/gu;

/** One row per caller file: how many entry calls it makes and whether its run gets the terminal. */
const CALLERS: Readonly<Record<string, { readonly calls: number; readonly tty: boolean }>> = {
  'packages/agent/src/workbench-host.ts': { calls: 1, tty: false },
  'packages/workbench/src/workbench/node-project-runtime.ts': { calls: 1, tty: false },
  'packages/workbench/src/workbench/vite-project-runtime.ts': { calls: 1, tty: false },
  // `runLine` runs a line, forwarding its caller's opt-in (two calls); `presentLine` (an agent's
  // line) → `runLine` without one.
  'apps/playground/src/adapters/playground-terminal-ui.ts': { calls: 3, tty: false },
  'apps/playground/src/ai/playground-agent-host.ts': { calls: 1, tty: false },
  // The interactive terminal: the line the user typed.
  'apps/playground/src/adapters/playground-app.tsx': { calls: 1, tty: true },
};

function productionSources(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...productionSources(path));
    else if (/\.tsx?$/u.test(entry.name) && !/\.test\.|test-fixture|\.d\.ts$/u.test(entry.name))
      files.push(path);
  }
  return files;
}

function sourceRoots(): string[] {
  return ['packages', 'apps'].flatMap((top) =>
    readdirSync(join(ROOT, top), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(ROOT, top, entry.name, 'src'))
      .filter((src) => {
        try {
          return readdirSync(src).length > 0;
        } catch {
          return false;
        }
      }),
  );
}

describe('who gets a TTY stdin (ADR-0619)', () => {
  it('every production caller of the run entry has a row; only the interactive one opts in', () => {
    const found: Record<string, number> = {};
    const optIns: string[] = [];
    for (const file of sourceRoots().flatMap(productionSources)) {
      const text = readFileSync(file, 'utf8');
      const name = relative(ROOT, file);
      const calls = text.match(ENTRY)?.length ?? 0;
      if (calls > 0) found[name] = calls;
      if (/stdinIsTTY: true/u.test(text)) optIns.push(name);
    }
    expect(found).toEqual(
      Object.fromEntries(Object.entries(CALLERS).map(([file, row]) => [file, row.calls])),
    );
    // These forward a caller's opt-in; none originates one.
    const plumbing = [
      'apps/playground/src/adapters/playground-terminal-ui.ts',
      'packages/workbench/src/glue/pty-client.ts',
      'packages/workbench/src/workbench/project-terminal.ts',
      'packages/workbench/src/workers/owner-child-bin-executor.ts',
    ];
    expect(optIns.filter((file) => !plumbing.includes(file)).sort()).toEqual(
      Object.entries(CALLERS)
        .filter(([, row]) => row.tty)
        .map(([file]) => file),
    );
  });
});

/** Says what the node / bin executors key a child's `stdinIsTTY` on: `ctx.terminalInput`. */
const probe: ShellCommand = async (_args, ctx) => {
  ctx.stdout.write(ctx.terminalInput ? 'stdin:tty\n' : 'stdin:pipe\n');
  return 0;
};

/** A real terminal over the real PTY client and server (frames checked as the owner admits them). */
function liveTerminal(id = 'callers', options: ConstructorParameters<typeof Shell>[0] = {}) {
  const server = createPtyServer({
    send: (frame) => client.onFrame(inspectOwnerPtyFrame(structuredClone(frame))),
    makeShell: () => {
      const shell = new Shell({ cwd: '/', env: {}, ...options });
      for (const name of ['probe', 'node', 'npm', 'vite']) shell.registerCommand(name, probe);
      return shell;
    },
  });
  const client = createPtyClient({
    send: (frame) => {
      const handled = server.handleFrame(inspectPagePtyFrame(structuredClone(frame)));
      if (handled) void handled;
    },
  });
  const terminal = createProjectTerminal({
    id,
    port: { ...client, closed: new Promise<never>(() => {}), isAlive: () => true },
    initialState: { cwd: '/', env: {} },
  });
  let output = '';
  terminal.attach((chunk) => {
    output += chunk;
  });
  return { terminal, output: () => output };
}

function previewReadiness() {
  return createPreviewReadiness({
    timeoutMs: 60_000,
    subscribe: () => () => {},
    requestSnapshot: () => {},
    mountRoute: () => () => {},
    proveServiceWorkerControl: () => new Promise<void>(() => {}),
    probe: () => new Promise(() => {}),
  });
}

function sessionOver(terminal: ProjectTerminal) {
  return createProjectSession({
    content: createUnusedProjectContent('terminal-stdin-callers'),
    runtime: createNodeCliProjectRuntime({ terminal, entryPath: '/main.cjs', args: [] }),
    terminal,
    createTerminal: () => {
      throw new Error('this row opens no further terminal');
    },
  });
}

describe('each caller, through the real terminal', () => {
  beforeEach(() => resetSyncMirror());

  it('a run is a pipe by default: typed input is not echoed', async () => {
    const live = liveTerminal();
    const run = live.terminal.run('cat');
    await run.ready;
    await live.terminal.write('hi\n');
    await live.terminal.end();
    await run.exited;
    expect(live.output()).toBe('hi\n');
  });

  it('an opted-in run reads the terminal: echoed, cooked', async () => {
    const live = liveTerminal();
    const run = live.terminal.run('cat', { stdinIsTTY: true });
    await run.ready;
    await live.terminal.write('hi\n');
    await live.terminal.end();
    await run.exited;
    expect(live.output()).toBe('hi\r\nhi\n');
  });

  it.each([
    [
      'node cli',
      (t: ProjectTerminal) =>
        createNodeCliProjectRuntime({ terminal: t, entryPath: '/m.cjs', args: [] }),
    ],
    [
      'node server',
      (t: ProjectTerminal) =>
        createNodeServerProjectRuntime({
          terminal: t,
          entryPath: '/m.cjs',
          args: [],
          port: 3000,
          ownerToken: 'o',
          createPreviewReadiness: previewReadiness,
        }),
    ],
    [
      'vite',
      (t: ProjectTerminal) =>
        createViteProjectRuntime({
          terminal: t,
          ownerToken: 'o',
          createPreviewReadiness: previewReadiness,
        }),
    ],
  ])('the %s project runtime (auto-start) gets a pipe', async (_name, runtimeOver) => {
    const live = liveTerminal();
    const started = runtimeOver(live.terminal).start();
    await started.run.exited.catch(() => {});
    expect(live.output()).toBe('stdin:pipe\n');
  });

  // Node 24.16.0 under a PTY (dash): `sh -c`, `sh file` and `#!/bin/sh` launchers whose `exec node`
  // (pnpm 11.5.2's .bin shape included) read the terminal as the program typed directly
  // (rifty-npm-pnpm-research/terminal-tty/r6-fix/routes/routes-node.txt).
  it.each([
    ['sh -c', 'sh -c probe', 'stdin:tty\n'],
    ['sh file', 'sh launch.sh', 'sh launch.sh: stdin:tty\n'],
    ['a #!/bin/sh launcher', './launch', 'sh ./launch: stdin:tty\n'],
    ['a pnpm bin launcher', 'prog', 'sh /p/node_modules/.bin/prog: stdin:tty\n'],
  ])('a typed line through %s reaches its program with the terminal', async (_route, line, out) => {
    const fileSystem = new MemoryFsSync();
    const launcher = readFileSync(join(ROOT, 'tests/fixtures/pnpm-bin-launcher.sh'), 'utf8');
    fileSystem.loadFixture({
      '/p/launch.sh': 'exec node prog.js "$@"\n',
      '/p/launch': '#!/bin/sh\nexec node prog.js "$@"\n',
      '/p/node_modules/.bin/prog': launcher,
    });
    // The bin executor keys the child's `stdinIsTTY` on `ctx.terminalInput`.
    const executor =
      (kind: string) => async (path: string, _args: string[], ctx: Parameters<ShellCommand>[1]) => {
        ctx.stdout.write(`${kind} ${path}: ${ctx.terminalInput ? 'stdin:tty' : 'stdin:pipe'}\n`);
        return 0;
      };
    const shell = { cwd: '/p', fileSystem, execBin: executor('bin'), execSh: executor('sh') };
    const live = liveTerminal('routes', shell);
    const run = live.terminal.run(line, { stdinIsTTY: true });
    await run.exited;
    expect(live.output()).toBe(out);
  });

  it('the agent host shell gets a pipe', async () => {
    const live = liveTerminal();
    const host = createWorkbenchAgentHost({
      session: sessionOver(live.terminal),
      terminal: live.terminal,
    });
    const shell = host.capabilities().shell;
    if (!shell) throw new Error('the workbench agent host has a shell');
    const result = await shell('probe', undefined, () => {});
    expect(result.stdout).toBe('stdin:pipe\n');
  });

  it('the playground: an agent line gets a pipe, the typed line the terminal', async () => {
    const live = liveTerminal();
    const ui = createPlaygroundTerminalUi(sessionOver(live.terminal));
    const { id } = ui.createSession('callers', live.terminal);
    ui.bindPresenter(id, (line, execute) => execute(line, { cols: 80, rows: 24 }));
    expect(await ui.presentLine(id, 'probe')).toBe(0);
    expect(await ui.runLine(id, 'probe', { stdinIsTTY: true })).toBe(0);
    expect(live.output()).toBe('stdin:pipe\nstdin:tty\n');
  });
});

/** Reads one chunk: says what it got (bytes, EOF, or the run's abort). */
const readKey: ShellCommand = async (_args, ctx) => {
  ctx.stdout.write('ready\n');
  const chunk = await Promise.race([
    ctx.stdin.read(),
    new Promise<'aborted'>((resolve) =>
      ctx.signal?.addEventListener('abort', () => resolve('aborted'), { once: true }),
    ),
  ]);
  ctx.stdout.write(
    `${chunk === 'aborted' ? chunk : chunk === null ? 'eof' : Buffer.from(chunk).toString('hex')}\n`,
  );
  return chunk === 'aborted' ? 130 : 0;
};

/** The playground's wiring of one tab (`TerminalPanel`, `playground-app.tsx`) over the real widget. */
function playgroundTab() {
  const server = createPtyServer({
    send: (frame) => client.onFrame(inspectOwnerPtyFrame(structuredClone(frame))),
    makeShell: () => {
      // `sh` exists where the shell has an sh process (#911); `sh -c` never starts one.
      const execSh = () => Promise.reject(new Error('no sh process in this test'));
      const shell = new Shell({ cwd: '/', env: {}, execSh });
      shell.registerCommand('readkey', readKey);
      return shell;
    },
  });
  const client = createPtyClient({
    send: (frame) => {
      const handled = server.handleFrame(inspectPagePtyFrame(structuredClone(frame)));
      if (handled) void handled;
    },
  });
  const terminal = createProjectTerminal({
    id: 'keys',
    port: { ...client, closed: new Promise<never>(() => {}), isAlive: () => true },
    initialState: { cwd: '/', env: {} },
  });
  let output = '';
  terminal.attach((chunk) => {
    output += chunk;
  });
  const ui = createPlaygroundTerminalUi(sessionOver(terminal));
  const { id } = ui.createSession('keys', terminal);
  const widget = new RiftyTerminal({
    onInput: (line) => ui.runLine(id, line, { cols: 80, rows: 24, stdinIsTTY: true }),
    onRawInput: (data) => void ui.write(id, data),
    onSignal: () => void ui.stop(id),
  });
  ui.bindPresenter(id, async (line, execute) => {
    const code = await widget.executeLine(line, (submitted) =>
      execute(submitted, { cols: 80, rows: 24 }),
    );
    return code ?? -1;
  });
  return { ui, id, widget, output: () => output };
}

async function untilReady(output: () => string): Promise<void> {
  while (!output().includes('ready\n')) await new Promise((resolve) => setTimeout(resolve, 1));
}

describe('keys while a run is busy, per caller with a terminal tab (ADR-0619)', () => {
  beforeEach(() => resetSyncMirror());

  // Read on main first (rifty-npm-pnpm-research/terminal-tty/r5-fix/keys-main.txt): there every
  // busy run gets Ctrl+C as the terminal's SIGINT (`onSignal` → stop) and other keys as pipe
  // bytes. The typed line's run now reads the terminal; every other run keeps main's rows.
  const PIPE = {
    '\x03': { code: 130, output: 'ready\naborted\n' },
    '\x04': { code: 0, output: 'ready\n04\n' },
    'hi\r': { code: 0, output: 'ready\n68690d\n' },
  } as const;
  const TERMINAL = {
    '\x03': 'ready\n^Caborted\n',
    '\x04': 'ready\neof\n',
    'hi\r': 'ready\nhi\r\n68690a\n',
  } as const;

  it.each(Object.keys(PIPE) as (keyof typeof PIPE)[])(
    'an agent line (presentLine): %j as on main',
    async (key) => {
      const tab = playgroundTab();
      const exited = tab.ui.presentLine(tab.id, 'readkey');
      await untilReady(tab.output);
      await tab.widget.handleInput(key);
      expect({ code: await exited, output: tab.output() }).toEqual(PIPE[key]);
    },
  );

  it.each(Object.keys(TERMINAL) as (keyof typeof TERMINAL)[])(
    'the typed line: %j reaches the terminal discipline',
    async (key) => {
      const tab = playgroundTab();
      await tab.widget.handleInput('readkey');
      const entered = tab.widget.handleInput('\r');
      await untilReady(tab.output);
      await tab.widget.handleInput(key);
      await entered;
      expect(tab.output()).toBe(TERMINAL[key]);
    },
  );

  // Node under a PTY: `sh -c 'node p'` reads the terminal as `node p` typed directly
  // (rifty-npm-pnpm-research/terminal-tty/r6-fix/routes/routes-node.txt).
  it.each(Object.keys(TERMINAL) as (keyof typeof TERMINAL)[])(
    'the typed line through sh -c: %j reaches the terminal discipline',
    async (key) => {
      const tab = playgroundTab();
      await tab.widget.handleInput('sh -c readkey');
      const entered = tab.widget.handleInput('\r');
      await untilReady(tab.output);
      await tab.widget.handleInput(key);
      await entered;
      expect(tab.output()).toBe(TERMINAL[key]);
    },
  );
});
