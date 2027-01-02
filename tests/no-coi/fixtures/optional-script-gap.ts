/**
 * Packages whose install scripts reach a rifty gap without COI (`worker_threads.Worker`), and what a
 * project holds after commands that install them: npm 11.21.3 on Node, and rifty in a no-COI sandbox.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import type { ToolchainSandbox } from '../../../packages/rifty/src/index.ts';
import { withRegistry } from '../../browser-unit/fixtures/npm-express/oracle.ts';
import { type Packages, registryOf } from '../../browser-unit/fixtures/npm-two-installers.ts';

// The script leaves a mark in the project, named by its directory, then constructs a Worker.
const mark =
  "require('node:fs').writeFileSync(`${process.env.INIT_CWD}/ran-${process.cwd().slice(process.env.INIT_CWD.length + 1).replaceAll('/', '+')}-${process.env.npm_lifecycle_event}`, '');";
/** Node: `ERR_WORKER_INVALID_EXEC_ARGV`, exit 1. */
const GAP = `${mark}\nnew (require('node:worker_threads').Worker)('./w.js', { execArgv: ['--invalid-option'] });\n`;
/** Node: the Worker runs, exit 0. */
export const GAP_NODE_PASSES = `${mark}\nnew (require('node:worker_threads').Worker)('process.exit(0)', { eval: true });\n`;
/** Of rifty's errors, only an `Error` itself is one: a class that extends it has none. */
export const DENIES_ERRORS =
  'Object.defineProperty(Error, Symbol.hasInstance, { configurable: true, value(error) { return this === Error && Error.isError(error); } });';
/** Node and rifty: exit 0. */
export const OK = `${mark}\n`;

const scripted = (script: string, event = 'install') => ({
  fields: { scripts: { [event]: 'node run.js' } },
  files: { 'run.js': script },
});
/** Writes `built.js` beside itself, unless `path` is there; then a gap Node passes. */
const builds = (path: string, then = '') =>
  scripted(
    `${mark}\nconst fs = require('node:fs');\nif (!fs.existsSync(${path})) {\n  fs.writeFileSync('built.js', 'built');\n  ${then}\n}\n`,
  );
const WORKER = "new (require('node:worker_threads').Worker)('process.exit(0)', { eval: true });";
const asks = (kind: 'dependencies' | 'optionalDependencies', name: string, range = '1.0.0') => ({
  fields: { [kind]: { [name]: range } },
  files: {},
});
/** A package with `inner` in its tarball. */
const bundling = (
  inner: object,
  files: Record<string, string> = {},
  kind = 'optionalDependencies',
) => ({
  fields: { [kind]: { inner: '1.0.0' }, bundleDependencies: ['inner'] },
  files: {
    'node_modules/inner/package.json': JSON.stringify({
      name: 'inner',
      version: '1.0.0',
      ...inner,
    }),
    ...Object.fromEntries(
      Object.entries(files).map(([path, text]) => [`node_modules/inner/${path}`, text]),
    ),
  },
});
const runs = { scripts: { install: 'node run.js' } };
const command = (script: string) => ({
  fields: { bin: { plain: 'run.js' }, scripts: { install: 'node run.js' } },
  files: { 'run.js': `#!/usr/bin/env node\n${script}` },
});

export const PACKAGES: Packages = {
  'plain@1.0.0': {
    fields: { bin: { plain: 'bin/plain.js' } },
    files: { 'bin/plain.js': "#!/usr/bin/env node\nconsole.log('plain');\n" },
  },
  'blank@1.0.0': { fields: {}, files: {} },
  'other@1.0.0': { fields: {}, files: {} },
  'gap@1.0.0': scripted(GAP),
  'gap-node-passes@1.0.0': scripted(GAP_NODE_PASSES),
  'ok@1.0.0': scripted(OK),
  'ok@2.0.0': scripted(OK),
  'late-ok@1.0.0': scripted(OK, 'postinstall'),
  'grows@1.0.0': scripted(OK),
  'grows@2.0.0': scripted(GAP_NODE_PASSES),
  'brings-gap@1.0.0': asks('optionalDependencies', 'gap-node-passes'),
  'needs-gap@1.0.0': asks('dependencies', 'gap-node-passes'),
  'brings-ok@1.0.0': asks('optionalDependencies', 'ok'),
  'brings-ok-2@1.0.0': asks('optionalDependencies', 'ok', '2.0.0'),
  'bundles-gap@1.0.0': bundling(runs, { 'run.js': GAP_NODE_PASSES }),
  'bundles-gap-too@1.0.0': bundling(runs, { 'run.js': GAP_NODE_PASSES }),
  'bundles-ok@1.0.0': bundling(runs, { 'run.js': OK }),
  'bundles-needed-gap@1.0.0': bundling(runs, { 'run.js': GAP_NODE_PASSES }, 'dependencies'),
  'bundles-needed-ok@1.0.0': bundling(runs, { 'run.js': OK }, 'dependencies'),
  'bundle-grows@1.0.0': bundling(runs, { 'run.js': OK }),
  'bundle-grows@2.0.0': bundling(runs, { 'run.js': GAP_NODE_PASSES }),
  // What is in the tarball needs one that is not.
  'bundle-needs-gap@1.0.0': bundling({ dependencies: { 'gap-node-passes': '1.0.0' } }),
  'bundle-needs-ok@1.0.0': bundling({ dependencies: { ok: '1.0.0' } }),
  // `plain`'s command too; the launcher is `plain`'s, the first by name.
  'zz-command-gap@1.0.0': command(GAP_NODE_PASSES),
  'zz-command-ok@1.0.0': command(OK),
  'gap-pre@1.0.0': scripted(GAP_NODE_PASSES, 'preinstall'),
  'gap-post@1.0.0': scripted(GAP_NODE_PASSES, 'postinstall'),
  'builds@1.0.0': builds("''"),
  'builds-unlocked@1.0.0': builds('`${process.env.INIT_CWD}/package-lock.json`', WORKER),
  // `readies`, in a later event (npm runs those of one event at once), writes what it looks for.
  'builds-unready@1.0.0': builds("'../plain/ready'", WORKER),
  'readies@1.0.0': scripted(
    `${mark}\nrequire('node:fs').writeFileSync('../plain/ready', '');\n`,
    'postinstall',
  ),
  'redirects@1.0.0': {
    fields: { scripts: { install: 'node run.js > "$INIT_CWD/made.txt"' } },
    files: { 'run.js': `${mark}\nconsole.log('made');\n` },
  },
  // Denies what rifty ends the line with (`shell/src/lifecycle-error.ts`).
  'denies@1.0.0': scripted(`${DENIES_ERRORS}\n${GAP}`),
};

export interface Row {
  readonly name: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  /** The project's own. */
  readonly scripts?: Readonly<Record<string, string>>;
  readonly files?: Readonly<Record<string, string>>;
  /** Commands of their own before `line`. */
  readonly before?: readonly string[];
  readonly line: string;
  /** npm's lock, made first, is written to both. `whole`: made by installs, as `--package-lock-only` does
   * not see what a bundled package needs. */
  readonly lock?: true | 'whole';
}

export const INSTALL = 'npm install --no-audit --no-fund';
export const CI = 'npm ci --no-audit --no-fund';

function projectFiles(row: Row): Record<string, string> {
  const { dependencies, optionalDependencies, scripts } = row;
  const manifest = { name: 'app', version: '1.0.0', scripts, dependencies, optionalDependencies };
  return { 'package.json': `${JSON.stringify(manifest, null, 2)}\n`, ...row.files };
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
export interface End {
  readonly status: string;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: { readonly name: string; readonly feature?: string };
}
export interface Rifty {
  /** Of the commands before the last one. */
  readonly ends: readonly End[];
  readonly end: End;
  readonly files: Files;
  /** Before the last command. */
  readonly earlier: Files;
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
  { serviceWorker = false } = {},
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
        const make = 'npm install --ignore-scripts';
        const whole = `${make} && ${make} && rm -r node_modules`;
        const line = row.lock === 'whole' ? whole : `${make} --package-lock-only`;
        const { code, output } = await sh(cwd, line);
        if (code !== 0) throw new Error(output);
        locks[row.name] = await readFile(join(cwd, 'package-lock.json'), 'utf8');
      }
      for (const line of row.before ?? []) await sh(cwd, line);
      const { code, output } = await sh(cwd, row.line);
      npm[row.name] = { code, output, files: await treeOf(cwd) };
    }
    await page.context().route('**/npm-registry/**', (route) => {
      const { pathname, search } = new URL(route.request().url());
      return route.continue({ url: origin + pathname.slice('/npm-registry'.length) + search });
    });
    await page.goto('/no-coi-harness.html');
    const rifty: Record<string, Rifty> = await page.evaluate(
      async ({ root, rows, locks, serviceWorker }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = (await createSandbox({
          requireCrossOriginIsolation: false,
          ...(serviceWorker ? { serviceWorkerUrl: '/sw.js' } : { skipServiceWorker: true }),
          storage: { persistence: 'ephemeral' },
          toolchain: {
            registryUrl: '/npm-registry',
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        })) as ToolchainSandbox;
        const out: Record<string, unknown> = {};
        try {
          for (const [index, row] of rows.entries()) {
            const { name, files, line, before } = row;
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
            const ends = [];
            for (const one of before ?? []) ends.push(await project.run(one).completion);
            const earlier = await treeOf();
            const end = await project.run(line).completion;
            out[name] = { ends, end, files: await treeOf(), earlier };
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
          files: projectFiles(row),
        })),
        locks,
        serviceWorker,
      },
    );
    result = { npm, rifty };
  });
  return result!;
}
