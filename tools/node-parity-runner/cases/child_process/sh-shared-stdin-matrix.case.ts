import type { ParityCase } from '../../src/types.ts';

/**
 * `sh`'s children share its stdin (PR #729 review r7): bytes a child never reads stay for
 * the next command. First command × reader × when the parent writes; each cell shows what
 * the reader got. Every write is ordered by what the parent observes, never timed (a 200 ms
 * write raced rifty's first child under load):
 * - `at-once`: in the spawn's turn, before sh runs anything — the bytes wait in sh's stdin
 *   before the first command starts;
 * - `after-first`: on the line sh prints after the first command exited
 *   (`first; echo first-done; reader`, stdout: rifty's sh has no `>&2`) — before the reader starts;
 * - `after-reader` (reader `node echo.js` only): on the line echo.js prints before it listens —
 *   the reader is running.
 *
 * `node leave.js` reads from its start and exits with that read in flight (fault row): `after-first`
 * only (at once, it may read the bytes itself). `node short.js` reads 1 byte (`readSync`) and prints
 * it: `at-once` only (it waits for its byte); the rest of the pipe stays for the reader.
 *
 * Node: `[0,"abc"]` in every cell (`node short.js` first: `[0,"1 a\nbc"]`). A `node` child reads sh's stdin on its own demand (backlog
 * terminal/stdin-read-demand PR 3): one that never reads leaves the bytes for the next command.
 */
const FIRST = ['node noop.js', 'node -e 0', 'true', 'node leave.js', 'node short.js'] as const;
const SECOND = ['cat', 'node echo.js'] as const;
const WRITES = ['at-once', 'after-first', 'after-reader'] as const;

const cells = FIRST.flatMap((first) =>
  SECOND.flatMap((second) =>
    WRITES.filter(
      (write) =>
        (write !== 'after-reader' || second === 'node echo.js') &&
        (first !== 'node leave.js' || write === 'after-first') &&
        (first !== 'node short.js' || write === 'at-once'),
    ).map((write) => ({ first, second, write })),
  ),
);
const nodeChildren = (cell: (typeof cells)[number]): number =>
  [cell.first, cell.second].filter((command) => command.startsWith('node')).length;

export default {
  setup: {
    files: {
      'project/noop.js': '',
      'project/leave.js': 'process.stdin.resume();\nsetTimeout(() => process.exit(0), 50);\n',
      'project/short.js':
        "const b = Buffer.alloc(1);\nconst n = require('fs').readSync(0, b);\nprocess.stdout.write(n + ' ' + b + '\\n');\n",
      'project/echo.js':
        "process.stdout.write('reading\\n');\nprocess.stdin.on('data', (c) => process.stdout.write(c));\n",
    },
  },
  cwd: '/project',
  kind: 'child-worker',
  expectedPhysicalWorkers: cells.reduce((sum, cell) => sum + nodeChildren(cell), 0),
  code: `
const cp = require('node:child_process');
const MARKS = { 'after-first': 'first-done\\n', 'after-reader': 'reading\\n' };
const cell = ({ first, second, write }) => new Promise((resolve) => {
  const child = cp.spawn('/bin/sh', ['-c', first + '; echo first-done; ' + second], { env: { PATH: process.env.PATH } });
  let out = '';
  let written = false;
  child.stdout.on('data', (c) => {
    out += c;
    if (!written && out.includes(MARKS[write])) {
      written = true;
      child.stdin.end('abc');
    }
  });
  child.stderr.on('data', (c) => { out += '[err]' + c; });
  child.on('close', (code) => resolve([code, out.replace('first-done\\n', '').replace('reading\\n', '')]));
  if (write === 'at-once') {
    written = true;
    child.stdin.end('abc');
  }
});
(async () => {
  for (const c of ${JSON.stringify(cells)}) {
    console.log(c.first + ' ; ' + c.second + ' / ' + c.write, JSON.stringify(await cell(c)));
  }
})();
`,
} satisfies ParityCase;
