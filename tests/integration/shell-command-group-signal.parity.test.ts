/**
 * A command of the shell that is a program elsewhere (`git`, `xargs`, `sleep`) dies of its line's
 * foreground signal, whatever the programs under it make of it (A33). Each row runs twice, live and
 * in rifty, and the two must agree: the status a shell reads, the commit or push made, whether the
 * trap ran, how many programs started.
 *
 * Live: bash and dash, git, GNU coreutils (`gnutimeout` where the distribution names it so) and
 * Node, in a process group of their own; the signal goes to that group only (`kill(-pid)`) or to
 * the one pid. rifty: `term`, the terminal's typed line — the Workbench's `ForegroundPrograms`, the
 * kernel's `node` joining it as the Workbench's foreground child driver does (deliver to its tree,
 * leave with what it died of); `proc`, a program's `child_process` sh, the signal through the
 * kernel (its group: the pid's tree).
 */
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SignalName } from '@riftydev/io';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

/** `h0` exits 0 of the key, `h130` with 130, `hdef` dies of it; unheard, each ends with 9. */
const PROGRAMS = {
  h0: 'process.exit(0)',
  h130: 'process.exit(130)',
  hdef: undefined,
} as const;
const LISTEN = (exit: string) =>
  `for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => ${exit});`;
const program = (exit: string | undefined) =>
  `${exit ? LISTEN(exit) : ''}\nconst t = setTimeout(() => process.exit(9), 1000); console.error('UP');\n`;

type Host = 'term' | 'proc';
interface Row {
  readonly line: string;
  readonly host: Host;
  /** The hook and its body; `push`: `pre-push`, a remote. */
  readonly hook?: readonly [name: string, body: string];
  readonly signal?: SignalName;
  /** Only the line's own pid (`proc`). */
  readonly pid?: boolean;
  /** The key when this is printed (default `UP`, a program's). */
  readonly at?: string;
}

const BASH_EXEC = (p: string) => `#!/bin/bash\nexec node ${p}.cjs\n`;
const BASH_WAIT = (p: string) => `#!/bin/bash\nnode ${p}.cjs\necho after:$? >&2\n`;
const COMMIT = 'git commit -q -m next';
const ST = (cmd: string) => `${cmd}; echo st=$?`;
const TRAPPED = (cmd: string) => `sh -c 'trap "echo t" INT; ${cmd}; echo st=$?'`;

const ROWS: Record<string, Row> = {
  // Wrong on main: the command lived on and read its hook's status.
  'term: git commit, pre-commit bash exec h0': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('h0')],
  },
  'term: git commit, pre-commit bash exec h130': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('h130')],
  },
  'term: git commit, prepare-commit-msg bash exec h0': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['prepare-commit-msg', BASH_EXEC('h0')],
  },
  'term: git commit, commit-msg bash exec h0': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['commit-msg', BASH_EXEC('h0')],
  },
  'term: git commit, post-commit bash exec h0': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['post-commit', BASH_EXEC('h0')],
  },
  'term: git push, pre-push bash exec h0': {
    line: ST('git push -q origin main'),
    host: 'term',
    hook: ['pre-push', BASH_EXEC('h0')],
  },
  'term: git push, pre-push bash exec h130': {
    line: ST('git push -q origin main'),
    host: 'term',
    hook: ['pre-push', BASH_EXEC('h130')],
  },
  'term: git commit | cat, pre-commit bash exec h0': {
    line: ST(`${COMMIT} | cat`),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('h0')],
  },
  'term: env X=1 git commit, pre-commit bash exec h0': {
    line: ST(`env X=1 ${COMMIT}`),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('h0')],
  },
  'term: sh with INT trap over git commit, pre-commit bash exec h0': {
    line: TRAPPED(COMMIT),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('h0')],
  },
  'term: sh with INT trap over git commit, pre-commit bash exec hdef': {
    line: TRAPPED(COMMIT),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('hdef')],
  },
  'term: sh with INT trap over git commit, pre-commit sh -c exec h0': {
    line: TRAPPED(COMMIT),
    host: 'term',
    hook: ['pre-commit', "#!/bin/bash\nsh -c 'exec node h0.cjs'\n"],
  },
  // Right on main, and stays so.
  'term: xargs git commit, pre-commit bash exec h0': {
    line: ST('printf next | xargs git commit -q -m'),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('h0')],
  },
  'term: git commit, pre-commit bash exec hdef': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('hdef')],
  },
  'term: git commit, pre-commit bash waits for h0': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['pre-commit', BASH_WAIT('h0')],
  },
  'term: git commit, pre-commit bash waits for h130': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['pre-commit', BASH_WAIT('h130')],
  },
  'term: git commit, pre-commit bash waits for hdef': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['pre-commit', BASH_WAIT('hdef')],
  },
  'term: git push, pre-push bash waits for h0': {
    line: ST('git push -q origin main'),
    host: 'term',
    hook: ['pre-push', BASH_WAIT('h0')],
  },
  'term: sh with INT trap over git commit, pre-commit bash exec h0, SIGTERM': {
    line: TRAPPED(COMMIT),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('h0')],
    signal: 'SIGTERM',
  },
  "term: sh with trap '' INT over git commit, pre-commit bash exec h0": {
    line: `sh -c 'trap "" INT; ${COMMIT}; echo st=$?'`,
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('h0')],
  },
  'term: sh with INT trap over xargs node h0': {
    line: TRAPPED("printf '1\\n2\\n' | xargs -n1 node h0.cjs"),
    host: 'term',
  },
  'term: sh with INT trap over timeout --foreground node h0': {
    line: TRAPPED('timeout --foreground 20 node h0.cjs'),
    host: 'term',
  },
  'term: a pipeline of sleeps': {
    line: ST('echo UP; sleep 2 | sleep 2'),
    host: 'term',
  },
  'proc: sh over git commit, pre-commit bash exec h0': {
    line: ST(COMMIT),
    host: 'proc',
    hook: ['pre-commit', BASH_EXEC('h0')],
  },
  'proc: sh with INT trap over xargs node h0, the sh alone': {
    line: `trap 'echo t' INT; printf '1\\n2\\n' | xargs -n1 node h0.cjs; echo st=$?`,
    host: 'proc',
    pid: true,
  },
};

const ENV = {
  GIT_AUTHOR_NAME: 'a',
  GIT_AUTHOR_EMAIL: 'a@b.c',
  GIT_COMMITTER_NAME: 'a',
  GIT_COMMITTER_EMAIL: 'a@b.c',
  GIT_CONFIG_NOSYSTEM: '1',
};
const GNU_TIMEOUT = ['/usr/bin/gnutimeout', '/usr/bin/timeout'].find(
  (path) => existsSync(path) && spawnSync(path, ['--version']).stdout?.toString().includes('GNU'),
);

let root = '';
let port = 0;
let closeServer = (): Promise<void> => Promise.resolve();
const fs = new MemoryFsSync();
const view = linkView(fs);
let rifty: typeof nodeSpawn = nodeSpawn;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'group-signal-'));
  // The live shells find GNU timeout as `timeout`.
  mkdirSync(join(root, 'bin'));
  if (GNU_TIMEOUT) symlinkSync(GNU_TIMEOUT, join(root, 'bin', 'timeout'));
  await import('../../packages/runtime-js/src/builtins/index.ts');
  await import('../../packages/runtime-js/src/module-loader/loader.ts');
  setSyncMirror(view);
  installChildCommandExecutor(createShellChildCommands({ fileSystem: () => view }));
  rifty = (await import('../../packages/runtime-js/src/builtins/child_process.ts'))
    .spawn as unknown as typeof nodeSpawn;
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

let serial = 0;
/** What a shell above would read of the row, and what it left. */
async function outcome(row: Row, live: boolean): Promise<string> {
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
  const signal = row.signal ?? 'SIGINT';
  const at = row.at ?? 'UP';
  /** `sh -c line` as a program: its output, then how it ended. */
  const run = (line: string, key = false, pid = false) =>
    new Promise<string>((done) => {
      const spawn = live ? nodeSpawn : rifty;
      const child = spawn(row.host === 'term' && live && key ? 'bash' : 'sh', ['-c', line], {
        cwd: dir,
        env,
        detached: live,
      });
      child.stdin?.end();
      let out = '';
      let sent = false;
      const read = (chunk: unknown) => {
        out += chunk;
        if (!key || sent || !out.includes(at)) return;
        sent = true;
        const id = child.pid as number;
        if (live) process.kill(pid ? id : -id, signal);
        else globalProcessManager.signal(id, signal, !pid);
      };
      child.stdout?.on('data', read);
      child.stderr?.on('data', read);
      child.on('close', (code, end) => done(`${out}\n[${code ?? end}]`));
    });
  /** The terminal's typed line. */
  const term = async (line: string) => {
    const controller = new AbortController();
    const foreground = new ForegroundPrograms(() => controller.abort());
    let out = '';
    let sent = false;
    const read = (chunk: string) => {
      out += chunk;
      if (sent || !out.includes(at)) return;
      sent = true;
      foreground.send(signal);
    };
    const start = (name: string) => (path: string, argv: readonly string[], ctx: CommandContext) =>
      new Promise<ProcessExit>((resolve) => {
        const child = rifty(name, [path, ...argv], { cwd: ctx.cwd, env: ctx.env });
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
    return `${out}\n[${exitCode}]`;
  };

  for (const [name, exit] of Object.entries(PROGRAMS)) put(join(dir, `${name}.cjs`), program(exit));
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
  const out =
    row.host === 'term' && !live ? await term(row.line) : await run(row.line, true, row.pid);
  const status = /st=(\d+)/.exec(out)?.[1];
  const end = /\[([^\]]+)\]$/.exec(out)![1]!;
  const died = { SIGINT: '130', SIGTERM: '143' }[end] ?? end;
  const left =
    row.hook?.[0] === 'pre-push'
      ? spawnSync('git', ['rev-parse', '-q', '--verify', 'refs/heads/main'], { cwd: remote })
          .status === 0
        ? 'pushed'
        : 'not pushed'
      : `log: ${(await run('git log -1 --format=%s')).split('\n')[0]}`;
  return [
    status === undefined ? `line ${died}` : `st=${status}`,
    left,
    ...(/(^|\n)t\n/.test(out) ? ['trap ran'] : []),
    `${out.split('UP').length - 1} started`,
  ].join(', ');
}

describe('a command of the shell dies of its foreground signal', () => {
  for (const [name, row] of Object.entries(ROWS)) {
    const push = row.hook?.[0] === 'pre-push';
    const skip =
      (push && !gitHttpBackendAvailable()) || (row.line.includes('timeout') && !GNU_TIMEOUT);
    it.skipIf(skip)(name, async () => {
      expect(await outcome(row, false)).toBe(await outcome(row, true));
    });
  }
});
