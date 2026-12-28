import type { ParityCase } from '../../src/types.ts';

/** `throwIfNoEntry`: a watcher of a file that is not there never reports, not even once it is. Its `close()` aborts Node 24.16. */
export default {
  cwd: '/project',
  drainCapMs: 10_000,
  code: `
    const fs = require('fs');
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    for (const throwIfNoEntry of [undefined, true, 'x', false, null, 0]) {
      try {
        const watcher = fs.watch('none', { throwIfNoEntry });
        console.log(throwIfNoEntry, watcher.constructor.name, watcher.unref() === watcher);
      } catch (error) {
        console.log(throwIfNoEntry, error.code, error.message);
      }
    }
    for (const throwIfNoEntry of [undefined, true, null, false, 0, 'x']) {
      try {
        const watcher = fs.watch('none', { recursive: true, throwIfNoEntry });
        console.log('recursive', throwIfNoEntry, watcher.constructor.name);
      } catch (error) {
        const { code, message, syscall, path, filename } = error;
        const text = [code, message, syscall, path, filename].join(' ');
        console.log('recursive', throwIfNoEntry, text.replace(/\\/\\S*\\/none/g, '<cwd>/none'));
      }
    }
    for (const throwIfNoEntry of [true, undefined]) {
      const ended = (watcher) => watcher.on('close', () => console.log('close'));
      const stop = new AbortController();
      ended(fs.watch('none', { recursive: true, throwIfNoEntry, signal: stop.signal }));
      stop.abort();
      console.log('aborted');
      ended(fs.watch('none', { recursive: true, throwIfNoEntry, signal: stop.signal }));
      ended(fs.watch('.', { recursive: true, signal: stop.signal }));
      console.log('aborted before');
      ended(fs.watch('.', { recursive: true })).close();
      console.log('closed');
    }
    fs.writeFileSync('file', '');
    for (const recursive of [false, true])
      try {
        fs.watch('file/none', { recursive, throwIfNoEntry: false });
        console.log('no error');
      } catch (error) {
        console.log(error.code);
      }
    (async () => {
      const seen = [];
      const watcher = fs.watch('late', { throwIfNoEntry: false }, (event) => seen.push(event));
      watcher.on('error', () => seen.push('error'));
      fs.writeFileSync('late', '1');
      await sleep(600);
      fs.writeFileSync('late', '22');
      await sleep(600);
      console.log(seen.length);
    })();
  `,
} satisfies ParityCase;
