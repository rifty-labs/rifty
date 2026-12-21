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

// Declared (\`backlog/runtime-js/process-env-node-prototype.md\`, the \`tty-colors.ts\` \`envReader\`
// pin group): a plain object put in \`process.env\`'s place reads as strings — \`FORCE_COLOR: 1\`
// colours on a pipe where Node (raw 1, depth 1) and rifty main print plain.
const c: ParityCase = {
  nodeDeclared: (stdout) =>
    stdout.replace(/^replaced "x"$/mu, 'replaced "\\u001b[31mx\\u001b[39m"'),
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
    const own = process.env;
    const saved = { ...own };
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
      // Node's stream check (any Node or web stream; \`null\` → stdout) runs before the format's.
      const { PassThrough } = require('node:stream');
      const attempt = (fn) => { try { return JSON.stringify(fn()); } catch (e) { return e.code; } };
      for (const env of [{}, { FORCE_COLOR: '1' }]) {
        for (const key of Object.keys(process.env)) delete process.env[key];
        Object.assign(process.env, env);
        log(
          'streams', JSON.stringify(env),
          attempt(() => util.styleText('red', 'x', { stream: null })),
          attempt(() => util.styleText('red', 'x', { stream: new PassThrough() })),
          attempt(() => util.styleText('red', 'x', { stream: process.stdin })),
          attempt(() => util.styleText('red', 'x', { stream: new WritableStream() })),
          attempt(() => util.styleText('red', 'x', { stream: {} })),
          attempt(() => util.styleText('red', 'x', { stream: 0 })),
          attempt(() => util.styleText('bogus', 'x', { stream: null })),
          attempt(() => util.styleText('bogus', 'x', { stream: new PassThrough() })),
          attempt(() => util.styleText('bogus', 'x', { stream: {} })),
        );
      }
      // Node's reads: \`stream\` once and only when validating; \`_readableState\` before \`on\`; each
      // predicate re-reads \`write\`.
      const guarded = new PassThrough();
      Object.defineProperty(guarded, 'on', { get() { throw new Error('read on'); } });
      let streamReads = 0;
      let writeReads = 0;
      const flipping = { on() {}, get write() { return ++writeReads === 1 ? () => {} : undefined; } };
      log(
        'reads',
        attempt(() => util.styleText('red', 'x', { stream: guarded })),
        attempt(() => util.styleText('red', 'x', { validateStream: false, get stream() { streamReads++; return {}; } })),
        streamReads,
        attempt(() => util.styleText('red', 'x', { get stream() { streamReads++; return null; } })),
        streamReads,
        attempt(() => util.styleText('red', 'x', { stream: flipping })),
        writeReads,
      );
      // Node's fast path (no stream, one known format) before \`validateObject\` (arrays refused).
      const revoking = (format) => {
        const { proxy, revoke } = Proxy.revocable({ get validateStream() { revoke(); return false; } }, {});
        return attempt(() => util.styleText(format, 'x', proxy));
      };
      log(
        'options',
        attempt(() => util.styleText('red', 'x', [])),
        attempt(() => util.styleText('red', 'x', Object.assign([], { validateStream: false }))),
        attempt(() => util.styleText('red', 'x', () => {})),
        attempt(() => util.styleText(['red'], 'x', { validateStream: 0 })),
        attempt(() => util.styleText('red', 'x', { validateStream: 0 })),
        attempt(() => util.styleText('red', 'x', { validateStream: '' })),
        attempt(() => util.styleText('bogus', 'x', { validateStream: 0 })),
        attempt(() => util.styleText('none', 'x', { validateStream: false })),
        attempt(() => util.styleText('red', 1, { validateStream: false })),
        revoking('red'),
        revoking(['red']),
      );
      const message = (fn) => { try { return fn(); } catch (e) { return e.message; } };
      log('message', message(() => util.styleText(['red'], 'x', { validateStream: 0 })));
      log('message', message(() => util.styleText('red', 'x', [])));
      log('message', message(() => util.styleText('red', 'x', { stream: {} })));
      process.env = { FORCE_COLOR: 1 };
      log('replaced', JSON.stringify(util.styleText('red', 'x')));
    } finally {
      process.env = own;
      for (const key of Object.keys(own)) delete own[key];
      Object.assign(own, saved);
    }
  `,
};

export default c;
