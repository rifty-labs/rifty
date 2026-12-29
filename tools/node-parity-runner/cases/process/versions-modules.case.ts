import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** `spdy` replaces `Object.assign` by a function of one source where this reads below 46; webpack asks it for ES modules. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  code: `${RUN_NODE}
run(['-p', '[process.versions.modules, process.versions.modules >= 46, Object.keys(process.versions).slice(0, 1)].join()']);
`,
} satisfies ParityCase;
