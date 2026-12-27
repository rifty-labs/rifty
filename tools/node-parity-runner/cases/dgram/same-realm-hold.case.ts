import type { ParityCase } from '../../src/types.ts';

/** A same-realm child with a bound socket lives until `close` or `unref`; its callbacks and errors are its own. */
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
      child.on('close', (code, signal) => { console.log(name, code, signal, JSON.stringify(out.includes('Error: recvmsg ECONNREFUSED') ? 'reported' : out)); resolve(); });
    });
    (async () => { for (const name of ['bound', 'unref', 'close', 'refused', 'caught', 'unread']) await run(name); })();
  `,
  setup: {
    files: {
      'project/child.js': `
        process.channel?.unref();
        const socket = require('node:dgram').createSocket('udp4');
        const how = process.argv[2];
        if (how === 'caught') process.on('uncaughtException', (error) => { console.log(error.code); socket.close(); });
        if (['refused', 'caught', 'unread'].includes(how)) socket.connect(8125, () => {
          if (how === 'unread') socket.unref();
          socket.send('x');
        });
        else socket.send('x', 8125, () => {
          console.log('sent', process.argv[2]);
          if (process.argv[2] !== 'bound') socket[process.argv[2]]();
        });
      `,
    },
  },
};

export default c;
