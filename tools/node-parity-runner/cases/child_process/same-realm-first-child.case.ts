import type { ParityCase } from '../../src/types.ts';

/**
 * What runs a child in its parent's thread comes with the first one (ADR-0640): a child killed before that
 * lets go of its input as a running one does, and one whose parent exits right after `spawn` still runs.
 */
export default {
  drainCapMs: 30_000,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/read.js': 'process.stdin.resume();',
      'project/write.js': "require('fs').writeFileSync(process.argv[2], 'done');",
      'project/spawned.js':
        "require('child_process').spawn('node', ['write.js', 'spawned'], { detached: true, stdio: 'ignore' }).on('spawn', () => process.exit(0));",
      'project/tick.js':
        "require('child_process').spawn('node', ['write.js', 'tick'], { detached: true, stdio: 'ignore' }).unref(); setImmediate(() => process.exit(0));",
    },
  },
  code: `
    const { spawn } = require('child_process');
    const fs = require('fs');
    (async () => {
      const seen = [];
      const first = spawn('node', ['read.js']);
      first.stdin.on('error', (e) => seen.push('error ' + e.code));
      first.stdin.write(Buffer.alloc(400000), (e) => seen.push('write ' + e?.code));
      first.kill();
      console.log(JSON.stringify(await new Promise((r) => first.on('close', (...end) => r(end)))), seen.join());
      for (const name of ['spawned', 'tick']) {
        const code = await new Promise((r) => spawn('node', [name + '.js'], { stdio: 'inherit' }).on('exit', r));
        for (let i = 0; i < 100 && !fs.existsSync(name); i++) await new Promise((r) => setTimeout(r, 50));
        console.log(name, code, fs.existsSync(name));
      }
    })();
  `,
} satisfies ParityCase;
