import type { ParityCase } from '../../src/types.ts';

/** One long line, as a minifier leaves it. */
const minified = `import{sep as s}from'node:path';import o from'./one.min.mjs';const a=(t)=>{throw new Error(t+s.length)},b=t=>a(t),c=()=>b?.('deep'),d={get e(){return new Error('getter')}},f=async()=>{await 0;return new Error('later')};function*g(){yield new Error('yielded')}export{c as run,d as held,f as later,g as each};export default o??(()=>new Error('main'));`;

/**
 * Who reads the frames of an ES module: `e.stack`, a guest's `Error.prepareStackTrace` (depd,
 * source-map-support) and text compiled by the guest's own `eval` and `Function`.
 */
export default {
  code: "import('./project/main.mjs').catch((e) => console.log(e));",
  setup: {
    files: {
      'project/min.mjs': minified,
      'project/one.min.mjs': 'export default null;',
      'project/hook.cjs': `exports.read = (run) => {
  const before = Error.prepareStackTrace;
  Error.prepareStackTrace = (error, sites) => sites;
  try { return run().stack; } finally { Error.prepareStackTrace = before; }
};`,
      'project/main.mjs': String.raw`import { run, held, later, each } from './min.mjs'; import main from './min.mjs';
import hook from './hook.cjs';
const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/')), folder = import.meta.dirname;
const cut = (text) => String(text).replaceAll(here, '<R>').replaceAll(folder, '<P>');
const lines = (error) => cut(error.stack).split('\n').slice(1).filter((l) => /<[RP]>/.test(l)).map((l) => l.trim());
const show = (label, make) => { let e; try { e = make(); } catch (x) { e = x; } console.log(label, lines(e).join(' | ')); };
show('minified, thrown', () => run()); show('minified, getter', () => held.e);
show('minified, generator', () => each().next().value); show('minified, default', () => main());
console.log('minified, async', lines(await later()).join(' | '));

// The guest's own eval keeps its frame and its origin.
const direct = () => eval("new Error('direct')"), indirect = () => (0, eval)("new Error('indirect')");
show('direct eval', direct); show('indirect eval', indirect);
show('eval in lines', () => eval('\n\n  (() => new Error("in lines"))()'));
show('eval with a name', () => (0, eval)('new Error("named")\n//# sourceURL=named.js'));
show('Function', () => new Function('return new Error("built")')());

const site = (s) => [s.getFunctionName(), s.getMethodName(), s.getTypeName(), s.getFileName(), s.getScriptNameOrSourceURL(),
  s.getLineNumber(), s.getColumnNumber(), s.isEval(), s.getEvalOrigin(), s.isToplevel(), s.isConstructor(), s.isAsync(), s.isNative()].map(cut).join();
const sites = (label, make) => {
  const mine = hook.read(make).filter((s) => cut([s.getFileName(), s.getEvalOrigin()]).match(/<[RP]>/) && !cut(s.getFileName()).includes('hook.cjs'));
  for (const s of mine) console.log(label, site(s), '|', cut(s));
};
class Box { constructor() { this.error = new Error('box'); } read() { return this.error; } }
sites('sites', () => new Error('here')); sites('sites, new', () => new Box().read());
sites('sites, other module', () => { try { run(); } catch (e) { return e; } }); sites('sites, eval', direct);
sites('sites, indirect eval', indirect);

// As depd: the hook takes the call sites of its own caller, and the limit is its own.
function caller() {
  const { stackTraceLimit: limit, prepareStackTrace: before } = Error, holder = {};
  Error.prepareStackTrace = (_, stack) => stack; Error.stackTraceLimit = Math.max(10, limit);
  Error.captureStackTrace(holder);
  const at = holder.stack.slice(1)[0];
  Error.prepareStackTrace = before; Error.stackTraceLimit = limit;
  return [at.getFileName() || at.getEvalOrigin(), at.getLineNumber(), at.getColumnNumber(), at.getFunctionName()].map(cut).join(':');
}
export default class Service { start() { return caller(); } }
console.log('caller', caller(), new Service().start(), (() =>   caller())(), eval('caller()').replace(/^.*?</, '<'));

// As source-map-support: a hook that writes the text itself.
const { prepareStackTrace: native } = Error;
Error.prepareStackTrace = (error, stack) => error + stack.filter((s) => cut(s).match(/<[RP]>/)).map((s) => '\n    at ' + s).join('');
show('own text', () => new Error('mapped')); show('own text, minified', () => run());
Error.prepareStackTrace = undefined;
show('hook gone', () => new Error('plain'));
Error.prepareStackTrace = native;
`,
    },
  },
  // Declared (compat modules.md "ESM stack positions"): V8 gives the place of an `eval` in a script with a
  // `sourceURL` without its position, and the origin of `Function`'s code is rifty's wrapper of it.
  nodeDeclared: (stdout) =>
    stdout
      .replace(/^(Function )at eval \(.*?\) \| /m, '$1')
      .replace(/(eval at [\w<>]+ \(<R>\/main\.mjs|<anonymous> \(<R>\/main\.mjs):\d+:\d+\)/g, '$1)'),
} satisfies ParityCase;
