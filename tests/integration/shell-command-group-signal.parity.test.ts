/**
 * A command of the shell that is a program elsewhere (`git`, `xargs`, `sleep`) dies of its line's
 * foreground signal, whatever the programs under it make of it (A33). Each row runs in rifty and
 * live, or by the record of that (live-readings.ts), and the two must agree: the status a shell reads, the commit or push made, what was
 * printed (the programs under a dead command too), the lock files left in `.git`.
 *
 * Live: bash and dash, git, GNU coreutils (`gnutimeout` where the distribution names it so) and
 * Node, in a process group of their own; the signal goes to that group only (`kill(-pid)`) or to
 * the one pid. rifty: `term`, the terminal's typed line — the Workbench's `ForegroundPrograms`, the
 * kernel's `node` joining it as the Workbench's foreground child driver does (deliver to its tree,
 * leave with what it died of); `proc`, a program's `child_process` sh, the signal through the
 * kernel (its group: the pid's tree).
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { gitHttpBackendAvailable } from '../../packages/shell/tests/_git-http-server.ts';
import { RECORD, liveReadings } from './live-readings.ts';
import { type Outcome, type Row, outcome, signalWorld } from './shell-signal-world.ts';

const BASH_EXEC = (p: string) => `#!/bin/bash\nexec node ${p}.cjs\n`;
/** The `:` keeps bash there, its own status aside. */
const BASH_WAIT = (p: string) => `#!/bin/bash\nnode ${p}.cjs\n:\n`;
const COMMIT = 'git commit -q -m next';
const ST = (cmd: string) => `${cmd}; echo st=$?`;
const DEAF = (cmd: string) => `sh -c 'trap "" INT; ${cmd}; echo st=$?'`;
const HEARS = "#!/bin/bash\ntrap 'echo caught >&2; exit 1' INT\nnode h0.cjs\necho deaf >&2\n";
const TRAPPED = (cmd: string, shell = 'sh') =>
  `${shell} -c 'trap "echo t" INT; ${cmd}; echo st=$?'`;
const NPX = 'npx --no-install tool';
/** To `timeout` alone: its time is up. */
const TIME_IS_UP = { signal: 'SIGALRM', pid: true } as const;
const LINTS =
  '#!/bin/bash\ngit diff --cached --name-only | xargs node h0.cjs || exit 1\necho linted >&2\n';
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
  'term: git commit, pre-commit bash exec h0, no key': {
    line: ST(COMMIT),
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('h0')],
    at: 'none',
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
  // npx waits for its program, and live dies of the key as git does.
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
  // git 2.53's push hook is deaf where git is; its commit hooks and git 2.56's push hook are not.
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
  'term: timeout --foreground --preserve-status -s PIPE over npx, stays': {
    line: `timeout --foreground --preserve-status -s PIPE 60 ${NPX}`,
    host: 'term',
    bin: 'stays',
    ...TIME_IS_UP,
  },
  'term: timeout --foreground --preserve-status -s PIPE over git commit, pre-commit bash exec h0': {
    line: `timeout --foreground --preserve-status -s PIPE 60 ${COMMIT}`,
    host: 'term',
    hook: ['pre-commit', BASH_EXEC('h0')],
    ...TIME_IS_UP,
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
  'term: timeout --foreground --preserve-status over npx, h0': {
    line: `timeout --foreground --preserve-status 60 ${NPX}`,
    host: 'term',
    bin: 'h0',
    ...TIME_IS_UP,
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

/** npx alone and in a git hook, under each shell, over a program that ends each way. */
const NPX_HOOKS = {
  'a trap of its own over npx': `#!/bin/bash\ntrap 'echo caught >&2; exit 0' INT\n${NPX}\n`,
  'npx || exit 1': `#!/bin/bash\n${NPX} || exit 1\n`,
  'exec npx': `#!/bin/bash\nexec ${NPX}\n`,
  'npx, then more': `#!/bin/bash\n${NPX}\necho rest >&2\n`,
};
// Its `UP` goes past the pipe: a pipe here is read once its writer has ended, and the key would be late.
const NPX_LINES = [NPX, `${NPX} | ${NPX}`, `${NPX} && echo on`, `${NPX} | cat`];
const SHELLS = { typed: ST, 'INT trap': TRAPPED, "trap '' INT": DEAF };
const NPX_ROWS: Record<string, Row> = Object.fromEntries(
  Object.entries(SHELLS).flatMap(([shell, over]) =>
    (['h0', 'h130', 'hdef'] as const).flatMap((bin): [string, Row][] => [
      ...Object.entries(NPX_HOOKS).map(([hook, body]): [string, Row] => [
        `npx: ${shell}, git commit, pre-commit ${hook}, ${bin}`,
        { line: over(COMMIT), host: 'term', hook: ['pre-commit', body], bin },
      ]),
      ...NPX_LINES.map((line): [string, Row] => [
        `npx: ${shell}, ${line}, ${bin}`,
        {
          line: over(line),
          host: 'term',
          bin,
          // The key comes at the first `UP`: the second npx has said its own, or not yet.
          ...(line === `${NPX} | ${NPX}` && { either: [['UP'], ['UP', 'UP']] }),
        },
      ]),
    ]),
  ),
);

signalWorld();

/** The declared others: npx, which answers by its program's status (backlog `npx-after-a-key`). */
const { recorded, expected, declare } = liveReadings<Outcome>(
  join(import.meta.dirname, 'fixtures/shell-command-group-signal.json'),
);

describe('a command of the shell dies of its foreground signal', () => {
  for (const [name, row] of Object.entries({ ...ROWS, ...NPX_ROWS })) {
    const push = row.hook?.[0] === 'pre-push';
    it.skipIf(push && !gitHttpBackendAvailable())(name, async () => {
      if (RECORD === 'live') return void (await expected(name, () => outcome(row, true)));
      const answer = await outcome(row, false);
      if (RECORD === 'rifty') declare(name, answer);
      else expect(answer).toEqual(await expected(name, () => outcome(row, true)));
    });
  }

  it('answers otherwise for npx alone', () => {
    const others = Object.keys(recorded.differs ?? {});
    expect(others.filter((name) => !name.includes('npx'))).toEqual([]);
  });

  // Two terminals of one page: each its own shell, one process.
  it.skipIf(RECORD).each(['term: git commit, pre-commit bash exec h0', 'term: npx, h0'])(
    'a key of one shell is not the other’s: %s',
    async (name) => {
      const names = [name, `${name}, no key`];
      const both = await Promise.all(names.map((of) => outcome(ROWS[of]!, false)));
      for (const [i, of] of names.entries())
        expect(both[i]).toEqual(await expected(of, () => outcome(ROWS[of]!, true)));
    },
  );
});
