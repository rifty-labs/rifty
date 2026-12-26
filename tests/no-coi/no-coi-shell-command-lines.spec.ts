import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// The agent's no-COI command path runs frozen bash 5 cases (packages/shell/fixtures/bash,
// ADR-0093), those that start node and npm among them: output, status and files are bash's; what
// the shell lacks fails by name with nothing applied.

const root = process.cwd().replaceAll('\\', '/');
const fixture = JSON.parse(
  readFileSync(`${root}/packages/shell/fixtures/bash/command-lines-bash-5.json`, 'utf8'),
) as {
  readonly cases: ReadonlyArray<{
    readonly id: string;
    readonly command: string;
    readonly setup: Readonly<Record<string, string>>;
    readonly bash: {
      readonly stdout: string;
      readonly stderr: string;
      readonly exit: number;
      readonly files: Readonly<Record<string, string>>;
    };
  }>;
};

const LINES = [
  'newline-redirects',
  'assign-path-later-line',
  'comment-lines',
  'heredoc-quoted',
  'heredoc-literal-body',
  'here-string-after-side-effect',
  'fd-file-then-dup',
  'fd-pipe-stderr',
  'fd-group',
  'status-in-list',
  'subshell-cwd',
  'compound-if-multiline',
  'for-subshell',
  'while-read-heredoc',
  'set-e-status',
  'set-u',
  'export-substitution',
  'for-exit',
  'function-return',
  'source-file',
  'xtrace',
  'command-exec',
];
const GAPS: ReadonlyArray<readonly [id: string, feature: string]> = [
  ['gap-builtin-in-function', 'shell.builtin'],
  ['gap-verbose', 'shell.builtin-option'],
  ['compound-double-bracket', 'shell.compound-command'],
];

function pick(id: string): (typeof fixture.cases)[number] {
  const found = fixture.cases.find((c) => c.id === id);
  if (found === undefined) throw new Error(`missing fixture case ${id}`);
  return found;
}

interface Observed {
  readonly id: string;
  readonly status: string;
  readonly exit: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly feature: string | null;
  readonly applied: string;
  readonly files: Readonly<Record<string, string>>;
}

test('no-COI project commands vs bash 5', async ({ page }) => {
  test.setTimeout(300_000);
  const cases = [
    ...LINES.map(pick),
    ...fixture.cases.filter(({ id }) => id.startsWith('program-')),
    ...GAPS.map(([id]) => pick(id)),
  ];
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, cases }): Promise<Observed[]> => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const files = async (base: string, rel = ''): Promise<Record<string, string>> => {
        const out: Record<string, string> = {};
        const entries = [...(await sandbox.fs.readdir(rel ? `${base}/${rel}` : base))];
        entries.sort((a, b) => (a.name < b.name ? -1 : 1));
        for (const entry of entries) {
          const path = rel ? `${rel}/${entry.name}` : entry.name;
          if (entry.isDirectory) {
            out[`${path}/`] = '';
            Object.assign(out, await files(base, path));
          } else out[path] = await sandbox.fs.readFile(`${base}/${path}`, 'utf8');
        }
        return out;
      };
      const rows: Observed[] = [];
      try {
        for (const { id, command, setup } of cases) {
          const base = `/lines/${id}`;
          await sandbox.fs.mkdir(base, { recursive: true });
          for (const [path, body] of Object.entries(setup)) {
            await sandbox.fs.mkdir(`${base}/${path}`.replace(/\/[^/]+$/, ''), { recursive: true });
            await sandbox.fs.writeFile(`${base}/${path}`, body);
          }
          const outcome = await sandbox.project({ root: base }).run(command).completion;
          rows.push({
            id,
            status: outcome.status,
            exit: outcome.exitCode,
            stdout: outcome.stdout,
            stderr: outcome.stderr,
            feature: outcome.error?.feature ?? null,
            applied: outcome.effects.applied,
            files: await files(base),
          });
        }
        return rows;
      } finally {
        sandbox.dispose();
      }
    },
    { root, cases },
  );

  const gaps = new Map(GAPS);
  for (const [index, { id, setup, bash }] of cases.entries()) {
    const { applied, ...row } = observed[index] as Observed;
    const feature = gaps.get(id);
    if (feature !== undefined) {
      expect
        .soft({ ...row, applied, files: Object.keys(row.files) }, id)
        .toMatchObject({ status: 'failed', stdout: '', feature, applied: 'no' });
      expect.soft(row.files, id).toMatchObject(setup);
      continue;
    }
    expect.soft(row, id).toEqual({ id, status: 'exited', feature: null, ...bash });
  }
});

test('a no-COI command shows `2>&1` as it is written, and Stop ends it with its file kept', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.mkdir('/live', { recursive: true });
        await sandbox.fs.writeFile(
          '/live/serve.js',
          "console.log('ready');\nconsole.error('warned');\nsetInterval(() => {}, 1000);\n",
        );
        const project = sandbox.project({ root: '/live' });
        // The program never ends by itself: what shows did so while it ran.
        const run = project.run('echo first > log; node serve.js 2>&1; echo after');
        const shown: { stream: string; chunk: string }[] = [];
        await new Promise<void>((resolve) => {
          run.onOutput((output: { stream: string; chunk: string }) => {
            shown.push(output);
            if (output.chunk.includes('warned')) resolve();
          });
        });
        const outcome = await run.stop();
        return {
          text: shown.map(({ chunk }) => chunk).join(''),
          streams: [...new Set(shown.map(({ stream }) => stream))],
          status: outcome.status,
          log: await sandbox.fs.readFile('/live/log', 'utf8'),
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root },
  );
  expect(observed).toEqual({
    text: 'ready\nwarned\n',
    streams: ['stdout'],
    status: 'cancelled',
    log: 'first\n',
  });
});

test('timeout ends a no-COI command: 124, 137 after SIGKILL', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        // A child process is a Worker over it.
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.mkdir('/t', { recursive: true });
        await sandbox.fs.writeFile(
          '/t/serve.js',
          "console.log('up');\nsetInterval(() => {}, 1e3);\n",
        );
        await sandbox.fs.writeFile(
          '/t/trap.js',
          "process.on('SIGTERM', (s) => { console.log(s); if (!process.argv[2]) setTimeout(() => process.exit(3), 50); });\nconsole.log('up');\nsetInterval(() => {}, 1e3);\n",
        );
        await sandbox.fs.writeFile(
          '/t/spawn.js',
          "const c = require('node:child_process').spawn('timeout', [process.argv[2], 'node', 'serve.js']);\nc.stdout.pipe(process.stdout);\nc.on('close', (code, signal) => console.log('closed', code, signal));\n",
        );
        await sandbox.fs.writeFile(
          '/t/port.js',
          "require('node:http').createServer().listen(0, () => { console.log('RD'); if (process.argv[2]) process.exit(4); });\n",
        );
        await sandbox.fs.writeFile(
          '/t/tree.js',
          "const c = require('node:child_process').spawn('node', ['trap.js'], { stdio: 'inherit' });\nprocess.on('SIGTERM', () => {});\nc.on('close', (code, signal) => { console.log('child', code, signal); process.exit(5); });\n",
        );
        const project = sandbox.project({ root: '/t' });
        const rows: unknown[] = [];
        for (const line of [
          'timeout @ node serve.js; echo "st $?"',
          'timeout -s KILL @ node serve.js; echo "st $?"',
          'timeout -p @ node trap.js; echo "st $?"',
          'timeout -k 1 @ node trap.js deaf; echo "st $?"',
          'timeout 0.2 sleep 9; echo "st $?"; timeout 60 node -e "console.log(1)"',
          'node spawn.js @',
          'timeout -p @ node tree.js; echo "st $?"',
          'node port.js exit; echo "st $?"',
          'timeout @ node port.js; echo "st $?"',
          'echo next',
        ]) {
          // `@`: the time; a slow machine's start gets a longer one, until the program was up.
          for (let seconds = 4; ; seconds *= 3) {
            const run = project.run(line.replace('@', String(seconds)));
            // A line that never ends is named.
            const stuck = setTimeout(() => void run.stop(), (seconds + 12) * 1000);
            const { status, exitCode, stdout, stderr } = await run.completion;
            clearTimeout(stuck);
            if (line.includes('@') && !/^(up|RD)$/m.test(stdout) && seconds < 36) continue;
            rows.push([line, status, exitCode, stdout, stderr]);
            break;
          }
        }
        return rows;
      } finally {
        sandbox.dispose();
      }
    },
    { root },
  );
  expect(observed).toEqual([
    ['timeout @ node serve.js; echo "st $?"', 'exited', 0, 'up\nst 124\n', ''],
    ['timeout -s KILL @ node serve.js; echo "st $?"', 'exited', 0, 'up\nst 137\n', ''],
    ['timeout -p @ node trap.js; echo "st $?"', 'exited', 0, 'up\nSIGTERM\nst 3\n', ''],
    ['timeout -k 1 @ node trap.js deaf; echo "st $?"', 'exited', 0, 'up\nSIGTERM\nst 137\n', ''],
    [
      'timeout 0.2 sleep 9; echo "st $?"; timeout 60 node -e "console.log(1)"',
      'exited',
      0,
      'st 124\n1\n',
      '',
    ],
    ['node spawn.js @', 'exited', 0, 'up\nclosed 124 null\n', ''],
    [
      'timeout -p @ node tree.js; echo "st $?"',
      'exited',
      0,
      'up\nSIGTERM\nchild 3 null\nst 5\n',
      '',
    ],
    // Its port closes with it, and the line goes on.
    ['node port.js exit; echo "st $?"', 'exited', 0, 'RD\nst 4\n', ''],
    ['timeout @ node port.js; echo "st $?"', 'exited', 0, 'RD\nst 124\n', ''],
    ['echo next', 'exited', 0, 'next\n', ''],
  ]);
});
