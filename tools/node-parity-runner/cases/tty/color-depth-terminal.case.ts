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

// Declared (`backlog/runtime-js/process-env-node-prototype.md`): rifty's `process.env` keeps an
// assigned value, so a copy (`{ ...process.env }`) carries it where Node's carries the string; read
// raw, as any foreign env (`FORCE_COLOR: 1` → depth 1, `undefined` → unset). `process.env` itself
// reads as Node's (`tty-colors.ts` `asNodeEnv`), and so does a plain object the program assigns
// to `process.env` (rifty cannot tell it from its own): its `FORCE_COLOR: 1` reads as `'1'`.
const COPY: Record<string, number> = {
  'FORCE_COLOR 1': 1,
  'FORCE_COLOR true': 1,
  'FORCE_COLOR 3': 1,
  'FORCE_COLOR undefined': 8,
  'NO_COLOR undefined': 8,
};
const declared = (stdout: string): string =>
  stdout
    .replace(/^(assigned (\S+ \S+) .*copy=)\d+$/gmu, (line, head: string, cell: string) =>
      cell in COPY ? `${head}${COPY[cell]}` : line,
    )
    .replace('replaced "x" 1', 'replaced "\\u001b[31mx\\u001b[39m" 4');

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
      ['TERM', undefined], ['TERM', null],
    ];
    const out = process.stdout;
    for (const [key, value] of assigned) {
      for (const k of Object.keys(process.env)) delete process.env[k];
      process.env.TERM = 'xterm-256color';
      process.env[key] = value;
      log(
        'assigned', key, String(value),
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
    // A plain object the program puts in its place holds what it holds (Node reads the number).
    process.env = { TERM: 'xterm-256color', FORCE_COLOR: 1 };
    log('replaced', JSON.stringify(util.styleText('red', 'x')), out.getColorDepth());
  `,
};

export default c;
