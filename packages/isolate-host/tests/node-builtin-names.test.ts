// ADR-0623's check over the builtins the isolate guest ships, its own objects included (process,
// net/http/https egress, child_process/worker_threads, zlib, stream/promises): every Node v24.16.0
// name links and reads what the default export's property reads. The program:
// `tests/fixtures/node-builtin-names.ts`.
import { expect, it } from 'vitest';
import {
  ISOLATE_LACKS,
  nodeBuiltinNamesProgram,
  staleOn,
} from '../../../tests/fixtures/node-builtin-names.ts';
import { runCode } from '../src/index.ts';
import { inSandboxRuns } from './package-closure.ts';

const encode = (text: string) => new TextEncoder().encode(text);

it(
  "every builtin the guest ships links Node's names as its property reads",
  { timeout: 120_000 },
  async () => {
    const listed = await runCode("console.log(JSON.stringify(require('module').builtinModules))", {
      timeoutMs: 30_000,
    });
    expect(listed, listed.stderr).toMatchObject({ exitCode: 0, stderr: '' });
    // Node's names only: `rifty:host` is the guest's own.
    const modules = (JSON.parse(listed.stdout) as string[])
      .filter((id) => !id.startsWith('rifty:'))
      .map((id) => id.replace(/^node:/u, ''));
    const program = {
      ...nodeBuiltinNamesProgram(modules),
      'print.mjs':
        "import { differ, lacked } from './main.mjs';\nconsole.log(JSON.stringify({ differ, lacked }));",
    };
    const files = new Map(Object.entries(program).map(([name, text]) => [name, encode(text)]));
    const [guest] = await inSandboxRuns(files, 'print.mjs', [[]]);
    expect(guest).toMatchObject({ stderr: '', exitCode: 0 });
    const { differ, lacked } = JSON.parse(guest?.stdout ?? '');
    expect({ differ, stale: staleOn(ISOLATE_LACKS, lacked) }).toEqual({
      differ: [],
      stale: [],
    });
  },
);
