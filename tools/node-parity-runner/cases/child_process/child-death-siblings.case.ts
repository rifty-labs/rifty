/**
 * Children killed together (ADR-0749): each death is an event of its own, its ticks and promise jobs
 * run before the next one's; none is heard sooner for a sibling's end. Which of two killed at once is
 * heard first is a race in Node: the rows do not name it. Node 24.16.0: 30/30 each row.
 */
import type { ParityCase } from '../../src/types.ts';

const PAIR = `
  const pair = async (said) => {
    const kids = [await start('kid.js'), await start('kid.js')];
    for (const kid of kids) kid.on('exit', () => {
      said.push('exit');
      process.nextTick(() => said.push('tick'));
      Promise.resolve().then(() => said.push('job'));
    });
    const closed = Promise.all(kids.map(ends));
    for (const kid of kids) kid.kill();
    await closed;
  };`;
const HEAD = `
  const { fork, spawn } = require('node:child_process');
  const start = (file) => new Promise((resolve) => {
    const child = spawn('node', [file]);
    child.stdout.once('data', () => resolve(child));
  });
  const ends = (child) => new Promise((resolve) => child.on('close', resolve));`;

export default {
  cwd: '/project',
  stdin: [],
  drainCapMs: 10_000,
  setup: {
    files: {
      'project/kid.js': `process.stdout.write('up'); setInterval(() => {}, 1000);`,
      'project/quit.js': 'process.exit(0);',
      'project/helper.js': `process.stdout.write('up'); process.stdin.once('data', () => process.exit(0));`,
      'project/parent.js': `${HEAD}${PAIR}
        (async () => { const said = []; await pair(said); process.stdout.write(said.join(' ')); })();`,
    },
  },
  code: `${HEAD}${PAIR}
    const probe = (pid) => { try { return process.kill(pid, 0); } catch (error) { return error.code; } };
    const immediate = () => new Promise((resolve) => setImmediate(resolve));
    (async () => {
      const said = [];
      await pair(said);
      console.log('pair:', said.join(' '));

      const parent = spawn('node', ['parent.js']);
      let out = '';
      parent.stdout.on('data', (chunk) => (out += chunk));
      await ends(parent);
      console.log('pair of a child:', out);

      // Killed in the 'exit' of its sibling.
      {
        const [a, b] = [await start('kid.js'), await start('kid.js')];
        const closed = ends(b);
        const seen = new Promise((resolve) => a.on('exit', async () => {
          b.kill();
          await null;
          const now = probe(b.pid);
          await immediate();
          resolve(now + ' ' + probe(b.pid));
        }));
        a.kill();
        console.log('killed in an exit:', await seen);
        await closed;
      }

      // A helper told to end in the turn of the kill: neither is heard yet (then: a race in Node).
      {
        const helper = await start('helper.js');
        const kid = await start('kid.js');
        const order = [];
        helper.on('exit', () => order.push('helper'));
        kid.on('exit', () => order.push('kid'));
        const closed = Promise.all([ends(helper), ends(kid)]);
        kid.kill();
        helper.stdin.write('go');
        await immediate();
        order.push('immediate ' + probe(kid.pid));
        await closed;
        console.log('helper:', order[0]);
      }

      // Killed; then a sibling ends by itself; then a third is killed, all before the loop turns.
      {
        const [a, helper, b] = [await start('kid.js'), await start('helper.js'), await start('kid.js')];
        const order = [];
        for (const [name, child] of [['a', a], ['helper', helper], ['b', b]])
          child.on('exit', () => order.push(name));
        const closed = Promise.all([a, helper, b].map(ends));
        process.kill(a.pid);
        await immediate();
        helper.stdin.write('go');
        await new Promise((resolve) => helper.stdout.once('end', resolve));
        await null;
        process.kill(b.pid);
        await closed;
        console.log('between:', order.join(' '));
      }

      // A fork's pid answers until its 'exit', its channel ends first; a sibling's end is behind it.
      {
        const kid = fork('kid.js', { silent: true });
        await new Promise((resolve) => kid.stdout.once('data', resolve));
        const sibling = spawn('node', ['quit.js']);
        const order = [];
        kid.on('disconnect', () => order.push('disconnect ' + probe(kid.pid)));
        kid.on('exit', () => order.push('exit ' + probe(kid.pid)));
        sibling.on('exit', () => order.push('sibling ' + kid.signalCode));
        const closed = Promise.all([ends(kid), ends(sibling)]);
        process.kill(kid.pid);
        await closed;
        console.log('fork:', order.join('; '));
      }

      // The pid answers in every turn up to the 'exit'.
      for (const begin of [() => spawn('node', ['kid.js']), () => fork('kid.js', { silent: true })]) {
        const kid = begin();
        await new Promise((resolve) => kid.stdout.once('data', resolve));
        const closed = ends(kid);
        let heard = false;
        kid.on('exit', () => (heard = true));
        process.kill(kid.pid);
        let gone = 0;
        while (!heard) {
          if (probe(kid.pid) !== true) gone++;
          await immediate();
        }
        console.log('turns with no process and no exit:', gone);
        await closed;
      }

      // Started while the program has no global process.
      {
        const own = globalThis.process;
        globalThis.process = undefined;
        const child = spawn('node', ['--version']);
        globalThis.process = own;
        console.log('no process:', await ends(child));
      }
    })();
  `,
} satisfies ParityCase;
