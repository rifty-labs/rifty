import type { ParityCase } from '../../src/types.ts';

/**
 * A piped `process.stdout`/`stderr` has no colour methods, yet the env still decides: Node's
 * `shouldColorize` takes FORCE_COLOR first (`util.styleText` styles on a pipe), and the probes
 * pnpm 11.5.2's bundle runs on `tty.WriteStream.prototype` (yoctocolors 2.1.2, clipanion
 * 3.2.0-rc.6) read the env whatever the stream; vite 8.4.2's `debug` and pnpm's PnP trace fall
 * back. `require('node:process')`: the in-process runner's ambient `process` is its host's.
 */
const ENVS = [
  {},
  { TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: 'en_US.UTF-8' },
  { TERM: 'dumb' },
  { FORCE_COLOR: '1' },
  { FORCE_COLOR: '2', TERM: 'dumb' },
  { FORCE_COLOR: '0', TERM: 'xterm-256color' },
  { FORCE_COLOR: 'x', TERM: 'xterm-256color' },
  { CI: 'true', GITHUB_ACTIONS: 'true' },
];

const c: ParityCase = {
  code: `
    const tty = require('node:tty');
    const util = require('node:util');
    const process = require('node:process');
    const { stdout, stderr } = process;
    const log = (...a) => console.log(a.join(' '));
    for (const [name, s] of [['stdout', stdout], ['stderr', stderr]]) {
      log(name, Boolean(s.isTTY), s instanceof tty.WriteStream, 'getColorDepth' in s, 'hasColors' in s);
    }
    // Put back: the in-process runner's \`process\` outlives the case (a Node case's does not).
    const saved = { ...process.env };
    try {
      for (const env of ${JSON.stringify(ENVS)}) {
        for (const key of Object.keys(process.env)) delete process.env[key];
        Object.assign(process.env, env);
        log(
          JSON.stringify(env),
          JSON.stringify(util.styleText('red', 'x')),
          JSON.stringify(util.styleText('red', 'x', { stream: stderr })),
          'yocto=' + (tty?.WriteStream?.prototype?.hasColors?.() ?? false),
          'clipanion=' + ('getColorDepth' in tty.WriteStream.prototype ? tty.WriteStream.prototype.getColorDepth() : 'fallback'),
          'vite=' + Boolean(stderr.getColorDepth && stderr.getColorDepth() > 2),
          'pnp=' + Boolean(stderr?.hasColors?.() ?? stdout.isTTY),
        );
      }
    } finally {
      for (const key of Object.keys(process.env)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  `,
};

export default c;
