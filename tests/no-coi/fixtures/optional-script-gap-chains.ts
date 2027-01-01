/**
 * Chains of commands after an install whose script met a rifty gap: what the first one leaves is what the
 * next one starts from. By the form of the package, the first command and the next ones.
 */
import { CI, GAP_NODE_PASSES, INSTALL, OK, type Row } from './optional-script-gap.ts';

const NA = '--no-audit --no-fund';
const local = (script: string) => ({
  'libs/local/package.json': `${JSON.stringify({ name: 'local', version: '1.0.0', scripts: { install: 'node x.js' } })}\n`,
  'libs/local/x.js': script,
  'libs/local/next.js': GAP_NODE_PASSES,
});
const base = { plain: '1.0.0', blank: '1.0.0' };
const gap = { 'gap-install': '1.0.0' };
const passes = { 'gap-node-passes': '1.0.0' };
const link = { local: 'file:libs/local' };

interface Form {
  readonly asks: Partial<Row>;
  /** Removing these takes every gap away. */
  readonly gaps: string;
  /** No archive of its own (a package in another's, a linked directory): a gap undoes the install. */
  readonly undone?: true;
  /** A package with an archive of its own has a gap too. */
  readonly beside?: true;
  /** What brings the gap in, after an install without one. */
  readonly grow?: string;
}
/** `own`: the script meets the gap itself; `refused`: another's did, and this `node` is refused. */
export const FORMS: Readonly<Record<string, Form>> = {
  'optional, own': { asks: { optionalDependencies: passes }, gaps: 'gap-node-passes' },
  'optional, own, Node fails too': { asks: { optionalDependencies: gap }, gaps: 'gap-install' },
  'optional, refused': {
    asks: { optionalDependencies: { ...gap, 'then-ok': '1.0.0' } },
    gaps: 'gap-install',
  },
  'required, own': { asks: { dependencies: passes }, gaps: 'gap-node-passes' },
  'required, refused': {
    asks: { dependencies: { scripted: '1.0.0' }, optionalDependencies: gap },
    gaps: 'gap-install',
  },
  'transitive optional, own': {
    asks: { dependencies: { 'brings-passes': '1.0.0' } },
    gaps: 'brings-passes',
  },
  'needed by an optional one, own': {
    asks: { optionalDependencies: { 'needs-passes': '1.0.0' } },
    gaps: 'needs-passes',
  },
  'transitive optional, refused': {
    asks: { dependencies: { 'brings-ok': '1.0.0' }, optionalDependencies: gap },
    gaps: 'gap-install',
  },
  'nested version, refused': {
    asks: {
      dependencies: { 'brings-other-ok': '1.0.0' },
      optionalDependencies: { ...gap, 'then-ok': '1.0.0' },
    },
    gaps: 'gap-install',
  },
  'two optional, own': {
    asks: { optionalDependencies: { ...gap, ...passes } },
    gaps: 'gap-install gap-node-passes',
  },
  'optional, a version with the gap': {
    asks: { optionalDependencies: { grows: '1.0.0' } },
    gaps: 'grows',
    grow: `${INSTALL} grows@2.0.0`,
  },
  'bundled optional, own': {
    asks: { dependencies: { 'bundler-passes': '1.0.0' } },
    gaps: 'bundler-passes',
    undone: true,
  },
  'bundled optional, optional owner, own': {
    asks: { optionalDependencies: { 'bundler-passes': '1.0.0' } },
    gaps: 'bundler-passes',
    undone: true,
  },
  'bundled optional, refused': {
    asks: { dependencies: { 'bundler-ok': '1.0.0' }, optionalDependencies: gap },
    gaps: 'gap-install',
    undone: true,
    beside: true,
  },
  'bundled required, optional owner, own': {
    asks: { optionalDependencies: { 'bundler-requires-passes': '1.0.0' } },
    gaps: 'bundler-requires-passes',
    undone: true,
  },
  'bundled required, optional owner, refused': {
    asks: { optionalDependencies: { ...gap, 'bundler-requires-ok': '1.0.0' } },
    gaps: 'gap-install',
    undone: true,
    beside: true,
  },
  'two bundled, own': {
    asks: { dependencies: { 'bundler-passes': '1.0.0', 'bundler-second': '1.0.0' } },
    gaps: 'bundler-passes bundler-second',
    undone: true,
  },
  'optional, own, and bundled, own': {
    asks: { dependencies: { 'bundler-passes': '1.0.0' }, optionalDependencies: gap },
    gaps: 'bundler-passes gap-install',
    undone: true,
    beside: true,
  },
  'bundled, a version with the gap': {
    asks: { dependencies: { 'bundler-grows': '1.0.0' } },
    gaps: 'bundler-grows',
    undone: true,
    grow: `${INSTALL} bundler-grows@2.0.0`,
  },
  'directory, own': {
    asks: { optionalDependencies: link, files: local(GAP_NODE_PASSES) },
    gaps: 'local',
    undone: true,
  },
  'directory, refused': {
    asks: { optionalDependencies: { ...gap, ...link }, files: local(OK) },
    gaps: 'gap-install',
    undone: true,
    beside: true,
  },
  'optional, own, and directory, own': {
    asks: { optionalDependencies: { ...gap, ...link }, files: local(GAP_NODE_PASSES) },
    gaps: 'gap-install local',
    undone: true,
    beside: true,
  },
};

const FIRST = {
  install: {},
  ci: { lock: true },
  program: {
    files: {
      'run.js': `require('node:child_process').spawn('npm', ['install', '--no-audit', '--no-fund'], { stdio: 'inherit' });\n`,
    },
  },
} satisfies Record<string, Partial<Row>>;
export type First = keyof typeof FIRST;
const FIRST_LINE: Readonly<Record<First, string>> = {
  install: INSTALL,
  ci: CI,
  program: 'node run.js',
};

const NEXT: Readonly<Record<string, (gaps: string) => readonly string[]>> = {
  nothing: () => [],
  install: () => [INSTALL],
  ci: () => [CI],
  'uninstall the gaps': (gaps) => [`npm uninstall ${gaps} ${NA}`],
  'uninstall the gaps, install': (gaps) => [`npm uninstall ${gaps} ${NA}`, INSTALL],
  'uninstall another': () => [`npm uninstall blank ${NA}`],
  'install another': () => [`${INSTALL} other`],
  'ignore-scripts': () => [`${INSTALL} --ignore-scripts`],
  'ignore-scripts, install': () => [`${INSTALL} --ignore-scripts`, INSTALL],
  force: () => [`${INSTALL} --force`],
  update: () => [`npm update ${NA}`],
  'without node_modules, install': () => ['rm -rf node_modules', INSTALL],
};

export interface Chain extends Row {
  /** The last command, when red, undoes its install: a gap of a package with no archive of its own. */
  readonly undone: boolean;
  /** Its red upgrade undone, a later install is green at the version before. */
  readonly upgradeUndone: boolean;
}
export function chains(first: First, forms: readonly string[], nexts = Object.keys(NEXT)): Chain[] {
  return forms.flatMap((form) => {
    const { asks, gaps, undone = false, beside, grow } = FORMS[form]!;
    return nexts.map((next): Chain => {
      const lines = [FIRST_LINE[first], ...(grow ? [grow] : []), ...NEXT[next]!(gaps)];
      return {
        ...asks,
        ...FIRST[first],
        name: `${form} | ${first} | ${next}`,
        // By a program every script ran: what is left to meet a gap is the one with its own archive.
        undone: undone && !(beside && first === 'program'),
        upgradeUndone: undone && grow !== undefined,
        dependencies: { ...base, ...asks.dependencies },
        files: { ...asks.files, ...('files' in FIRST[first] ? FIRST.program.files : {}) },
        before: lines.slice(0, -1),
        line: lines.at(-1)!,
        keepEarlier: true,
      };
    });
  });
}
