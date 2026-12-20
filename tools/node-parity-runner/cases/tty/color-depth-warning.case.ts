import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';

/**
 * `getColorDepth` with FORCE_COLOR beside NO_COLOR/NODE_DISABLE_COLORS (Node v24.16.0
 * `internal/tty.js` `warnOnDeactivatedColors`): one `Warning` per process, its text naming both,
 * emitted only on a FORCE_COLOR depth branch, once more in a new process (stderr text:
 * `color-depth-warning-child`). The latch is Node's private one: nothing on `process`, a frozen
 * `process` or an `Object.prototype.get` changes neither the depth nor the once. `node-cli-eval`:
 * the guest's `process` is rifty's.
 */
const listen = `const tty = require('tty');
const proto = tty.WriteStream.prototype;
const log = (...a) => console.log(...a);
process.removeAllListeners('warning');
process.on('warning', (w) => log('warning', w.name, JSON.stringify(w.message), w.code, w instanceof Error));
`;

// Each its own process: the warning is once per process. Node's order: options, then
// \`shouldColorize\` (the warning), then the format.
const styleText = `${listen}
const util = require('util');
process.env.FORCE_COLOR = '1';
process.env.NO_COLOR = '1';
const attempt = (fn) => { try { return JSON.stringify(fn()); } catch (e) { return e.code; } };`;

const invocations: readonly NodeCliEvalInvocation[] = [
  {
    label: 'once-per-process',
    nodeArgv: [
      '-e',
      `${listen}
log(proto.getColorDepth({ FORCE_COLOR: '7', NO_COLOR: '1' }));
log(proto.getColorDepth({ FORCE_COLOR: '1', NO_COLOR: '' }));
log(proto.getColorDepth({ FORCE_COLOR: '2', NODE_DISABLE_COLORS: '1', NO_COLOR: 'x' }));
log(proto.getColorDepth({ FORCE_COLOR: '3', NO_COLOR: '1' }));
log(proto.hasColors(256, { FORCE_COLOR: '', NODE_DISABLE_COLORS: '1' }));
log('sync end');
setImmediate(() => log('later', proto.getColorDepth({ FORCE_COLOR: 'true', NO_COLOR: '1' })));
`,
    ],
  },
  {
    label: 'each-name',
    nodeArgv: [
      '-e',
      `${listen}
log(proto.hasColors({ FORCE_COLOR: 'true', NODE_DISABLE_COLORS: '1' }));
`,
    ],
  },
  {
    label: 'style-text-options-first',
    nodeArgv: [
      '-e',
      `${styleText}
log(attempt(() => util.styleText('bogus', 'x', 5)));
`,
    ],
  },
  {
    label: 'style-text-bogus',
    nodeArgv: [
      '-e',
      `${styleText}
log(attempt(() => util.styleText('bogus', 'x')));
`,
    ],
  },
  {
    label: 'style-text-empty',
    nodeArgv: [
      '-e',
      `${styleText}
log(attempt(() => util.styleText([], 'x')));
`,
    ],
  },
  {
    label: 'private-latch',
    nodeArgv: [
      '-e',
      `${listen}
const symbols = () => Object.getOwnPropertySymbols(process).map(String).join(',');
const before = symbols();
log(proto.getColorDepth({ FORCE_COLOR: '1', NO_COLOR: '1' }));
log('symbols unchanged', symbols() === before);
`,
    ],
  },
  {
    label: 'frozen-process',
    nodeArgv: [
      '-e',
      `${listen}
Object.defineProperty(Object.prototype, 'get', { value: () => 1, configurable: true });
Object.freeze(process);
const attempt = (fn) => { try { return fn(); } catch (e) { return 'throws ' + e.name; } };
log(attempt(() => proto.getColorDepth({ FORCE_COLOR: '1', NO_COLOR: '1' })));
log(attempt(() => proto.getColorDepth({ FORCE_COLOR: '2', NO_COLOR: '1' })));
delete Object.prototype.get;
`,
    ],
  },
];

const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: invocations.length,
  nodeCliEval: { sequential: invocations },
};

export default c;
