import type { ParityCase } from '../../src/types.ts';

// The middle process is both a parent and a same-realm child. Listener throws
// belong to it, even when an exit listener interrupts close.
export default {
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/inner.js': `
        process.once('message', () => {
          process.once('message', () => process.disconnect());
          process.stdout.write('data');
        });
        process.send(process.ppid);
      `,
      'project/middle.js': `
        const mode = process.argv[2];
        const child = require('child_process').fork('inner.js', [], { silent:true, execArgv:[] });
        const events = [];
        const here = () => Function('return process')() === process;
        const note = event => {
          events.push(event + ':' + here());
          if (mode === event || (mode === 'fatal' && event === 'exit0')) throw Error('parent-fault');
        };
        if (mode !== 'fatal') process.on('uncaughtException', err => events.push(err.message + ':' + here()));
        process.on('exit', () => process.stdout.write(events.join(',')));
        child.stdout.once('check', () => { throw Error('sync'); });
        try { child.stdout.emit('check'); } catch (err) { note(err.message); }
        // Serialize independent transports by acknowledgements, never by elapsed time.
        child.on('message', ppid => {
          child.stdin.write('input', () => {
            child.send('go');
            note('write');
          });
          note(ppid === process.pid ? 'message' : 'wrong-parent');
        });
        child.stdout.on('data', () => {
          child.send('done');
          note('data');
        });
        child.on('exit', code => note('exit' + code));
        child.on('close', code => note('close' + code));
      `,
    },
  },
  code: `
    const cp = require('child_process');
    const run = mode => new Promise(resolve => {
      const child = cp.spawn('node', ['middle.js', mode]);
      let out = '', err = '';
      child.stdout.on('data', chunk => { out += chunk; });
      child.stderr.on('data', chunk => { err += chunk; });
      child.on('close', (code, signal) => {
        console.log(JSON.stringify([mode, code, signal, out, err.includes('Error: parent-fault'), err === '']));
        resolve();
      });
    });
    (async () => {
      for (const mode of ['message','data','write','exit0','fatal']) await run(mode);
    })();
  `,
} satisfies ParityCase;
