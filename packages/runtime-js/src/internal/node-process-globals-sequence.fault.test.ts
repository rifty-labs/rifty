import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Script, createContext, runInContext } from 'node:vm';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

/**
 * One no-COI shell line, `node a && node b && node c`, in one realm: whatever `a` and `b` left of
 * `Error` (each hook × each lock), `c` starts with Node's default stack text, or is refused by name:
 * only where one of them locked `Error`.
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
  'a setter over the accessor':
    "load(); Object.defineProperty(Error, 'prepareStackTrace', { set() { throw new Error(mark); } });",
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
    [`${hook}, ${lock}`, set + close, close === ''] as const,
    ...(set !== '' && close !== '' ? [[`${lock}, then ${hook}`, close + set, false] as const] : []),
  ]),
);

const path = (name: string) => fileURLToPath(new URL(name, import.meta.url));

const run = promisify(execFile);

/** The realm's owner and the no-COI capture, as one script's text. */
async function realmScript(): Promise<string> {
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
  return bundle.outputFiles[0]?.text ?? '';
}

it('the third node of a line sees a clean Error or a named refusal, whatever the first two left', async () => {
  const owner = new Script(await realmScript());
  const program = (
    first: string,
    second: string,
  ) => `const { captureNodeProcessGlobals, installRealmStackHook, nameModuleFrames } = realm;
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
node(() => {});`;
  // Each pair in a realm of its own (a `vm` context), all in one process.
  const bad: string[] = [];
  for (const a of guests) {
    for (const b of guests) {
      const realm = createContext({ structuredClone, queueMicrotask, setTimeout, clearTimeout });
      owner.runInContext(realm);
      const start: string = runInContext(program(a[1], b[1]), realm);
      const mayRefuse = !(a[2] && b[2]);
      if (start !== 'Error: x' && !(mayRefuse && /^refused: Error\.\S+ \S/.test(start)))
        bad.push(`${a[0]} && ${b[0]}: ${start}`);
    }
  }
  expect(bad).toEqual([]);
}, 120_000);

it('a finished node leaves its hook, and what it holds, to the collector', async () => {
  const program = `${await realmScript()}
const restore = realm.captureNodeProcessGlobals(false);
const ref = (() => {
  const cache = new Uint8Array(1 << 20);
  realm.nameModuleFrames('/m.js', { file: '/m.js' }, 'Error.prepareStackTrace = f');
  Error.prepareStackTrace = () => String(cache.length);
  return new WeakRef(cache);
})();
restore();
(async () => {
  for (let i = 0; i < 5; i++) { await new Promise((done) => setTimeout(done, 5)); gc(); }
  process.stdout.write(ref.deref() === undefined ? 'collected' : 'held');
})();`;
  const { stdout } = await run(process.execPath, ['--expose-gc', '-e', program]);
  expect(stdout).toBe('collected');
});
