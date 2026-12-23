/**
 * The captured GNU bash 5 corpus (fixtures/bash, ADR-0093 frozen tier) and rifty's contract per
 * row: bash's own output, a named refusal, or bash's syntax error.
 */
import { readFileSync } from 'node:fs';

export interface BashCase {
  readonly id: string;
  readonly command: string;
  readonly setup: Readonly<Record<string, string>>;
  readonly bash: {
    readonly stdout: string;
    readonly stderr: string;
    readonly exit: number;
    readonly files: Readonly<Record<string, string>>;
  };
}

export const bash = JSON.parse(
  readFileSync(new URL('../fixtures/bash/command-lines-bash-5.json', import.meta.url), 'utf8'),
) as {
  readonly capture: { readonly shell: string; readonly env: Readonly<Record<string, string>> };
  readonly reservedWords: readonly string[];
  readonly cases: readonly BashCase[];
};
export const bashCases = bash.cases;

/** Rows rifty refuses by name before anything runs; every other row is as bash. */
const GAPS: Readonly<Record<string, string>> = {
  'compound-if-multiline': 'shell.builtin',
  'compound-for': 'shell.compound-command',
  'compound-while': 'shell.compound-command',
  'compound-until': 'shell.compound-command',
  'compound-case': 'shell.compound-command',
  'compound-select': 'shell.compound-command',
  'compound-time': 'shell.compound-command',
  'compound-double-bracket': 'shell.compound-command',
  'compound-function-keyword': 'shell.compound-command',
  'compound-function-definition': 'shell.compound-command',
  'compound-function-subshell-body': 'shell.compound-command',
  'compound-function-spaced-subshell': 'shell.compound-command',
  'compound-arithmetic': 'shell.arithmetic',
  'fd-read-write': 'shell.fd-redirect',
  'gap-move-fd': 'shell.fd-redirect',
  'gap-parameter-default': 'shell.parameter-expansion',
  'gap-parameter-length': 'shell.parameter-expansion',
  'gap-arithmetic': 'shell.arithmetic',
  'gap-ansi-c': 'shell.ansi-c-quoting',
  'gap-array': 'shell.array',
  'gap-array-element': 'shell.array',
  'gap-ifs': 'shell.ifs',
  'gap-export': 'shell.builtin',
  'gap-test': 'shell.builtin',
  'gap-exit': 'shell.builtin',
  'gap-set': 'shell.builtin',
  'gap-shopt': 'shell.builtin',
  'gap-pushd': 'shell.builtin',
  'gap-read': 'shell.builtin',
};

export type Expectation = 'conform' | 'syntax-error' | `shell.${string}`;

export function expectation({ id, bash }: BashCase): Expectation {
  const gap = GAPS[id];
  if (gap !== undefined) return gap as Expectation;
  if (id.startsWith('process-substitution-')) return 'shell.process-substitution';
  // The corpus runs in a no-background host (no-COI commands); jobs have their own tests.
  if (id.startsWith('background-')) return 'shell.background';
  return /syntax error|unexpected EOF/u.test(bash.stderr) ? 'syntax-error' : 'conform';
}

/** `differs-*` rows: rifty's stdout and status, declared in backlog/shell/bash-line-differences. */
export const DIFFERS: Readonly<Record<string, { stdout: string; exit: number }>> = {
  'differs-write-to-closed': { stdout: 'success\n', exit: 0 },
  'differs-moved-while-open': { stdout: 'a\n', exit: 0 },
  'differs-redirect-word-stderr': { stdout: 'hi\n', exit: 0 },
  'differs-redirect-word-status': { stdout: '0\n', exit: 0 },
  'differs-delimiter-dollar': { stdout: 'hello\n$E\n', exit: 0 },
  'differs-spaced-subscript': { stdout: '127\n', exit: 0 },
  'differs-job-stdin': { stdout: '', exit: 0 },
  'differs-shell-variables': { stdout: '[]\n', exit: 0 },
  'differs-bang-compound-redirect': { stdout: '0\n', exit: 0 },
  'differs-glob-after-substitution': { stdout: '*.js\n', exit: 0 },
  'differs-dev-stdout-reopens': { stdout: 'x\ny\n', exit: 0 },
  'differs-legacy-arithmetic': { stdout: '$[1+2]\n', exit: 0 },
  'differs-empty-substitution': { stdout: '1\n', exit: 0 },
  'differs-exported-pwd': { stdout: '0\n', exit: 1 },
  'differs-cd-dash': { stdout: '1\n', exit: 0 },
};

/** `bash -c` names a line, a prompt does not; rifty's `command not found` carries no shell name. */
export const plainStderr = (text: string): string => text.replace(/^bash: /gmu, '');
