/**
 * A program's `sh -c` line over a command that waits for a program (git over its hook): a signal to
 * the line's group, to the command, or to the program reaches them as live processes (A33). Live
 * bash, dash, git and Node in a process group of their own, against rifty's in-process host
 * (`child_process.spawn('sh', …)`; the signal through the kernel, its group is the pid's tree).
 * The rows of hooks under a trap are PR #2299's (B43's review), moved here.
 */
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SignalName } from '@riftydev/io';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { globalProcessManager } from '../../packages/kernel/src/index.ts';
import { installChildCommandExecutor } from '../../packages/runtime-js/src/internal/index.ts';
import { syncChildHandler } from '../../packages/runtime-js/src/ipc/exec-sync-handler.ts';
import {
  type SyncChildRequest,
  decodeSyncChildFrame,
} from '../../packages/runtime-js/src/ipc/sync-child-frame.ts';
import { createShellChildCommands } from '../../packages/shell/src/child-commands.ts';
import { Shell } from '../../packages/shell/src/index.ts';
import type { CommandContext, ProcessExit } from '../../packages/shell/src/types.ts';
import {
  gitHttpBackendAvailable,
  startGitServer,
} from '../../packages/shell/tests/_git-http-server.ts';
import { MemoryFsSync, linkView, setSyncMirror } from '../../packages/vfs/src/internal/index.ts';
import { ForegroundPrograms } from '../../packages/workbench/src/glue/foreground-programs.ts';
import { processTable } from '../../packages/workbench/src/glue/shell-processes.ts';
import { liveReadings } from './live-readings.ts';

const LISTEN = (exit: string) =>
  `for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { console.error('heard'); ${exit}; });`;
/** `h0` exits 0 of the key, `hdef` dies of it; unheard, each ends with 9. `count`: how many it got. */
const PROGRAMS: Record<string, string> = {
  h0: LISTEN('process.exit(0)'),
  hdef: '',
  slow: 'setTimeout(() => process.exit(0), 300);',
  // Outlives a `timeout 1` before it: unheard, it ends with 9 after ten seconds.
  late: `${LISTEN('process.exit(0)')}\nsetTimeout(() => process.exit(9), 10_000);`,
  count: `let n = 0; for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { n++; });
process.on('exit', () => console.error('got ' + n));
setTimeout(() => process.exit(0), 600);`,
};
const program = (body: string) =>
  `${body}\n${body === PROGRAMS.late ? '' : 'setTimeout(() => process.exit(9), 1000);\n'}console.error('UP', process.pid, process.ppid);\n`;

interface Row {
  /** The line of `sh -c`, of `bash -c` when it starts with `bash:`; `git:` git itself, spawned. */
  readonly line: string;
  readonly hook?: readonly [name: string, body: string];
  /** None: no signal at all. */
  readonly signal?: SignalName | null;
  /** `sh`: the line's pid alone; `command`: the git above the hook's program; `program`: its own. */
  readonly pid?: 'sh' | 'command' | 'program';
  /** What the program's parent is, and that one's parent. */
  readonly tree?: true;
  /** The terminal's typed line (Workbench `ForegroundPrograms`); live: `bash -c`, its group. */
  readonly term?: true;
  /** Beside it, in the same process, an independent sh over its own git with a slow hook: no signal of its own. */
  readonly pair?: true;
  /** Files of the line: an executable sh file, its `#!` and body. */
  readonly file?: readonly [path: string, text: string];
}

const COMMIT = 'git commit -q -m second';
const PUSH = 'git push -q origin main';
const TRAP = (cmd: string) => `trap 'echo trapped' INT; ${cmd}; echo on`;
const PLAIN = (cmd: string) => `${cmd}; echo st=$?`;
const INNER = (cmd: string) => `bash:sh -c '${cmd}'; echo st=$?`;
const BASH_EXEC = ['pre-commit', '#!/bin/bash\nexec node h0.cjs\n'] as const;

const ROWS: Record<string, Row> = {};
for (const hook of ['pre-commit', 'commit-msg', 'pre-push'])
  for (const shebang of ['#!/bin/bash', '#!/usr/bin/env bash', '#!/bin/sh'])
    for (const body of ['exec node h0.cjs', 'node h0.cjs'])
      ROWS[`${hook} of ${shebang}, \`${body}\`, under a sh with an INT trap`] = {
        line: TRAP(hook === 'pre-push' ? PUSH : COMMIT),
        hook: [hook, `${shebang}\n${body}\n`],
      };
for (const [shell, wrap] of [
  ['sh', PLAIN],
  ['sh with an INT trap', TRAP],
  ['sh in bash', INNER],
] as const) {
  for (const [signal, pid] of [
    ['SIGINT', undefined],
    ['SIGINT', 'sh'],
    ['SIGINT', 'command'],
    ['SIGINT', 'program'],
    ['SIGTERM', undefined],
  ] as const)
    for (const [name, hook] of [
      ['bash exec h0', BASH_EXEC],
      ['bash exec hdef', ['pre-commit', '#!/bin/bash\nexec node hdef.cjs\n']],
    ] as const)
      ROWS[
        `${shell} over git commit, pre-commit ${name}, ${signal}${pid ? ` to the ${pid}` : ''}`
      ] = {
        line: wrap(COMMIT),
        hook,
        signal,
        pid,
      };
}
// Other signals to the group: which git dies of, and which its hook's program (Node) outlives.
for (const signal of ['SIGHUP', 'SIGQUIT', 'SIGPIPE', 'SIGUSR1', 'SIGUSR2', 'SIGALRM'] as const)
  for (const [shell, wrap] of [
    ['sh', PLAIN],
    ['sh with an INT trap', TRAP],
  ] as const)
    ROWS[`${shell} over git commit, pre-commit bash exec h0, ${signal}`] = {
      line: wrap(COMMIT),
      hook: BASH_EXEC,
      signal,
    };
// A program's `bash -c` as its `sh -c`.
for (const [shell, line] of [
  ['bash', `bash:${PLAIN(COMMIT)}`],
  ['bash with an INT trap', `bash:${TRAP(COMMIT)}`],
] as const)
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    ROWS[`${shell} over git commit, pre-commit bash exec h0, ${signal}`] = {
      line,
      hook: BASH_EXEC,
      signal,
    };
// `timeout` in the line signals what it runs: git dies of it too, whatever its hook makes of it.
for (const [form, line] of [
  ['timeout', `timeout 1 ${COMMIT}`],
  ['timeout --preserve-status', `timeout --preserve-status 1 ${COMMIT}`],
  ['timeout --preserve-status -s INT', `timeout --preserve-status -s INT 1 ${COMMIT}`],
] as const)
  for (const hook of ['pre-commit', 'post-commit'])
    for (const body of ['exec node late.cjs', 'node late.cjs'])
      ROWS[`${form} over git commit in a sh, ${hook} \`${body}\``] = {
        line: PLAIN(line),
        hook: [hook, `#!/bin/bash\n${body}\n`],
        signal: null,
      };
// git in the place of the sh (`exec`): a signal to the sh's pid is git's, whose trap is gone.
for (const [shell, line] of [
  ['sh', `exec ${COMMIT}`],
  ['sh with an INT trap', `trap 'echo trapped' INT; exec ${COMMIT}`],
  ["sh under trap '' INT", `trap '' INT; exec ${COMMIT}`],
  ['sh that execs a bash first', `exec bash -c 'exec ${COMMIT}'`],
] as const)
  for (const pid of [undefined, 'sh', 'program'] as const)
    ROWS[
      `${shell}, exec git commit, pre-commit bash exec h0, SIGINT${pid ? ` to the ${pid}` : ''}`
    ] = { line, hook: BASH_EXEC, pid };
// What git tells of a hook that died: nothing of INT and QUIT, `trap '' INT` or not.
for (const [shell, wrap] of [
  ['sh', PLAIN],
  ["sh under trap '' INT", (cmd: string) => `trap '' INT; ${PLAIN(cmd)}`],
] as const)
  for (const signal of ['SIGINT', 'SIGQUIT', 'SIGTERM', 'SIGKILL'] as const)
    ROWS[`${shell} over git commit, pre-commit bash exec hdef, ${signal} to the program alone`] = {
      line: wrap(COMMIT),
      hook: ['pre-commit', '#!/bin/bash\nexec node hdef.cjs\n'],
      signal,
      pid: 'program',
    };
// A git killed hard: its hook goes on, to its next programs too.
for (const body of [
  'exec node slow.cjs',
  'node slow.cjs; echo hook:$? >&2',
  'node slow.cjs; node slow.cjs; echo hook:$? >&2',
])
  ROWS[`sh over git commit, SIGKILL to git alone, pre-commit \`${body}\``] = {
    line: PLAIN(COMMIT),
    hook: ['pre-commit', `#!/bin/bash\n${body}\n`],
    signal: 'SIGKILL',
    pid: 'command',
  };
// A bash hook's own INT trap.
for (const [shell, wrap] of [
  ['sh', PLAIN],
  ['sh with an INT trap', TRAP],
] as const)
  ROWS[`${shell} over git commit, a bash pre-commit with an INT trap of its own over hdef`] = {
    line: wrap(COMMIT),
    hook: [
      'pre-commit',
      "#!/bin/bash\ntrap 'echo cleaned >&2; exit 1' INT\nnode hdef.cjs\necho rest >&2\n",
    ],
  };
// git as the program itself (`spawn('git', …)`): its pid is git's.
for (const pid of [undefined, 'sh'] as const)
  ROWS[`git spawned, pre-commit bash exec h0, SIGINT${pid ? ' to its pid' : ''}`] = {
    line: `git:${COMMIT}`,
    hook: BASH_EXEC,
    pid,
  };
// One delivery: the hook's program hears each signal once, to the group or to its own pid.
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  for (const pid of [undefined, 'program'] as const)
    ROWS[
      `one delivery: a hook's program counts ${signal}${pid ? ' to its pid' : ' to the group'}`
    ] = {
      line: TRAP(COMMIT),
      hook: ['pre-commit', '#!/bin/bash\nexec node count.cjs\n'],
      signal,
      pid,
    };
// A sh file typed at the terminal runs as a process of its own: a program's sh, its trap there.
for (const shebang of ['#!/bin/sh', '#!/bin/bash'])
  ROWS[
    `the terminal: ./rel.sh of ${shebang} with an INT trap over git commit, pre-commit bash exec h0`
  ] = {
    line: './rel.sh; echo line=$?',
    term: true,
    file: ['rel.sh', `${shebang}\ntrap 'echo trapped' INT\n${COMMIT}\necho st=$?\n`],
    hook: BASH_EXEC,
  };
// Two independent lines in one process: the signal to one group, the other notices nothing.
for (const term of [false, true])
  ROWS[
    `two sh lines at once${term ? ' at two terminals' : ''}: SIGINT to one, over git commit with an INT trap`
  ] = {
    // At a terminal, a typed sh of its own (an interactive line reads a trap otherwise).
    line: term ? `sh -c 'trap "echo trapped" INT; ${COMMIT}; echo on'` : TRAP(COMMIT),
    hook: BASH_EXEC,
    pair: true,
    ...(term && { term: true }),
  };
ROWS["the tree: the hook's program under git, git under the sh"] = {
  line: PLAIN(COMMIT),
  hook: BASH_EXEC,
  signal: null,
  tree: true,
};
for (const [form, line] of [
  ['`exec`', `exec ${COMMIT}`],
  ["`trap '' INT`, `exec`", `trap '' INT; exec ${COMMIT}`],
  ['an INT trap, `exec`', `trap 'echo trapped' INT; exec ${COMMIT}`],
] as const)
  ROWS[`the tree: the hook's program under a git in the place of the sh (${form})`] = {
    line,
    hook: BASH_EXEC,
    signal: null,
    tree: true,
  };
// No git: a program's line goes as on main. A bash file that `exec`s its program: a `bash -c` gives its place to its last command,
// so the program is the process that was started; any other shell stays above it.
for (const [form, line] of [
  ['bash -c, its one command', 'bash:./start.sh'],
  ['bash -c, its one command, assigned', 'bash:X=1 ./start.sh'],
  ['bash -c, its one command, by `bash`', 'bash:bash start.sh'],
  ['bash -c, its last command', 'bash:true && ./start.sh'],
  ['bash -c, redirected', 'bash:./start.sh 2>&1'],
  ['bash -c, then more', `bash:${PLAIN('./start.sh')}`],
  ['bash -c with an INT trap', "bash:trap 'echo trapped' INT; ./start.sh"],
  ['sh -c, its one command', './start.sh'],
  ['sh -c, then more', PLAIN('./start.sh')],
] as const)
  for (const [signal, pid] of [
    ['SIGTERM', 'sh'],
    ['SIGINT', 'sh'],
    ['SIGTERM', undefined],
  ] as const)
    ROWS[`a bash file that execs h0 in ${form}, ${signal}${pid ? ' to its pid' : ''}`] = {
      line,
      file: ['start.sh', '#!/bin/bash\nexec node h0.cjs\n'],
      signal,
      pid,
    };
// What a bash file's `$$` is good for: no git in the line. (`$PPID` and `$BASHPID` are refused by name.)
for (const shell of ['sh', 'bash'])
  for (const [what, body] of [
    ['a pid file and `kill -0`', 'echo $$ >p; kill -0 $(cat p); echo zero:$?'],
    [
      'the `$$` of two bashes',
      "a=$(bash -c 'echo $$'); b=$(bash -c 'echo $$'); [ $a = $b ]; echo same:$?",
    ],
    ['`kill $$`', 'kill $$; sleep 0.1; echo on'],
    ['`kill $$` with an EXIT trap', "trap 'echo bye' EXIT; kill $$; sleep 0.1; echo on"],
    ['`kill -INT $$` with a trap', "trap 'echo caught' INT; kill -INT $$; echo on"],
    ['`ps`', 'ps -A -o pid --no-headers | grep -cw $$; echo on'],
  ] as const)
    ROWS[`a bash file in ${shell} -c, its \`$$\`: ${what}`] = {
      line: `${shell === 'bash' ? 'bash:' : ''}${PLAIN('./start.sh')}`,
      file: ['start.sh', `#!/bin/bash\n${body}\n`],
      signal: null,
    };
// The number of a bash that is gone: the next one is no target of its pid file.
for (const [what, body] of [
  ['starts again', '[ -f p ] && kill "$(cat p)"; echo $$ >p; echo started'],
  ['stops', 'if [ -f p ]; then kill "$(cat p)"; rm p; echo stopped; else echo $$ >p; fi'],
])
  ROWS[`a bash file that ${what} by the pid file of an earlier one, in two sh -c`] = {
    line: PLAIN('./start.sh; sh -c ./start.sh'),
    file: ['start.sh', `#!/bin/bash\n${body}\n`],
    signal: null,
  };
// The same place taken by git.
for (const pid of [undefined, 'sh'] as const)
  ROWS[
    `bash -c, git commit its one command, pre-commit bash exec h0, SIGINT${pid ? ' to its pid' : ''}`
  ] = { line: `bash:${COMMIT}`, hook: BASH_EXEC, pid };
ROWS["the tree: the hook's program under a git that is the whole `bash -c`"] = {
  line: `bash:${COMMIT}`,
  hook: BASH_EXEC,
  signal: null,
  tree: true,
};
// A bash of this realm under a sh that traps INT is no process of the machine's: a git in its place is one.
for (const [form, inner] of [
  ['its one command', COMMIT],
  ['its last command', `true && ${COMMIT}`],
  ['its `exec`', `exec ${COMMIT}`],
  ['then more', `${COMMIT}; echo in=$?`],
  ['a bash of its own in it', `bash -c "${COMMIT}"`],
  ['the `exec` of another bash', `exec bash -c "${COMMIT}"`],
] as const)
  for (const pid of [undefined, 'command'] as const)
    ROWS[
      `git commit in a bash -c (${form}) under a sh with an INT trap, pre-commit bash exec h0, SIGINT${pid ? ' to git' : ''}`
    ] = {
      line: `trap 'echo trapped' INT; bash -c '${inner}'; echo st=$?`,
      hook: BASH_EXEC,
      pid,
    };
for (const line of [`bash:bash -c '${COMMIT}'`, `bash:true; ${COMMIT}`])
  ROWS[`${line}, pre-commit bash exec h0, SIGINT to git`] = {
    line,
    hook: BASH_EXEC,
    pid: 'command',
  };
// A hook that commits itself goes on past its own git's hard end.
ROWS['a hook that makes a commit of its own, SIGKILL to the outer git'] = {
  line: PLAIN(COMMIT),
  hook: [
    'pre-commit',
    '#!/bin/bash\nif [ -n "$INNER" ]; then echo inner-hook >&2; exit 0; fi\nnode slow.cjs\nINNER=1 git commit -q -m inner\necho inner:$? >&2\n',
  ],
  signal: 'SIGKILL',
  pid: 'command',
};
// A bash hook that kills itself by its `$$`.
for (const [form, line] of [
  ['git spawned', `git:${COMMIT}`],
  ['git in a sh', PLAIN(COMMIT)],
] as const)
  for (const signal of ['TERM', 'KILL'])
    ROWS[`${form}, a bash pre-commit that does \`kill -${signal} $$\``] = {
      line,
      hook: ['pre-commit', `#!/bin/bash\nkill -${signal} $$\nsleep 0.1\necho rest >&2\n`],
      signal: null,
    };
// The sh alone dies, its git goes on: the hook would pass.
ROWS['sh over git commit, pre-commit bash exec slow, SIGTERM to the sh'] = {
  line: PLAIN(COMMIT),
  hook: ['pre-commit', '#!/bin/bash\nexec node slow.cjs\n'],
  signal: 'SIGTERM',
  pid: 'sh',
};
for (const line of [`exec timeout 20 ${COMMIT}`, `bash:timeout 20 ${COMMIT}`])
  ROWS[`the tree: ${line}`] = { line, hook: BASH_EXEC, signal: null, tree: true };
// No signal: what the line does, as live.
for (const [form, line] of [
  ['a line', PLAIN(COMMIT)],
  ['a subshell', `(${COMMIT}); echo st=$?`],
  ['$( )', `x=$(${COMMIT}; echo in); echo "st=$? $x"`],
  ['a function', `f() { ${COMMIT}; }; f; echo st=$?`],
  ['&&', `${COMMIT} && echo st=0`],
  ['a pipeline', `${COMMIT} | cat; echo st=$?`],
  ['env', `env X=1 ${COMMIT}; echo st=$?`],
  ['an INT trap', TRAP(COMMIT)],
  ['bash', `bash:${COMMIT}; echo st=$?`],
] as const)
  for (const [name, hook] of [
    ['bash exec', BASH_EXEC],
    ['bash', ['pre-commit', '#!/bin/bash\nnode h0.cjs; echo hook:$? >&2\n']],
    ['sh that fails', ['pre-commit', '#!/bin/sh\necho no >&2; exit 3\n']],
  ] as const)
    ROWS[`no signal: ${form} over git commit, a ${name} pre-commit`] = { line, hook, signal: null };

/**
 * Still as on main, each a defect to fix elsewhere: rifty's answer today. Red here = fixed: make it
 * parity. A bash killed by INT to its pid alone ends at once; live bash waits for its
 * child, which never got the signal, and goes on (`backlog/runtime-js/killed-sh-gaps`).
 */
// rifty's sh outlives SIGPIPE and SIGUSR1 (the kernel's default for a listener-less process is Node's),
// dash dies of them; rifty's git does.
const DECLARED: Record<string, string> = {
  'sh over git commit, pre-commit bash exec h0, SIGPIPE':
    'ended 0, st=141, log: first, said ["UP","st=141"]',
  'sh with an INT trap over git commit, pre-commit bash exec h0, SIGPIPE':
    'ended 0, log: first, said ["UP","on"]',
  'sh over git commit, pre-commit bash exec h0, SIGUSR1':
    'ended 0, st=138, log: first, said ["UP","st=138"]',
  'sh with an INT trap over git commit, pre-commit bash exec h0, SIGUSR1':
    'ended 0, log: first, said ["UP","on"]',
  'sh in bash over git commit, pre-commit bash exec h0, SIGINT to the sh':
    'ended SIGINT, log: first, said ["UP"]',
  'sh in bash over git commit, pre-commit bash exec hdef, SIGINT to the sh':
    'ended SIGINT, log: first, said ["UP"]',
  // dash tells of a command killed (`backlog/shell/sh-executor-dash-differences`).
  'sh over git commit, SIGKILL to git alone, pre-commit `exec node slow.cjs`':
    'ended 0, st=137, log: first, said ["UP","st=137"]',
  'sh over git commit, SIGKILL to git alone, pre-commit `node slow.cjs; echo hook:$? >&2`':
    'ended 0, st=137, log: first, said ["UP","hook:0","st=137"]',
  'sh over git commit, SIGKILL to git alone, pre-commit `node slow.cjs; node slow.cjs; echo hook:$? >&2`':
    'ended 0, st=137, log: first, said ["UP","UP","hook:0","st=137"]',
  // A bash of this realm is no process of the machine's: a hook's own trap hears no signal of the
  // group (`backlog/shell/bash-child-after-a-key`).
  'sh over git commit, a bash pre-commit with an INT trap of its own over hdef':
    'ended SIGINT, log: first, said ["UP"]',
  'sh with an INT trap over git commit, a bash pre-commit with an INT trap of its own over hdef':
    'ended 0, log: first, said ["UP","on","rest","trapped"]',
};

// `backlog/runtime-js/killed-sh-gaps`, as on main. A bash file's `exec` takes the place of the shell
// above it, whatever that has to do yet; to the group, that shell dies of the signal all the same.
for (const form of [
  'one command',
  'one command, assigned',
  'one command, by `bash`',
  'last command',
])
  DECLARED[`a bash file that execs h0 in bash -c, its ${form}, SIGTERM`] =
    'ended SIGTERM, log: first, said ["UP","heard"]';
for (const signal of ['SIGTERM', 'SIGINT']) {
  for (const form of ['bash -c, redirected', 'bash -c with an INT trap', 'sh -c, its one command'])
    DECLARED[`a bash file that execs h0 in ${form}, ${signal} to its pid`] =
      'ended 0, log: first, said ["UP","heard"]';
  for (const form of ['bash -c, then more', 'sh -c, then more'])
    DECLARED[`a bash file that execs h0 in ${form}, ${signal} to its pid`] =
      'ended 0, st=0, log: first, said ["UP","heard","st=0"]';
}
// dash's word of a killed command again; a bash goes on after the key (`backlog/shell/bash-child-after-a-key`).
DECLARED['a hook that makes a commit of its own, SIGKILL to the outer git'] =
  'ended 0, st=137, log: inner first, said ["UP","inner-hook","inner:0","st=137"]';
DECLARED[
  'git commit in a bash -c (then more) under a sh with an INT trap, pre-commit bash exec h0, SIGINT'
] = 'ended 0, st=0, log: first, said ["UP","heard","in=130","st=0","trapped"]';
// A bash of this realm is in no table of the machine's: its `$$` is a number of its shell's alone, which
// neither `ps` knows nor `kill`, but for 0 and INT of its own (`backlog/runtime-js/killed-sh-gaps`).
for (const shell of ['sh', 'bash']) {
  const its = `a bash file in ${shell} -c, its \`$$\``;
  DECLARED[`${its}: \`kill $$\``] =
    'ended 0, st=0, log: first, said ["./start.sh: line 2: kill: (#) - No such process","on","st=0"]';
  DECLARED[`${its}: \`kill $$\` with an EXIT trap`] =
    'ended 0, st=0, log: first, said ["./start.sh: line 2: kill: (#) - No such process","bye","on","st=0"]';
  DECLARED[`${its}: \`ps\``] = 'ended 0, st=0, log: first, said ["0","on","st=0"]';
}
// The hook's bash has git's process for its own, as git's has where git is the program started: its
// `$$` ends git. No commit either way.
for (const [signal, code] of [
  ['TERM', 143],
  ['KILL', 137],
] as const) {
  DECLARED[`git spawned, a bash pre-commit that does \`kill -${signal} $$\``] =
    `ended SIG${signal}, log: first, said []`;
  DECLARED[`git in a sh, a bash pre-commit that does \`kill -${signal} $$\``] =
    `ended 0, st=${code}, log: first, said ["rest","st=${code}"]`;
}
// `timeout` in the place of a shell has git for a child, here the same process (as on main).
for (const [line, name] of [
  [`exec timeout 20 ${COMMIT}`, 'sh'],
  [`bash:timeout 20 ${COMMIT}`, 'bash'],
])
  DECLARED[`the tree: ${line}`] =
    `ended 1, log: first, program's parent ${name}, under the sh: false, the sh itself: true, said ["UP"]`;
// git stops with its dead sh.
DECLARED['sh over git commit, pre-commit bash exec slow, SIGTERM to the sh'] =
  'ended SIGTERM, log: first, said ["UP"]';
// As on main: named by what stood there before.
DECLARED["the tree: the hook's program under a git that is the whole `bash -c`"] =
  'ended 1, log: first, program\'s parent bash, under the sh: false, the sh itself: true, said ["UP"]';
// As on main: the process `exec` gave to git is still named `sh` (`backlog/runtime-js/killed-sh-gaps`).
for (const form of ['`exec`', "`trap '' INT`, `exec`", 'an INT trap, `exec`'])
  DECLARED[`the tree: the hook's program under a git in the place of the sh (${form})`] =
    'ended 1, log: first, program\'s parent sh, under the sh: false, the sh itself: true, said ["UP"]';

const ENV = {
  GIT_AUTHOR_NAME: 'a',
  GIT_AUTHOR_EMAIL: 'a@b.c',
  GIT_COMMITTER_NAME: 'a',
  GIT_COMMITTER_EMAIL: 'a@b.c',
  GIT_CONFIG_NOSYSTEM: '1',
};
let root = '';
let port = 0;
let closeServer = (): Promise<void> => Promise.resolve();
const fs = new MemoryFsSync();
const view = linkView(fs);
let rifty: typeof nodeSpawn = nodeSpawn;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'child-sh-signal-'));
  await import('../../packages/runtime-js/src/builtins/index.ts');
  await import('../../packages/runtime-js/src/module-loader/loader.ts');
  // As a host does: a child's parent is this Node, whose own pid the table would reach counting from 2
  // (a process its own parent).
  globalProcessManager.startPidsAt(Date.now());
  setSyncMirror(view);
  installChildCommandExecutor(
    createShellChildCommands({ fileSystem: () => view, processes: processTable }),
  );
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

/** A live process's name and parent, from `/proc`. */
function liveRow(pid: number): { name: string; ppid: number } {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const name = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'));
  const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
  return { name, ppid };
}
function riftyRow(pid: number): { name: string; ppid: number } {
  const row = globalProcessManager.list().find((process) => process.pid === pid);
  return { name: row?.command.split(' ')[0] ?? '?', ppid: row?.ppid ?? -1 };
}

let serial = 0;
/** What a program above would read of the row, and what it left. */
async function outcome(row: Row, live: boolean): Promise<string> {
  const id = ++serial;
  const dir = join(root, `${id}`);
  const env = {
    PATH: process.env.PATH ?? '',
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
  const signal = row.signal === undefined ? 'SIGINT' : row.signal;
  let tree = '';
  const run = (file: string, args: readonly string[], key = false, cwd = dir, onUp?: () => void) =>
    new Promise<string>((done) => {
      const child = (live ? nodeSpawn : rifty)(file, [...args], { cwd, env, detached: live });
      child.stdin?.end();
      let out = '';
      let sent = false;
      const read = (chunk: unknown) => {
        out += chunk;
        const up = /UP (\d+) (\d+)/.exec(out);
        if (up) onUp?.();
        if (!key || sent || !up) return;
        sent = true;
        const sh = child.pid as number;
        const at = live ? liveRow : riftyRow;
        if (row.tree) {
          const parent = at(Number(up[2]));
          tree = `program's parent ${parent.name}, under the sh: ${parent.ppid === sh}, the sh itself: ${Number(up[2]) === sh}`;
        }
        if (signal === null) return;
        // In the place of the line's own shell rifty's git is still named by that.
        const git = (pid: number): number => {
          if (pid === sh || at(pid).name === 'git') return pid;
          if (pid <= 1) throw new Error(`no git above the hook's program in ${row.line}`);
          return git(at(pid).ppid);
        };
        const id =
          row.pid === 'command' ? git(Number(up[2])) : row.pid === 'program' ? Number(up[1]) : sh;
        if (live) process.kill(row.pid ? id : -id, signal);
        else globalProcessManager.signal(id, signal, !row.pid);
      };
      child.stdout?.on('data', read);
      child.stderr?.on('data', read);
      child.on('close', (code, end) => done(`${out}\n[${code ?? end}]`));
    });
  const sh = (line: string) => run('sh', ['-c', line]);
  /** The terminal's typed line: the Workbench's foreground, the kernel's node joining it. */
  const term = async (line: string, key = true, cwd = dir, onUp?: () => void): Promise<string> => {
    const controller = new AbortController();
    const foreground = new ForegroundPrograms(() => controller.abort());
    let out = '';
    let sent = false;
    const read = (chunk: string) => {
      out += chunk;
      if (/UP \d+ \d+/.test(out)) onUp?.();
      if (!key || sent || !/UP \d+ \d+/.test(out)) return;
      sent = true;
      foreground.send(signal ?? 'SIGINT');
    };
    const start = (name: string) => (path: string, argv: readonly string[], ctx: CommandContext) =>
      new Promise<ProcessExit>((resolve) => {
        const child = rifty(name, [path, ...argv], { cwd: ctx.cwd, env: ctx.env });
        child.stdin?.end();
        child.stdout?.on('data', (chunk: Uint8Array) => ctx.stdout.write(chunk));
        child.stderr?.on('data', (chunk: Uint8Array) => ctx.stderr.write(chunk));
        const leave = ctx.foreground?.join((to) =>
          globalProcessManager.signal(child.pid as number, to, true),
        );
        child.on('close', (code, end) => {
          leave?.(end ?? null);
          resolve(
            end ? { code: null, signal: end as SignalName } : { code: code ?? 1, signal: null },
          );
        });
      });
    const shell = new Shell({
      cwd,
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
    return `${out}\n[${exitCode === 130 ? 'SIGINT' : exitCode}]`;
  };

  for (const [name, body] of Object.entries(PROGRAMS)) put(join(dir, `${name}.cjs`), program(body));
  put(join(dir, 'a'), 'a\n');
  await sh('git init -q -b main; git add a; git commit -q -m first');
  put(join(dir, 'a'), 'b\n');
  await sh('git add a');
  const remote = join(dir, 'up.git');
  const push = row.hook?.[0] === 'pre-push';
  if (push) {
    mkdirSync(remote, { recursive: true });
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main'], { cwd: remote, env });
    spawnSync('git', ['config', 'http.receivepack', 'true'], { cwd: remote, env });
    await sh('git commit -q -m second');
    const url = live ? remote : `http://localhost:${port}/${remote.slice(root.length + 1)}`;
    await sh(`git remote add origin ${url}`);
  }
  if (row.hook) put(join(dir, '.git/hooks', row.hook[0]), row.hook[1], 0o755);
  if (row.file) put(join(dir, row.file[0]), row.file[1], 0o755);
  const other = join(root, `${id}-other`);
  if (row.pair) {
    put(join(other, 'slow.cjs'), program('setTimeout(() => process.exit(0), 900);'));
    put(join(other, 'a'), 'a\n');
    await run(
      'sh',
      ['-c', 'git init -q -b main; git add a; git commit -q -m first; echo b >a; git add a'],
      false,
      other,
    );
    put(join(other, '.git/hooks/pre-commit'), '#!/bin/bash\nnode slow.cjs\n', 0o755);
  }
  // The signal comes while the other's hook runs.
  let besideUp = (): void => {};
  const up = new Promise<void>((resolve) => {
    besideUp = resolve;
  });
  const beside = !row.pair
    ? Promise.resolve('')
    : row.term && !live
      ? term('git commit -q -m other; echo st=$?', false, other, besideUp)
      : run(
          row.term ? 'bash' : 'sh',
          ['-c', 'git commit -q -m other; echo st=$?'],
          false,
          other,
          besideUp,
        );
  if (row.pair) await up;
  const [, how, text] = /^(?:(bash|git):)?(.*)$/s.exec(row.line)!;
  const out =
    row.term && !live
      ? await term(text!)
      : row.term
        ? await run('bash', ['-c', text!], true)
        : how === 'git'
          ? await run('git', text!.split(' ').slice(1), true)
          : await run(how ?? 'sh', ['-c', text!], true);
  const besideSaid = (await beside)
    .replace(/UP \d+ \d+/g, 'UP')
    .replace(/\s+/g, ' ')
    .trim();
  const otherLog = row.pair
    ? ` | beside: ${besideSaid}, log: ${(await run('sh', ['-c', 'git log --format=%s'], false, other)).split('\n\n')[0]!.replace(/\n/g, ' ')}`
    : '';
  const status = /st=(\d+)/.exec(out)?.[1];
  const end = /\[([^\]]+)\]$/.exec(out)![1]!;
  const left = push
    ? spawnSync('git', ['rev-parse', '-q', '--verify', 'refs/heads/main'], { cwd: remote })
        .status === 0
      ? 'pushed'
      : 'not pushed'
    : `log: ${(await sh('git log --format=%s')).split('\n\n')[0]!.replace(/\n/g, ' ')}`;
  const said = out
    .replace(/UP \d+ \d+/g, 'UP')
    .replace(/ws:\/\/\S+/g, 'ws://…')
    .replace(/kill: \(\d+\)/g, 'kill: (#)')
    .replace(/\n\[[^\]]+\]$/, '');
  return [
    `ended ${end}`,
    ...(status === undefined ? [] : [`st=${status}`]),
    left,
    ...(tree ? [tree] : []),
    `said ${JSON.stringify(said.split('\n').filter(Boolean).sort())}`,
  ]
    .join(', ')
    .concat(otherLog);
}

const { live } = liveReadings<string>(
  join(import.meta.dirname, 'fixtures/shell-command-in-child-sh.json'),
);

// One at a time: after each row the machine's process table is empty.
describe.sequential(
  "a program's sh over a command that waits for a program, signalled or not",
  () => {
    for (const [name, row] of Object.entries(ROWS)) {
      const skip = row.hook?.[0] === 'pre-push' && !gitHttpBackendAvailable();
      it.skipIf(skip)(name, async () => {
        const real = await live(name, () => outcome(row, true));
        const rifty = await outcome(row, false);
        if (process.env.A33_SHOW) console.log(`ROW ${name}\n  live  ${real}\n  rifty ${rifty}`);
        // parity: none for a declared row — rifty's answer today; red here = fixed, make it parity.
        expect(rifty).toBe(DECLARED[name] ?? real);
        // git's process ends with it, whatever ended it.
        expect(globalProcessManager.list().map(({ command }) => command)).toEqual([]);
      });
    }

    // The same tree where the caller blocks (`spawnSync`, `execSync`): its child is started elsewhere.
    it("the tree of a spawnSync: the hook's program under git, git under the sh", async () => {
      const cwd = '/sync';
      const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
      const ask = syncChildHandler();
      const caller = { callerPid: 1 };
      const sh = async (line: string): Promise<string> => {
        const request: SyncChildRequest = {
          file: 'sh',
          args: ['-c', line],
          cwd,
          env: { PATH: '/usr/bin:/bin', HOME: '/', ...ENV },
          stdin: 'ignore',
          inputParts: 0,
          output: ['pipe', 'pipe'],
          timeout: 0,
          maxBuffer: 0,
          killSignal: 'SIGTERM',
        };
        let out = '';
        for (let payload: SyncChildRequest | null = request; ; payload = null) {
          const frame = decodeSyncChildFrame((await ask(payload, caller)) as Uint8Array);
          for (const { bytes } of frame.chunks) out += text(bytes);
          if (frame.end) return out;
        }
      };
      fs.mkdirSync(cwd, { recursive: true });
      await sh('git init -q -b main; echo a >a; git add a');
      const hook = '#!/bin/bash\nexec ps -A -o pid,ppid --no-headers >&2\n';
      fs.mkdirSync(`${cwd}/.git/hooks`, { recursive: true });
      fs.writeFileSync(`${cwd}/.git/hooks/pre-commit`, new TextEncoder().encode(hook), 0o755);
      const said = await sh('git commit -q -m first; true');
      if (process.env.A33_SHOW) console.log(said);
      // In the order they started: the host, sh, git, ps.
      const rows = [...said.matchAll(/^ *(\d+) +(\d+)$/gm)].map(([, pid, ppid]) => ({ pid, ppid }));
      expect(rows).toHaveLength(4);
      const [, shell, git, ps] = rows;
      expect({ git: git!.ppid, ps: ps!.ppid }).toEqual({ git: shell!.pid, ps: git!.pid });
    });
  },
);
