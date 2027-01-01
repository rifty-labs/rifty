/**
 * How many microtasks after the call a handle's `writeFile` that writes nothing settles: Node's
 * `writeFile` returns `writeFileHandle`'s promise, which loops over a view itself and awaits nothing
 * for a zero-length item. Zero bytes, an empty iterable, one of empty items, an aborted signal; through the handle and through `fs.promises.writeFile(handle)`.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  setup: { files: { out: 'mine' } },
  code: `
    const fs = require('node:fs');
    const { Buffer } = require('node:buffer');
    const inputs = {
      'empty string': () => [''],
      'empty buffer': () => [Buffer.alloc(0)],
      'empty array': () => [[]],
      'empty item': () => [['']],
      'empty items': () => [['', Buffer.alloc(0), '']],
      'empty items, async': () => [(async function* () { yield ''; yield Buffer.alloc(0); })()],
      'aborted string': () => ['x', { signal: AbortSignal.abort() }],
      'aborted array': () => [['x'], { signal: AbortSignal.abort() }],
    };
    (async () => {
      const fh = await fs.promises.open('out', 'r+');
      const forms = {
        'filehandle.writeFile': (...args) => fh.writeFile(...args),
        'filehandle.appendFile': (...args) => fh.appendFile(...args),
        'writeFile(filehandle)': (...args) => fs.promises.writeFile(fh, ...args),
      };
      for (const [form, run] of Object.entries(forms))
        for (const [input, args] of Object.entries(inputs)) {
          let outcome;
          run(...args()).then(() => { outcome = 'ok'; }, (e) => { outcome = e.code; });
          let ticks = 0;
          while (outcome === undefined && ticks < 50) { await null; ticks++; }
          console.log(form, '|', input, '|', outcome, ticks);
        }
      await fh.close();
      console.log(fs.readFileSync('out', 'utf8'));
    })();
  `,
};

export default c;
