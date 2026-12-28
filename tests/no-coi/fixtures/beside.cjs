// A program the page writes files beside: it goes on when the page's `step` says the next number.
const fs = require('node:fs');
const { fork } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');

const step = async (at) => {
  console.log(`step ${at}`);
  while (!fs.existsSync('step') || fs.readFileSync('step', 'utf8') !== String(at)) await sleep(5);
};
const mode = process.argv[2];
// One exchange with the owner (≤ 256 KiB): a longer write goes in pieces (ADR-0576), as Node's can be cut.
const own = 'p'.repeat(200_000);

const modes = {
  async edits() {
    const first = require('./mod.cjs');
    await step(1);
    const locked = (() => {
      try {
        fs.writeFileSync('locked/program.txt', '');
        return 'written';
      } catch ({ code }) {
        return code;
      }
    })();
    console.log(
      JSON.stringify({
        kept: require('./mod.cjs') === first,
        disk: fs.readFileSync('mod.cjs', 'utf8'),
        host: fs.readFileSync('locked/host.txt', 'utf8'),
        locked,
      }),
    );
  },
  /** Whole writes of one file by the program and by a process of it, until the page has done its own. */
  async race() {
    const helper = fork(process.argv[1], ['writes']);
    await new Promise((resolve) => helper.once('message', resolve));
    console.log('step 1');
    await modes.writes();
    if (helper.exitCode === null) await new Promise((resolve) => helper.once('exit', resolve));
  },
  async writes() {
    process.send?.('up');
    while (!fs.existsSync('step')) {
      fs.writeFileSync('shared.txt', own);
      await sleep(1);
    }
    process.disconnect?.();
  },
  /** Changes what the page's image of the tree has, before the page writes there. */
  async stuck() {
    fs.unlinkSync('old');
    fs.unlinkSync('link');
    fs.symlinkSync('new', 'link');
    fs.writeFileSync('made', 'program');
    await step(1);
    console.log('stuck');
    for (;;);
  },
};
modes[mode]();
