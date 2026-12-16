import type { ParityCase } from '../../src/types.ts';

// Seeded realm (root pid 1). Inspect the active process too: the lexical binding alone
// stays correct even when an exception escapes through the wrong process.
export default {
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/guest.js': `
        const mode = process.argv[2];
        const here = () => Function('return process')() === process && require('process') === process;
        const say = s => process.stdout.write(s + ':' + here() + ';');
        const fail = () => {
          say('throw');
          const error = Error('child-fault');
          if (mode === 'stdout') Object.assign(error, { code: 'RIFTY_PROCESS_EXIT', exitCode: 42 });
          throw error;
        };
        process.on('exit', code => say('exit' + code));
        switch (mode) {
          case 'timeout': setTimeout(fail, 0); break;
          case 'interval': setInterval(fail, 1); break;
          case 'immediate': setImmediate(fail); break;
          case 'ipc': process.once('message', fail); break;
          case 'signal':
            process.once('SIGUSR2', fail);
            setInterval(() => {}, 1000);
            say('ready');
            break;
          case 'stdout': process.stdout.write('out;', fail); break;
          case 'stderr': process.stderr.write('err;', fail); break;
          case 'handled':
            process.once('uncaughtExceptionMonitor', (e, origin) => say(origin));
            process.once('uncaughtException', e => say(e.message));
            process.stdout.write('out;', fail);
            setTimeout(() => say('continued'), 1);
            break;
          case 'listener':
            process.once('uncaughtException', () => {
              throw Object.assign(Error('listener-fault'), { code: 'RIFTY_PROCESS_EXIT', exitCode: 42 });
            });
            setImmediate(fail);
            break;
          case 'natural':
            process.exitCode = '8';
            process.once('uncaughtException', e => say(e.message));
            process.once('exit', () => { throw Error('exit-fault'); });
            break;
          case 'explicit':
            process.once('uncaughtException', () => process.exit(6));
            setImmediate(fail);
            break;
          case 'exit':
            process.once('exit', () => process.exit(9));
            process.stdout.write('out;', () => process.exit(5));
            setImmediate(() => say('late'));
            break;
          case 'stat': require('fs').stat(process.argv[1], fail); break;
          case 'sibling':
            require('fs').stat(process.argv[1], e => say(e ? e.code : 'stat'));
            process.stdout.write('live;', () => say('write'));
            break;
        }
      `,
    },
  },
  code: `
    const cp = require('child_process');
    const race = async () => {
      const live = cp.spawn('node', ['guest.js','sibling']);
      const failing = cp.fork('guest.js', ['stdout'], {silent:true, execArgv:[]});
      const stats = [];
      const stat = new Promise(resolve => require('fs').stat(process.cwd() + '/guest.js', err => {
        stats.push([err === null, Function('return process')() === process]);
        resolve();
      }));
      const observe = c => new Promise(resolve => {
        let out = '', err = '';
        c.stdout.on('data', b => { out += b; });
        c.stderr.on('data', b => { err += b; });
        c.on('close', (code, sig) => resolve([out, err.includes('Error: child-fault'), code, sig]));
      });
      const [sibling, failed] = await Promise.all([observe(live), observe(failing), stat]);
      console.log(JSON.stringify([new Set([process.pid, live.pid, failing.pid]).size, stats, sibling, failed]));
    };
    const run = mode => new Promise(resolve => {
      const c = mode === 'ipc' ? cp.fork('guest.js', [mode], {silent:true, execArgv:[]})
        : cp.spawn('node', ['guest.js', mode]);
      let out = '', err = '', exits = 0;
      c.stdout.on('data', chunk => {
        out += chunk;
        if (mode === 'signal' && out === 'ready:true;') c.kill('SIGUSR2');
      });
      c.stderr.on('data', b => { err += b; });
      c.on('exit', () => ++exits);
      c.on('close', (code, signal) => {
        console.log(JSON.stringify([mode, process.pid !== c.pid, exits, code, signal, out,
          err.startsWith('err;'), err.includes('Error: child-fault'), err.includes('Error: listener-fault'),
          err.includes('guest.js:'), err.length === 0]));
        resolve();
      });
      if (mode === 'ipc') c.send('go');
    });
    (async () => {
      await race();
      for (const mode of ['timeout','interval','immediate','ipc','signal','stdout','stderr',
                           'handled','listener','natural','explicit','exit','stat']) await run(mode);
    })();
  `,
} satisfies ParityCase;
