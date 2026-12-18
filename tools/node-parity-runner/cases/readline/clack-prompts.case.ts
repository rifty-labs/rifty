import { npmTreeFiles } from '../../src/npm-tree-files.ts';
import type { ParityCase } from '../../src/types.ts';

/**
 * Original `@clack/prompts` 1.9.0 (create-vite's) over Node's readline: `text`, `select`,
 * `multiselect`, `confirm` driven by key bytes, each answer and every byte it renders. Input is a
 * pipe (no `setRawMode`); the TTY path is the Workbench terminal's (separate PR).
 */
const c: ParityCase = {
  kind: 'esm',
  setup: {
    files: npmTreeFiles(new URL('../../fixtures/npm/clack-prompts/', import.meta.url), 'v1'),
  },
  code: `
    import { PassThrough, Writable } from 'node:stream';
    import { text, select, multiselect, confirm, isCancel } from '@clack/prompts';
    const input = new PassThrough();
    let out = '';
    const output = new Writable({ write(chunk, _e, cb) { out += chunk; cb(); } });
    output.columns = 40;
    output.rows = 20;
    const tick = () => new Promise((r) => setImmediate(r));
    // Capture starts before the prompt is built: its first frame renders synchronously.
    const drive = async (prompt, keys) => {
      out = '';
      const answer = prompt();
      for (const k of keys) { await tick(); input.write(k); }
      const value = await answer;
      console.log(JSON.stringify(isCancel(value) ? 'cancel' : value), JSON.stringify(out));
    };
    await drive(() => text({ message: 'Project name?', placeholder: 'vite-project', input, output }), ['my-', 'ap\\x7fpp', '\\x1b[D', 'X', '\\r']);
    await drive(() => select({ message: 'Framework?', options: [{ value: 'vanilla' }, { value: 'react', label: 'React' }, { value: 'vue', hint: 'sfc' }], input, output }), ['\\x1b[B', '\\x1b[B', '\\x1b[A', '\\r']);
    await drive(() => multiselect({ message: 'Extras?', options: [{ value: 'a' }, { value: 'b' }, { value: 'c' }], input, output }), [' ', '\\x1b[B', '\\x1b[B', ' ', '\\r']);
    await drive(() => confirm({ message: 'Install?', input, output }), ['\\x1b[C', 'y']);
    await drive(() => text({ message: 'Cancel me', input, output }), ['abc', '\\x03']);
  `,
};

export default c;
