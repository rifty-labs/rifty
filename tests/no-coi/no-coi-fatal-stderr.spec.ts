import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { nodeFileRoot } from '../browser-unit/fixtures/node-file-programs.ts';
import {
  type ProcessLifecycleCase,
  runLifecycleOracle,
} from '../browser-unit/fixtures/process-lifecycle-cases.ts';

// A no-COI project command whose `node` dies of a synchronous fatal error
// prints Node v24's fatal report and exits with its status. Node:
// src/node_errors.cc TriggerUncaughtException → ReportFatalException
// (GetErrorSource header, the inspected error, `Node.js vX` trailer). Each row
// runs verbatim in live Node (the oracle) and as the same project command line.
//
// Normalized: the oracle cwd and the project root → `<root>` (also inside
// `file://` URLs); frames outside `<root>`/`[eval]` (Node's `node:internal`,
// rifty's host modules) are dropped; the trailer keeps the major version.
// Compared: exit status and every FatalShape field. A field rifty does not
// reproduce on any host is a declared residual (compat process.md, "Fatal
// error stderr bytes"): rifty prints exactly the declared value and Node does
// not, so any other output or a fix fails until the declaration changes.

interface FatalShape {
  /** GetErrorSource: `<file>:<line>`, source line, caret. */
  readonly header: string | null;
  /** The printed error before its frames (name, message, continuation lines). */
  readonly error: string;
  /** The error is printed with its stack (any frame, internal ones included). */
  readonly stack: boolean;
  /** First frame located in `<root>` or `[eval]`. */
  readonly userFrame: string | null;
  /** Inspected own properties (`{ code, requireStack }`). */
  readonly props: string | null;
  /** The non-Error `--trace-uncaught` hint line. */
  readonly hint: boolean;
  readonly trailer: string | null;
}

interface FatalRow extends ProcessLifecycleCase {
  /** Rifty's declared value of each field that differs from Node. */
  readonly residual: Partial<FatalShape>;
  /** A file of the row run before it, a command of its own in the same realm. */
  readonly before?: string;
}

const FRAME = /^\s+at /u;
const CARET = /^\s*\^+\s*$/u;
const HINT = /^\(Use `node --trace-uncaught \.\.\.` to show where the exception was thrown\)$/u;
const TRAILER = /^Node\.js (v\d+)\.\d+\.\d+$/u;

function fatalShape(stderr: string, root: string): FatalShape {
  const lines = stripVTControlCharacters(stderr)
    .replaceAll('\r', '')
    .replaceAll(root, '<root>')
    .split('\n');
  const trim = () => {
    while (lines[0] === '') lines.shift();
    while (lines.at(-1) === '') lines.pop();
  };
  trim();
  const version = lines.at(-1)?.match(TRAILER)?.[1];
  if (version !== undefined) lines.pop();
  trim();
  const hintAt = lines.findIndex((line) => HINT.test(line));
  if (hintAt !== -1) lines.splice(hintAt, 1);
  const header = CARET.test(lines[2] ?? '') ? lines.splice(0, 3).join('\n') : null;
  trim();
  let props: string | null = null;
  const close = lines.lastIndexOf('}');
  const open = lines.findLastIndex((line, index) => index < close && /(?:^| )\{$/u.test(line));
  if (close !== -1 && open !== -1) {
    props = lines
      .slice(open + 1, close)
      .map((line) => line.trim())
      .join('\n');
    const opener = (lines[open] ?? '').replace(/ ?\{$/u, '');
    lines.splice(open, close - open + 1, ...(opener === '' ? [] : [opener]));
  }
  const firstFrame = lines.findIndex((line) => FRAME.test(line));
  const frames = firstFrame === -1 ? [] : lines.slice(firstFrame);
  return {
    header,
    error: (firstFrame === -1 ? lines : lines.slice(0, firstFrame)).join('\n'),
    stack: frames.length > 0,
    userFrame:
      frames
        .find((line) => /<root>|\[eval\]/u.test(line) && !/node:internal/u.test(line))
        ?.trim() ?? null,
    props,
    hint: hintAt !== -1,
    trailer: version === undefined ? null : `Node.js ${version}`,
  };
}

// Residuals: a compile error prints the loader's ModuleLoadError, with no header; a miss
// has no `node:internal` header.
const NO_HEADER = { header: null } as const;
const loaderError = (file: string, message: string) => ({
  ...NO_HEADER,
  error: `ModuleLoadError: ${message}`,
  stack: false,
  props: `code: 'SYNTAX_ERROR',\nspecifier: '<root>/${file}',\nimporter: '<root>/${file}'`,
});
const rows: readonly FatalRow[] = [
  {
    name: 'cjs-entry-throw',
    files: { 'fail.cjs': "throw new Error('boom');\n" },
    nodeArgv: ['fail.cjs'],
    residual: {},
  },
  {
    name: 'eval-throw',
    files: {},
    nodeArgv: ['-e', "throw new Error('boom')"],
    line: `node -e "throw new Error('boom')"`,
    residual: {},
  },
  {
    name: 'esm-entry-throw',
    files: { 'fail.mjs': "throw new Error('boom');\n" },
    nodeArgv: ['fail.mjs'],
    residual: {},
  },
  {
    name: 'cjs-syntax-error',
    files: { 'syntax.cjs': 'const a = 1;\nlet x = ;\n' },
    nodeArgv: ['syntax.cjs'],
    residual: loaderError(
      'syntax.cjs',
      "Failed to compile CJS module <root>/syntax.cjs: Unexpected token ';'",
    ),
  },
  {
    name: 'esm-syntax-error',
    files: { 'syntax.mjs': 'const a = 1;\nlet x = ;\n' },
    nodeArgv: ['syntax.mjs'],
    residual: loaderError(
      'syntax.mjs',
      'Failed to parse ESM source for <root>/syntax.mjs: Unexpected token (2:8)',
    ),
  },
  {
    name: 'eval-module-not-found',
    files: {},
    nodeArgv: ['-e', "require('missing-pkg')"],
    line: `node -e "require('missing-pkg')"`,
    residual: NO_HEADER,
  },
  {
    name: 'non-error-throw',
    files: { 'throw-number.cjs': 'throw 42;\n' },
    nodeArgv: ['throw-number.cjs'],
    residual: {},
  },
  {
    name: 'after-a-program-with-realm-listeners',
    files: {
      'listens.cjs': `for (const type of ['error', 'unhandledrejection']) {
  globalThis.addEventListener?.(type, (event) => event.preventDefault());
  globalThis['on' + type] = () => true;
}
`,
      'fail.cjs': "setTimeout(() => {\n  throw new Error('boom');\n}, 1);\n",
    },
    nodeArgv: ['fail.cjs'],
    before: 'listens.cjs',
    residual: {},
  },
  {
    name: 'after-a-program-with-a-realm-listener-of-changed-options',
    files: {
      'listens.cjs': `const options = {};
globalThis.addEventListener?.('error', (event) => {
  event.preventDefault();
  event.stopImmediatePropagation();
}, options);
options.capture = true;
`,
      'fail.cjs': "setTimeout(() => {\n  throw new Error('boom');\n}, 1);\n",
    },
    nodeArgv: ['fail.cjs'],
    before: 'listens.cjs',
    residual: {},
  },
];

for (const row of rows) {
  test(`project command prints Node's sync fatal report: ${row.name}`, async ({ page }) => {
    test.setTimeout(120_000);
    const oracle = await runLifecycleOracle(row);
    // As long as Node's: inspect breaks a line by the paths in it.
    const projectRoot = nodeFileRoot('/', 'fatal-stderr', oracle.root);
    await page.goto('/no-coi-harness.html');
    const observed = await page.evaluate(
      async ({ root, projectRoot, files, line, before }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          await sandbox.fs.writeFile(`${projectRoot}/.keep`, '');
          for (const [path, content] of Object.entries(files)) {
            await sandbox.fs.writeFile(`${projectRoot}/${path}`, content);
          }
          const project = sandbox.project({ root: projectRoot });
          if (before !== undefined) await project.run(`node ${before}`).completion;
          const done = await project.run(line).completion;
          return {
            status: done.status,
            exitCode: done.exitCode,
            worker: done.worker,
            stderr: done.stderr,
          };
        } finally {
          sandbox.dispose();
        }
      },
      {
        root: process.cwd().replaceAll('\\', '/'),
        projectRoot,
        files: row.files,
        before: row.before,
        line: row.line ?? `node ${row.nodeArgv.join(' ')}`,
      },
    );
    await test.info().attach('fatal-stderr', {
      body: JSON.stringify({ node: oracle.version, oracle, observed }, null, 2),
      contentType: 'application/json',
    });
    const node = fatalShape(oracle.stderr, oracle.root);
    const rifty = fatalShape(observed.stderr, projectRoot);
    const label = `${row.name} vs Node ${oracle.version}\n--- node\n${oracle.stderr}\n--- rifty\n${observed.stderr}`;
    const declared = row.residual as Readonly<Record<string, unknown>>;
    const compared = (shape: FatalShape) =>
      Object.fromEntries(Object.entries(shape).filter(([field]) => !(field in declared)));
    expect(
      { status: observed.status, exitCode: observed.exitCode, ...compared(rifty) },
      label,
    ).toEqual({ status: 'exited', exitCode: oracle.code, ...compared(node) });
    for (const [field, value] of Object.entries(declared)) {
      const key = field as keyof FatalShape;
      expect(rifty[key], `${label}\ndeclared residual ${field}`).toEqual(value);
      expect(node[key], `${label}\nNode now prints the declared ${field}`).not.toEqual(value);
    }
  });
}
