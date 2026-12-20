import type { ParityCase } from '../../src/types.ts';
import { INSPECT_COLOR_CWD, INSPECT_COLOR_VALUES } from './inspect-colors-values.ts';

/**
 * `util.inspect` `colors` as Node v24.16.0: every value class of the shared table, the option
 * forms (legacy positional, own keys only, `stylize`), live `inspect.styles`/`inspect.colors`
 * (replaced entries, aliases, whole tables), guest-replaced intrinsics on the stack-frame path,
 * and `util.formatWithOptions`, which routes colours through inspect without a console. Rows stay
 * within Node's single-line width: rifty does not break lines (`util-surface-completions`).
 */
const c: ParityCase = {
  cwd: INSPECT_COLOR_CWD,
  code: `${INSPECT_COLOR_VALUES}
    for (const [label, value] of Object.entries(values)) show(label, util.inspect(value, { colors: true }));
    show('depth0', util.inspect({ a: { b: 1 }, l: [[1]], m: new Map([[1, 2]]) }, { depth: 0, colors: true }));
    show('getters', util.inspect({ get n() { return null; }, get v() { return 2; } }, { getters: true, colors: true }));

    // Legacy (value, showHidden, depth, colors); an options object's own keys win.
    const deep = { a: { b: { c: 1 } } };
    show('legacy-null-true', util.inspect(deep, false, null, true));
    show('legacy-0-true', util.inspect(deep, false, 0, true));
    show('legacy-0', util.inspect(deep, false, 0));
    show('legacy-null', util.inspect(deep, false, null));
    show('legacy-1-undefined', util.inspect(deep, undefined, 1));
    show('legacy-showHidden', util.inspect({ a: { b: 1 } }, true));
    show('legacy-colors-only', util.inspect(1, undefined, undefined, true));
    show('legacy-colors-null', util.inspect(1, false, undefined, null));
    show('legacy-object-depth-wins', util.inspect(deep, { depth: 1 }, 0));
    show('legacy-object-colors-wins', util.inspect(1, { colors: false }, undefined, true));
    show('legacy-own-depth-undefined', util.inspect({ a: { b: 1 } }, { depth: undefined }, 0));
    show('legacy-inherited-depth', util.inspect({ a: { b: 1 } }, Object.create({ depth: 1 }), 0));
    show('legacy-hidden-depth', util.inspect({ a: { b: 1 } }, Object.defineProperty({}, 'depth', { value: 1 }), 0));
    console.log('length', util.inspect.length, util.inspect.name);

    // Node's prologue: arguments by index, then Object.keys(options) and each value once, in key order.
    const arrayIterator = Array.prototype[Symbol.iterator];
    const iteratorProto = Object.getPrototypeOf([][Symbol.iterator]());
    const iteratorNext = iteratorProto.next;
    Array.prototype[Symbol.iterator] = () => { throw new Error('replaced iterator'); };
    iteratorProto.next = () => { throw new Error('replaced next'); };
    const noIterator = [];
    const calls = [() => util.inspect(1), () => util.inspect(1, { colors: true }), () => util.inspect(1, false, 0, true)];
    for (let i = 0; i < calls.length; i++) {
      try {
        noIterator[noIterator.length] = calls[i]();
      } catch (e) {
        noIterator[noIterator.length] = 'threw ' + e.message;
      }
    }
    Array.prototype[Symbol.iterator] = arrayIterator;
    iteratorProto.next = iteratorNext;
    show('replaced-iterator', noIterator.join('|'));
    const descriptorTrap = new Proxy({}, { getOwnPropertyDescriptor() { throw new Error('trap'); } });
    show('options-descriptor-trap', util.inspect(1, descriptorTrap));
    const reads = [];
    show('options-read-order', util.inspect({ a: { b: 1 } }, {
      get stylize() { reads.push('stylize'); return (t, st) => '<' + st + '|' + t + '>'; },
      get colors() { reads.push('colors'); return false; },
      get depth() { reads.push('depth'); return 0; },
    }));
    console.log('options-reads', reads.join());
    show('options-stylize-sets-colors', util.inspect(1, { get stylize() { this.colors = true; return (t) => t; }, colors: false }));

    // colors: truthy, inherited or non-enumerable.
    show('colors-1', util.inspect([1], { colors: 1 }));
    show('colors-string', util.inspect([1], { colors: 'yes' }));
    show('colors-inherited', util.inspect([1], Object.create({ colors: true })));
    show('colors-hidden', util.inspect([1], Object.defineProperty({}, 'colors', { value: true })));

    // An own stylize is used while colors are off (Node then counts its tags in the line width).
    const tag = (text, style) => '<' + style + '|' + text + '>';
    const self = {};
    self.self = self;
    const keyed = [];
    keyed['a-b'] = 2;
    keyed[Symbol('s')] = 3;
    const dateKey = new Date(0);
    dateKey.x = 1;
    const dateSymbol = new Date(0);
    dateSymbol[Symbol('k')] = 3;
    const small = {
      object: { a: 1, b: 'x' },
      nested: { c: { d: [2] } },
      holes: [1, , 'a'],
      keyed,
      dateKey,
      dateSymbol,
      date: values.date,
      self,
      accessors: { get g() { return 1; }, set s(v) {} },
      both: { get gs() { return 1; }, set gs(v) {} },
      error: values.framed,
      map: values.map,
      primitives: [undefined, null, true],
      others: [1n, Symbol('t'), /r/],
      fn: values.function,
    };
    for (const [label, value] of Object.entries(small)) show('stylize-' + label, util.inspect(value, { stylize: tag }));
    show('stylize-getters', util.inspect({ get v() { return 2; } }, { stylize: tag, getters: true }));
    show('stylize-colors-wins', util.inspect([1], { stylize: tag, colors: true }));
    show('stylize-non-string', util.inspect(1, { stylize: () => 42 }));
    let tick = 0;
    show('stylize-getter-null', util.inspect({ get v() { return null; } }, { getters: true, stylize: (t) => ++tick + t }));
    // A key's text is taken before its getter runs: a getter replacing intrinsics leaves it as Node's.
    const keyGetters = [];
    const symbolToString = Symbol.prototype.toString;
    const regExpTest = RegExp.prototype.test;
    Object.defineProperty(keyGetters, Symbol('s'), { enumerable: true, get() { Symbol.prototype.toString = () => 'changed'; return 1; } });
    Object.defineProperty(keyGetters, 'a-b', { enumerable: true, get() { RegExp.prototype.test = () => true; return 2; } });
    const keyText = util.inspect(keyGetters, { getters: true });
    Symbol.prototype.toString = symbolToString;
    RegExp.prototype.test = regExpTest;
    show('getter-replaces-key-intrinsics', keyText);
    // Each property's value is styled before its key (the call order a guest stylize sees).
    const order = [];
    const record = (text, style) => (order.push(style + ':' + text), text);
    const ordered = { a: { b: { c: {} } }, keyed, dateKey, buffer: Object.assign(require('node:buffer').Buffer.from([1]), { k: 1 }) };
    util.inspect(ordered, { depth: 1, stylize: record });
    console.log('stylize-order', JSON.stringify(order));

    // The tables: shape, then live reads of replaced entries and whole tables.
    const { colors, styles } = util.inspect;
    console.log('colors', Object.keys(colors).join(), Object.getPrototypeOf(colors));
    console.log('aliases', Object.getOwnPropertyNames(colors).filter((k) => !Object.keys(colors).includes(k)).join());
    console.log('alias', JSON.stringify(Object.getOwnPropertyDescriptor(colors, 'grey')), typeof Object.getOwnPropertyDescriptor(colors, 'grey').get);
    console.log('styles', JSON.stringify(styles), Object.getPrototypeOf(styles));
    for (const key of ['colors', 'styles']) console.log(key, JSON.stringify(Object.getOwnPropertyDescriptor(util.inspect, key), (k, v) => (k === 'value' ? typeof v : v)));
    const sample = { a: 1, s: 'x', n: null, u: undefined, d: new Date(0) };
    const saved = { number: styles.number, string: styles.string, null: styles.null, gray: colors.gray, red: colors.red };
    styles.number = 'red';
    styles.name = 'blue';
    delete styles.string;
    styles.null = 'nope';
    colors.grey = [5, 6];
    colors.red = [1, 2];
    show('mutated', util.inspect(sample, { colors: true }));
    console.log('alias-set', JSON.stringify(colors.gray), JSON.stringify(colors.blackBright));
    Object.assign(styles, { number: saved.number, string: saved.string, null: saved.null });
    delete styles.name;
    colors.gray = saved.gray;
    colors.red = saved.red;
    util.inspect.styles = { number: 'green' };
    util.inspect.colors = { green: [35, 39] };
    show('replaced', util.inspect(sample, { colors: true }));
    util.inspect.styles = styles;
    util.inspect.colors = colors;
    show('restored', util.inspect(sample, { colors: true }));

    // Guest-replaced intrinsics do not reach the stack-frame marks (a \`file:\` frame: declared case).
    const noFile = new Error('x');
    noFile.stack = error.stack.split('\\n').filter((line) => !line.includes('file://')).join('\\n');
    const stringProto = String.prototype;
    const savedProto = {};
    for (const name of ['indexOf', 'slice', 'split', 'endsWith', 'startsWith', 'includes', 'charCodeAt'])
      savedProto[name] = stringProto[name], stringProto[name] = () => { throw new Error('replaced ' + name); };
    const savedExec = RegExp.prototype.exec;
    RegExp.prototype.exec = () => { throw new Error('replaced exec'); };
    const { join, push } = Array.prototype;
    Array.prototype.join = () => { throw new Error('replaced join'); };
    Array.prototype.push = () => { throw new Error('replaced push'); };
    let replaced;
    try {
      replaced = util.inspect(noFile, { colors: true });
    } catch (e) {
      replaced = 'threw ' + e.message;
    }
    Array.prototype.join = join;
    Array.prototype.push = push;
    Object.assign(stringProto, savedProto);
    RegExp.prototype.exec = savedExec;
    show('intrinsics', replaced);

    // A guest's replaced url.pathToFileURL export does not reach a coloured file: frame.
    const url = require('node:url');
    const savedPathToFileURL = url.pathToFileURL;
    url.pathToFileURL = () => { throw new Error('replaced pathToFileURL'); };
    let viaUrl;
    try {
      viaUrl = util.inspect(error, { colors: true });
    } catch (e) {
      viaUrl = 'threw ' + e.message;
    }
    url.pathToFileURL = savedPathToFileURL;
    show('replaced-pathToFileURL', viaUrl);

    // Colours through util.formatWithOptions; %s, %d, %i, %f, %j stay plain, as format's defaults.
    show('format-default', util.format('%o %O', { a: 1 }, { b: 'x' }));
    show('format-directives', util.formatWithOptions({ colors: true }, '%o|%O|%s|%s|%s|%d|%i|%f|%j|%c|', { a: 1 }, { b: 'x' }, { c: 1 }, 5, Symbol('q'), 6, 7, 1.5, { d: 1 }, 'css'));
    show('format-trailing', util.formatWithOptions({ colors: true }, 'x', 1, 'str', null, [true]));
    show('format-first-value', util.formatWithOptions({ colors: true }, 1, 'a', { b: 2n }));
    show('format-stylize-s', util.formatWithOptions({ stylize: tag }, '%s', { a: 1 }));
  `,
};

export default c;
