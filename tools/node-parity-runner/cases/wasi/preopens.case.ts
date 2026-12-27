import type { ParityCase } from '../../src/types.ts';

/** A preopen is a directory of the process: relative to its cwd when the WASI is made, and there. */
export default {
  stdin: [], // A process of its own: its cwd is there in both.
  code: `
    const fs = require('node:fs');
    const { WASI } = require('node:wasi');
    // path_open of w-self in the first directory, fd_write of 'from wasi'.
    const wasm = new WebAssembly.Module(Buffer.from('AGFzbQEAAAABGQNgCX9/f39/fn5/fwF/YAR/f39/AX9gAAACRgIWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQlwYXRoX29wZW4AABZ3YXNpX3NuYXBzaG90X3ByZXZpZXcxCGZkX3dyaXRlAAEDAgECBQMBAAEHEwIGbWVtb3J5AgAGX3N0YXJ0AAIKKAEmAEEDQQBBAEEGQQBCwABCAEEAQTAQABpBMCgCAEEQQQFBNBABGgsLJwMAQQALBnctc2VsZgBBEAsIIAAAAAkAAAAAQSALCWZyb20gd2FzaQ==', 'base64'));
    const start = process.cwd();
    fs.mkdirSync('d/e', { recursive: true });
    fs.symlinkSync('d/e', 'ln');
    fs.symlinkSync('loop', 'loop');
    for (const [cwd, dir] of [['.', 'ln'], ['.', 'ln/..'], ['.', 'ln/../e'], ['.', '.'], ['.', './d/'], ['d', '..'], ['d', 'e'], ['.', { toString: () => 'd' }]]) {
      process.chdir(cwd);
      for (const at of ['.', 'd', 'd/e']) fs.writeFileSync(start + '/' + at + '/w-self', 'untouched');
      const wasi = new WASI({ version: 'preview1', preopens: { '/': dir } });
      process.chdir(start);
      // Opened already: where the link points now is another directory.
      fs.unlinkSync('ln');
      fs.symlinkSync('.', 'ln');
      wasi.start(new WebAssembly.Instance(wasm, wasi.getImportObject()));
      console.log(cwd, String(dir), ...['.', 'd', 'd/e'].map((at) => fs.readFileSync(at + '/w-self', 'utf8')));
      fs.unlinkSync('ln');
      fs.symlinkSync('d/e', 'ln');
    }
    try {
      new WASI({ version: 'preview1', preopens: { '/': 'absent' }, stdin: -1 });
    } catch (error) {
      console.log(error.code);
    }
    for (const preopens of [{ '/': 'absent' }, { '/': '' }, { '/': 'w-self' }, { '/': 'w-self/x' }, { '/': 'w-self/..' }, { '/': 'absent/..' }, { '/': 'loop' }, { '/': 'loop/x' }, { '/': undefined }, null, [], 'x', undefined, {}])
      try {
        new WASI({ version: 'preview1', preopens });
        console.log('made');
      } catch (error) {
        console.log(error.name, error.code, error.errno, error.syscall, error.message);
      }
  `,
} satisfies ParityCase;
