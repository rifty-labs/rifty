/**
 * Chains of commands after an install whose script met a rifty gap: what one leaves is what the next one
 * starts from. By the form of the package, the first command and the next ones.
 */
import { CI, GAP_NODE_PASSES, INSTALL, OK, type Row } from './optional-script-gap.ts';

const NA = '--no-audit --no-fund';
const local = (script: string) => ({
  'libs/local/package.json': `${JSON.stringify({ name: 'local', version: '1.0.0', scripts: { install: 'node x.js' } })}\n`,
  'libs/local/x.js': script,
  'libs/local/next.js': GAP_NODE_PASSES,
});
const base = { plain: '1.0.0', blank: '1.0.0' };
const gap = { gap: '1.0.0' };
const passes = { 'gap-node-passes': '1.0.0' };
const link = { local: 'file:libs/local' };

interface Form {
  readonly asks: Partial<Row>;
  /** Removing these takes every gap away. */
  readonly gaps: string;
  /** What brings the gap in, after an install without one. */
  readonly grow?: string;
  /** The first `npm install` does not run the script with the gap, a later one does: there is no lock. */
  readonly late?: true;
  /** `npm uninstall` of one of two packages with a command takes it from `.bin`, till the next install; rifty
   * leaves it to the other. */
  readonly npmDrops?: string;
}
/** `own`: the script meets the gap itself. `after`: another's did, and this one's `node` comes after it. */
export const FORMS: Readonly<Record<string, Form>> = {
  'optional, own': { asks: { optionalDependencies: passes }, gaps: 'gap-node-passes' },
  'optional, own, Node fails too': { asks: { optionalDependencies: gap }, gaps: 'gap' },
  'optional, after': { asks: { optionalDependencies: { ...gap, ok: '1.0.0' } }, gaps: 'gap' },
  'required, own': { asks: { dependencies: passes }, gaps: 'gap-node-passes' },
  'required, after': {
    asks: { dependencies: { 'late-ok': '1.0.0' }, optionalDependencies: gap },
    gaps: 'gap',
  },
  'transitive optional, own': {
    asks: { dependencies: { 'brings-gap': '1.0.0' } },
    gaps: 'brings-gap',
  },
  'needed by an optional one, own': {
    asks: { optionalDependencies: { 'needs-gap': '1.0.0' } },
    gaps: 'needs-gap',
  },
  'transitive optional, after': {
    asks: { dependencies: { 'brings-ok': '1.0.0' }, optionalDependencies: gap },
    gaps: 'gap',
  },
  'nested version, after': {
    asks: {
      dependencies: { 'brings-ok-2': '1.0.0' },
      optionalDependencies: { ...gap, ok: '1.0.0' },
    },
    gaps: 'gap',
  },
  'two optional, own': {
    asks: { optionalDependencies: { ...gap, ...passes } },
    gaps: 'gap gap-node-passes',
  },
  'optional, a version with the gap': {
    asks: { optionalDependencies: { grows: '1.0.0' } },
    gaps: 'grows',
    grow: `${INSTALL} grows@2.0.0`,
  },
  'bundled optional, own': {
    asks: { dependencies: { 'bundles-gap': '1.0.0' } },
    gaps: 'bundles-gap',
  },
  'bundled optional, optional owner, own': {
    asks: { optionalDependencies: { 'bundles-gap': '1.0.0' } },
    gaps: 'bundles-gap',
  },
  'bundled optional, after': {
    asks: { dependencies: { 'bundles-ok': '1.0.0' }, optionalDependencies: gap },
    gaps: 'gap',
  },
  'bundled required, optional owner, own': {
    asks: { optionalDependencies: { 'bundles-needed-gap': '1.0.0' } },
    gaps: 'bundles-needed-gap',
  },
  'bundled required, optional owner, after': {
    asks: { optionalDependencies: { ...gap, 'bundles-needed-ok': '1.0.0' } },
    gaps: 'gap',
  },
  'two bundled, own': {
    asks: { dependencies: { 'bundles-gap': '1.0.0', 'bundles-gap-too': '1.0.0' } },
    gaps: 'bundles-gap bundles-gap-too',
  },
  'optional, own, and bundled, own': {
    asks: { dependencies: { 'bundles-gap': '1.0.0' }, optionalDependencies: gap },
    gaps: 'bundles-gap gap',
  },
  'bundled, a version with the gap': {
    asks: { dependencies: { 'bundle-grows': '1.0.0' } },
    gaps: 'bundle-grows',
    grow: `${INSTALL} bundle-grows@2.0.0`,
  },
  'directory, own': {
    asks: { optionalDependencies: link, files: local(GAP_NODE_PASSES) },
    gaps: 'local',
  },
  'directory, after': {
    asks: { optionalDependencies: { ...gap, ...link }, files: local(OK) },
    gaps: 'gap',
  },
  'optional, own, and directory, own': {
    asks: { optionalDependencies: { ...gap, ...link }, files: local(GAP_NODE_PASSES) },
    gaps: 'gap local',
  },
  // The three that closed PR #2279, and what its last review found beside them.
  'a file the project’s script writes': {
    asks: {
      optionalDependencies: gap,
      scripts: { postinstall: 'node generate.js > generated.js' },
      files: {
        'generate.js': "console.log('module.exports = 42;');\n",
        'generated.js': 'module.exports = 42;\n',
      },
    },
    gaps: 'gap',
  },
  'a project’s script that cleans up after node': {
    asks: {
      optionalDependencies: gap,
      scripts: { postinstall: 'echo building > building && node build.js && rm building' },
      files: { 'build.js': "console.log('built');\n" },
    },
    gaps: 'gap',
  },
  'a command of two packages, own': {
    asks: { optionalDependencies: { 'zz-command-gap': '1.0.0' } },
    gaps: 'zz-command-gap',
    npmDrops: 'node_modules/.bin/plain',
  },
  'a command of two packages, after': {
    asks: { optionalDependencies: { ...gap, 'zz-command-ok': '1.0.0' } },
    gaps: 'gap',
  },
  'bundled needs one with an archive, own': {
    asks: { dependencies: { 'bundle-needs-gap': '1.0.0' }, lock: 'whole' },
    gaps: 'bundle-needs-gap',
  },
  'bundled needs one with an archive, after': {
    asks: {
      dependencies: { 'bundle-needs-ok': '1.0.0' },
      optionalDependencies: gap,
      lock: 'whole',
    },
    gaps: 'gap',
  },
  'bundled needs one with an archive, own, no lock': {
    asks: { dependencies: { 'bundle-needs-gap': '1.0.0' } },
    gaps: 'bundle-needs-gap',
    late: true,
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
  /** The first command meets the gap. */
  readonly meetsFirst: boolean;
  /** No gap is left for the last one: it ends 0. */
  readonly isGapGone: boolean;
  /** The version that brings the gap was undone: a later install is green at the one before. */
  readonly isUpgradeUndone: boolean;
  readonly npmDrops?: string;
}
export function chains(first: First, forms: readonly string[], nexts = Object.keys(NEXT)): Chain[] {
  return forms.flatMap((form) => {
    const { asks, gaps, grow, late, npmDrops } = FORMS[form]!;
    if (late && first === 'ci') return [];
    return nexts.map((next): Chain => {
      const lines = [FIRST_LINE[first], ...(grow ? [grow] : []), ...NEXT[next]!(gaps)];
      return {
        ...asks,
        ...FIRST[first],
        ...(asks.lock && first !== 'program' && { lock: asks.lock }),
        name: `${form} | ${first} | ${next}`,
        meetsFirst: !grow && !(late && first === 'install') && first !== 'program',
        isGapGone: next.startsWith('uninstall the gaps') || next === 'ignore-scripts',
        ...(next === 'uninstall the gaps' && npmDrops !== undefined && { npmDrops }),
        isUpgradeUndone: grow !== undefined && !next.startsWith('uninstall the gaps'),
        dependencies: { ...base, ...asks.dependencies },
        files: { ...asks.files, ...('files' in FIRST[first] ? FIRST.program.files : {}) },
        before: lines.slice(0, -1),
        line: lines.at(-1)!,
      };
    });
  });
}
