/**
 * Packages whose install scripts reach a rifty gap without COI (`worker_threads.Worker`), the rows
 * that install them, and what a project holds after a command — for npm 11.21.3 and for rifty.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import type { ToolchainSandbox } from '../../../packages/rifty/src/index.ts';
import { registryUpstream } from '../../../tools/registry/src/registry-mode.ts';
import { withRegistry } from '../../browser-unit/fixtures/npm-express/oracle.ts';
import { type Packages, registryOf } from '../../browser-unit/fixtures/npm-two-installers.ts';

// The script leaves a mark in the project, then constructs a Worker.
const mark =
  "require('node:fs').writeFileSync(`${process.env.INIT_CWD}/ran-${process.env.npm_package_name}-${process.env.npm_lifecycle_event}`, '');";
/** Node: `ERR_WORKER_INVALID_EXEC_ARGV`, exit 1. */
const GAP = `${mark}\nnew (require('node:worker_threads').Worker)('./w.js', { execArgv: ['--invalid-option'] });\n`;
/** Node: the Worker runs, exit 0. */
export const GAP_NODE_PASSES = `${mark}\nnew (require('node:worker_threads').Worker)('process.exit(0)', { eval: true });\n`;
/** A directory where the lock goes. */
const lockDir = "require('node:fs').mkdirSync(`${process.env.INIT_CWD}/package-lock.json`);";
/** A global npm's own code calls, replaced: here both run in one realm. */
const redact =
  "const { stringify } = JSON;\nJSON.stringify = (value, _, space) => stringify(value, (key, item) => (key === 'resolved' ? '[redacted]' : item), space);";
/** What rifty's installer then meets in `JSON.stringify` of a lock (npm is a process of its own). */
const THROWN = {
  error: "new Error('print failed')",
  null: 'null',
  undefined: 'undefined',
  string: "'print failed'",
  object: '{}',
  getter: "{ get message() { throw new Error('read') } }",
  symbol: "Symbol('print failed')",
  proxy:
    "new Proxy(new Error('print failed'), { get() { throw new Error('read') }, getPrototypeOf() { throw new Error('read') } })",
};
const thrower = (value: string) =>
  `const { stringify } = JSON;\nJSON.stringify = (of, ...rest) => { if (of?.lockfileVersion) throw ${value}; return stringify(of, ...rest); };`;
/** Built-ins by which rifty knows the line's end and the gap. */
const REPLACED = {
  instance:
    'Object.defineProperty(Error, Symbol.hasInstance, { configurable: true, value(error) { return this === Error && Error.isError(error); } });',
  error: 'globalThis.Error = class extends Error {};',
};
/** Runs `code` as rifty's installer writes a lock: after the gap. */
const atLock = (code: string) =>
  `const { stringify } = JSON;\nJSON.stringify = (of, ...rest) => { if (of?.lockfileVersion) { ${code} } return stringify(of, ...rest); };`;
/** Node and rifty: exit 0. */
export const OK = `${mark}\n`;

const gap = (scripts: Record<string, string>, script = GAP) => ({
  fields: { scripts },
  files: { 'gap.js': script, 'ok.js': OK },
});

/** An install beside the project's own, of `name`. */
const nestedInstall = (name: string, kind = 'optionalDependencies') =>
  `cd "$INIT_CWD" && mkdir nested && cd nested && echo '{"name":"nested","${kind}":{"${name}":"1.0.0"}}' > package.json && npm install --no-audit --no-fund`;

/** A package with another in its tarball, optional to it. */
const bundling = (script: string, kind = 'optionalDependencies') => ({
  fields: {
    [kind]: { 'gap-bundled': '1.0.0' },
    bundleDependencies: ['gap-bundled'],
  },
  files: {
    'node_modules/gap-bundled/package.json': JSON.stringify({
      name: 'gap-bundled',
      version: '1.0.0',
      scripts: { install: 'node gap.js' },
    }),
    'node_modules/gap-bundled/gap.js': script,
  },
});

export const PACKAGES: Packages = {
  'bundler-passes@1.0.0': bundling(GAP_NODE_PASSES),
  'bundler-ok@1.0.0': bundling(OK),
  'bundler-requires-passes@1.0.0': bundling(GAP_NODE_PASSES, 'dependencies'),
  'bundler-requires-ok@1.0.0': bundling(OK, 'dependencies'),
  'bundler-second@1.0.0': bundling(GAP_NODE_PASSES),
  'bundler-grows@1.0.0': bundling(OK),
  'bundler-grows@2.0.0': bundling(GAP_NODE_PASSES),
  'grows@1.0.0': gap({ install: 'node gap.js' }, OK),
  'grows@2.0.0': gap({ install: 'node gap.js' }, GAP_NODE_PASSES),
  'brings-passes@1.0.0': {
    fields: { optionalDependencies: { 'gap-node-passes': '1.0.0' } },
    files: {},
  },
  'needs-passes@1.0.0': { fields: { dependencies: { 'gap-node-passes': '1.0.0' } }, files: {} },
  'brings-ok@1.0.0': { fields: { optionalDependencies: { 'then-ok': '1.0.0' } }, files: {} },
  'brings-other-ok@1.0.0': { fields: { optionalDependencies: { 'then-ok': '2.0.0' } }, files: {} },
  'then-ok@2.0.0': { fields: { scripts: { install: 'node ok.js' } }, files: { 'ok.js': OK } },
  'bundler-exits@1.0.0': bundling(`${mark}\nprocess.exit(1);\n`),
  'plain@1.0.0': {
    fields: { bin: { plain: 'bin/plain.js' } },
    files: { 'bin/plain.js': "#!/usr/bin/env node\nconsole.log('plain');\n" },
  },
  'gap-install@1.0.0': gap({ install: 'node gap.js' }),
  'gap-other@1.0.0': gap({ install: 'node gap.js' }),
  'gap-preinstall@1.0.0': gap({ preinstall: 'node gap.js' }),
  'gap-postinstall@1.0.0': gap({ postinstall: 'node gap.js' }),
  // The gap in its second script.
  'gap-second@1.0.0': gap({ preinstall: 'node ok.js', install: 'node gap.js' }),
  // The gap in its first script: npm runs none of its others.
  'gap-first@1.0.0': gap({ preinstall: 'node gap.js', postinstall: 'node ok.js' }),
  'gap-node-passes@1.0.0': gap({ install: 'node gap.js' }, GAP_NODE_PASSES),
  // The shell refuses the line before any of it runs (`shell.background`). Node: exit 0.
  'shell-gap@1.0.0': { fields: { scripts: { install: 'echo one & wait' } }, files: {} },
  // Then rifty's installer cannot write the lock, nor can npm.
  'gap-lock@1.0.0': gap({ install: 'node gap.js' }, `${lockDir}\n${GAP}`),
  ...Object.fromEntries(
    Object.entries(THROWN).map(([kind, value]) => [
      `throws-${kind}@1.0.0`,
      gap({ install: 'node gap.js' }, `${thrower(value)}\n${GAP}`),
    ]),
  ),
  'blank@1.0.0': { fields: {}, files: {} },
  'other@1.0.0': { fields: {}, files: {} },
  // A binding the realm cannot give back, and the gap.
  'gap-unrestorable@1.0.0': gap({
    install: `node -e "Object.defineProperty(globalThis, '__dirname', { configurable: false }); require('./gap.js')"`,
  }),
  'instance-gap@1.0.0': gap({ install: 'node gap.js' }, `${atLock(REPLACED.instance)}\n${GAP}`),
  'instance-before-gap@1.0.0': gap({ install: 'node gap.js' }, `${REPLACED.instance}\n${GAP}`),
  'error-gap@1.0.0': gap({ install: 'node gap.js' }, `${atLock(REPLACED.error)}\n${GAP}`),
  'redact-gap@1.0.0': gap({ install: 'node gap.js' }, `${redact}\n${GAP}`),
  'redact-exit@1.0.0': gap({ install: 'node gap.js' }, `${redact}\nprocess.exit(1);\n`),
  // A required package whose script runs after the optional ones' `install`.
  'scripted@1.0.0': { fields: { scripts: { postinstall: 'node ok.js' } }, files: { 'ok.js': OK } },
  'npm-user@1.0.0': {
    fields: { scripts: { postinstall: 'npm --version && echo built > built' } },
    files: {},
  },
  // Forgives its own failure, not rifty's refusal.
  'tolerant@1.0.0': {
    fields: { scripts: { postinstall: 'node ok.js || true' } },
    files: { 'ok.js': OK },
  },
  'runner@1.0.0': {
    fields: { scripts: { postinstall: 'npm run build || true', build: 'node ok.js' } },
    files: { 'ok.js': OK },
  },
  'marker@1.0.0': {
    fields: { bin: { marker: 'ok.js' }, scripts: { postinstall: 'marker || true' } },
    files: { 'ok.js': `#!/usr/bin/env node\n${OK}` },
  },
  // Forgives its own npm, which met the refusal.
  'nester@1.0.0': {
    fields: {
      scripts: {
        postinstall: `cd "$INIT_CWD" && mkdir nested && cd nested && echo '{"name":"nested"}' > package.json && npm install scripted --no-audit --no-fund || true`,
      },
    },
    files: {},
  },
  // `plain`'s command too; the last by name, so the launcher is `plain`'s.
  'zz-command@1.0.0': {
    fields: { bin: { plain: 'gap.js' }, scripts: { install: 'node gap.js' } },
    files: { 'gap.js': GAP },
  },
  'zz-command-exit@1.0.0': {
    fields: { bin: { plain: 'ok.js' }, scripts: { install: 'exit 1' } },
    files: { 'ok.js': OK },
  },
  'exits@1.0.0': { fields: { scripts: { install: 'exit 1' } }, files: {} },
  // Its own install drops an optional package: nothing after that in its line.
  'nest-gap@1.0.0': {
    fields: { scripts: { install: `${nestedInstall('gap-install')}; echo on > "$INIT_CWD/on"` } },
    files: {},
  },
  'gap-forgiven@1.0.0': gap({ install: 'node gap.js || true' }),
  // Its program starts the one with the gap.
  'gap-in-child@1.0.0': {
    fields: { scripts: { install: 'node parent.js' } },
    files: {
      'parent.js':
        "require('node:child_process').spawn(process.execPath, ['gap.js'], { stdio: 'inherit' }).on('close', (code) => { process.exitCode = code; });\n",
      'gap.js': GAP_NODE_PASSES,
    },
  },
  'nest-refused@1.0.0': {
    fields: { scripts: { postinstall: `${nestedInstall('scripted')}; echo on > "$INIT_CWD/on"` } },
    files: {},
  },
  'sleeper@1.0.0': {
    fields: { scripts: { postinstall: 'echo asleep > "$INIT_CWD/asleep"; sleep 3' } },
    files: {},
  },
  // Host failures, not the script's (Node: exit 0). The realm cannot give `__dirname` back.
  'unrestorable@1.0.0': {
    fields: {
      scripts: {
        install: `node -e "Object.defineProperty(globalThis, '__dirname', { configurable: false })"`,
      },
    },
    files: {},
  },
  // A slot's value the realm cannot put back (ADR-0581): the next node is refused by name.
  'freezer@1.0.0': {
    fields: { scripts: { install: 'node freeze.js' } },
    files: {
      'freeze.js': `${mark}\nError.prepareStackTrace = () => 'BAD';\nObject.freeze(Error);\n`,
    },
  },
  'then-ok@1.0.0': { fields: { scripts: { install: 'node ok.js' } }, files: { 'ok.js': OK } },
  'carrier@1.0.0': { fields: { optionalDependencies: { 'gap-install': '1.0.0' } }, files: {} },
  'bundler@1.0.0': {
    fields: {
      optionalDependencies: { 'gap-bundled': '1.0.0' },
      bundleDependencies: ['gap-bundled'],
    },
    files: {
      'node_modules/gap-bundled/package.json': JSON.stringify({
        name: 'gap-bundled',
        version: '1.0.0',
        scripts: { install: 'node gap.js' },
      }),
      'node_modules/gap-bundled/gap.js': GAP,
    },
  },
};

export interface Row {
  readonly name: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  /** The project's own. */
  readonly scripts?: Readonly<Record<string, string>>;
  readonly line: string;
  /** npm's lock, made first with `--package-lock-only`, is written to both. */
  readonly lock?: true;
  /** Commands of their own before `line`. */
  readonly before?: string | readonly string[];
  /** Keep what the project holds just before `line`: `Rifty.earlier`. */
  readonly keepEarlier?: true;
  /** More files of the project. */
  readonly files?: Readonly<Record<string, string>>;
  /** rifty: Stop once this file is there. */
  readonly stopAt?: string;
  /** No script runs: rifty ends with npm's code. */
  readonly scriptless?: true;
}

export const INSTALL = 'npm install --no-audit --no-fund';
const one = { 'gap-install': '1.0.0' };
const plain = { plain: '1.0.0' };
export const ROWS: readonly Row[] = [
  { name: 'top-level install', dependencies: plain, optionalDependencies: one, line: INSTALL },
  {
    name: 'top-level preinstall',
    dependencies: plain,
    optionalDependencies: { 'gap-preinstall': '1.0.0' },
    line: INSTALL,
  },
  {
    name: 'top-level postinstall',
    dependencies: plain,
    optionalDependencies: { 'gap-postinstall': '1.0.0' },
    line: INSTALL,
  },
  {
    name: 'gap in the second script',
    dependencies: plain,
    optionalDependencies: { 'gap-second': '1.0.0' },
    line: INSTALL,
  },
  {
    name: 'gap in the first script',
    dependencies: plain,
    optionalDependencies: { 'gap-first': '1.0.0' },
    line: INSTALL,
  },
  { name: 'transitive', dependencies: { ...plain, carrier: '1.0.0' }, line: INSTALL },
  { name: 'bundled', dependencies: { ...plain, bundler: '1.0.0' }, line: INSTALL },
  {
    name: 'npm ci',
    dependencies: plain,
    optionalDependencies: one,
    line: 'npm ci --no-audit --no-fund',
    lock: true,
  },
  {
    name: 'the project’s own scripts after the gap',
    dependencies: plain,
    optionalDependencies: one,
    scripts: { postinstall: 'echo own > own', prepare: 'echo prepared > prepared' },
    line: INSTALL,
  },
  {
    name: 'the project’s own script that calls npm by npm_execpath, after the gap',
    dependencies: plain,
    optionalDependencies: one,
    scripts: {
      postinstall: 'node "$npm_execpath" run custom && echo own > own',
      custom: 'echo custom > custom',
    },
    line: INSTALL,
  },
  // Each starts an npm of its own, which met no gap.
  {
    name: 'scripts that run npm after the gap',
    dependencies: { ...plain, 'npm-user': '1.0.0' },
    optionalDependencies: one,
    scripts: {
      postinstall: 'npm run build && echo own > own',
      build: 'echo build > build',
      prepare: 'echo prepared > prepared',
    },
    line: INSTALL,
  },
  {
    name: 'npm uninstall',
    dependencies: { ...plain, blank: '1.0.0' },
    optionalDependencies: one,
    line: 'npm uninstall blank --no-audit --no-fund',
  },
  {
    name: 'npm install <package>',
    dependencies: plain,
    optionalDependencies: one,
    line: `${INSTALL} blank`,
  },
  // Without the gap this binding fails the install (the fault spec).
  {
    name: 'a gap beside a global that cannot go back',
    dependencies: plain,
    optionalDependencies: { 'gap-unrestorable': '1.0.0' },
    scripts: { postinstall: 'echo own > own' },
    line: INSTALL,
  },
  {
    name: '--ignore-scripts',
    dependencies: plain,
    optionalDependencies: one,
    line: `${INSTALL} --ignore-scripts`,
    scriptless: true,
  },
];

/** A required package whose later script starts `node`, and what the script leaves with npm. rifty
 * refuses that `node` (`no-coi.nodeAfterLiveExit`), forgiven or not: the install fails. */
export const REFUSED: readonly (Row & { readonly done: string })[] = (
  [
    ['node', 'scripted', 'ran-scripted-postinstall'],
    ['node, forgiven', 'tolerant', 'ran-tolerant-postinstall'],
    ['npm run, forgiven', 'runner', 'node_modules/runner/ran-runner-build'],
    ['a command of .bin, forgiven', 'marker', 'ran-marker-postinstall'],
    ['npm install, forgiven', 'nester', 'nested/node_modules/scripted/package.json'],
  ] as const
).map(([how, name, done]) => ({
  name: `a required script after the gap: ${how}`,
  dependencies: { ...plain, [name]: '1.0.0' },
  optionalDependencies: one,
  line: INSTALL,
  done,
}));

/** Rows where rifty's tree is not npm's: what rifty leaves instead. */
export const DECLARED: readonly Row[] = [
  // Node runs the Worker: npm keeps the package, rifty drops it.
  {
    name: 'a script Node passes',
    dependencies: plain,
    optionalDependencies: { 'gap-node-passes': '1.0.0' },
    line: INSTALL,
  },
  {
    name: 'the rest of the line',
    dependencies: plain,
    optionalDependencies: one,
    line: `${INSTALL} && echo after`,
  },
  // The second one's script is refused before it runs: it leaves no mark; the tree is npm's.
  {
    name: 'two optional, both with the gap',
    dependencies: plain,
    optionalDependencies: { ...one, 'gap-other': '1.0.0' },
    line: INSTALL,
  },
  // The project's own `node` is refused: its script fails, the installed tree stays.
  {
    name: 'the project’s own node after the gap',
    dependencies: plain,
    optionalDependencies: one,
    scripts: { postinstall: 'node gap.js' },
    line: INSTALL,
  },
  // The shared realm: what a script replaced, rifty's installer meets, with a gap and without.
  {
    name: 'a global replaced, a gap',
    dependencies: plain,
    optionalDependencies: { 'redact-gap': '1.0.0' },
    line: INSTALL,
  },
  {
    name: 'a global replaced, no gap',
    dependencies: plain,
    optionalDependencies: { 'redact-exit': '1.0.0' },
    line: INSTALL,
  },
];

/** The install, or a command of the line beside it, fails; as on main but where a row says so. */
export const FAILING: readonly Row[] = [
  { name: 'required', dependencies: { ...plain, ...one }, line: INSTALL },
  {
    name: 'a gap in the line',
    dependencies: plain,
    optionalDependencies: one,
    line: `node gap.js && ${INSTALL}`,
  },
  {
    name: 'npm rebuild',
    dependencies: plain,
    optionalDependencies: one,
    line: `${INSTALL} --ignore-scripts && npm rebuild`,
  },
  // No program ended at a gap: the realm is whole, the line goes on.
  {
    name: 'a line the shell refuses, optional',
    dependencies: plain,
    optionalDependencies: { 'shell-gap': '1.0.0' },
    line: INSTALL,
  },
  {
    name: 'a line the shell refuses, required',
    dependencies: { ...plain, 'shell-gap': '1.0.0' },
    line: `${INSTALL} || echo recovered > recovered`,
  },
  // A program did end at a gap before it: the install fails with the refusal, the line with the gap.
  // On main the gap itself ended the install.
  {
    name: 'a line the shell refuses, after a gap',
    dependencies: plain,
    optionalDependencies: { ...one, 'shell-gap': '1.0.0' },
    line: INSTALL,
  },
  // The installer's own failure after a gap: the line ends all the same, what is installed stays (on
  // main the gap had undone it).
  {
    name: 'no lock after the gap',
    dependencies: plain,
    optionalDependencies: { 'gap-lock': '1.0.0' },
    line: `${INSTALL} ; echo after > after`,
  },
];

const local = (install: string) => ({
  dependencies: plain,
  optionalDependencies: { local: 'file:libs/local' },
  files: {
    'libs/local/package.json': `${JSON.stringify({ name: 'local', version: '1.0.0', scripts: { install } })}\n`,
    'libs/local/gap.js': GAP,
  },
  line: INSTALL,
});
const sleeper = (optional: string) => ({
  dependencies: { ...plain, sleeper: '1.0.0' },
  optionalDependencies: { [optional]: '1.0.0' },
  line: INSTALL,
  stopAt: 'asleep',
});
const lineOf = (kind: keyof typeof REPLACED) => ({
  files: {
    'a.js': `${REPLACED[kind]}\nnew (require('node:worker_threads').Worker)('./w.js', { execArgv: ['--invalid-option'] });\n`,
  },
  line: 'node a.js || echo after > after',
});
/** A program replaced what rifty asks; each beside the same in a line without npm, where main is alike. */
export const ASKED = {
  instance: {
    name: 'Error[Symbol.hasInstance] replaced after the gap',
    dependencies: plain,
    optionalDependencies: { 'instance-gap': '1.0.0' },
    line: `${INSTALL} || echo after > after`,
  },
  instanceBefore: {
    name: 'Error[Symbol.hasInstance] replaced before the gap',
    dependencies: plain,
    optionalDependencies: { 'instance-before-gap': '1.0.0' },
    line: `${INSTALL} || echo after > after`,
  },
  instanceInLine: { name: 'Error[Symbol.hasInstance] replaced, no npm', ...lineOf('instance') },
  error: {
    name: 'Error replaced after the gap',
    dependencies: plain,
    optionalDependencies: { 'error-gap': '1.0.0' },
    line: `${INSTALL} || echo after > after`,
  },
  errorInLine: { name: 'Error replaced, no npm', ...lineOf('error') },
} satisfies Record<string, Row>;

/** With the npm of the image, which is a program of its own. Needs a Service Worker. */
export const IMAGE = {
  ours: {
    name: 'npm of the image: rifty’s own npm after the gap',
    dependencies: plain,
    optionalDependencies: one,
    scripts: {
      postinstall: 'node "$npm_execpath" run custom && echo own > own',
      custom: 'echo custom > custom',
    },
    line: INSTALL,
  },
  theirs: {
    name: 'npm of the image: what it answers, after the gap',
    dependencies: plain,
    optionalDependencies: one,
    scripts: { postinstall: 'npm --version && echo own > own' },
    line: INSTALL,
  },
  trace: {
    name: 'npm of the image: npm ls --all after a bundled gap',
    dependencies: { ...plain, 'bundler-passes': '1.0.0' },
    before: INSTALL,
    line: 'npm ls --all',
  },
} satisfies Record<string, Row>;

const started = {
  files: {
    'run.js':
      "require('node:child_process').spawn('npm', ['install', '--no-audit', '--no-fund'], { stdio: 'inherit' }).on('close', (code) => console.log('npm ended', code));\n",
  },
  line: 'node run.js',
};
/** A program starts the install: each script has a process of its own. Needs a Service Worker. */
export const STARTED = {
  passes: {
    name: 'started by a program: a script Node passes',
    dependencies: plain,
    optionalDependencies: { 'gap-node-passes': '1.0.0' },
    ...started,
  },
  later: {
    name: 'started by a program: a required script after the gap',
    dependencies: { ...plain, scripted: '1.0.0' },
    optionalDependencies: one,
    ...started,
  },
  byRun: {
    name: 'started by a program: by npm run',
    dependencies: plain,
    optionalDependencies: one,
    scripts: { setup: `${INSTALL} && echo on > on` },
    files: {
      'run.js':
        "require('node:child_process').spawn('npm', ['run', 'setup'], { stdio: 'inherit' }).on('close', (code) => console.log('npm ended', code));\n",
    },
    line: 'node run.js',
  },
  inChild: {
    name: 'started by a program: the program with the gap, by the script’s own',
    dependencies: plain,
    optionalDependencies: { 'gap-in-child': '1.0.0' },
    line: `${INSTALL} && echo on > on`,
  },
  required: {
    name: 'started by a program: required',
    dependencies: { ...plain, ...one },
    ...started,
  },
} satisfies Record<string, Row>;

/** The installer fails after the gap, whatever it throws: the line ends there, as on main. */
export const ENDED: readonly Row[] = Object.keys(THROWN).flatMap((kind) =>
  [';', '||'].map((then) => ({
    name: `the installer throws after a gap: ${kind} ${then}`,
    dependencies: plain,
    optionalDependencies: { [`throws-${kind}`]: '1.0.0' },
    line: `${INSTALL} ${then} echo after > after`,
  })),
);

const ownSleeper = (optional: string) => ({
  dependencies: plain,
  optionalDependencies: { [optional]: '1.0.0' },
  scripts: { postinstall: 'echo asleep > asleep; sleep 3' },
  line: INSTALL,
  stopAt: 'asleep',
});
const bundled = (name: string, line: string, before?: string) => ({
  name: `the next command: bundled ${name}, ${before ? 'then ' : ''}${line}`,
  dependencies: { ...plain, [name]: '1.0.0' },
  line,
  before,
});
export const CI = 'npm ci --no-audit --no-fund';
/** Pairs of commands over an optional package in another's tarball. */
export const BUNDLED = {
  first: bundled('bundler-passes', INSTALL),
  again: bundled('bundler-passes', INSTALL, INSTALL),
  blank: bundled('bundler-passes', `${INSTALL} blank`, INSTALL),
  ci: bundled('bundler-passes', CI, INSTALL),
  exits: [
    bundled('bundler-exits', INSTALL),
    bundled('bundler-exits', INSTALL, INSTALL),
    bundled('bundler-exits', `${INSTALL} blank`, INSTALL),
    bundled('bundler-exits', CI, INSTALL),
  ],
};

/** What else is not npm's: a command and a linked directory (`exit 1` alike), Stop, nested installs, a forgiven gap. */
export const KNOWN = {
  commandGap: {
    name: 'a command two packages have, a gap',
    dependencies: plain,
    optionalDependencies: { 'zz-command': '1.0.0' },
    line: INSTALL,
  },
  commandExit: {
    name: 'a command two packages have, exit 1',
    dependencies: plain,
    optionalDependencies: { 'zz-command-exit': '1.0.0' },
    line: INSTALL,
  },
  localGap: { name: 'a linked directory, a gap', ...local('node gap.js') },
  localExit: { name: 'a linked directory, exit 1', ...local('exit 1') },
  stopGap: { name: 'Stop after a gap', ...sleeper('gap-install') },
  stopExit: { name: 'Stop after exit 1', ...sleeper('exits') },
  stopOwnGap: {
    name: 'Stop in the project’s own script after a gap',
    ...ownSleeper('gap-install'),
  },
  stopOwnExit: { name: 'Stop in the project’s own script after exit 1', ...ownSleeper('exits') },
  piped: {
    name: 'a required gap, the install in a pipe',
    dependencies: { ...plain, ...one },
    line: `${INSTALL} 2>&1 | cat`,
  },
  pipedOut: {
    name: 'a required gap, stdout alone in a pipe',
    dependencies: { ...plain, ...one },
    line: `${INSTALL} | cat`,
  },
  nestedGap: {
    name: 'a required script whose own install met the gap',
    dependencies: { ...plain, 'nest-gap': '1.0.0' },
    line: INSTALL,
  },
  nestedRefused: {
    name: 'a required script whose own install lost an optional package',
    dependencies: { ...plain, 'nest-refused': '1.0.0' },
    optionalDependencies: one,
    line: INSTALL,
  },
  nestedOptional: {
    name: 'an optional script whose own install met the gap',
    dependencies: plain,
    optionalDependencies: { 'nest-gap': '1.0.0' },
    line: INSTALL,
  },
  nestedOptionalRefused: {
    name: 'an optional script whose own install lost an optional package',
    dependencies: plain,
    optionalDependencies: { ...one, 'nest-refused': '1.0.0' },
    line: INSTALL,
  },
  directoryNeeds: {
    name: 'a linked directory that needs a package with the gap',
    dependencies: plain,
    optionalDependencies: { local: 'file:libs/local' },
    files: {
      'libs/local/package.json': `${JSON.stringify({ name: 'local', version: '1.0.0', dependencies: one })}\n`,
      'libs/local/mine.js': 'module.exports = 1;\n',
    },
    line: INSTALL,
  },
  nextAdds: {
    name: 'the next command: npm install <package>',
    dependencies: plain,
    optionalDependencies: { 'gap-node-passes': '1.0.0' },
    before: INSTALL,
    line: `${INSTALL} blank`,
  },
  nextSame: {
    name: 'the next command: what the refusal dropped',
    dependencies: plain,
    optionalDependencies: { ...one, 'then-ok': '1.0.0' },
    before: INSTALL,
    line: INSTALL,
  },
  nextIgnored: {
    name: 'the next command: after --ignore-scripts',
    dependencies: plain,
    optionalDependencies: { 'gap-node-passes': '1.0.0' },
    before: `${INSTALL} --ignore-scripts`,
    line: INSTALL,
  },
  nextCarrier: {
    name: 'the next command: npm uninstall of what brings the gap',
    dependencies: { ...plain, carrier: '1.0.0' },
    optionalDependencies: { 'then-ok': '1.0.0' },
    before: INSTALL,
    line: 'npm uninstall carrier --no-audit --no-fund',
  },
  nextWayOut: {
    name: 'the next command: npm uninstall of the gap',
    dependencies: plain,
    optionalDependencies: { ...one, 'then-ok': '1.0.0' },
    before: INSTALL,
    line: 'npm uninstall gap-install --no-audit --no-fund',
  },
  forgivenRequired: {
    name: 'a required script that forgives the gap',
    dependencies: { ...plain, 'gap-forgiven': '1.0.0' },
    line: INSTALL,
  },
  forgivenOptional: {
    name: 'an optional script that forgives the gap',
    dependencies: plain,
    optionalDependencies: { 'gap-forgiven': '1.0.0' },
    line: INSTALL,
  },
  ownForgives: {
    name: 'the project’s own script that forgives an install a required gap failed',
    dependencies: plain,
    scripts: {
      postinstall: `${nestedInstall('gap-install', 'dependencies')} || true && echo on > "$INIT_CWD/on"`,
    },
    line: INSTALL,
  },
  ownGap: {
    name: 'the project’s own script whose install met the gap',
    dependencies: plain,
    scripts: { postinstall: `${nestedInstall('gap-install')}; echo on > "$INIT_CWD/on"` },
    line: INSTALL,
  },
  ownCut: {
    name: 'the project’s own script whose install lost an optional package',
    dependencies: plain,
    optionalDependencies: one,
    scripts: { postinstall: `${nestedInstall('scripted')}; echo on > "$INIT_CWD/on"` },
    line: INSTALL,
  },
} satisfies Record<string, Row>;

/** The host could not run an optional package's script: the install fails, as on main. */
export const FAULTS: readonly Row[] = [
  {
    name: 'globals not restored',
    dependencies: plain,
    optionalDependencies: { unrestorable: '1.0.0' },
    line: INSTALL,
  },
  {
    name: 'a retired realm',
    dependencies: plain,
    optionalDependencies: { freezer: '1.0.0', 'then-ok': '1.0.0' },
    line: INSTALL,
  },
];

/** A project's files; the line's own `gap.js` for the row that runs it. */
export function projectFiles(row: Row): Record<string, string> {
  return {
    'package.json': `${JSON.stringify(
      {
        name: 'app',
        version: '1.0.0',
        ...(row.scripts ? { scripts: row.scripts } : {}),
        ...(row.dependencies ? { dependencies: row.dependencies } : {}),
        ...(row.optionalDependencies ? { optionalDependencies: row.optionalDependencies } : {}),
      },
      null,
      2,
    )}\n`,
    ...row.files,
    'gap.js': GAP.replace('${process.env.INIT_CWD}', '.').replace(
      '${process.env.npm_package_name}-${process.env.npm_lifecycle_event}',
      'line',
    ),
  };
}

/** Path → sha256 of the bytes, or `->` for a link to a directory; rifty's own install record left out. */
export function digest(files: Readonly<Record<string, string | null>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(files)
      .filter(([path]) => path !== 'node_modules/.rifty-install-stamp.json')
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([path, text]) => [
        path,
        text === null ? '->' : createHash('sha256').update(text).digest('hex').slice(0, 16),
      ]),
  );
}

/** A command of `.bin` is `-> ` and the file it leads to; another link, `null`. */
export type Files = Record<string, string | null>;
export interface Npm {
  readonly code: number;
  readonly output: string;
  readonly files: Files;
}
export interface Rifty {
  readonly end: {
    readonly status: string;
    readonly exitCode: number | null;
    readonly stdout: string;
    readonly stderr: string;
    readonly error?: { readonly name: string; readonly feature?: string };
  };
  readonly files: Files;
  /** Stop was sent before the command ended. */
  readonly stopped: boolean;
  /** Before the last command, where the row asked (`keepEarlier`). */
  readonly earlier?: Files;
}

async function treeOf(dir: string): Promise<Files> {
  const files: Files = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name);
    files[path.slice(dir.length + 1)] = !entry.isSymbolicLink()
      ? await readFile(path, 'utf8')
      : path.includes('.bin/')
        ? `-> ${await readFile(path, 'utf8')}`
        : null;
  }
  return files;
}

/** `rows` with npm 11.21.3 on Node, then in a no-COI SDK sandbox: each its own project. */
export async function besideNpm(
  page: Page,
  rows: readonly Row[],
  { serviceWorker = false, image }: { serviceWorker?: boolean; image?: Buffer } = {},
): Promise<{ npm: Record<string, Npm>; rifty: Record<string, Rifty> }> {
  let result: { npm: Record<string, Npm>; rifty: Record<string, Rifty> } | undefined;
  await withRegistry(registryOf(PACKAGES), async (dir, origin) => {
    const env = {
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      HOME: dir,
      TMPDIR: dir,
      npm_config_registry: `${origin}/`,
      npm_config_update_notifier: 'false',
    };
    await mkdir(join(dir, 'bin'));
    await writeFile(
      join(dir, 'bin/npm'),
      `#!/bin/sh\nexec ${process.execPath} ${join(dir, 'package/bin/npm-cli.js')} "$@"\n`,
      { mode: 0o755 },
    );
    const sh = (cwd: string, line: string) =>
      new Promise<{ code: number; output: string }>((resolve, reject) =>
        execFile(
          '/bin/sh',
          ['-c', line],
          { cwd, env, timeout: 60_000 },
          (error, stdout, stderr) => {
            const code = error ? error.code : 0;
            // Killed at the timeout: no exit code, so no answer of npm's.
            if (typeof code !== 'number') reject(error);
            else resolve({ code, output: stdout + stderr });
          },
        ),
      );
    const locks: Record<string, string> = {};
    const npm: Record<string, Npm> = {};
    for (const [index, row] of rows.entries()) {
      const cwd = join(dir, `row${index}`);
      await mkdir(cwd);
      for (const [path, text] of Object.entries(projectFiles(row))) {
        await mkdir(dirname(join(cwd, path)), { recursive: true });
        await writeFile(join(cwd, path), text);
      }
      if (row.lock) {
        const { code, output } = await sh(cwd, 'npm install --package-lock-only --ignore-scripts');
        if (code !== 0) throw new Error(output);
        locks[row.name] = await readFile(join(cwd, 'package-lock.json'), 'utf8');
      }
      for (const line of [row.before ?? []].flat()) await sh(cwd, line);
      const { code, output } = await sh(cwd, row.line);
      npm[row.name] = { code, output, files: await treeOf(cwd) };
    }
    await page.context().route('**/npm-registry/**', (route) => {
      const { pathname, search } = new URL(route.request().url());
      return route.continue({ url: origin + pathname.slice('/npm-registry'.length) + search });
    });
    if (image) await page.context().route('**/npm.bin', (route) => route.fulfill({ body: image }));
    await page.goto('/no-coi-harness.html');
    const rifty: Record<string, Rifty> = await page.evaluate(
      async ({ root, rows, locks, serviceWorker, imageOrigin }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = (await createSandbox({
          requireCrossOriginIsolation: false,
          ...(serviceWorker ? { serviceWorkerUrl: '/sw.js' } : { skipServiceWorker: true }),
          storage: { persistence: 'ephemeral' },
          toolchain: {
            registryUrl: '/npm-registry',
            ...(imageOrigin && {
              npmImageUrl: '/npm.bin',
              npmImageMode: 'fallback',
              registryOrigin: imageOrigin,
            }),
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        })) as ToolchainSandbox;
        const out: Record<string, unknown> = {};
        try {
          for (const [index, row] of rows.entries()) {
            const { name, files, line, before, stopAt } = row;
            const project = sandbox.project({ root: `/row${index}` });
            for (const [path, text] of Object.entries({
              ...files,
              ...(locks[name] === undefined ? {} : { 'package-lock.json': locks[name] }),
            })) {
              const parent = path.slice(0, Math.max(0, path.lastIndexOf('/')));
              if (parent) await project.fs.mkdir(parent, { recursive: true });
              await project.fs.writeFile(path, text);
            }
            const treeOf = async (): Promise<Record<string, string | null>> => {
              const tree: Record<string, string | null> = {};
              const walk = async (at: string): Promise<void> => {
                for (const entry of await project.fs.readdir(at || '.')) {
                  const path = at ? `${at}/${entry.name}` : entry.name;
                  if (entry.isDirectory) await walk(path);
                  else
                    tree[path] = !entry.isSymbolicLink
                      ? await project.fs.readFile(path, 'utf8')
                      : path.includes('.bin/')
                        ? `-> ${await project.fs.readFile(path, 'utf8')}`
                        : null;
                }
              };
              await walk('');
              return tree;
            };
            for (const one of [before ?? []].flat()) await project.run(one).completion;
            const earlier = row.keepEarlier && (await treeOf());
            const run = project.run(line);
            let isOver = false;
            let stopped = false;
            void run.completion.then(() => {
              isOver = true;
            });
            while (stopAt !== undefined && !isOver) {
              const entries = await project.fs.readdir('.');
              const isThere = entries.some(({ name }: { name: string }) => name === stopAt);
              if (isThere) {
                stopped = !isOver;
                await run.stop();
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
            const end = await run.completion;
            out[name] = { end, files: await treeOf(), stopped, ...(earlier && { earlier }) };
          }
          return out as Record<string, Rifty>;
        } finally {
          await sandbox.dispose();
        }
      },
      {
        root: process.cwd(),
        rows: rows.map((row) => ({
          name: row.name,
          line: row.line,
          before: row.before,
          keepEarlier: row.keepEarlier,
          files: projectFiles(row),
          stopAt: row.stopAt,
        })),
        locks,
        serviceWorker,
        imageOrigin: image && new URL(registryUpstream({})).origin,
      },
    );
    result = { npm, rifty };
  });
  return result!;
}
