import type { ParityCase } from '../../src/types.ts';

/**
 * `new Console(...)` colours as Node v24.16.0 `lib/internal/console/constructor.js`, on a TTY
 * `process.stdout` (OS PTY / rifty's terminal) and on capture streams: `colorMode` `'auto'` per
 * stream (FORCE_COLOR first), `true`/`false` forced; `inspectOptions` an object (its `colors`
 * filled in by the first call, then kept) or a per-stream Map; the option checks and their order.
 */
const c: ParityCase = {
  kind: 'tty-keys',
  ttyKeys: [],
  code: `
    const process = require('node:process');
    const { Console } = require('node:console');
    const { Writable } = require('node:stream');
    const setEnv = (env) => {
      for (const key of Object.keys(process.env)) delete process.env[key];
      Object.assign(process.env, env);
    };
    const chunks = [];
    const cap = (name) => new Writable({
      write(chunk, _enc, cb) { chunks.push(name + ':' + JSON.stringify(String(chunk))); cb(); },
    });
    const show = () => { const all = chunks.splice(0); for (const line of all) console.log(line); };
    const value = { n: 1, s: 'x', l: [true, null], d: { e: { f: {} } } };

    setEnv({ TERM: 'xterm-256color' });
    for (const colorMode of [undefined, 'auto', true, false]) {
      const out = cap('out-' + String(colorMode));
      const err = cap('err-' + String(colorMode));
      const tty = new Console({ stdout: process.stdout, stderr: err, colorMode });
      tty.log('tty', String(colorMode), value);
      tty.error('err', String(colorMode), value);
      const piped = new Console({ stdout: out, colorMode });
      piped.log('piped', String(colorMode), value);
      piped.dir(value, { depth: 0 });
      piped.table([{ a: 1 }]);
      piped.assert(false, value);
      piped.group(value);
      piped.log(1);
      piped.groupEnd();
      const traced = new Console({ stdout: out, stderr: err, colorMode });
      traced.trace('t', 1);
    }
    // Trace: only its first line (frames differ).
    for (let i = 0; i < chunks.length; i++) chunks[i] = chunks[i].split('\\\\n')[0];
    show();

    // auto on a capture stream: FORCE_COLOR decides first, whatever the stream.
    for (const env of [{ FORCE_COLOR: '1' }, { FORCE_COLOR: '0', TERM: 'xterm-256color' }, { TERM: 'xterm-256color', NO_COLOR: '1' }]) {
      setEnv(env);
      new Console(cap('auto ' + JSON.stringify(env))).log(200);
      new Console(process.stdout).log('positional', JSON.stringify(env), 200);
    }
    show();

    // inspectOptions: an object gets the decided \`colors\` written into it, once.
    setEnv({ TERM: 'xterm-256color' });
    const opts = { depth: 0 };
    const withOpts = new Console({ stdout: process.stdout, inspectOptions: opts });
    withOpts.log(value);
    console.log('opts after', JSON.stringify(opts));
    setEnv({ TERM: 'xterm-256color', NO_COLOR: '1' });
    withOpts.log(value);
    setEnv({ TERM: 'xterm-256color' });
    new Console({ stdout: process.stdout, inspectOptions: { colors: false } }).log('colors-false', value);
    new Console({ stdout: cap('colors-true'), inspectOptions: { colors: true } }).log(value);
    new Console({ stdout: process.stdout, colorMode: undefined, inspectOptions: { colors: false } }).log('mode-undefined', value);
    // A per-stream Map: each stream its own options; a stream not in it the decided default.
    const err = cap('map-err');
    const map = new Map([[process.stdout, { depth: 0 }], [err, { colors: true }]]);
    const mapped = new Console({ stdout: process.stdout, stderr: err, inspectOptions: map });
    mapped.log('map-out', value);
    mapped.error(value);
    console.log('map after', JSON.stringify([...map.values()]));
    const partial = new Console({ stdout: process.stdout, stderr: cap('partial-err'), inspectOptions: new Map([[process.stdout, { depth: 0 }]]) });
    partial.log('partial-out', value);
    partial.error(value);
    show();

    // Streams that are not tty streams: \`isTTY\` decides (\`getColorDepth\` only when a function) and
    // is the value an options object gets as \`colors\`.
    const fakes = [{}, { isTTY: true }, { isTTY: 1, getColorDepth: () => 8 }, { isTTY: true, getColorDepth: () => 2 }, { isTTY: 0 }, { isTTY: '' }];
    for (const env of [{ TERM: 'xterm-256color' }, { FORCE_COLOR: '1' }]) {
      setEnv(env);
      for (const fake of fakes) {
        const opts = {};
        const stream = Object.assign({ write: (text) => chunks.push('fake ' + JSON.stringify(text)) }, fake);
        // \`ignoreErrors: false\`: Node then only calls \`write\` (no listener methods on these).
        new Console({ stdout: stream, inspectOptions: opts, ignoreErrors: false }).log(1);
        new Console({ stdout: stream, ignoreErrors: false }).log(2);
        chunks.push('fake-opts ' + JSON.stringify(env) + ' ' + JSON.stringify(opts) + ' ' + String(opts.colors) + ' ' + ('colors' in opts));
      }
    }
    setEnv({ TERM: 'xterm-256color' });
    show();

    // The checks, in Node's order.
    const attempt = (label, fn) => {
      try { fn(); console.log(label, 'ok'); } catch (e) { console.log(label, e.name, e.code, e.message); }
    };
    const w = cap('w');
    attempt('mode-string', () => new Console({ stdout: w, colorMode: 'yes' }));
    attempt('mode-number', () => new Console({ stdout: w, colorMode: 1 }));
    attempt('mode-null', () => new Console({ stdout: w, colorMode: null }));
    attempt('pair', () => new Console({ stdout: w, colorMode: true, inspectOptions: { colors: false } }));
    attempt('pair-auto', () => new Console({ stdout: w, colorMode: 'auto', inspectOptions: { colors: true } }));
    attempt('pair-map', () => new Console({ stdout: w, colorMode: false, inspectOptions: new Map([[w, { depth: 1 }], [process.stdout, { colors: true }]]) }));
    attempt('pair-undefined-colors', () => new Console({ stdout: w, colorMode: true, inspectOptions: { colors: undefined } }));
    attempt('options-string', () => new Console({ stdout: w, inspectOptions: 'x' }));
    attempt('options-null', () => new Console({ stdout: w, inspectOptions: null }));
    attempt('options-array', () => new Console({ stdout: w, inspectOptions: [] }));
    attempt('mode-before-options', () => new Console({ stdout: w, colorMode: 'yes', inspectOptions: 'x' }));
    attempt('stream-before-mode', () => new Console({ stdout: {}, colorMode: 'yes' }));
    attempt('no-stdout', () => new Console({ colorMode: true }));
    show();
  `,
};

export default c;
