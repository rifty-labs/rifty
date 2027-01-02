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
const INNER = 'bundles-gap/node_modules/inner';
const INNER_TOO = 'bundles-gap-too/node_modules/inner';

interface Form {
  readonly asks: Partial<Row>;
  /** Removing these takes every gap away. */
  readonly gaps: string;
  /** What brings the gap in, after an install without one. */
  readonly grow?: string;
  /** No row with `npm ci` first. */
  readonly noLock?: true;
  /** The first `npm install` does not run the script with the gap, a later one does. The lock it leaves
   * `npm ci` refuses, npm's own too. */
  readonly late?: true;
  /** A linked directory's script: it runs at every install, after `--ignore-scripts` too. */
  readonly everyTime?: true;
  /** After a program's install the next ones meet no gap: npm runs nothing again. */
  readonly onlyOnce?: true;

  // Declared: where a tree after a command that ends 0 is not npm's.
  /** A program's install leaves it out, without a word. */
  readonly out?: readonly string[];
  /** And what no later command that ends 0 mends, but for `npm uninstall` of it and an empty node_modules. */
  readonly lasting?: readonly string[];
  /** The file `.bin/plain` is, where that lasts. */
  readonly leads?: string;
  /** Its script made it in npm's first install; here that was undone, and `--ignore-scripts` ran none. */
  readonly unbuilt?: readonly string[];
  /** After `npm uninstall` of what had the gap, till the next install. */
  readonly leftBy?: { readonly paths: readonly string[]; readonly first?: First };
  /** The version with the gap was undone, the one before stays. */
  readonly older?: readonly string[];
}
/** Under node_modules: npm has it and rifty has not, the other way round, or both and not the same. */
const less = (...names: string[]) => names.map((name) => `- node_modules/${name}`);
const more = (...names: string[]) => names.map((name) => `+ node_modules/${name}`);
const other = (...names: string[]) => names.map((name) => `≠ node_modules/${name}`);
/** What an install leaves out is not in npm's record of node_modules either. */
const gone = (...names: string[]) => [...other('.package-lock.json'), ...less(...names)];
/** `own`: the script meets the gap itself. `after`: another's did, and this one's `node` comes after it. */
const GATED: Readonly<Record<string, Form>> = {
  'optional, own': {
    asks: { optionalDependencies: passes },
    gaps: 'gap-node-passes',
    out: gone('gap-node-passes'),
  },
  'optional, own, Node fails too': { asks: { optionalDependencies: gap }, gaps: 'gap' },
  'optional, after': { asks: { optionalDependencies: { ...gap, ok: '1.0.0' } }, gaps: 'gap' },
  'required, own': {
    asks: { dependencies: passes },
    gaps: 'gap-node-passes',
    out: [
      '- package-lock.json',
      ...less('.bin/plain', '.package-lock.json', 'blank', 'gap-node-passes', 'plain'),
    ],
  },
  'required, after': {
    asks: { dependencies: { 'late-ok': '1.0.0' }, optionalDependencies: gap },
    gaps: 'gap',
  },
  'transitive optional, own': {
    asks: { dependencies: { 'brings-gap': '1.0.0' } },
    gaps: 'brings-gap',
    out: gone('gap-node-passes'),
  },
  'needed by an optional one, own': {
    asks: { optionalDependencies: { 'needs-gap': '1.0.0' } },
    gaps: 'needs-gap',
    out: gone('gap-node-passes', 'needs-gap'),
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
    out: gone('gap-node-passes'),
  },
  'optional, a version with the gap': {
    asks: { optionalDependencies: { grows: '1.0.0' } },
    gaps: 'grows',
    grow: `${INSTALL} grows@2.0.0`,
    older: other('grows/package.json', 'grows/run.js'),
  },
  'bundled optional, own': {
    asks: { dependencies: { 'bundles-gap': '1.0.0' } },
    gaps: 'bundles-gap',
    ...{ onlyOnce: true, out: gone(INNER), lasting: less(INNER) },
  },
  'bundled optional, optional owner, own': {
    asks: { optionalDependencies: { 'bundles-gap': '1.0.0' } },
    gaps: 'bundles-gap',
    ...{ onlyOnce: true, out: gone(INNER), lasting: less(INNER) },
  },
  'bundled optional, after': {
    asks: { dependencies: { 'bundles-ok': '1.0.0' }, optionalDependencies: gap },
    gaps: 'gap',
  },
  'bundled required, optional owner, own': {
    asks: { optionalDependencies: { 'bundles-needed-gap': '1.0.0' } },
    gaps: 'bundles-needed-gap',
    out: gone('bundles-needed-gap', 'bundles-needed-gap/node_modules/inner'),
  },
  'bundled required, optional owner, after': {
    asks: { optionalDependencies: { ...gap, 'bundles-needed-ok': '1.0.0' } },
    gaps: 'gap',
  },
  'two bundled, own': {
    asks: { dependencies: { 'bundles-gap': '1.0.0', 'bundles-gap-too': '1.0.0' } },
    gaps: 'bundles-gap bundles-gap-too',
    ...{ onlyOnce: true, out: gone(INNER_TOO, INNER), lasting: less(INNER_TOO, INNER) },
  },
  'optional, own, and bundled, own': {
    asks: { dependencies: { 'bundles-gap': '1.0.0' }, optionalDependencies: gap },
    gaps: 'bundles-gap gap',
    ...{ out: gone(INNER), lasting: less(INNER) },
  },
  'bundled, a version with the gap': {
    asks: { dependencies: { 'bundle-grows': '1.0.0' } },
    gaps: 'bundle-grows',
    grow: `${INSTALL} bundle-grows@2.0.0`,
    older: other('bundle-grows/node_modules/inner/run.js', 'bundle-grows/package.json'),
  },
  'directory, own': {
    asks: { optionalDependencies: link, files: local(GAP_NODE_PASSES) },
    gaps: 'local',
    everyTime: true,
    out: gone('local'),
  },
  'directory, after': {
    asks: { optionalDependencies: { ...gap, ...link }, files: local(OK) },
    gaps: 'gap',
  },
  'optional, own, and directory, own': {
    asks: { optionalDependencies: { ...gap, ...link }, files: local(GAP_NODE_PASSES) },
    gaps: 'gap local',
    everyTime: true,
    out: gone('local'),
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
    out: gone('zz-command-gap'),
    // It leads to the other package's; with a script that fails in Node too
    // (docs/backlog/npm-client/launcher-of-a-failed-optional-claimant.md).
    lasting: other('.bin/plain'),
    leads: 'node_modules/zz-command-gap/run.js',
    // Here the uninstall starts from no tree, npm's from one: what it does over one is ADR-0633's.
    leftBy: { paths: more('.bin/plain') },
  },
  'a command of two packages, after': {
    asks: { optionalDependencies: { ...gap, 'zz-command-ok': '1.0.0' } },
    gaps: 'gap',
  },
  'bundled needs one with an archive, own': {
    asks: { dependencies: { 'bundle-needs-gap': '1.0.0' }, lock: 'whole' },
    gaps: 'bundle-needs-gap',
    out: gone('bundle-needs-gap/node_modules/inner', 'gap-node-passes'),
    lasting: less('bundle-needs-gap/node_modules/inner'),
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
    noLock: true,
    late: true,
  },
};

/** What the last review of PR #2279 had besides: outside the gate, but for the rows the spec names. */
const MORE: Readonly<Record<string, Form>> = {
  'optional, own, preinstall': {
    asks: { optionalDependencies: { 'gap-pre': '1.0.0' } },
    gaps: 'gap-pre',
    out: gone('gap-pre'),
  },
  'optional, own, postinstall': {
    asks: { optionalDependencies: { 'gap-post': '1.0.0' } },
    gaps: 'gap-post',
    out: gone('gap-post'),
  },
  'required, builds a file': {
    asks: { dependencies: { builds: '1.0.0' }, optionalDependencies: gap },
    gaps: 'gap',
    unbuilt: less('builds/built.js'),
  },
  'optional, builds where there is no lock, own': {
    asks: { optionalDependencies: { 'builds-unlocked': '1.0.0' } },
    gaps: 'builds-unlocked',
    noLock: true,
    onlyOnce: true,
    out: gone('builds-unlocked'),
    lasting: less('builds-unlocked/built.js'),
    unbuilt: less('builds-unlocked/built.js'),
  },
  'optional, builds where another has not run, own': {
    asks: {
      dependencies: { readies: '1.0.0' },
      optionalDependencies: { 'builds-unready': '1.0.0' },
    },
    gaps: 'builds-unready',
    onlyOnce: true,
    out: gone('builds-unready'),
    lasting: less('builds-unready/built.js'),
    unbuilt: less('builds-unready/built.js', 'plain/ready'),
  },
  'required, writes a file of the project by a redirect': {
    asks: {
      dependencies: { redirects: '1.0.0' },
      optionalDependencies: gap,
      files: { 'made.txt': 'made\n' },
    },
    gaps: 'gap',
  },
  'directory, writes its file by a redirect': {
    asks: {
      optionalDependencies: { ...gap, ...link },
      files: {
        'libs/local/package.json': `${JSON.stringify({ name: 'local', version: '1.0.0', scripts: { install: 'node x.js > made.txt' } })}\n`,
        'libs/local/x.js': "console.log('made');\n",
        'libs/local/made.txt': 'made\n',
      },
    },
    gaps: 'gap',
  },
  'a project’s script that does without the package': {
    asks: {
      optionalDependencies: passes,
      scripts: {
        postinstall:
          'cat node_modules/gap-node-passes/package.json > /dev/null || echo fallback > node_modules/plain/fallback.js',
      },
    },
    gaps: 'gap-node-passes',
    out: [...gone('gap-node-passes'), ...more('plain/fallback.js')],
    lasting: more('plain/fallback.js'),
    leftBy: { paths: more('plain/fallback.js'), first: 'program' },
  },
};
export const FORMS: Readonly<Record<string, Form>> = { ...GATED, ...MORE };
export const GATED_FORMS = Object.keys(GATED);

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
  'install, ignore-scripts': () => [INSTALL, `${INSTALL} --ignore-scripts`],
  'ci, ignore-scripts': () => [`${CI} --ignore-scripts`],
  'ignore-scripts, install': () => [`${INSTALL} --ignore-scripts`, INSTALL],
  force: () => [`${INSTALL} --force`],
  update: () => [`npm update ${NA}`],
  'without node_modules, install': () => ['rm -rf node_modules', INSTALL],
};

/** How the last command ends on `main`. `gap`: undone, loud. `refused`: by name, exit 1. */
export type Ends = 'green' | 'gap' | 'refused';
export interface Chain extends Row {
  readonly end: Ends;
  /** Which command of the shell's is the first to meet the gap. */
  readonly gapAt?: number;
  /** The green tree is not npm's, declared: `-` npm has it, `+` rifty has it, `≠` both, not the same. */
  readonly differs?: readonly string[];
  /** The file `.bin/plain` is then. */
  readonly leads?: string;
  /** A program's install left a package out: its stderr does not say so. */
  readonly isSilent?: true;
  /** npm's own, where it is not 0. */
  readonly npmCode?: number;
}

const IGNORED = ['ignore-scripts', 'install, ignore-scripts', 'ignore-scripts, install'];
const isUninstalled = (next: string) => next.startsWith('uninstall the gaps');

function endOf(form: string, first: First, next: string): Ends {
  const { asks, grow, late, everyTime, onlyOnce, noLock } = FORMS[form]!;
  const byProgram = first === 'program';
  if (next === 'update') return 'refused';
  if (isUninstalled(next) || next === 'ignore-scripts' || next === 'install, ignore-scripts')
    return 'green';
  if (grow) return next === 'nothing' ? 'gap' : 'green';
  if (next === 'ignore-scripts, install') return everyTime ? 'gap' : 'green';
  if (next === 'nothing') return late || byProgram ? 'green' : 'gap';
  if (next.startsWith('ci')) {
    // An undone install leaves no lock.
    const hasLock = first === 'ci' || asks.lock || (byProgram && form !== 'required, own');
    if (!hasLock || late) return 'refused';
    return next === 'ci, ignore-scripts' || (onlyOnce && noLock) ? 'green' : 'gap';
  }
  if (!byProgram || !onlyOnce) return 'gap';
  return next !== 'without node_modules, install' || noLock ? 'green' : 'gap';
}

function differsAt(form: string, first: First, next: string): readonly string[] {
  const { out, lasting, unbuilt, leftBy, older } = FORMS[form]!;
  if (endOf(form, first, next) !== 'green') return [];
  if (next === 'uninstall the gaps')
    return leftBy && (leftBy.first ?? first) === first ? leftBy.paths : [];
  if (isUninstalled(next)) return [];
  if (older)
    return ['≠ package.json', '≠ package-lock.json', ...other('.package-lock.json'), ...older];
  if (first !== 'program') return IGNORED.includes(next) ? (unbuilt ?? []) : [];
  if (next === 'nothing') return out ?? [];
  return next.startsWith('ci') || next.startsWith('without') ? [] : (lasting ?? []);
}

export function chains(first: First, forms: readonly string[], nexts = Object.keys(NEXT)): Chain[] {
  return forms.flatMap((form) => {
    const { asks, gaps, grow, late, noLock, out, leads } = FORMS[form]!;
    if (noLock && first === 'ci') return [];
    return nexts.map((next): Chain => {
      const differs = differsAt(form, first, next);
      const lines = [FIRST_LINE[first], ...(grow ? [grow] : []), ...NEXT[next]!(gaps)];
      return {
        ...asks,
        ...FIRST[first],
        ...(asks.lock && { lock: asks.lock }),
        name: `${form} | ${first} | ${next}`,
        end: endOf(form, first, next),
        ...(differs.length > 0 && { differs: [...differs].sort() }),
        ...(leads && differs.includes('≠ node_modules/.bin/plain') && { leads }),
        ...(grow ? { gapAt: 1 } : !late && first !== 'program' && { gapAt: 0 }),
        ...(out && first === 'program' && form !== 'required, own' && { isSilent: true }),
        ...(late && next.startsWith('ci') && { npmCode: 1 }),
        dependencies: { ...base, ...asks.dependencies },
        files: { ...asks.files, ...('files' in FIRST[first] ? FIRST.program.files : {}) },
        before: lines.slice(0, -1),
        line: lines.at(-1)!,
      };
    });
  });
}
