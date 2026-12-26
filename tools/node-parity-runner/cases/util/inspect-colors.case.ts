import type { ParityCase } from '../../src/types.ts';
import { INSPECT_COLOR_CWD, INSPECT_COLOR_VALUES } from './inspect-colors-values.ts';

/**
 * `util.inspect` `colors` as Node v24.16.0: every value class of the shared table, the option
 * forms (the legacy 4th argument), live `inspect.styles`/`inspect.colors`
 * (replaced entries, aliases, whole tables), guest-replaced intrinsics on the stack-frame path,
 * and `util.formatWithOptions`, which routes colours through inspect without a console.
 */
const c: ParityCase = {
  cwd: INSPECT_COLOR_CWD,
  code: `${INSPECT_COLOR_VALUES}
    for (const [label, value] of Object.entries(values)) show(label, util.inspect(value, { colors: true }));
    show('depth0', util.inspect({ a: { b: 1 }, l: [[1]], m: new Map([[1, 2]]) }, { depth: 0, colors: true }));
    show('getters', util.inspect({ get n() { return null; }, get v() { return 2; } }, { getters: true, colors: true }));

    // Legacy (value, showHidden, depth, colors): the 4th argument's colours; an option's \`colors\` wins.
    show('legacy-showHidden', util.inspect({ a: { b: 1 } }, true));
    show('legacy-colors-only', util.inspect(1, undefined, undefined, true));
    show('legacy-colors-array', util.inspect([1, 'a', null], false, undefined, true));
    show('legacy-colors-null', util.inspect(1, false, undefined, null));
    show('legacy-object-colors-wins', util.inspect(1, { colors: false }, undefined, true));
    console.log('length', util.inspect.length, util.inspect.name);

    // Arguments read by index: no guest-replaceable iterator runs (more: \`inspect-colors-intrinsics\`).
    const arrayIterator = Array.prototype[Symbol.iterator];
    const iteratorProto = Object.getPrototypeOf([][Symbol.iterator]());
    const iteratorNext = iteratorProto.next;
    Array.prototype[Symbol.iterator] = () => { throw new Error('replaced iterator'); };
    iteratorProto.next = () => { throw new Error('replaced next'); };
    const noIterator = [];
    const calls = [() => util.inspect(1), () => util.inspect(1, { colors: true }), () => util.inspect(1, false, undefined, true)];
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

    // colors: any truthy value.
    show('colors-1', util.inspect([1], { colors: 1 }));
    show('colors-string', util.inspect([1], { colors: 'yes' }));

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

    // Guest-replaced String.prototype.split/endsWith/startsWith do not break a coloured file: frame.
    const esm = new Error('x');
    esm.stack = 'Error: x\\n    at k (' + fileCwd + '/m.mjs:1:1)';
    const savedFileStr = {};
    for (const name of ['split', 'endsWith', 'startsWith']) {
      savedFileStr[name] = String.prototype[name];
      String.prototype[name] = () => { throw new Error('replaced ' + name); };
    }
    let fileFrameText;
    try {
      fileFrameText = util.inspect(esm, { colors: true });
    } catch (e) {
      fileFrameText = 'threw ' + e.message;
    }
    Object.assign(String.prototype, savedFileStr);
    show('replaced-file-frame', fileFrameText);

    // Colours through util.formatWithOptions; %s, %d, %i, %f, %j stay plain, as format's defaults.
    show('format-default', util.format('%o %O', { a: 1 }, { b: 'x' }));
    show('format-directives', util.formatWithOptions({ colors: true }, '%o|%O|%s|%s|%s|%d|%i|%f|%j|%c|', { a: 1 }, { b: 'x' }, { c: 1 }, 5, Symbol('q'), 6, 7, 1.5, { d: 1 }, 'css'));
    show('format-trailing', util.formatWithOptions({ colors: true }, 'x', 1, 'str', null, [true]));
    // Greyed too: an \`internal/*\` id of Node's own. Legacy depth, an own stylize read as given, an inherited and a hidden \`colors\`.
    const internal = new Error('x');
    internal.stack = 'Error: x\\n    at Object.h (node:internal/modules/cjs/loader:1:1)';
    show('internal-frame', util.inspect(internal, { colors: true }));
    show('legacy-depth', util.inspect({ a: { b: 1 } }, false, 0));
    show('own-stylize', util.inspect([1], { stylize: (t, st) => '<' + st + '|' + t + '>' }));
    show('colors-inherited', util.inspect([1], Object.create({ colors: true })));
    show('colors-hidden', util.inspect([1], Object.defineProperty({}, 'colors', { value: true })));
    show('format-first-value', util.formatWithOptions({ colors: true }, 1, 'a', { b: 2n }));
  `,
  // JS cannot read a promise's state (compat process.md `util.inspect`).
  nodeDeclared: (stdout) => stdout.replaceAll('<pending>', '<state unknown>'),
};

export default c;
