import type { ParityCase } from '../../src/types.ts';

/** Each listener's microtasks run before the next listener, immediates and timers after them all. */
export default {
  cwd: '/project',
  drainCapMs: 10_000,
  code: `
    const fs = require('fs');
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    let log = [];
    process.on('uncaughtException', (error) => {
      log.push('caught ' + error.message);
      setImmediate(() => log.push('immediate'));
    });
    const row = async (name, first, second, options) => {
      fs.writeFileSync('f', '0');
      await sleep(50);
      log = [];
      const watchers = [first, second].map((on) => fs.watch('f', options, on));
      await sleep(300);
      fs.appendFileSync('f', 'x');
      await sleep(600);
      console.log(name, log.join());
      for (const watcher of watchers) watcher.close();
    };
    const add = (what) => () => void log.push(what);
    (async () => {
      await row('microtasks', () => {
        add('a')();
        process.nextTick(add('tick a'));
        Promise.resolve().then(add('promise a'));
      }, add('b'), {});
      for (const later of [process.nextTick, queueMicrotask]) {
        const controller = new AbortController();
        const restart = () => {
          add('restart')();
          later(() => controller.abort());
        };
        await row(later.name + ' abort', restart, restart, { signal: controller.signal });
      }
      let thrown = false;
      await row('throw', () => {
        add('a')();
        if (thrown) return;
        thrown = true;
        throw new Error('x');
      }, add('b'), {});
    })();
  `,
} satisfies ParityCase;
