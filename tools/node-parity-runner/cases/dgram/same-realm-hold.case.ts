import type { ParityCase } from '../../src/types.ts';

/** A same-realm child with a bound socket lives until `close` or `unref`, and its datagram's callback is its own. */
const c: ParityCase = {
  cwd: '/project',
  stdin: [],
  code: `
    const { fork } = require('node:child_process');
    const run = (name) => new Promise((resolve) => {
      const child = fork('./child.js', [name], { silent: true });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; if (name === 'bound') setTimeout(() => child.kill(), 100); });
      child.stderr.on('data', (chunk) => { out += chunk; });
      child.on('close', (code, signal) => { console.log(name, code, signal, JSON.stringify(out)); resolve(); });
    });
    (async () => { for (const name of ['bound', 'unref', 'close']) await run(name); })();
  `,
  setup: {
    files: {
      'project/child.js': `
        process.channel?.unref();
        const socket = require('node:dgram').createSocket('udp4');
        socket.send('x', 8125, () => {
          console.log('sent', process.argv[2]);
          if (process.argv[2] !== 'bound') socket[process.argv[2]]();
        });
      `,
    },
  },
};

export default c;
