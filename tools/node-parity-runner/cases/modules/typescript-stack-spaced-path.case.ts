import type { ParityCase } from '../../src/types.ts';

/** A stripped TypeScript module in a folder with a space: the source's line and column, the folder escaped as in its URL. */
export default {
  kind: 'ts-esm',
  code: "import './my app/thrower.ts';\nimport './my app/entry.cjs';\n",
  setup: {
    files: {
      'my app/thrower.ts': `interface Unused { a: string }
import { basename, type ParsedPath } from 'node:path';


const run = (kind: string, path?: ParsedPath): never => { const error: Error = new Error('boom ' + basename(kind)); throw error; };
try {
  run('a/b');
} catch (error) {
  for (const line of String((error as Error).stack).split('\\n'))
    if (line.includes('thrower')) console.log(line.replace(/file:.*(?=my)/, '<R>/'));
}
`,
      'my app/entry.cjs': "require('./thrower.cts');\n",
      'my app/thrower.cts': `const run = (kind: string): never => { const error: Error = new Error(kind); throw error; };
try {
  run('b');
} catch (error) {
  for (const line of String((error as Error).stack).split('\\n'))
    if (line.includes('thrower')) console.log(line.replace(/\\/.*(?=my)/, '<R>/'));
}
`,
    },
  },
} satisfies ParityCase;
