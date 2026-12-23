import type { ParityCase } from '../../src/types.ts';

/** `ts-stack-remap` in a folder with a space: V8's text holds the escaped path (ADR-0638). */
export default {
  kind: 'ts-esm',
  code: "import './my app/thrower.ts';\n",
  setup: {
    files: {
      'my app/thrower.ts': `enum Kind { One = 1 }
interface Unused { a: string }


const run = (kind: Kind): never => {
  throw new Error('boom ' + kind);
};
try {
  run(Kind.One);
} catch (error) {
  const stack = String((error as Error).stack);
  console.log(/my app\\/thrower\\.ts:\\d+/.exec(stack)?.[0]);
}
`,
    },
  },
} satisfies ParityCase;
