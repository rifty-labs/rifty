import type { ParityCase } from '../../src/types.ts';

/**
 * Each listener's microtasks run before the next listener, immediates and timers after them all;
 * a directory hears a write before the file. `tests/browser-unit/fs-watch-turns.spec.ts` runs it
 * in Chromium, whose tasks have an order of their own.
 */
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
    const row = async (name, first, second, options, paths = ['f', 'f'], writes = ['f']) => {
      for (const file of writes) fs.writeFileSync(file, '0');
      await sleep(50);
      log = [];
      const watchers = [first, second].map((on, i) => fs.watch(paths[i], options, on));
      await sleep(300);
      for (const file of writes) fs.appendFileSync(file, 'x');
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
      for (const later of [setTimeout, setImmediate]) {
        await row(later.name, () => {
          add('a')();
          later(add(later.name), 0);
          for (const end = Date.now() + 10; Date.now() < end; );
        }, add('b'), {});
      }
      fs.mkdirSync('d');
      await row('file watched first', add('file'), add('dir'), {}, ['d/f', 'd'], ['d/f']);
      let threw = false;
      await row('throw in a batch', (event, name) => {
        add(name)();
        if (threw) return;
        threw = true;
        setImmediate(add('own immediate'));
        throw new Error('x');
      }, add('file'), {}, ['d', 'd/g'], ['d/g', 'd/h']);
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
