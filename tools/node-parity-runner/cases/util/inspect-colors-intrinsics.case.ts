import type { ParityCase } from '../../src/types.ts';

/**
 * The regression line of `util.inspect` `colors` (backlog `terminal/console-auto-colour`): with
 * colours off, a call that prints on main prints the same under a guest-replaced intrinsic; with
 * colours on, it prints Node's colours. Table: replaced intrinsic × value × call form. A cell runs
 * only where main's plain output is Node's (bit `1 << form` of `CELLS[replacer][value]`); the
 * others are main's own gaps (`runtime-js/post-guest-paths-use-replaceable-intrinsics`, layout:
 * `inspect-default-format-gaps`). Built from a main / head / Node 24.16.0 run (PR #985 round 3).
 */
const CELLS = [
  [495, 511, 495, 0, 0, 0, 495, 495, 495, 495, 495, 207, 0],
  [495, 511, 495, 0, 0, 0, 495, 495, 495, 495, 495, 207, 0],
  [511, 511, 511, 511, 0, 0, 511, 511, 511, 511, 511, 223, 0],
  [511, 511, 511, 511, 0, 511, 511, 0, 511, 0, 511, 223, 0],
  [511, 511, 127, 0, 0, 511, 0, 511, 511, 511, 127, 95, 0],
  [511, 511, 0, 0, 0, 0, 511, 511, 511, 0, 0, 0, 0],
];
const CONSOLE = [0, 0, 1, 1, 0, 0];

const c: ParityCase = {
  patchesSharedRealm: true,
  cwd: '/my project',
  code: `
    const util = require('node:util');
    const CELLS = ${JSON.stringify(CELLS)};
    const CONSOLE = ${JSON.stringify(CONSOLE)};
    const AIP = Object.getPrototypeOf([][Symbol.iterator]());
    const saved = {
      iter: Array.prototype[Symbol.iterator], next: AIP.next, symbolToString: Symbol.prototype.toString,
      test: RegExp.prototype.test, exec: RegExp.prototype.exec, keys: Object.keys,
    };
    const boom = (name) => () => { throw new Error('replaced ' + name); };
    const replacers = [
      ['Array@@iterator', () => { Array.prototype[Symbol.iterator] = boom('iterator'); }],
      ['ArrayIterator.next', () => { AIP.next = boom('next'); }],
      ['Symbol.toString', () => { Symbol.prototype.toString = () => 'changed'; }],
      ['RegExp.test', () => { RegExp.prototype.test = () => true; }],
      ['RegExp.exec', () => { RegExp.prototype.exec = boom('exec'); }],
      ['Object.keys', () => { Object.keys = boom('keys'); }],
    ];
    const restore = () => {
      Array.prototype[Symbol.iterator] = saved.iter;
      AIP.next = saved.next;
      Symbol.prototype.toString = saved.symbolToString;
      RegExp.prototype.test = saved.test;
      RegExp.prototype.exec = saved.exec;
      Object.keys = saved.keys;
    };
    const timer = setTimeout(() => {}, 100000);
    timer.unref();
    const withSymbol = [1];
    withSymbol[Symbol('s')] = 2;
    const values = [
      ['1', 1], ["'x'", 'x'], ['{a:1}', { a: 1 }], ['[1,2]', [1, 2]], ["{'a-b':1}", { 'a-b': 1 }],
      ['arr+sym', withSymbol], ['date+key', Object.assign(new Date(0), { k: 1 })],
      ['date+sym', Object.assign(new Date(0), { [Symbol('d')]: 1, 'q-q': 2 })], ['timeout', timer],
      ['buffer+key', Object.assign(require('node:buffer').Buffer.from([1]), { k: 1 })],
      ['getter', { get g() { return 1; } }],
      ['getter-err-sym-stack', { get g() { return Object.assign(new Error('x'), { stack: Symbol('st') }); } }],
      ['nested', { a: { b: { c: { d: 1 } } } }],
    ];
    const proxyOptions = new Proxy({}, { getOwnPropertyDescriptor() { throw new Error('trap'); }, ownKeys() { return []; } });
    const forms = [
      ['inspect(v)', (v) => util.inspect(v)],
      ['inspect(v,{})', (v) => util.inspect(v, {})],
      ['inspect(v,proxy)', (v) => util.inspect(v, proxyOptions)],
      ['format(%O)', (v) => util.format('%O', v)],
      ['format(v)', (v) => util.format(v)],
      ['inspect(v,{getters})', (v) => util.inspect(v, { getters: true })],
      ['inspect(v,{colors:false})', (v) => util.inspect(v, { colors: false })],
      ['inspect(v,{colors:true})', (v) => util.inspect(v, { colors: true })],
      ['inspect(v,{colors:true,getters})', (v) => util.inspect(v, { colors: true, getters: true })],
    ];
    const lines = [];
    for (let r = 0; r < replacers.length; r++) {
      for (let v = 0; v < values.length; v++) {
        for (let f = 0; f < forms.length; f++) {
          if ((CELLS[r][v] & (1 << f)) === 0) continue;
          let out;
          replacers[r][1]();
          try {
            out = forms[f][1](values[v][1]);
          } catch (e) {
            out = 'threw ' + (e && e.message);
          }
          restore();
          lines[lines.length] = replacers[r][0] + ' | ' + values[v][0] + ' | ' + forms[f][0] + ' | ' + JSON.stringify(out);
        }
      }
      if (CONSOLE[r] === 1) {
        replacers[r][1]();
        let status = 'ok';
        try {
          console.log('console.log under ' + replacers[r][0] + ':', { a: 1 }, [1], 'x');
        } catch (e) {
          status = 'threw ' + e.message;
        }
        restore();
        lines[lines.length] = replacers[r][0] + ' | console.log | ' + status;
      }
    }
    clearTimeout(timer);
    // A live Timeout's start time is the host clock's.
    for (let i = 0; i < lines.length; i++) console.log(lines[i].replace(/(_idleStart: (?:\\\\u001b\\[33m)?)\\d+/g, '$1N'));
  `,
};

export default c;
