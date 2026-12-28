import type { ParityCase } from '../../src/types.ts';

// execa checks status inside _destroy. The later stdin 'close' alone misses the race.
export default {
  patchesSharedRealm: true,
  stdin: [],
  cwd: '/project',
  setup: {
    files: {
      'project/exit.cjs': 'process.exit(7)',
      'project/live.cjs': 'setInterval(() => {}, 1000)',
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    async function observe(child, kill = false) {
      const { stdin } = child;
      const events = [];
      function record(name) {
        events.push([name, child.exitCode, child.signalCode, child.killed, stdin.destroyed]);
      }
      const destroy = stdin._destroy;
      stdin._destroy = function (...args) {
        record('destroy');
        return destroy.apply(this, args);
      };
      child.on('exit', () => record('exit'));
      const closed = new Promise(resolve => child.on('close', resolve));
      const inputClosed = new Promise(resolve => stdin.on('close', () => {
        record('stdin.close');
        resolve();
      }));
      if (kill) child.once('spawn', () => child.kill());
      await Promise.all([closed, inputClosed]);
      console.log(JSON.stringify(events));
    }
    (async () => {
      await observe(spawn('echo'));
      await observe(spawn('node', ['exit.cjs']));
      await observe(spawn('node', ['live.cjs']), true);
    })();
  `,
} satisfies ParityCase;
