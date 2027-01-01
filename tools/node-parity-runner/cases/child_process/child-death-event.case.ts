/**
 * A child killed by a signal dies now; its parent hears it later, as Node's SIGCHLD read by a later
 * poll (ADR-0749). Until its `'exit'` the pid is a zombie: `kill` answers as for a live one. Its
 * `'exit'` comes after any microtask and `nextTick` chain of the sender (by construction in Node)
 * and after a few `setImmediate` turns; a 50 ms timer, a helper's start, come after it.
 * A helper started after the death ends after it: Node hears every dead child with a child's end.
 * Lines only Node's real time orders (timers 0/1 ms, chains of thousands of turns) stay out.
 */
import type { ParityCase } from '../../src/types.ts';

/**
 * Where a row is a race of the child's death against the parent's turns, Node's answer is declared:
 * its majority (Node 24.16.0, 100 runs, load 9, `author-V/node-100.txt`); `zombie` stays live.
 * Node's minority: `forward-imm3` 3/100, `reject-imm4` 8/100 — the death seen earlier; the rest 100/100.
 * `later` is rifty's own (backlog/runtime-js/child-lifecycle-gaps.md): Node `a b chain` 87/100.
 */
const DECLARED: Record<string, string> = {
  micro1000: 'chain 1000; exit null true flag true',
  tick1000: 'chain 1000; exit null true flag true',
  'flag-imm4': 'chain 4; exit null true flag true',
  imm1: 'chain 1; exit null true flag true',
  'forward-imm3': 'forward true; exit null true flag false',
  'reject-imm4': 'rejected x; exit null true flag false',
  timer50: 'exit null true flag false; timer50',
  clean: 'exit null true flag false; helper closed',
  later: 'chain a b',
};

export default {
  nodeDeclared: (node) =>
    node.replace(/^([\w-]+): .*$/gm, (line, row: string) =>
      row in DECLARED ? `${row}: ${DECLARED[row]}` : line,
    ),
  cwd: '/project',
  stdin: [],
  drainCapMs: 10_000,
  setup: {
    files: {
      'project/kid.js': `process.stdout.write('up'); setInterval(() => {}, 1000);`,
      'project/helper.js': `process.stdout.write('helped');`,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const probe = (send) => { try { return send(); } catch (error) { return error.code; } };
    const imm = (n) => new Promise((resolve) => {
      const step = (left) => (left === 0 ? resolve() : setImmediate(() => step(left - 1)));
      step(n);
    });
    const tick = (n) => new Promise((resolve) => {
      const step = (left) => (left === 0 ? resolve() : process.nextTick(() => step(left - 1)));
      step(n);
    });
    const micro = async (n) => { for (let i = 0; i < n; i++) await null; };
    const start = (file) => new Promise((resolve) => {
      const child = spawn('node', [file]);
      child.stdout.once('data', () => resolve(child));
    });
    const ends = (child) => new Promise((resolve) => child.on('close', resolve));

    // (a) A zombie until its 'exit': kill answers, in the same turn and after it.
    const zombie = async () => {
      const child = await start('kid.js');
      const said = [];
      const closed = ends(child);
      child.on('exit', (code, signal) =>
        said.push('exit ' + code + ' ' + signal, 'in exit ' + probe(() => process.kill(child.pid, 0))));
      said.push('kill ' + process.kill(child.pid));
      said.push('probe ' + probe(() => process.kill(child.pid, 0)));
      said.push('again ' + probe(() => process.kill(child.pid)));
      said.push('codes ' + child.exitCode + ' ' + child.signalCode);
      await null;
      said.push('await ' + probe(() => process.kill(child.pid, 0)));
      await tick(1);
      said.push('tick ' + probe(() => process.kill(child.pid, 0)));
      await imm(1);
      said.push('immediate ' + probe(() => process.kill(child.pid, 0)));
      await closed;
      said.push('closed ' + probe(() => process.kill(child.pid, 0)));
      console.log('zombie:', said.join('; '));
    };

    // (b) Where its 'exit' lands among the sender's own work.
    const order = async (file, label, work) => {
      const child = await start(file);
      const said = [];
      let flag = false;
      const closed = ends(child);
      // A signal forwarded to a zombie may be the one it dies of: only the code is Node's.
      child.on('exit', (code, signal) => said.push('exit ' + code + ' ' + (signal !== null) + ' flag ' + flag));
      child.kill();
      await work(child, said, () => { flag = true; });
      await closed;
      console.log(label + ':', said.join('; '));
    };
    const chain = (run, n) => async (child, said, setFlag) => {
      await run(n);
      setFlag();
      said.push('chain ' + n);
    };

    (async () => {
      await zombie();
      await order('kid.js', 'micro1000', chain(micro, 1000));
      await order('kid.js', 'tick1000', chain(tick, 1000));
      // flag-imm4: a supervisor's flag set after 4 turns is up by the child's 'exit'.
      await order('kid.js', 'flag-imm4', chain(imm, 4));
      await order('kid.js', 'imm1', chain(imm, 1));
      // forward-imm3: a signal forwarded by pid after 3 turns reaches a zombie: true.
      await order('kid.js', 'forward-imm3', async (child, said) => {
        await imm(3);
        said.push('forward ' + probe(() => process.kill(child.pid, 'SIGINT')));
      });
      // reject-imm4: a rejection after 4 turns lands ahead of the child's 'exit'.
      await order('kid.js', 'reject-imm4', async (child, said) => {
        const failed = imm(4).then(() => { throw new Error('x'); });
        await failed.catch((error) => said.push('rejected ' + error.message));
      });
      // timer50: the child's 'exit' comes before a 50 ms timer.
      await order('kid.js', 'timer50', async (child, said) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        said.push('timer50');
      });
      // later (declared): A killed, B 2.5 ms later, 4 turns. Node mostly hears both before the
      // turns (44/50: its deaths often take < 2.5 ms); rifty hears each 3 ms after its death.
      {
        const said = [];
        const a = await start('kid.js');
        const b = await start('kid.js');
        const closed = Promise.all([ends(a), ends(b)]);
        a.on('exit', () => said.push('a'));
        b.on('exit', () => said.push('b'));
        a.kill();
        const t = performance.now();
        while (performance.now() - t < 2.5);
        b.kill();
        await imm(4);
        said.push('chain');
        await closed;
        console.log('later:', said.join(' '));
      }
      // clean: a helper the parent starts and waits for ends after the child's 'exit'.
      await order('kid.js', 'clean', async (child, said) => {
        const helper = spawn('node', ['helper.js']);
        await ends(helper);
        said.push('helper closed');
      });
    })();
  `,
} satisfies ParityCase;
