import {
  FSTAT_STDIO_ENV,
  FSTAT_STDIO_FILES,
  fstatStdioLines,
} from '../../../../tests/fixtures/fstat-stdio/program.ts';
import type { ParityCase } from '../../src/types.ts';

/** `fs.fstat` of fds 1 and 2: a pipe, a redirect's file, `/dev/null`, inherited and ignored ones. */
export default {
  kind: 'child-worker',
  setup: {
    files: Object.fromEntries(
      Object.entries(FSTAT_STDIO_FILES).map(([name, text]) => [`project/${name}`, text]),
    ),
  },
  cwd: '/project',
  // A child of this harness shares its store as `node -e` only, and starts none itself (browser-unit does).
  code: `
const { execFile } = require('node:child_process');
const { readFileSync } = require('node:fs');
const env = { ...process.env, ...${JSON.stringify(FSTAT_STDIO_ENV)} };
(async () => {
  for (const [n, line] of ${JSON.stringify(fstatStdioLines('eval').slice(0, 9))}.entries()) {
    const error = await new Promise((resolve) => execFile('/bin/sh', ['-c', line], { env }, resolve));
    console.log(n + ' ' + line + '\\n' + (error ? 'status ' + error.code : readFileSync('r' + n, 'utf8')));
  }
})();
`,
  expectedPhysicalWorkers: 9,
} satisfies ParityCase;
