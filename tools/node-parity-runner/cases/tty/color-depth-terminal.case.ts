import type { ParityCase } from '../../src/types.ts';

/**
 * A TTY `process.stdout`/`stderr` (Node under an OS PTY, rifty behind its terminal): the colour
 * methods are `tty.WriteStream.prototype`'s, not own, none on stdin; each reads the live
 * `process.env` per call. Per env: the depth, `hasColors` forms, `util.styleText` on either stream
 * (Node's `shouldColorize`), and the probes libraries run — yoctocolors 2.1.2 and clipanion
 * 3.2.0-rc.6 (pnpm 11.5.2's bundle) on the prototype, vite 8.4.2's `debug` and pnpm's PnP trace on
 * stderr. No FORCE_COLOR beside NO_COLOR: that warning is `color-depth-warning`'s.
 */
const ENVS = [
  {},
  { TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: 'en_US.UTF-8' },
  { TERM: 'xterm-256color' },
  { TERM: 'xterm' },
  { TERM: 'dumb', COLORTERM: 'truecolor' },
  { TERM: 'xterm-256color', NO_COLOR: '1' },
  { TERM: 'xterm-256color', NODE_DISABLE_COLORS: '1' },
  { TERM: 'xterm-256color', FORCE_COLOR: '0' },
  { FORCE_COLOR: '1' },
  { FORCE_COLOR: '3', TERM: 'dumb' },
  { CI: 'true', GITHUB_ACTIONS: 'true' },
  { CI: 'true', TERM: 'xterm-256color' },
  { TMUX: '/tmp/tmux-1000/default,1,0' },
];

// Declared: the `tty-colors.ts` `envReader` pin group, owner
// `backlog/runtime-js/process-env-node-prototype.md` (kill: when `process.env` coerces at
// assignment, `envReader` goes and every row below must turn equal). rifty's `process.env` keeps an
// assigned value where Node's stores its string, so the rule reads the process's own env as that
// string, and does not tell it from a plain object the program put in its place. Node / main / head:
// - copy `{ ...process.env }`: string / no method / the kept value, read raw (`copy=` cells);
// - `FORCE_COLOR`/`NO_COLOR = undefined`, TERM set: 'undefined' (plain) / colour / unset (colour);
// - `COLORTERM`/`TMUX = undefined`, no TERM: 'undefined' (colour) / colour / unset (plain) — differs
//   from main;
// - `process.env = { FORCE_COLOR: 1 }`: raw 1 (plain) / colour / '1' (colour); on a pipe
//   (`color-depth-pipe`) main printed plain — differs from main;
// - a Proxy env whose `getOwnPropertyDescriptor` throws: depth 4 / colour / throws.
const COPY: Record<string, number> = {
  'FORCE_COLOR 1': 1,
  'FORCE_COLOR true': 1,
  'FORCE_COLOR 3': 1,
  'FORCE_COLOR "1\\u0000ignored"': 1,
  'FORCE_COLOR [2]': 1,
};
const RED = '"\\u001b[31mx\\u001b[39m"';
const declared = (stdout: string): string =>
  stdout
    .replace(/^(assigned (\S+ \S+) .*copy=)\d+$/gmu, (line, head: string, cell: string) =>
      cell in COPY ? `${head}${COPY[cell]}` : line,
    )
    .replace(
      /^assigned (FORCE_COLOR|NO_COLOR) undefined "x" 1 1 false copy=1$/gmu,
      (_, key: string) => `assigned ${key} undefined ${RED} 8 8 true copy=8`,
    )
    .replace(
      /^unset-noterm (COLORTERM|TMUX) .*$/gmu,
      (_, key: string) => `unset-noterm ${key} "x" 1`,
    )
    .replace(/^replaced 0 "x" 1 false$/mu, `replaced 0 ${RED} 4 true`)
    .replace(/^replaced 3 .*$/mu, 'replaced 3 throws own throws own throws own');

const c: ParityCase = {
  kind: 'tty-keys',
  ttyKeys: [],
  nodeDeclared: declared,
  code: `
    const tty = require('node:tty');
    const util = require('node:util');
    const process = require('node:process');
    const proto = tty.WriteStream.prototype;
    // Strings only: the oracle's env (CI's \`CI\`, \`GITHUB_ACTIONS\`) colours a console boolean.
    const log = (...a) => console.log(a.join(' '));
    for (const name of ['stdout', 'stderr', 'stdin']) {
      const s = process[name];
      log(
        name,
        s.isTTY,
        s instanceof tty.WriteStream,
        Object.getPrototypeOf(s) === proto,
        'getColorDepth' in s,
        Object.prototype.hasOwnProperty.call(s, 'getColorDepth'),
        Object.prototype.hasOwnProperty.call(s, 'hasColors'),
        s.getColorDepth === proto.getColorDepth,
        s.hasColors === proto.hasColors,
      );
    }
    const probes = () => {
      const { stdout, stderr } = process;
      return [
        stdout.getColorDepth(),
        stdout.hasColors(),
        stdout.hasColors(256),
        stdout.hasColors(2 ** 24),
        stderr.getColorDepth(),
        stdout.getColorDepth({ TERM: 'xterm-kitty' }),
        JSON.stringify(util.styleText('red', 'x')),
        JSON.stringify(util.styleText(['bold', 'green'], 'x', { stream: stderr })),
        'yocto=' + (tty?.WriteStream?.prototype?.hasColors?.() ?? false),
        'clipanion=' + ('getColorDepth' in tty.WriteStream.prototype ? tty.WriteStream.prototype.getColorDepth() : 'fallback'),
        'vite=' + (stderr.getColorDepth && stderr.getColorDepth() > 2),
        'pnp=' + (stderr?.hasColors?.() ?? stdout.isTTY),
      ].join(' ');
    };
    for (const env of ${JSON.stringify(ENVS)}) {
      for (const key of Object.keys(process.env)) delete process.env[key];
      Object.assign(process.env, env);
      log(JSON.stringify(env), probes());
    }
    // A program's own assignment: Node's \`process.env\` stores the string, whatever is assigned.
    const assigned = [
      ['FORCE_COLOR', 1], ['FORCE_COLOR', true], ['FORCE_COLOR', 0], ['FORCE_COLOR', 3],
      ['FORCE_COLOR', undefined], ['FORCE_COLOR', null], ['NO_COLOR', 1], ['NO_COLOR', undefined],
      ['TERM', undefined], ['TERM', null], ['FORCE_COLOR', '1\\0ignored'], ['FORCE_COLOR', [2]],
    ];
    const out = process.stdout;
    for (const [key, value] of assigned) {
      for (const k of Object.keys(process.env)) delete process.env[k];
      process.env.TERM = 'xterm-256color';
      process.env[key] = value;
      log(
        'assigned', key, JSON.stringify(value) ?? String(value),
        JSON.stringify(util.styleText('red', 'x')),
        out.getColorDepth(),
        out.getColorDepth(process.env),
        out.hasColors(256),
        'copy=' + out.getColorDepth({ ...process.env }),
      );
    }
    for (const k of Object.keys(process.env)) delete process.env[k];
    process.env.TERM = 'xterm-256color';
    process.env.FORCE_COLOR = '1';
    delete process.env.FORCE_COLOR;
    log('deleted', JSON.stringify(util.styleText('red', 'x')), out.getColorDepth());
    // No TERM: an \`undefined\` assigned to a colour variable (Node stores 'undefined', truthy).
    for (const key of ['COLORTERM', 'TMUX']) {
      for (const k of Object.keys(process.env)) delete process.env[k];
      process.env[key] = undefined;
      log('unset-noterm', key, JSON.stringify(util.styleText('red', 'x')), out.getColorDepth());
    }
    // A variable inherited by the live env reads through it raw, as Node's.
    for (const k of Object.keys(process.env)) delete process.env[k];
    process.env.TERM = 'xterm-256color';
    Object.prototype.TMUX = '1';
    log('inherited', out.getColorDepth(), JSON.stringify(util.styleText('red', 'x')));
    delete Object.prototype.TMUX;
    Object.prototype.FORCE_COLOR = 1;
    log('inherited-number', out.getColorDepth(), JSON.stringify(util.styleText('red', 'x')));
    delete Object.prototype.FORCE_COLOR;
    // A plain object the program puts in its place holds what it holds (Node reads it raw); only
    // the variables the rule reads are read.
    const replaced = [
      { TERM: 'xterm-256color', FORCE_COLOR: 1 },
      { TERM: 'xterm-256color', FORCE_COLOR: undefined },
      { TERM: 'xterm', get OTHER() { throw new Error('unread'); } },
      new Proxy({ TERM: 'xterm-256color', FORCE_COLOR: '1' }, {
        getOwnPropertyDescriptor() { throw new Error('own'); },
      }),
    ];
    const attempt = (fn) => { try { return JSON.stringify(fn()); } catch (e) { return 'throws ' + e.message; } };
    for (const [i, env] of replaced.entries()) {
      process.env = env;
      log(
        'replaced',
        i,
        attempt(() => util.styleText('red', 'x')),
        attempt(() => out.getColorDepth()),
        attempt(() => out.hasColors()),
      );
    }
  `,
};

export default c;
