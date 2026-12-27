import type { ParityCase } from '../../src/types.ts';

/** A same-realm child with a bound socket lives until `close` or `unref`; its callbacks and errors are its own. */
const c: ParityCase = {
  cwd: '/project',
  stdin: [],
  code: `
    const { fork } = require('node:child_process');
    let bound;
    const run = (name) => new Promise((resolve) => {
      const child = fork('./child.js', [name, bound], { silent: true });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; if (name === 'bound') { bound = chunk.toString().match(/\\d+/)[0]; setTimeout(() => child.kill(), 100); } });
      child.stderr.on('data', (chunk) => { out += chunk; });
      child.on('close', (code, signal) => { console.log(name, code, signal, JSON.stringify(out.includes('Error: recvmsg ECONNREFUSED') ? 'reported' : out.includes('[DEP0118]') ? 'DEP0118' : out.replace(/\\d{5}/, 'PORT'))); resolve(); });
    });
    (async () => { for (const name of ['bound', 'port', 'unref', 'close', 'refused', 'caught', 'unread', 'callback', 'connected', 'warned', 'warned']) await run(name); })();
  `,
  setup: {
    files: {
      'project/child.js': `
        process.channel?.unref();
        const socket = require('node:dgram').createSocket('udp4');
        const how = process.argv[2];
        if (how === 'caught' || how === 'callback' || how === 'connected') process.on('uncaughtException', (error) => { console.log(error.code ?? error.message); socket.close(); });
        if (['refused', 'caught', 'unread'].includes(how)) socket.connect(8125, () => {
          if (how === 'unread') socket.unref();
          socket.send('x');
        });
        else if (how === 'callback') socket.send('x', 8125, () => { throw new Error('its own'); });
        else if (how === 'connected') socket.connect(8125, () => { throw new Error('its own'); });
        // The port of a child that was killed.
        else if (how === 'port') socket.send('x', Number(process.argv[3]), (...args) => { console.log(...args); socket.close(); });
        else if (how === 'warned') { socket.close(); require('node:dns').lookup('', console.log); }
        else socket.send('x', 8125, () => {
          console.log('sent', socket.address().port);
          if (process.argv[2] !== 'bound') socket[process.argv[2]]();
        });
      `,
    },
  },
};

export default c;
