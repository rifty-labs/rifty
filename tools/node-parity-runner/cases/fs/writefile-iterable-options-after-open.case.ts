/**
 * `fs.promises.writeFile` of an iterable reads `options.signal`, then `options.encoding`, once its
 * open settles, and checks neither again: a non-signal there is no signal, an unknown encoding is
 * `Buffer.from`'s refusal at the first string item (the file already truncated). Sources: strings,
 * views, an async generator, a stream; each options field changed right after the call. Controls:
 * `appendFile` (Node copies the options) and `filehandle.writeFile` (read at the call).
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  setup: { files: { out: 'mine' } },
  code: `
    const fs = require('node:fs');
    const { Readable } = require('node:stream');
    const { Buffer } = require('node:buffer');
    const sources = {
      strings: () => ['61', '62'],
      views: () => [Buffer.from('61'), Buffer.from('62')],
      'async generator': () => (async function* () { yield '61'; yield '62'; })(),
      stream: () => Readable.from(['61', '62']),
    };
    const changes = {
      none: [{ signal: new AbortController().signal }, () => {}],
      'signal null': [{ signal: new AbortController().signal }, (o) => { o.signal = null; }],
      'signal {}': [{ signal: new AbortController().signal }, (o) => { o.signal = {}; }],
      'signal 1': [{ signal: new AbortController().signal }, (o) => { o.signal = 1; }],
      'signal aborted': [{ signal: new AbortController().signal }, (o) => { o.signal = AbortSignal.abort(); }],
      'signal deleted': [{ signal: new AbortController().signal }, (o) => { delete o.signal; }],
      'encoding nope': [{ encoding: 'utf8' }, (o) => { o.encoding = 'nope'; }],
      'encoding 5': [{ encoding: 'utf8' }, (o) => { o.encoding = 5; }],
      'encoding hex': [{ encoding: 'utf8' }, (o) => { o.encoding = 'hex'; }],
    };
    const forms = {
      writeFile: async (data, o, change) => { const p = fs.promises.writeFile('out', data, o); change(o); await p; },
      appendFile: async (data, o, change) => { const p = fs.promises.appendFile('out', data, o); change(o); await p; },
      'filehandle.writeFile': async (data, o, change) => {
        const fh = await fs.promises.open('out', 'r+');
        try { const p = fh.writeFile(data, o); change(o); await p; } finally { await fh.close(); }
      },
    };
    (async () => {
      for (const [form, run] of Object.entries(forms))
        for (const [source, data] of Object.entries(sources))
          for (const [change, [init, mutate]] of Object.entries(changes)) {
            fs.writeFileSync('out', 'mine');
            let outcome = 'ok';
            try { await run(data(), { ...init }, mutate); } catch (e) { outcome = e.code || e.name; }
            console.log(form, '|', source, '|', change, '|', outcome, JSON.stringify(fs.readFileSync('out', 'latin1')));
          }
    })();
  `,
};

export default c;
