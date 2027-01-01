/**
 * Each command that can start a program, and how it ends when the line's foreground gives that
 * program a signal. Who they are is read from the code: a new one reds this until it is listed here
 * with its rule (A33: git had none, and a commit went through Ctrl-C). npx has none still: as on main, a
 * program that catches the key and exits 0 does not end the line (backlog `npx-after-a-key`).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { SignalName } from '@riftydev/io';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import type { CommandContext, ForegroundSignals, ProcessExit } from '../src/types.ts';

interface Rule {
  readonly rule: string;
  /** A line in which it waits for `node a`, or `tool`, which catch the key and exit 0. */
  readonly line?: string;
  /** Its `$?` then, in a shell that catches the key; live readings: the parity rows of A33. */
  readonly status?: number;
}
const COMMANDS: Record<string, Rule> = {
  sh: { rule: 'its traps, else the signal', line: 'sh -c "node a; :"', status: 130 },
  bash: { rule: 'its traps, else the signal', line: 'bash -c "node a; :"', status: 130 },
  xargs: { rule: 'the signal', line: 'echo a | xargs node', status: 130 },
  timeout: { rule: 'passes it on', line: 'timeout --foreground 9 node a', status: 0 },
  env: { rule: 'the program takes its place', line: 'env A=1 node a', status: 0 },
  git: { rule: 'the signal (inGroup)', line: 'git commit -q -m x', status: 130 },
  npx: { rule: "its program's status, not npm's rule", line: 'npx --no-install tool', status: 0 },
  find: { rule: 'starts none: -exec runs its own readers', line: 'find . -exec node a \\;' },
};
/** The table's own that start none. */
const OTHERS = ['kill', 'pgrep', 'pkill'];
/** What a host registers. */
const HOST: Record<string, string> = {
  node: 'the program itself',
  npm: 'its script lines are a sh of its own (runNestedShellCommand)',
  ps: 'starts none: it reads the process table',
};

const ROOT = join(import.meta.dirname, '../../..');
const PACKAGES = join(ROOT, 'packages');
/** What a start of a program goes through. */
const STARTS = new Set(
  'programs commands customCommands execBin execSh shProcess runFile runLine runShLine runShellProcess findProgram Shell spawn child_process foreground'.split(
    ' ',
  ),
);

function parse(path: string): ts.SourceFile {
  return ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
}
function* nodes(from: ts.Node): Generator<ts.Node> {
  yield from;
  for (const child of from.getChildren()) yield* nodes(child);
}
const starts = (node: ts.Node): boolean =>
  [...nodes(node)].some(
    (at) => (ts.isIdentifier(at) || ts.isStringLiteral(at)) && STARTS.has(at.text),
  );
/** The calls of `method` on what `of` names, with their arguments. */
function* calls(file: ts.SourceFile, method: string, of?: string) {
  for (const node of nodes(file)) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) continue;
    if (node.expression.name.text !== method) continue;
    let root: ts.Expression = node.expression.expression;
    while (ts.isCallExpression(root) && ts.isPropertyAccessExpression(root.expression))
      root = root.expression.expression;
    if (of === undefined || root.getText() === of) yield node.arguments;
  }
}
const sources = (dir: string): string[] =>
  (existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf8' }) : [])
    .filter((name) => name.endsWith('.ts') && !/\.test\.ts$|\.d\.ts$|test-/.test(name))
    .map((name) => join(dir, name));

describe('the list is whole', () => {
  it("the shell's table names these alone, and the builtins get no start of programs", () => {
    const shell = parse(join(PACKAGES, 'shell/src/shell.ts'));
    const set = [...calls(shell, 'set', 'this.commands')];
    const named = set.filter(([name]) => ts.isStringLiteral(name!));
    const names = (of: typeof named) => of.map(([name]) => (name as ts.StringLiteral).text).sort();
    expect(names(named)).toEqual([...Object.keys(COMMANDS), ...OTHERS].sort());
    expect(names(named.filter(([, command]) => starts(command!)))).toEqual(
      Object.keys(COMMANDS).sort(),
    );
    // The builtins (a loop over `builtinCommands(…)`) and a host's (`registerCommand`).
    expect(set.length - named.length).toBe(2);
    const builtins = [...nodes(shell)].filter(
      (node) => ts.isCallExpression(node) && node.expression.getText() === 'builtinCommands',
    );
    expect(builtins.map(starts)).toEqual([false]);
  });

  it('no file of another command starts one', () => {
    const owners = sources(join(PACKAGES, 'shell/src/commands'))
      .filter((path) => starts(parse(path)))
      // `npx.ts` is npx's, `_git-hooks.ts` a part of git.
      .map((path) => basename(path, '.ts').replace(/^_([a-z]+).*/, '$1'));
    // `sh.ts` is bash's too.
    expect([...new Set([...owners, 'bash'])].sort()).toEqual(Object.keys(COMMANDS).sort());
  });

  it('a host registers these alone', () => {
    const registered = ['packages', 'apps']
      .flatMap((top) =>
        readdirSync(join(ROOT, top)).flatMap((name) => sources(join(ROOT, top, name, 'src'))),
      )
      // Monaco's editor has commands of its own.
      .filter((path) => /(?<!monaco\.editor)\.registerCommand\(/.test(readFileSync(path, 'utf8')))
      .flatMap((path) =>
        [...calls(parse(path), 'registerCommand')].map(([name]) => ({
          path: path.slice(ROOT.length + 1),
          name: name!,
        })),
      );
    const literal = registered.filter(({ name }) => ts.isStringLiteral(name));
    const names = literal.map(({ name }) => (name as ts.StringLiteral).text);
    expect([...new Set(names)].sort()).toEqual(Object.keys(HOST).sort());
    // A child's shell: node's own package programs, and `node`, `sh` and the machine's as found; a
    // shell's own, over again in its fork.
    expect(registered.filter((one) => !literal.includes(one)).map(({ path }) => path)).toEqual([
      'packages/shell/src/child-commands.ts',
      'packages/shell/src/child-commands.ts',
      'packages/shell/src/shell.ts',
    ]);
  });
});

/** `line` in a shell that catches the key, pressed when the program runs: `$?`, and the programs. */
async function press(line: string) {
  const programs = new Set<(signal: SignalName) => void>();
  const foreground: ForegroundSignals = {
    ending: 'SIGTERM',
    join(deliver) {
      programs.add(deliver);
      return () => programs.delete(deliver);
    },
  };
  let started = 0;
  const node = async (ctx: CommandContext): Promise<ProcessExit> => {
    started++;
    let leave: ((diedOf: string | null) => void) | undefined;
    await new Promise<void>((resolve) => {
      leave = ctx.foreground!.join(() => resolve());
      for (const deliver of [...programs]) deliver('SIGINT');
    });
    leave!(null);
    return { code: 0, signal: null };
  };
  const fileSystem = linkView(new MemoryFsSync());
  const put = (path: string, text: string): void =>
    fileSystem.writeFileSync(path, new TextEncoder().encode(text), 0o755);
  fileSystem.mkdirSync('/w/node_modules/.bin', { recursive: true });
  put('/w/package.json', '{}');
  put('/w/node_modules/.bin/tool', '#!/usr/bin/env node\n');
  const person = { NAME: 'a', EMAIL: 'a@b.c' };
  const env = Object.fromEntries(
    Object.entries(person).flatMap(([key, value]) => [
      [`GIT_AUTHOR_${key}`, value],
      [`GIT_COMMITTER_${key}`, value],
    ]),
  );
  const shell = new Shell({
    cwd: '/w',
    env,
    fileSystem,
    execBin: (_path, _args, ctx) => node(ctx),
  });
  shell.registerCommand('node', (_args, ctx) => node(ctx));
  const made = await shell.run('git init -q; git add package.json');
  expect(made.stderr).toBe('');
  put('/w/.git/hooks/pre-commit', '#!/usr/bin/env node\n');
  const { stdout, stderr } = await shell.run(`sh -c 'trap : INT; ${line}; echo $?'`, {
    foreground,
    signal: new AbortController().signal,
    awaitAbortSettlement: true,
  });
  return { started, status: Number(stdout), stderr };
}

describe('each ends by its rule', () => {
  it.each(Object.entries(COMMANDS))('%s', async (_, { line, status }) => {
    // 1: a named refusal.
    const expected = status === undefined ? { started: 0, status: 1 } : { started: 1, status };
    expect(await press(line!)).toMatchObject(expected);
  });

  it.each(Object.keys(COMMANDS))('find does not start %s', async (name) => {
    const { stderr } = await press(`find package.json -exec ${name} node a \\;`);
    expect(stderr).toContain(`find -exec ${name}: find runs only its own programs that read`);
  });
});
