/**
 * A command of the shell that is a program elsewhere (`git`, `xargs`, `sleep`) dies of its line's
 * foreground signal, whatever the programs under it make of it (A33). Each row runs twice, live and
 * in rifty, and the two must agree: the status a shell reads, the commit or push made, what was
 * printed (the programs under a dead command too), the lock files left in `.git`.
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
interface Row {
  readonly line: string;
  readonly host: Host;
  /** This program, as the `tool` of an installed package (`npx tool`). */
  readonly bin?: keyof typeof PROGRAMS;
  /** The hook and its body; `push`: `pre-push`, a remote. */
  readonly hook?: readonly [name: string, body: string];
  readonly signal?: SignalName;
  /** Only the line's own pid (`proc`). */
  readonly pid?: boolean;
  /** The key when this is printed (default `UP`, a program's). A line that prints none gets none. */
  readonly at?: string;
  /** The key this much after `at`: for a line whose `echo` prints it. */
  readonly later?: number;
}

const BASH_EXEC = (p: string) => `#!/bin/bash\nexec node ${p}.cjs\n`;
/** The `:` keeps bash there, its own status aside. */
const BASH_WAIT = (p: string) => `#!/bin/bash\nnode ${p}.cjs\n:\n`;
const COMMIT = 'git commit -q -m next';
const ST = (cmd: string) => `${cmd}; echo st=$?`;
const DEAF = (cmd: string) => `sh -c 'trap "" INT; ${cmd}; echo st=$?'`;
const TRAPPED = (cmd: string, shell = 'sh') =>
  `${shell} -c 'trap "echo t" INT; ${cmd}; echo st=$?'`;
const NPX = 'npx --no-install tool';
const LINTS =
  '#!/bin/bash\ngit diff --cached --name-only | xargs node h0.cjs || exit 1\necho linted >&2\n';
/** A push's hook is deaf where git is. */
const HEARS = "#!/bin/bash\ntrap 'echo caught >&2; exit 1' INT\nnode h0.cjs\necho deaf >&2\n";
/** Its clean-up is a file removed and a word. */
const CLEANS = (shell: string, first: string) =>
  `#!/bin/${shell}\ntrap '${first}; rm -f hook.lock; echo cleaned >&2; exit 1' INT\ntouch hook.lock\nnode hdef.cjs\n`;
const IGNORES =
  "#!/bin/bash\ntouch hook.lock\ntrap '' INT\nnode h0.cjs\ntrap - INT\nrm -f hook.lock\necho released >&2\n";

const ROWS: Record<string, Row> = {
  // The command lived on and read its hook's status, as main does.
  'term: git commit, pre-commit bash exec h0': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('h0')],
  },
  "term: sh with trap '' INT over git commit, pre-commit bash exec h0, SIGTERM": {
    line: DEAF(COMMIT),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('h0')],
    signal: 'SIGTERM',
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
  // What the command shares with others stays theirs: its programs' output, its shell's own state,
  // a signal it was started ignoring, its own clean-up.
  'term: git commit, pre-commit bash exec says': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('says')],
  },
  'term: git commit, pre-commit bash with a trap of its own': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['pre-commit', "#!/bin/bash\ntrap 'echo cleaned >&2; exit 1' INT\nnode hdef.cjs\n"],
  },
  'term: git push, pre-push bash exec says': {
    line: ST('git push -q origin main'),
    host: 'term',
    hook: ['pre-push', BASH_EXEC('says')],
  },
  'term: git commit -a, pre-commit bash waits for hdef': {
    line: ST('echo c > a; git commit -q -a -m next'),
    host: 'term',
    hook: ['pre-commit', BASH_WAIT('hdef')],
  },
  "term: sh with trap '' INT over env git commit, pre-commit bash exec h0": {
    line: DEAF(`env X=1 ${COMMIT}`),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('h0')],
  },
  // The hook's bash and its xargs, as main has them: no commit.
  "term: sh with trap '' INT over git commit, pre-commit bash of xargs node h0": {
    line: DEAF(COMMIT),
    host: 'term',
    hook: ['pre-commit', LINTS],
  },
  'term: git commit, pre-commit bash of xargs node h0': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['pre-commit', LINTS],
  },
  'term: cd in a ( ), no key': { line: 'mkdir s; (cd s; pwd); pwd', host: 'term' },
  'term: cd in a $( ), no key': { line: 'mkdir s; x=$(cd s; pwd); echo $x; pwd', host: 'term' },
  'term: cd in a pipeline, no key': { line: 'mkdir s; cd s | cat; pwd', host: 'term' },
  'term: cd in a ( ) of a sh -c, no key': {
    line: "mkdir s; sh -c '(cd s; cd ..; cd -); pwd'",
    host: 'term',
  },
  'term: a file cleared in a ( ) after cd, no key': {
    line: 'mkdir s; echo > s/x; (cd s && rm -rf *); ls',
    host: 'term',
  },
  // A hook cleans up to its end, whatever it does with its trap meanwhile.
  'term: git commit, pre-commit bash drops its trap in the action': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['pre-commit', CLEANS('bash', 'trap - INT')],
  },
  'term: git commit, pre-commit sh drops its trap in the action': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['pre-commit', CLEANS('sh', 'trap - INT')],
  },
  'term: sh with INT trap over git commit, pre-commit bash drops its trap in the action': {
    line: TRAPPED(COMMIT),
    host: 'term',
    hook: ['pre-commit', CLEANS('bash', 'trap - INT')],
  },
  'term: sh with INT trap over git commit, post-commit bash ignores INT, then does not': {
    line: TRAPPED(COMMIT),
    host: 'term',
    hook: ['post-commit', IGNORES],
  },
  'term: bash with INT trap over git commit, pre-commit bash ignores INT, then does not': {
    line: TRAPPED(COMMIT, 'bash'),
    host: 'term',
    hook: ['pre-commit', `${IGNORES}exit 1\n`],
  },
  // npx waits for its program, and dies of the key as git does.
  'term: npx, h0': { line: ST(NPX), host: 'term', bin: 'h0' },
  'term: npx, h130': { line: ST(NPX), host: 'term', bin: 'h130' },
  'term: npx, hdef': { line: ST(NPX), host: 'term', bin: 'hdef' },
  'term: npx, says': { line: ST(NPX), host: 'term', bin: 'says' },
  'term: npx, h0, no key': { line: ST(NPX), host: 'term', bin: 'h0', at: 'none' },
  'term: npx && …, h0': { line: `${NPX} && echo on`, host: 'term', bin: 'h0' },
  'term: sh over npx, h0': { line: `sh -c '${ST(NPX)}'`, host: 'term', bin: 'h0' },
  'term: sh over npx, h130': { line: `sh -c '${ST(NPX)}'`, host: 'term', bin: 'h130' },
  'term: sh with INT trap over npx, h0': { line: TRAPPED(NPX), host: 'term', bin: 'h0' },
  'term: sh with INT trap over npx, h130': { line: TRAPPED(NPX), host: 'term', bin: 'h130' },
  'term: sh with INT trap over npx, hdef': { line: TRAPPED(NPX), host: 'term', bin: 'hdef' },
  // node takes an ignored INT back, so npx does not inherit it, as git does.
  "term: sh with trap '' INT over npx, h0": { line: DEAF(NPX), host: 'term', bin: 'h0' },
  "term: sh with trap '' INT over git push, pre-push bash with a trap of its own": {
    line: DEAF('git push -q origin main'),
    host: 'term',
    hook: ['pre-push', HEARS],
  },
  'term: sh with INT trap over git push, pre-push bash exec h0': {
    line: TRAPPED('git push -q origin main'),
    host: 'term',
    hook: ['pre-push', BASH_EXEC('h0')],
  },
  'term: git commit, pre-commit bash exec h0, SIGWINCH': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('h0')],
    signal: 'SIGWINCH',
  },
  // npx is a node, which a SIGPIPE does not end; git dies of it.
  'term: timeout --foreground -p -s PIPE over npx, stays': {
    line: ST(`timeout --foreground -p -s PIPE 1 ${NPX}`),
    host: 'term',
    bin: 'stays',
    at: 'none',
  },
  'term: timeout --foreground -p -s PIPE over git commit, pre-commit bash exec h0': {
    line: ST(`timeout --foreground -p -s PIPE 0.5 ${COMMIT}`),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('h0')],
    at: 'none',
  },
  'term: sh with INT trap over env npx, h0': {
    line: TRAPPED(`env A=1 ${NPX}`),
    host: 'term',
    bin: 'h0',
  },
  'term: sh whose exec is npx, h0': { line: ST(`sh -c 'exec ${NPX}'`), host: 'term', bin: 'h0' },
  'term: sh with INT trap over npx, h0, SIGTERM': {
    line: TRAPPED(NPX),
    host: 'term',
    bin: 'h0',
    signal: 'SIGTERM',
  },
  'term: timeout --foreground -p over npx, h0': {
    line: ST(`timeout --foreground -p 1 ${NPX}`),
    host: 'term',
    bin: 'h0',
    at: 'none',
  },
  // On main the line's status, the commit and the push are right too.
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
    line: DEAF(COMMIT),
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
    line: ST('echo UP; sleep 5 | sleep 5'),
    host: 'term',
    later: 200,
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
  // The live npx asks nobody.
  npm_config_update_notifier: 'false',
  npm_config_offline: 'true',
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
interface Ran {
  readonly stdout: string;
  readonly stderr: string;
  /** Its status, or the signal it died of. */
  readonly end: string;
}
/** What a shell above would read of the row, and what it left. */
async function outcome(row: Row, live: boolean) {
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
    const source = `#!/usr/bin/env node\n${program(PROGRAMS[row.bin], 4000)}`;
    put(join(dir, 'package.json'), '{}');
    put(join(dir, 'node_modules/tool/package.json'), '{"name":"tool","bin":"tool.js"}');
    put(join(dir, 'node_modules/.bin/tool'), source, 0o755);
  }
  const out =
    row.host === 'term' && !live ? await term(row.line) : await run(row.line, true, row.pid);
  const died = { SIGINT: '130', SIGTERM: '143' }[out.end] ?? out.end;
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
    stderr: said(out.stderr),
    locks: said((await run('ls -A . .git')).stdout).filter((name) => name.endsWith('.lock')),
  };
}

describe('a command of the shell dies of its foreground signal', () => {
  for (const [name, row] of Object.entries(ROWS)) {
    const push = row.hook?.[0] === 'pre-push';
    const skip =
      (push && !gitHttpBackendAvailable()) || (row.line.includes('timeout') && !GNU_TIMEOUT);
    it.skipIf(skip)(name, async () => {
      expect(await outcome(row, false)).toEqual(await outcome(row, true));
    });
  }
});
