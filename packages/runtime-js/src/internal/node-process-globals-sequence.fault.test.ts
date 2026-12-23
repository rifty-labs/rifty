import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

/**
 * One no-COI shell line, `node a && node b && node c`, in one realm: whatever `a` and `b` left of
 * `Error` (each hook × each lock), `c` starts with Node's default stack text, or is refused by name.
 */
const HOOKS = {
  none: '',
  // A module that assigns the hook by name brings ADR-0638's accessor.
  named: 'load(); Error.prepareStackTrace = () => mark;',
  'put back':
    'load(); const own = Error.prepareStackTrace; Error.prepareStackTrace = () => mark; Error.prepareStackTrace = own;',
  'by a computed name': "Error['prepareStack' + 'Trace'] = () => mark;",
  'own accessor':
    "Object.defineProperty(Error, 'prepareStackTrace', { configurable: true, get: () => () => mark, set() {} });",
  deleted: 'delete Error.prepareStackTrace;',
};
const LOCKS = {
  open: '',
  sealed: 'Object.seal(Error);',
  frozen: 'Object.freeze(Error);',
  'not extensible': 'Object.preventExtensions(Error);',
};

const guests = Object.entries(HOOKS).flatMap(([hook, set]) =>
  Object.entries(LOCKS).flatMap(([lock, close]) => [
    [`${hook}, ${lock}`, set + close] as const,
    ...(set !== '' && close !== '' ? [[`${lock}, then ${hook}`, close + set] as const] : []),
  ]),
);

const path = (name: string) => fileURLToPath(new URL(name, import.meta.url));

it('the third node of a line sees a clean Error or a named refusal, whatever the first two left', async () => {
  const bundle = await build({
    stdin: {
      contents: `export { captureNodeProcessGlobals } from ${JSON.stringify(path('./node-process-globals.ts'))};
export { installRealmStackHook, nameModuleFrames } from ${JSON.stringify(path('./error-stack-hook.ts'))};`,
      resolveDir: path('.'),
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'iife',
    globalName: 'realm',
    logLevel: 'silent',
  });
  const program = (first: string, second: string) => `${bundle.outputFiles[0]?.text}
const { captureNodeProcessGlobals, installRealmStackHook, nameModuleFrames } = realm;
const load = () => nameModuleFrames('/m.js', { file: '/m.js' }, 'Error.prepareStackTrace = f');
const text = () => { const { stack } = new Error('x'); return typeof stack === 'string' ? stack.split('\\n')[0] : typeof stack; };
let refused = null;
const node = (guest) => {
  if (refused !== null) return 'refused: ' + refused;
  const restore = captureNodeProcessGlobals(false);
  const start = text();
  try { guest(); } catch {}
  refused = restore().lostValue;
  return start;
};
delete Error.prepareStackTrace; // a rifty realm: the default is the owner's
installRealmStackHook();
node(() => { const mark = 'first'; ${first} });
node(() => { const mark = 'second'; ${second} });
process.stdout.write(node(() => {}));`;
  const run = promisify(execFile);
  const bad: string[] = [];
  const left = guests.flatMap((a) => guests.map((b) => [a, b] as const));
  const worker = async () => {
    for (let next = left.pop(); next !== undefined; next = left.pop()) {
      const [a, b] = next;
      const { stdout } = await run(process.execPath, ['-e', program(a[1], b[1])]);
      if (stdout !== 'Error: x' && !/^refused: Error\.\S+ \S/.test(stdout))
        bad.push(`${a[0]} && ${b[0]}: ${stdout}`);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  expect(bad).toEqual([]);
}, 120_000);
