import type { ParityCase } from '../../src/types.ts';

// A same-realm child's UDP socket made after an await is its own: it holds the child, not the
// parent, and goes with the child's exit, `process.exit()` or kill (B10). Made before the await,
// by `connect` or `send`, unref'd, ref'd again, closed; fork and spawn. The parent then exits.
// A `createSocket` error keeps the program's frames: the child's own one is in Node's frame.
export default {
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/child.js': `
        process.channel?.unref();
        const [when, how, end] = process.argv.slice(2);
        const dgram = require('node:dgram');
        const pause = { before: () => {}, after: () => Promise.resolve(), timer: () => new Promise((r) => setTimeout(r, 10)) };
        (async () => {
          let socket;
          if (when === 'before') socket = dgram.createSocket('udp4');
          await pause[when === 'before' ? 'after' : when]();
          if (how === 'stack') {
            const deep = (n) => n ? deep(n - 1) : dgram.createSocket('udp5');
            try { deep(12); } catch (e) { console.log(e.code, e.stack.split('\\n').filter((l) => l.includes('child.js')).length); }
            return;
          }
          socket ??= dgram.createSocket('udp4');
          const ready = (done) => how === 'connect' ? socket.connect(8125, '127.0.0.1', done) : socket.send('x', 8125, '127.0.0.1', done);
          ready(() => {
            console.log('ready', socket.address().family);
            if (end === 'exit') process.exit(0);
            else if (end === 'unref') socket.unref();
            else if (end === 'close') socket.close(() => console.log('closed'));
            else if (end === 'reref') { socket.unref(); socket.ref(); }
            // 'kill': the parent ends it.
          });
        })();
      `,
    },
  },
  code: `
    const cp = require('node:child_process');
    const resources = () => process.getActiveResourcesInfo().filter((r) => /UDP/.test(r)).join() || 'none';
    const run = (via, args) => new Promise((done) => {
      const child = via === 'fork'
        ? cp.fork('./child.js', args, { silent: true })
        : cp.spawn('node', ['child.js', ...args]);
      const events = [];
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += chunk;
        if (args[2] === 'kill' || args[2] === 'reref') setTimeout(() => child.kill(), 20);
      });
      child.stderr.on('data', (chunk) => { out += chunk; });
      child.on('exit', (code, signal) => events.push('exit ' + code + ' ' + signal));
      child.on('close', (code, signal) => {
        events.push('close ' + code + ' ' + signal);
        setTimeout(() => {
          console.log(via, args.join(' '), JSON.stringify(out), events.join(', '), 'parent UDP:', resources());
          done();
        }, 50);
      });
    });
    (async () => {
      for (const [via, args] of [
        ['fork', ['before', 'send', 'exit']],
        ['fork', ['after', 'send', 'exit']],
        ['fork', ['timer', 'send', 'exit']],
        ['spawn', ['after', 'send', 'exit']],
        ['fork', ['after', 'connect', 'exit']],
        ['fork', ['after', 'send', 'unref']],
        ['fork', ['after', 'connect', 'close']],
        ['fork', ['after', 'send', 'kill']],
        ['fork', ['after', 'connect', 'kill']],
        ['spawn', ['timer', 'connect', 'reref']],
        ['fork', ['before', 'connect', 'kill']],
        ['spawn', ['after', 'stack', '']],
      ]) await run(via, args);
      console.log('parent done', resources());
    })();
  `,
} satisfies ParityCase;
