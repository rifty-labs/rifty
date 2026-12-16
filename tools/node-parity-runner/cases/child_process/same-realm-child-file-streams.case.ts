import type { ParityCase } from '../../src/types.ts';

// A FileHandle can outlive open()'s activation. Its streams still belong to
// the process that opened it, even when open was detached from fs.promises.
export default {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/input': 'hello',
      'project/child.cjs': `
        const fs = require('node:fs');
        const promises = require('fs/promises');
        const { open } = promises;
        const s = require('node:stream');
        return (async () => {
          fs.promises.marker = 'child';
          console.log('aliases', fs.promises === promises, fs.promises.open === open, promises.marker);
          const src = await open('input');
          const dest = await open('output', 'w');
          const input = src.createReadStream();
          const output = dest.createWriteStream();
          console.log('read', input instanceof fs.ReadStream, input instanceof s.Readable);
          console.log('write', output instanceof fs.WriteStream, output instanceof s.Writable);
          await require('stream/promises').pipeline(input, output);
          await Promise.all([src.close(), dest.close()]);
          console.log(fs.readFileSync('output', 'utf8'));
        })().catch(err => { console.error(err); process.exitCode = 1; });
      `,
    },
  },
  code: `
    const child = require('child_process').spawn('node', ['child.cjs']);
    let out = '', err = '';
    child.stdout.on('data', b => out += b);
    child.stderr.on('data', b => err += b);
    child.on('close', code => {
      const p = require('fs/promises');
      console.log(JSON.stringify([out, err, code, Object.hasOwn(p, 'marker')]));
    });
  `,
} satisfies ParityCase;
