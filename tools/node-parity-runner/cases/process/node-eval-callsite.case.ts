import type { ParityCase } from '../../src/types.ts';

/** A stack hook in `node -e` reads the script as `[eval]`, an ES module as its URL, not as eval code. */
export default {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: 2,
  nodeCliEval: {
    sequential: [
      {
        label: 'callsite',
        nodeArgv: [
          '-e',
          "Error.prepareStackTrace = (_, s) => s;\nconst f = () => new Error('x').stack;\nfor (const s of f().slice(0, 2)) console.log(s.getFileName(), s.isEval(), String(s.getEvalOrigin()), s.getFunctionName(), s.getLineNumber(), s.getColumnNumber());",
        ],
      },
      {
        label: 'module',
        nodeArgv: [
          '-e',
          "import 'node:path';\nError.prepareStackTrace = (_, s) => s;\nconst f = () => new Error('x').stack;\nfor (const s of f().slice(0, 2)) console.log(s.getFileName().replace(/^file:.*\\//, 'file:'), s.isEval(), String(s.getEvalOrigin()), s.getFunctionName());",
        ],
      },
    ],
  },
} satisfies ParityCase;
