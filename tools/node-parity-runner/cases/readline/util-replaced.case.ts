/**
 * A guest replaces `util.format`/`inspect`/`debuglog` and `stream.isWritable`
 * before its first `require('readline')`: Node's readline reads its own internals, never the public
 * slots. `node-cli-eval`: a fresh realm, so this is the realm's first readline load.
 */
import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';

const script = `
const util = require('util');
const stream = require('stream');
util.format = () => 'GUEST format';
util.inspect = () => 'GUEST inspect';
util.debuglog = () => { throw new Error('GUEST debuglog'); };
stream.isWritable = () => false;
const msg = (f) => { try { f(); return 'no throw'; } catch (e) { return e.code + ' ' + e.message; } };
const readline = require('readline');
const rp = require('readline/promises');
console.log('loaded', typeof readline.createInterface, typeof rp.Readline);
console.log('Readline(PassThrough):', msg(() => new rp.Readline(new stream.PassThrough())));
console.log('Readline({}):', msg(() => new rp.Readline({})));
const rl = readline.createInterface({ input: new stream.PassThrough() });
rl.close();
console.log('question after close:', msg(() => rl.question('q?', () => {})));
console.log('bad completer:', msg(() => readline.createInterface({ input: new stream.PassThrough(), completer: 1 })));
console.log('bad tabSize:', msg(() => readline.createInterface({ input: new stream.PassThrough(), tabSize: 'x' })));
`;

const invocations: readonly NodeCliEvalInvocation[] = [
  { label: 'readline-util-replaced', nodeArgv: ['-e', script] },
];

const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: invocations.length,
  nodeCliEval: { sequential: invocations },
};

export default c;
