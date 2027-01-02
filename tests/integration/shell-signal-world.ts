/**
 * One line live and in rifty, with a signal in the middle: what A33's tables compare. `outcome` says what
 * a shell above would read of it and what it left.
 */
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { SIGNALS, type SignalName, isSignalName } from '@riftydev/io';
import { afterAll, beforeAll } from 'vitest';
import { globalProcessManager } from '../../packages/kernel/src/index.ts';
import { installChildCommandExecutor } from '../../packages/runtime-js/src/internal/index.ts';
import { createShellChildCommands } from '../../packages/shell/src/child-commands.ts';
import { Shell } from '../../packages/shell/src/index.ts';
import type { CommandContext, ProcessExit } from '../../packages/shell/src/types.ts';
import {
  gitHttpBackendAvailable,
  startGitServer,
} from '../../packages/shell/tests/_git-http-server.ts';
import { MemoryFsSync, linkView, setSyncMirror } from '../../packages/vfs/src/internal/index.ts';
import { ForegroundPrograms } from '../../packages/workbench/src/glue/foreground-programs.ts';
import { GNU_TIMEOUT } from './live-readings.ts';

/**
 * `h0` exits 0 of the key, `h130` with 130, `hdef` dies of it, `stays` goes on, `says` cleans up and
 * tells of it;
 * unheard, each ends with 9.
 */
const PROGRAMS = {
  h0: 'process.exit(0)',
  h130: 'process.exit(130)',
  hdef: undefined,
  stays: '{}',
  says: "{ console.error('cleaning'); setTimeout(() => { console.error('cleaned'); process.exit(0); }, 50); }",
} as const;
const LISTEN = (exit: string) =>
  `for (const s of ['SIGINT', 'SIGTERM', 'SIGPIPE']) process.on(s, () => ${exit});`;
const program = (exit: string | undefined, ms = 1000) =>
  `${exit ? LISTEN(exit) : ''}\nconst t = setTimeout(() => process.exit(9), ${ms}); console.error('UP');\n`;

type Host = 'term' | 'proc';
export interface Row {
  readonly line: string;
  readonly host: Host;
  /** This program, as the `tool` of an installed package (`npx tool`). */
  readonly bin?: keyof typeof PROGRAMS | 'x';
  /** The text of one more program, `x.cjs`. */
  readonly x?: string;
  /** The hook and its body; `push`: `pre-push`, a remote. */
  readonly hook?: readonly [name: string, body: string];
  readonly signal?: SignalName;
  /** Only the line's own pid (`proc`). */
  readonly pid?: boolean;
  /** The key when this is printed (default `UP`, a program's). A line that prints none gets none. */
  readonly at?: string;
  /** What it may print on stderr where that is a race, live too; an answer among them reads as the first. */
  readonly either?: readonly (readonly string[])[];
  /** The key this much after `at`: for a line whose `echo` prints it. */
  readonly later?: number;
}

const ENV = {
  GIT_AUTHOR_NAME: 'a',
  GIT_AUTHOR_EMAIL: 'a@b.c',
  GIT_COMMITTER_NAME: 'a',
  GIT_COMMITTER_EMAIL: 'a@b.c',
  GIT_CONFIG_NOSYSTEM: '1',
  // The live npx asks nobody.
  npm_config_update_notifier: 'false',
  npm_config_offline: 'true',
};

let root = '';
let port = 0;
let closeServer = (): Promise<void> => Promise.resolve();
const fs = new MemoryFsSync();
const view = linkView(fs);
let rifty: typeof nodeSpawn = nodeSpawn;

/** The live shells' directory, rifty's filesystem and programs, a git server. */
export function signalWorld(): void {
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'group-signal-'));
    // The live shells find GNU timeout as `timeout`.
    mkdirSync(join(root, 'bin'));
    if (GNU_TIMEOUT) symlinkSync(GNU_TIMEOUT, join(root, 'bin', 'timeout'));
    await import('../../packages/runtime-js/src/builtins/index.ts');
    await import('../../packages/runtime-js/src/module-loader/loader.ts');
    setSyncMirror(view);
    installChildCommandExecutor(createShellChildCommands({ fileSystem: () => view }));
    const { spawn } = await import('../../packages/runtime-js/src/builtins/child_process.ts');
    const { withChildParent } = await import(
      '../../packages/runtime-js/src/builtins/child_process-worker.ts'
    );
    // Of the machine's first process, not of this host's pid: in a container that is a small number, one
    // rifty can give a program of its own while no child of the host lives (backlog
    // `host-number-while-no-child-of-it-lives`), and that one's end would end the children of both.
    rifty = ((...args: Parameters<typeof spawn>) =>
      withChildParent(1, () => spawn(...args))) as unknown as typeof nodeSpawn;
    if (gitHttpBackendAvailable()) {
      const started = await startGitServer(root);
      port = started.port;
      closeServer = () => new Promise((resolve) => started.server.close(() => resolve()));
    }
  });
  afterAll(async () => {
    await closeServer();
    rmSync(root, { recursive: true, force: true });
  });
}

let serial = 0;
interface Ran {
  readonly stdout: string;
  readonly stderr: string;
  /** Its status, or the signal it died of. */
  readonly end: string;
}
/** What a shell above would read of the row, and what it left. */
export type Outcome = Awaited<ReturnType<typeof outcome>>;
export async function outcome(row: Row, live: boolean) {
  const dir = join(root, `${++serial}`);
  const env = {
    PATH: `${join(root, 'bin')}:${process.env.PATH}`,
    HOME: root,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CEILING_DIRECTORIES: root,
    ...ENV,
  };
  const put = (path: string, text: string, mode = 0o644) => {
    if (live) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text, { mode });
    } else {
      fs.mkdirSync(dirname(path), { recursive: true });
      fs.writeFileSync(path, new TextEncoder().encode(text), mode);
    }
  };
  const text = (path: string) => new TextDecoder().decode(fs.readFileBytesSync(path));
  const signal = row.signal ?? 'SIGINT';
  const at = row.at ?? 'UP';
  const send = (key: () => void) => (row.later ? void setTimeout(key, row.later) : key());
  /** `sh -c line` as a program: its output, then how it ended. */
  const run = (line: string, key = false, pid = false) =>
    new Promise<Ran>((done) => {
      const spawn = live ? nodeSpawn : rifty;
      const child = spawn(row.host === 'term' && live && key ? 'bash' : 'sh', ['-c', line], {
        cwd: dir,
        env,
        detached: live,
      });
      child.stdin?.end();
      const out = { stdout: '', stderr: '' };
      let sent = false;
      const read = (stream: keyof typeof out) => (chunk: unknown) => {
        out[stream] += chunk;
        if (!key || sent || !out[stream].includes(at)) return;
        sent = true;
        const id = child.pid as number;
        send(() => {
          if (live) process.kill(pid ? id : -id, signal);
          else globalProcessManager.signal(id, signal, !pid);
        });
      };
      child.stdout?.on('data', read('stdout'));
      child.stderr?.on('data', read('stderr'));
      child.on('close', (code, end) => done({ ...out, end: `${code ?? end}` }));
    });
  /** The terminal's typed line. */
  const term = async (line: string): Promise<Ran> => {
    const controller = new AbortController();
    const foreground = new ForegroundPrograms(() => controller.abort());
    const out = { stdout: '', stderr: '' };
    let sent = false;
    const read = (chunk: string, stream: keyof typeof out) => {
      out[stream] += chunk;
      if (sent || !out[stream].includes(at)) return;
      sent = true;
      send(() => foreground.send(signal));
    };
    const start = (name: string) => (path: string, argv: readonly string[], ctx: CommandContext) =>
      new Promise<ProcessExit>((resolve) => {
        // A same-realm child does not read over a `#!` line.
        const source = name === 'node' && path.startsWith('/') ? text(path) : '';
        const file = source.startsWith('#!') ? `${path}.bare` : path;
        if (file !== path) put(file, source.replace(/^.*/, ''));
        const child = rifty(name, [file, ...argv], { cwd: ctx.cwd, env: ctx.env });
        child.stdin?.end();
        child.stdout?.on('data', (chunk: Uint8Array) => ctx.stdout.write(chunk));
        child.stderr?.on('data', (chunk: Uint8Array) => ctx.stderr.write(chunk));
        const leave = ctx.foreground?.join((sent) =>
          globalProcessManager.signal(child.pid as number, sent, true),
        );
        child.on('close', (code, end) => {
          leave?.(end ?? null);
          resolve(
            end ? { code: null, signal: end as SignalName } : { code: code ?? 1, signal: null },
          );
        });
      });
    const shell = new Shell({
      cwd: dir,
      env,
      fileSystem: view,
      execBin: start('node'),
      execSh: start('sh'),
    });
    const node = start('node');
    shell.registerCommand('node', ([path, ...argv], ctx) => node(path!, argv, ctx));
    const { exitCode } = await shell.run(line, {
      foreground,
      signal: controller.signal,
      awaitAbortSettlement: true,
      onChunk: read,
    });
    await shell.dispose();
    return { ...out, end: `${exitCode}` };
  };

  for (const [name, exit] of Object.entries(PROGRAMS)) put(join(dir, `${name}.cjs`), program(exit));
  if (row.x !== undefined) put(join(dir, 'x.cjs'), row.x);
  put(join(dir, 'a'), 'a\n');
  await run('git init -q -b main; git add a; git commit -q -m first');
  put(join(dir, 'a'), 'b\n');
  await run('git add a');
  const remote = join(dir, 'up.git');
  if (row.hook?.[0] === 'pre-push') {
    mkdirSync(remote, { recursive: true });
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main'], { cwd: remote, env });
    spawnSync('git', ['config', 'http.receivepack', 'true'], { cwd: remote, env });
    await run('git commit -q -m next');
    const url = live ? remote : `http://localhost:${port}/${remote.slice(root.length + 1)}`;
    await run(`git remote add origin ${url}`);
  }
  if (row.hook) put(join(dir, '.git/hooks', row.hook[0]), row.hook[1], 0o755);
  if (row.bin) {
    const body = row.bin === 'x' ? (row.x ?? '') : program(PROGRAMS[row.bin], 4000);
    const source = `#!/usr/bin/env node\n${body}`;
    put(join(dir, 'package.json'), '{}');
    put(join(dir, 'node_modules/tool/package.json'), '{"name":"tool","bin":"tool.js"}');
    put(join(dir, 'node_modules/.bin/tool'), source, 0o755);
  }
  const out =
    row.host === 'term' && !live ? await term(row.line) : await run(row.line, true, row.pid);
  const died = isSignalName(out.end) ? `${128 + SIGNALS[out.end]}` : out.end;
  const left =
    row.hook?.[0] === 'pre-push'
      ? spawnSync('git', ['rev-parse', '-q', '--verify', 'refs/heads/main'], { cwd: remote })
          .status === 0
        ? 'pushed'
        : 'not pushed'
      : `log: ${(await run('git log -1 --format=%s')).stdout.trim()}`;
  const said = (text: string) => text.replaceAll(dir, '<dir>').split('\n').filter(Boolean);
  return {
    line: died,
    left,
    stdout: said(out.stdout),
    stderr: row.either?.some((one) => isDeepStrictEqual(one, said(out.stderr)))
      ? [...row.either[0]!]
      : said(out.stderr),
    locks: said((await run('ls -A . .git')).stdout).filter((name) => name.endsWith('.lock')),
  };
}
