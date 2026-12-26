import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const cfg = 'export const flag: boolean = true;\n';

/** The files a user runs with `node`, an `import` and a `require` of `.ts`, by package type. */
export const typeScriptFiles: Readonly<Record<string, string>> = {
  'package.json': '{}\n',
  'cfg.ts': cfg,
  'plain.ts': "const n: number = 1; console.log('plain', n);\n",
  'entry.ts':
    "import { flag } from './cfg.ts'; const n: number = 1; console.log('entry', flag, n);\n",
  'req.cjs': "console.log('req', require('./cfg.ts').flag);\n",
  'imp.mjs': "import { flag } from './cfg.ts'; console.log('imp', flag);\n",
  'm/package.json': '{ "type": "module" }\n',
  'm/cfg.ts': cfg,
  'm/main.ts': "import { flag } from './cfg.ts'; const n: number = 1; console.log('m', flag, n);\n",
  'm/main.js': "import { flag } from './cfg.ts'; console.log('mjs', flag);\n",
  // @babel/register in small: the main reaches the hook as written.
  'lower.cjs': `const { readFileSync } = require('node:fs');
require.extensions['.js'] = (module, file) =>
  module._compile(readFileSync(file, 'utf8').replace(/import (.+) from (.+?);/, 'const $1 = require($2);'), file);
`,
  'cli.js':
    "import { sep } from 'node:path'; console.log('hooked', sep, require.main === module);\n",
  'lowered.ts': "enum Color { Red = 4 }\nconsole.log('lowered', Color.Red as number);\n",
  'worker.ts': `import { Worker } from 'node:worker_threads';
const worker: Worker = new Worker(new URL('./thread.ts', import.meta.url));
worker.on('message', (value: unknown) => console.log('from the thread', value));
`,
  'thread.ts':
    "import { parentPort } from 'node:worker_threads';\nconst n: number = 5;\nparentPort!.postMessage(n);\n",
  'next.config.ts': `import type { NextConfig } from 'next';
import { flag } from './cfg.ts';
const config: NextConfig = { reactStrictMode: flag };
export default config;
`,
  // Next.js 16.5.3 `transpile-config.js`: its native `import()`, and swc's text, which keeps the `import`.
  'next.cjs': `const { pathToFileURL } = require('node:url');
const Module = require('node:module');
const compiled = new Module(__dirname + '/next.config.compiled.js', module);
compiled.paths = module.paths;
compiled._compile("import { flag } from './cfg.ts';\\nexport default { reactStrictMode: flag };", compiled.id);
import(pathToFileURL(__dirname + '/next.config.ts').href).then(({ default: config }) => console.log(compiled.exports.default, config));
`,
};
export const typeScriptPrograms = [
  'plain.ts',
  'entry.ts',
  'req.cjs',
  'imp.mjs',
  'm/main.ts',
  'm/main.js',
  'next.cjs',
] as const;
/** Its thread is TypeScript too. No-COI refuses every `Worker` (ADR-0470). */
export const typeScriptThread = 'worker.ts';

/** Types in `-e`, `-p` and a stdin program, and Node's flags. */
export const typeScriptLines = [
  `node -e 'const n: number = 2; console.log("eval", n, __filename)'`,
  `node -p '(3 as number) + 1'`,
  `echo 'const n: number = 5; console.log("stdin", n)' | node -`,
  `node --input-type=module-typescript -e 'import { flag } from "./cfg.ts"; console.log("module", flag as boolean)'`,
  'node -r ./lower.cjs cli.js',
  'node --experimental-transform-types lowered.ts',
  'node --experimental-strip-types plain.ts',
  'NODE_OPTIONS=--experimental-strip-types node plain.ts',
  `node -e 'child_process.fork("./plain.ts", { execArgv: ["--experimental-strip-types"] })'`,
] as const;

/** Two reports on stderr: a syntax Node refuses, and a throw whose place is the source's own. */
export const typeScriptFailures: Readonly<Record<string, string>> = {
  'enum.ts': "console.log('not run');\nenum Color { Red }\n",
  'throws.ts': `interface Shape { side: number }

function area(shape: Shape): never { throw new Error('at line 3'); }
area({ side: 1 });
`,
};

/** `run` in a directory of its own that holds `files`. */
export function inNodeProject(files: Readonly<Record<string, string>>, run: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-typescript-'));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface NativeRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export function native(dir: string, [command, ...args]: readonly string[]): NativeRun {
  const { status, stdout, stderr } = spawnSync(command as string, args, {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, FORCE_COLOR: '0' }, // Playwright's workers set it
    timeout: 60_000,
  });
  return { status, stdout, stderr };
}

/** Every program, line and failure above under real Node, by file or line. */
export function nativeTypeScriptRuns(): ReadonlyMap<string, NativeRun> {
  const runs = new Map<string, NativeRun>();
  inNodeProject({ ...typeScriptFiles, ...typeScriptFailures }, (dir) => {
    for (const name of [
      ...typeScriptPrograms,
      typeScriptThread,
      ...Object.keys(typeScriptFailures),
    ])
      runs.set(name, native(dir, [process.execPath, name]));
    for (const line of typeScriptLines) runs.set(line, native(dir, ['sh', '-c', line]));
  });
  return runs;
}

const withoutDirectories = (text: string) => text.replaceAll(/(?:file:\/\/)?\/\S*\//gu, '/');

/**
 * What a host must print of Node's report: a refusal up to its first frame (its own stack names the
 * file, line and text), a throw with its first frame. Node's header over a throw, no rifty host
 * prints (compat process.md "Fatal error stderr bytes").
 */
export function nativeReport({ stderr }: NativeRun): string {
  const lines = withoutDirectories(stderr).split('\n');
  const error = lines.findIndex((line) => /^\w*Error\b/u.test(line));
  return (
    lines[error]?.startsWith('SyntaxError')
      ? lines.slice(0, error + 1)
      : lines.slice(error, error + 2)
  ).join('\n');
}

/** A host's stderr as {@link nativeReport} compares it. */
export const hostReport = withoutDirectories;
